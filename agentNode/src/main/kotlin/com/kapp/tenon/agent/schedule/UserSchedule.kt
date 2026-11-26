// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.schedule

import java.time.ZoneId
import kotlinx.serialization.Serializable

/**
 * 用户定义的定时任务（底座模型，不含 UI）。
 *
 * 与 SchedulerStore 里的 TaskRunState / TriggerEventRecord 是两件事：那些是插件 manifest
 * 触发器的运行态与外部 webhook 事件队列；这里才是「用户自己登记的一条 schedule」。
 * manifest 的 PluginTriggerDef 是开发者改文件式，零插件实际声明 cron —— 用户定义不能再走那条路。
 *
 * 触发目标取最小形状：到点给 [UserScheduleTarget.botPluginId] 这个 bot 发一条 message 交互
 * （[UserScheduleTarget.prompt] 是交互文本），结果投回 [UserScheduleTarget.convId]。
 * 派单走 ControlPlane.executePluginTask → onBotTaskEvents → bot-im 桥，主机侧可直接调用，
 * 不需要绕 HTTP 回环（核实结果见 design/runtime-evidence/bot-automation-schedule-core.md）。
 *
 * 模型本身不写校验逻辑到 init：校验集中在 [UserScheduleValidation.validate]，
 * 写入侧（store 的 add/update）与触发侧（runner 的 runScheduleNow）各调一次。
 * 这样「文件被改坏」能在触发点被抓住并判 BadCron，而不是反序列化时才炸、调用方看不到理由。
 */
@Serializable
data class UserScheduleTarget(
    /** 已注册的 bot 插件 id；必须是宿主白名单里的那个键，否则事件不会投 IM。 */
    val botPluginId: String,
    /** message 交互的文本，作为任务 prompt 交给 bot。 */
    val prompt: String,
    /** 结果回投的会话键；派单必须带它，bot-im 桥才有落点。 */
    val convId: String,
)

/** 一次 fire 的可判定结果，宿主/UI 据此显示「跑了没、跑成没」。 */
sealed interface ScheduleRunResult {
    data class Ran(val scheduleId: String, val sessionId: String, val status: String) : ScheduleRunResult
    data class NotFound(val scheduleId: String) : ScheduleRunResult
    data class Disabled(val scheduleId: String) : ScheduleRunResult
    data class BadCron(val scheduleId: String, val reason: String) : ScheduleRunResult
    data class BadPolicy(val scheduleId: String, val reason: String) : ScheduleRunResult
    data class InvalidTarget(val scheduleId: String, val reason: String) : ScheduleRunResult
    data class TargetMissing(val scheduleId: String, val reason: String) : ScheduleRunResult
    data class FireFailed(val scheduleId: String, val reason: String) : ScheduleRunResult
    /** 错过窗口按 SKIP 处理：如实记账，不冒充成功。 */
    data class Skipped(val scheduleId: String, val reason: String) : ScheduleRunResult
}

/** 派单端口的返回值；[ControlPlaneBotFirePort] 把宿主侧派单结果翻译成这三种。 */
sealed interface FireVerdict {
    data class Dispatched(val sessionId: String, val status: String) : FireVerdict
    data class TargetMissing(val reason: String) : FireVerdict
    data class Failed(val reason: String) : FireVerdict
}

/** 派单接缝：runner 只依赖它，真派单实现在 [ControlPlaneBotFirePort]。 */
fun interface ScheduleFirePort {
    suspend fun fire(target: UserScheduleTarget, scheduleName: String): FireVerdict
}

@Serializable
data class UserSchedule(
    val id: String,
    val name: String,
    /** 5 字段 cron；解析与下一次触发时刻都走 [CronExpression]，不另造解析器。 */
    val cron: String,
    val timezone: String,
    val enabled: Boolean,
    /** 取值域只认 [MissedFirePolicies]。 */
    val missedFirePolicy: String,
    val target: UserScheduleTarget,
    val createdAt: Long,
    val updatedAt: Long,
    /** null = 从未跑过。 */
    val lastRunAt: Long?,
    /** 下次该跑的时刻；Long.MAX_VALUE = 这条 cron 在视野内不再触发。 */
    val nextRunAt: Long,
    /** 被 SKIP 或只补一次后剩下的错过窗口数，如实记账。 */
    val missedRuns: Int,
) {
    companion object {
        /**
         * 新建一条 schedule：先校验，再算出首个 nextRunAt。
         * 校验失败抛 IllegalArgumentException（store.add 也再校验一次，防绕过工厂直构）。
         */
        fun create(
            id: String,
            name: String,
            cron: String,
            timezone: String,
            enabled: Boolean,
            missedFirePolicy: String,
            target: UserScheduleTarget,
            now: Long,
            zone: ZoneId,
        ): UserSchedule {
            val draft = UserSchedule(
                id = id,
                name = name,
                cron = cron,
                timezone = timezone,
                enabled = enabled,
                missedFirePolicy = missedFirePolicy,
                target = target,
                createdAt = now,
                updatedAt = now,
                lastRunAt = null,
                nextRunAt = 0L,
                missedRuns = 0,
            )
            UserScheduleValidation.validate(draft)
            val next = CronExpression.parse(draft.cron).nextAfter(now, zone) ?: Long.MAX_VALUE
            return draft.copy(nextRunAt = next)
        }
    }
}

/** 落盘信封；schemaVersion 不匹配整份拒读（不静默当空）。 */
@Serializable
data class UserScheduleFile(
    val schemaVersion: Int = UserScheduleStore.SCHEMA_VERSION,
    val schedules: List<UserSchedule> = emptyList(),
)

/** 模型与写入边界的唯一校验点； cron / 策略复用本仓既有单一源对象。 */
object UserScheduleValidation {
    fun validate(schedule: UserSchedule) {
        require(schedule.id.isNotBlank()) { "schedule id must not be blank" }
        require(schedule.name.isNotBlank()) { "schedule name must not be blank" }
        require(schedule.target.botPluginId.isNotBlank()) { "target botPluginId must not be blank" }
        require(schedule.target.prompt.isNotBlank()) { "target prompt must not be blank" }
        require(schedule.target.convId.isNotBlank()) { "target convId must not be blank" }
        // 5 字段与非法取值由本仓唯一解析器判定，不在这里重复一套正则。
        CronExpression.parse(schedule.cron)
        require(MissedFirePolicies.isKnown(schedule.missedFirePolicy)) {
            "unknown missedFirePolicy: " + schedule.missedFirePolicy
        }
        try {
            ZoneId.of(schedule.timezone)
        } catch (t: Exception) {
            throw IllegalArgumentException("unknown timezone: " + schedule.timezone, t)
        }
    }
}
