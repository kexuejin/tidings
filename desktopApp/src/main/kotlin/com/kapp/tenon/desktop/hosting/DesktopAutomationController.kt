// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.agent.schedule.CronExpression
import com.kapp.tenon.agent.schedule.JsonUserScheduleStore
import com.kapp.tenon.agent.schedule.MissedFirePolicies
import com.kapp.tenon.agent.schedule.ScheduleRunResult
import com.kapp.tenon.agent.schedule.UserSchedule
import com.kapp.tenon.agent.schedule.UserScheduleRunner
import com.kapp.tenon.agent.schedule.UserScheduleStore
import com.kapp.tenon.agent.schedule.UserScheduleTarget
import com.kapp.tenon.feature.automation.AutomationAction
import com.kapp.tenon.feature.automation.AutomationController
import com.kapp.tenon.feature.automation.AutomationDraft
import com.kapp.tenon.feature.automation.AutomationLoad
import com.kapp.tenon.feature.automation.AutomationRunResult
import com.kapp.tenon.feature.automation.AutomationSave
import com.kapp.tenon.feature.automation.AutomationTask
import java.io.File
import java.time.ZoneId
import java.util.UUID

/**
 * 桌面宿主把**真** UserScheduleStore + ControlPlane.userScheduleRunner 投到 UI 窄口的实现。
 *
 * 装配形状见 [DesktopMinimalHosting.automationController]：
 * - store 落在 `controller.dataDirectory/user-schedules.json`（与底座证据同一条口径）；
 * - runner 每次由当前 plane 现造（`plane.userScheduleRunner(store)`），`autoFireEnabled` 默认
 *   false 且这里**从不打开** —— UI 的「立即运行一次」是唯一派单口；
 * - 读失败（文件损坏 / schema 不认）在 [load] 里变成带原因的空态，不静默当空表；
 *   修复文件后点「重试」会**重建 store**，不再反复返回构造时缓存的那份异常；
 * - 写失败（IO / 重复 id / 上限）与表单非法分开报，UI 如实显示，不吞异常也不假报成功。
 *
 * 本文件不改底座模型/存储/触发逻辑，只做投影与转发。
 */
