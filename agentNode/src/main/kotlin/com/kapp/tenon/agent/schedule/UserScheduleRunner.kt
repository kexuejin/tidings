// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.schedule

import com.kapp.tenon.agent.BotTaskProjection
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.executePluginTask
import com.kapp.tenon.agent.plugins.PluginRegistry
import java.time.ZoneId

/**
 * 用户定时任务的触发口（影子阶段，默认不自动触发）。
 *
 * [autoFireEnabled] 默认 false：宿主就算周期调用 [tick]，也不会派单。UI 下一批才把
 * 这个开关接到「启用自动触发」上；本批只给可判定的 [runScheduleNow]，供测试与下一批 UI
 * 显式调用。不另造执行器，派单复用宿主控制面已有的 executePluginTask。
 *
 * [tick] 按 cron 判定到点、按 [MissedFirePolicies] 处理错过窗口；run-once 只补一次，
 * 余数记在 missedRuns 里如实呈现。SKIP 只推进 nextRunAt，不冒充跑过。
 *
 * 重算时区的唯一权威是 schedule 自己保存的 [UserSchedule.timezone]：用户在表单里选
 * America/New_York、宿主机器在 Asia/Shanghai 时，按宿主时区重算会差 12 小时。
 * [zone] 只作为数据被改坏（timezone 为空或不可解析）时的兜底，正常路径绝不参与运算。
 */
class UserScheduleRunner(
    private val store: UserScheduleStore,
    private val fire: ScheduleFirePort,
    private val nowMillis: () -> Long = { System.currentTimeMillis() },
    private val zone: ZoneId = ZoneId.systemDefault(),
) {
    /** 影子开关：显式设 true 才让 [tick] 派单；[runScheduleNow] 不受它影响。 */
    var autoFireEnabled: Boolean = false

    /** 每次重算都从这条任务自己的时区取 ZoneId；写盘前已经校验过，兜底只为脏数据。 */
    private fun zoneOf(schedule: UserSchedule): ZoneId = try {
        ZoneId.of(schedule.timezone)
    } catch (t: Exception) {
        zone
    }

    /** 可判定的「立即运行一次」；无论自动开关如何，都不偷偷跑别的任务。 */
    suspend fun runScheduleNow(id: String): ScheduleRunResult = runScheduleNowAt(id, nowMillis())

    /**
     * 统一时钟源：tick(now) 派单必须把同一个 now 传进来，不能内部再读一次真实时钟，
     * 否则窗口判定用注入时钟、运行态落盘用真实时钟，同一拍里出现两个「现在」。
     */
    private suspend fun runScheduleNowAt(id: String, at: Long): ScheduleRunResult {
        val schedule = store.get(id) ?: return ScheduleRunResult.NotFound(id)
        if (!schedule.enabled) return ScheduleRunResult.Disabled(id)

        val cron = try {
            CronExpression.parse(schedule.cron)
        } catch (t: IllegalArgumentException) {
            return ScheduleRunResult.BadCron(id, t.message ?: "bad cron")
        }
        if (!MissedFirePolicies.isKnown(schedule.missedFirePolicy)) {
            return ScheduleRunResult.BadPolicy(id, "unknown missedFirePolicy: " + schedule.missedFirePolicy)
        }
        if (schedule.target.botPluginId.isBlank() || schedule.target.prompt.isBlank() || schedule.target.convId.isBlank()) {
            return ScheduleRunResult.InvalidTarget(id, "target needs botPluginId / prompt / convId")
        }

        return when (val verdict = fire.fire(schedule.target, schedule.name)) {
            is FireVerdict.Dispatched -> {
                val next = cron.nextAfter(at, zoneOf(schedule)) ?: Long.MAX_VALUE
                store.saveRunState(id, at, next, 0)
                ScheduleRunResult.Ran(id, verdict.sessionId, verdict.status)
            }
            is FireVerdict.TargetMissing -> ScheduleRunResult.TargetMissing(id, verdict.reason)
            is FireVerdict.Failed -> ScheduleRunResult.FireFailed(id, verdict.reason)
        }
    }

    /**
     * 宿主扫描拍：默认关（[autoFireEnabled]=false）时连计算都不做，直接空。
     * 打开后逐条判 nextRunAt；错过的窗口按策略处理，只补一次或只记不补。
     */
    suspend fun tick(now: Long = nowMillis()): List<ScheduleRunResult> {
        if (!autoFireEnabled) return emptyList()
        val results = ArrayList<ScheduleRunResult>()
        for (schedule in store.all()) {
            if (!schedule.enabled || schedule.nextRunAt > now) continue
            val cron = try {
                CronExpression.parse(schedule.cron)
            } catch (t: IllegalArgumentException) {
                results += ScheduleRunResult.BadCron(schedule.id, t.message ?: "bad cron")
                continue
            }
            // 窗口口径：从 nextRunAt 起、到 now（含）为止的所有到点时刻。
            // 先计当前 cursor 再前进，避免把「最后一个到点之后的那一跳」误算成一个窗口。
            var cursor = schedule.nextRunAt
            var windows = 0
            while (cursor <= now && windows < MAX_COUNTED_WINDOWS) {
                windows++
                cursor = cron.nextAfter(cursor, zoneOf(schedule)) ?: break
            }
            if (windows == 0) continue

            if (schedule.missedFirePolicy == MissedFirePolicies.SKIP) {
                store.saveRunState(
                    id = schedule.id,
                    lastRunAt = schedule.lastRunAt,
                    nextRunAt = cron.nextAfter(now, zoneOf(schedule)) ?: Long.MAX_VALUE,
                    missedRuns = windows,
                )
                results += ScheduleRunResult.Skipped(schedule.id, "missed " + windows + " window(s); policy=SKIP")
                continue
            }
            // RUN_ONCE（未知值在 runScheduleNow 里会被 BadPolicy 拒，这里只走已知值）。
            results += runScheduleNowAt(schedule.id, now)
            val refreshed = store.get(schedule.id)
            if (refreshed != null && refreshed.lastRunAt != schedule.lastRunAt) {
                store.saveRunState(
                    id = schedule.id,
                    lastRunAt = refreshed.lastRunAt,
                    nextRunAt = refreshed.nextRunAt,
                    missedRuns = windows - 1,
                )
            } else {
                // 派单没成功也推进到下一个 cron 窗口：否则 autoFire 一打开就每拍重试无退避。
                // 失败原因已在 results 里如实呈现；错过的窗口记进 missedRuns，不冒充跑过。
                store.saveRunState(
                    id = schedule.id,
                    lastRunAt = schedule.lastRunAt,
                    nextRunAt = cron.nextAfter(now, zoneOf(schedule)) ?: Long.MAX_VALUE,
                    missedRuns = schedule.missedRuns + windows,
                )
            }
        }
        return results
    }

    companion object {
        /** 防病态 cron + 超长停机把计数循环卡死；只影响「记多少」，不影响是否补跑。 */
        const val MAX_COUNTED_WINDOWS: Int = 10_000
    }
}

