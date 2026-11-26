// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain.screenshot

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import com.android.tools.screenshot.PreviewTest
import com.kapp.tenon.feature.automation.AutomationAction
import com.kapp.tenon.feature.automation.AutomationController
import com.kapp.tenon.feature.automation.AutomationDraft
import com.kapp.tenon.feature.automation.AutomationLoad
import com.kapp.tenon.feature.automation.AutomationRunResult
import com.kapp.tenon.feature.automation.AutomationSave
import com.kapp.tenon.feature.automation.AutomationSchedulesScreen
import com.kapp.tenon.feature.automation.AutomationTask
import com.kapp.tenon.ui.theme.AppTheme

/**
 * 定时调度屏的截图夹具。控制器是纯投影：两条假任务只用来钉住列表行、启停开关、
 * 「立即运行」与新建入口都在画面上；不接真实 store、不接真实 runner、不触发派单。
 *
 * .automation 这两个台账行（手机设置子页 / 桌面设置窗子页）共用同一份屏内容，
 * 所以只写一帧 —— 这正是两端共用一份 Composable 的证据，不是少画了一屏。
 * 文案走生产 strings 资源，配色走 AppTheme，不新增色值、不硬编码中文文案。
 */
private object PreviewAutomationController : AutomationController {
    private val tasks = listOf(
        AutomationTask(
            id = "morning",
            name = "晨报",
            cron = "0 8 * * 1-5",
            timezone = "Asia/Shanghai",
            enabled = true,
            missedFirePolicy = "RUN_ONCE",
            botPluginId = "ping-bot",
            prompt = "报一下今天的安排",
            convId = "conv-morning",
            lastRunAt = 1_760_000_000_000L,
            nextRunAt = 1_760_028_800_000L,
            missedRuns = 0,
        ),
        AutomationTask(
            id = "patrol",
            name = "巡检",
            cron = "0 */6 * * *",
            timezone = "Asia/Shanghai",
            enabled = false,
            missedFirePolicy = "SKIP",
            botPluginId = "dsh",
            prompt = "巡检一遍",
            convId = "conv-patrol",
            lastRunAt = null,
            nextRunAt = 1_760_003_600_000L,
            missedRuns = 2,
        ),
    )

    override fun defaultTimezone(): String = "Asia/Shanghai"
    override fun missedFirePolicies(): List<String> = listOf("RUN_ONCE", "SKIP")
    override fun validateCron(cron: String): String? = null
    override fun validateTimezone(timezone: String): String? = null
    override suspend fun load(): AutomationLoad = AutomationLoad(tasks, null)
    override suspend fun save(draft: AutomationDraft): AutomationSave = AutomationSave.Ok(draft.id ?: "new")
    override suspend fun delete(id: String): AutomationAction = AutomationAction.Ok
    override suspend fun setEnabled(id: String, enabled: Boolean): AutomationAction = AutomationAction.Ok
    override suspend fun runNow(id: String): AutomationRunResult = AutomationRunResult.Ran(id, "session-1", "ok")
}

@PreviewTest
@Preview(name = "automation-schedules-phone", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun AutomationSchedulesPhonePreview() {
    AppTheme(darkTheme = false) {
        AutomationSchedulesScreen(
            controller = PreviewAutomationController,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

/** 桌面设置窗那一档：同一份屏内容放到设置窗的实际画幅上（不是拿手机帧冒充桌面证据）。 */
@PreviewTest
@Preview(name = "automation-schedules-desk", widthDp = 1100, heightDp = 720, showBackground = true, locale = "zh-rCN")
@Composable
private fun AutomationSchedulesDeskPreview() {
    AppTheme(darkTheme = false) {
        AutomationSchedulesScreen(
            controller = PreviewAutomationController,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}