class DesktopAutomationController(
    private val dataDirectory: String,
    private val runnerFor: (UserScheduleStore) -> UserScheduleRunner?,
) : AutomationController {

    private var storeOrError: Result<JsonUserScheduleStore> = openStore()

    private fun openStore(): Result<JsonUserScheduleStore> = runCatching {
        JsonUserScheduleStore(File(dataDirectory, "user-schedules.json"))
    }

    /**
     * 构造失败的 store 不能永久缓存：用户把坏文件修好后，UI 的「重试」只是再 load 一次，
     * 这里必须重新构造才会拿到新结果。成功构造的 store 继续复用（内存态是写操作的真相）。
     */
    private fun currentStore(): Result<JsonUserScheduleStore> {
        if (storeOrError.isFailure) storeOrError = openStore()
        return storeOrError
    }

    override val available: Boolean = true

    override fun defaultTimezone(): String = ZoneId.systemDefault().id

    override fun missedFirePolicies(): List<String> = MissedFirePolicies.VALUES.sorted()

    override fun validateCron(cron: String): String? = try {
        CronExpression.parse(cron)
        null
    } catch (t: IllegalArgumentException) {
        t.message ?: "invalid cron"
    }

    override fun validateTimezone(timezone: String): String? = try {
        ZoneId.of(timezone)
        null
    } catch (t: Exception) {
        t.message ?: "invalid timezone"
    }

    override suspend fun load(): AutomationLoad {
        val result = currentStore()
        val failed = result.exceptionOrNull()
        if (failed != null) {
            return AutomationLoad(emptyList(), failed.message ?: failed::class.simpleName.orEmpty())
        }
        return try {
            AutomationLoad(result.getOrThrow().all().map(::toUi), null)
        } catch (t: Throwable) {
            AutomationLoad(emptyList(), t.message ?: t::class.simpleName.orEmpty())
        }
    }

    override suspend fun save(draft: AutomationDraft): AutomationSave {
        val result = currentStore()
        val store = result.getOrNull()
            ?: return AutomationSave.Failed(result.exceptionOrNull()?.message ?: "store-unavailable")
        return try {
            val taskId = draft.id
            val zone = try {
                ZoneId.of(draft.timezone)
            } catch (t: Exception) {
                return AutomationSave.Rejected(t.message ?: "invalid timezone")
            }
            if (taskId == null) {
                val id = UUID.randomUUID().toString()
                val schedule = UserSchedule.create(
                    id = id,
                    name = draft.name,
                    cron = draft.cron,
                    timezone = draft.timezone,
                    enabled = draft.enabled,
                    missedFirePolicy = draft.missedFirePolicy,
                    target = targetOf(draft),
                    now = System.currentTimeMillis(),
                    zone = zone,
                )
                store.add(schedule)
                AutomationSave.Ok(id)
            } else {
                val existing = store.get(taskId)
                    ?: return AutomationSave.Failed("task-not-found: " + taskId)
                // 编辑保留运行态（createdAt / lastRunAt / missedRuns），只按新 cron 重算 nextRunAt。
                val next = CronExpression.parse(draft.cron)
                    .nextAfter(System.currentTimeMillis(), zone) ?: Long.MAX_VALUE
                store.update(
                    existing.copy(
                        name = draft.name,
                        cron = draft.cron,
                        timezone = draft.timezone,
                        enabled = draft.enabled,
                        missedFirePolicy = draft.missedFirePolicy,
                        target = targetOf(draft),
                        nextRunAt = next,
                    ),
                )
                AutomationSave.Ok(taskId)
            }
        } catch (t: IllegalArgumentException) {
            // 表单校验与重复 id / 上限都在写入边界抛这个 —— 作为「未保存」的原因如实带回。
            AutomationSave.Rejected(t.message ?: "invalid draft")
        } catch (t: IllegalStateException) {
            // store 原子写失败（0600 / fsync / move 任一步失败）——写真的没发生，不假报成功。
            AutomationSave.Failed(t.message ?: "persist-failed")
        } catch (t: Throwable) {
            AutomationSave.Failed(t.message ?: t::class.simpleName.orEmpty())
        }
    }

    override suspend fun delete(id: String): AutomationAction = try {
        val result = currentStore()
        val store = result.getOrNull()
            ?: return AutomationAction.Failed(result.exceptionOrNull()?.message ?: "store-unavailable")
        if (store.delete(id)) AutomationAction.Ok else AutomationAction.Failed("task-not-found: " + id)
    } catch (t: Throwable) {
        AutomationAction.Failed(t.message ?: t::class.simpleName.orEmpty())
    }

    override suspend fun setEnabled(id: String, enabled: Boolean): AutomationAction = try {
        val result = currentStore()
        val store = result.getOrNull()
            ?: return AutomationAction.Failed(result.exceptionOrNull()?.message ?: "store-unavailable")
        if (store.setEnabled(id, enabled)) AutomationAction.Ok else AutomationAction.Failed("task-not-found: " + id)
    } catch (t: Throwable) {
        AutomationAction.Failed(t.message ?: t::class.simpleName.orEmpty())
    }

    override suspend fun runNow(id: String): AutomationRunResult {
        val result = currentStore()
        val runner = runnerFor(result.getOrNull() ?: return AutomationRunResult.NotRan(
            id,
            result.exceptionOrNull()?.message ?: "store-unavailable",
        )) ?: return AutomationRunResult.NotRan(id, "control-plane-not-running")
        return when (val result = runner.runScheduleNow(id)) {
            is ScheduleRunResult.Ran -> AutomationRunResult.Ran(id, result.sessionId, result.status)
            is ScheduleRunResult.NotFound -> AutomationRunResult.NotRan(id, "task-not-found: " + id)
            is ScheduleRunResult.Disabled -> AutomationRunResult.NotRan(id, "task-disabled: " + id)
            is ScheduleRunResult.BadCron -> AutomationRunResult.NotRan(id, "bad-cron: " + result.reason)
            is ScheduleRunResult.BadPolicy -> AutomationRunResult.NotRan(id, "bad-policy: " + result.reason)
            is ScheduleRunResult.InvalidTarget -> AutomationRunResult.NotRan(id, "invalid-target: " + result.reason)
            is ScheduleRunResult.TargetMissing -> AutomationRunResult.NotRan(id, result.reason)
            is ScheduleRunResult.FireFailed -> AutomationRunResult.NotRan(id, result.reason)
            is ScheduleRunResult.Skipped -> AutomationRunResult.NotRan(id, result.reason)
        }
    }
}

private fun targetOf(draft: AutomationDraft) = UserScheduleTarget(
    botPluginId = draft.botPluginId,
    prompt = draft.prompt,
    convId = draft.convId,
)

private fun toUi(s: UserSchedule) = AutomationTask(
    id = s.id,
    name = s.name,
    cron = s.cron,
    timezone = s.timezone,
    enabled = s.enabled,
    missedFirePolicy = s.missedFirePolicy,
    botPluginId = s.target.botPluginId,
    prompt = s.target.prompt,
    convId = s.target.convId,
    lastRunAt = s.lastRunAt,
    nextRunAt = s.nextRunAt,
    missedRuns = s.missedRuns,
)