/**
 * 真派单实现：宿主控制面侧可直接构造，不需要 HTTP 回环。
 *
 * fail-closed 门都在 fire 里：插件未注册 / 不在线 / 不在 bot 白名单 / convId 不存在，
 * 任何一条不满足都不派 —— 白名单与会话校验尤其关键：executePluginTask 只在白名单命中
 * 时才调 onBotTaskEvents，不先拦住就会变成「派单成功、IM 侧什么都没有」的静默丢失。
 *
 * 最后一道门是**桥的投影结论**：插件跑完（finished）不等于 IM 写成了消息。桥拒收时
 * 返回 Failed，runner 因此不推进运行态，下一拍还能补跑。
 */
class ControlPlaneBotFirePort(private val plane: ControlPlane) : ScheduleFirePort {
    override suspend fun fire(target: UserScheduleTarget, scheduleName: String): FireVerdict {
        val entry = plane.plugins.get(target.botPluginId)
            ?: return FireVerdict.TargetMissing("no registered plugin: " + target.botPluginId)
        if (entry.status != PluginRegistry.STATUS_ONLINE) {
            return FireVerdict.TargetMissing("plugin " + target.botPluginId + " is " + entry.status)
        }
        if (target.botPluginId !in plane.botTaskPluginIds) {
            return FireVerdict.TargetMissing(
                "plugin " + target.botPluginId + " is not in botTaskPluginIds; no IM projection would happen",
            )
        }
        // convId 由 UI 手填，不校验就会写进幽灵会话。复用控制面已有的存在性判据；
        // 没接线同样拒（fail-closed），不因为宿主偷懒就放行一个无人看见的落点。
        val convKnown = plane.triggerTargetConvKnown
            ?: return FireVerdict.TargetMissing("no triggerTargetConvKnown validator wired; refusing unverified convId")
        if (!convKnown(target.convId)) {
            return FireVerdict.TargetMissing("convId does not exist on this host: " + target.convId)
        }
        var projection: BotTaskProjection? = null
        val outcome = try {
            plane.executePluginTask(
                entry = entry,
                rawPrompt = target.prompt,
                wsPath = null,
                requestedSessionId = null,
                sessionTitle = scheduleName,
                convId = target.convId,
                onProjection = { projection = it },
            ) { _, _, _, _ -> }
        } catch (t: Throwable) {
            return FireVerdict.Failed(t.message ?: t::class.simpleName.orEmpty())
        }
        val sessionId = outcome.first
            ?: return FireVerdict.Failed(outcome.third ?: "session-not-opened")
        // 只有桥确认写成才叫派发成功；拒收 / 没请求投影都 Failed，运行态不许推进。
        return when (val p = projection ?: BotTaskProjection.Rejected("task refused before projection")) {
            BotTaskProjection.Written -> FireVerdict.Dispatched(sessionId, outcome.second)
            BotTaskProjection.NotRequested -> FireVerdict.Failed("bot task produced no IM projection")
            is BotTaskProjection.Rejected -> FireVerdict.Failed("bot projection rejected: " + p.reason)
        }
    }
}

/** 宿主侧装配接缝：拿到 runner 即可调用 runScheduleNow(id)；自动触发仍默认关。 */
fun ControlPlane.userScheduleRunner(
    store: UserScheduleStore,
    nowMillis: () -> Long = { System.currentTimeMillis() },
    zone: ZoneId = ZoneId.systemDefault(),
): UserScheduleRunner = UserScheduleRunner(store, ControlPlaneBotFirePort(this), nowMillis, zone)
