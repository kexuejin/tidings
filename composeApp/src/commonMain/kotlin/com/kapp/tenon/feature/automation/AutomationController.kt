// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.automation

/**
 * 定时任务 UI 与宿主之间的**窄口**。
 *
 * 底座（UserSchedule / JsonUserScheduleStore / UserScheduleRunner）住在 JVM-only 的
 * `:agentNode`：它用 `java.io.File` / `java.time.ZoneId` / HttpServer，不能进 commonMain。
 * 所以这一层只投影 UI 需要的形状与动作，真 store+runner 由宿主装配后实现本接口
 * （桌面：`DesktopMinimalHosting` 拿 `plane.userScheduleRunner(store)`；手机没有本机控制面，
 * 注入 [UnavailableAutomationController]，屏上给诚实空态而不是假装有实现）。
 *
 * 结果一律是**值**，不是异常：运行时把 fail-closed 的 `ScheduleRunResult` / store 写失败的
 * 异常消息翻成这里的 reason，UI 如实显示 —— 不吞、不把失败画成成功。
 */
interface AutomationController {
    /** 宿主是否接了真 store。false 时屏只画「需要宿主电脑」的出路，不画可编辑表单。 */
    val available: Boolean get() = true

    /** 新任务的默认时区（宿主系统时区）。 */
    fun defaultTimezone(): String

    /** 错过窗口策略的合法取值（取自 MissedFirePolicies 单一源，不在这里另抄一份）。 */
    fun missedFirePolicies(): List<String>

    /** 用 CronExpression.parse 校验：null = 合法；否则是解析器给出的理由。 */
    fun validateCron(cron: String): String?

    /** 用 ZoneId.of 校验：null = 合法；否则是理由。 */
    fun validateTimezone(timezone: String): String?

    suspend fun load(): AutomationLoad
    suspend fun save(draft: AutomationDraft): AutomationSave
    suspend fun delete(id: String): AutomationAction
    suspend fun setEnabled(id: String, enabled: Boolean): AutomationAction
    suspend fun runNow(id: String): AutomationRunResult
}

/** 一条定时任务的 UI 投影（字段与 UserSchedule / UserScheduleTarget 一一对应）。 */
data class AutomationTask(
    val id: String,
    val name: String,
    val cron: String,
    val timezone: String,
    val enabled: Boolean,
    val missedFirePolicy: String,
    val botPluginId: String,
    val prompt: String,
    val convId: String,
    val lastRunAt: Long?,
    val nextRunAt: Long,
    val missedRuns: Int,
)

/** 新增/编辑表单。id=null 表示新建；保存走 store 原子写。 */
data class AutomationDraft(
    val id: String? = null,
    val name: String = "",
    val cron: String = "",
    val timezone: String = "",
    val enabled: Boolean = true,
    val missedFirePolicy: String = "",
    val botPluginId: String = "",
    val prompt: String = "",
    val convId: String = "",
)

/** 读表结果。error 非 null = 读失败（文件损坏 / schema 不认），屏上给原因与重试。 */
data class AutomationLoad(val tasks: List<AutomationTask>, val error: String?)

sealed interface AutomationSave {
    data class Ok(val id: String) : AutomationSave
    /** 表单 fail-closed：字段缺失 / cron 非法 / 时区非法 / 策略非法。 */
    data class Rejected(val reason: String) : AutomationSave
    /** store 原子写失败（含重复 id、上限、IO 失败）——异常消息如实带来。 */
    data class Failed(val reason: String) : AutomationSave
}

sealed interface AutomationAction {
    data object Ok : AutomationAction
    data class Failed(val reason: String) : AutomationAction
}

/**
 * 「立即运行一次」的可判定结果。
 *
 * [Ran] 只在 runner 返回 `ScheduleRunResult.Ran`（派单成功且落了运行态）时出现；
 * 其余（停用 / 不存在 / 坏 cron / 目标缺失 / 派单失败 / SKIP）一律 [NotRan] 带真实 reason，
 * 不把「按了按钮」冒充「跑了任务」。
 */
sealed interface AutomationRunResult {
    data class Ran(val id: String, val sessionId: String, val status: String) : AutomationRunResult
    data class NotRan(val id: String, val reason: String) : AutomationRunResult
}

/**
 * 没有本机控制面的宿主（手机端）用的诚实替身。
 *
 * 屏会在 `available == false` 时短路到「需要宿主电脑」的空态，下面这些成员不会被读取；
 * 它们只是让接口有个不崩的实现，不返回任何伪装的「成功任务列表」。
 */
object UnavailableAutomationController : AutomationController {
    override val available: Boolean = false
    override fun defaultTimezone(): String = "UTC"
    override fun missedFirePolicies(): List<String> = emptyList()
    override fun validateCron(cron: String): String? = null
    override fun validateTimezone(timezone: String): String? = null
    override suspend fun load(): AutomationLoad = AutomationLoad(emptyList(), null)
    override suspend fun save(draft: AutomationDraft): AutomationSave = AutomationSave.Failed("unavailable")
    override suspend fun delete(id: String): AutomationAction = AutomationAction.Failed("unavailable")
    override suspend fun setEnabled(id: String, enabled: Boolean): AutomationAction = AutomationAction.Failed("unavailable")
    override suspend fun runNow(id: String): AutomationRunResult = AutomationRunResult.NotRan(id, "unavailable")
}
