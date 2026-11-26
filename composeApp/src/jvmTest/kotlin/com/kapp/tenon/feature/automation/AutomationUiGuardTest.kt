// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.automation

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 定时任务 UI 的源码守卫（本仓没有 Compose UI test，纪律只能在源码层钉住）。
 *
 * 反向验证：
 * - 把设置首页那条 `SETTINGS_PAGE_AUTOMATION` 入口行删掉 → [entryIsOnSettingsHome] 变红；
 * - 把 `App.kt` 的 `SETTINGS_PAGE_AUTOMATION ->` 路由改成 no-op → [mobileHostRoutesToTheRealScreen] 变红；
 * - 把 [AutomationSchedulesScreen] 里 `controller.runNow` 改成写死的「成功」 → [runResultIsHonest] 变红；
 * - 把空态 CTA 或读失败 CTA 删掉 → [emptyAndErrorStatesHaveAWayOut] 变红；
 * - 去掉保存 / 立即运行的在途标志 → [saveAndRunAreSingleFlight] 变红；
 * - 让保存失败也关表单 → [failedSaveKeepsTheFormSoTypedContentIsNotLost] 变红。
 */
class AutomationUiGuardTest {

    @Test
    fun entryIsOnSettingsHome() {
        val home = live(HOME)
        assertTrue(
            home.contains("SETTINGS_PAGE_AUTOMATION"),
            "设置首页必须有定时任务入口：现在没有写入页键的地方（用户最初问的「界面入口」）",
        )
        assertTrue(
            home.contains("set_automation_entry_title") && home.contains("set_automation_entry_desc"),
            "入口行必须走 t() 文案（标题 + 副标题），不许硬编码中文",
        )
        assertTrue(home.contains("Res.drawable.ic_clock_pending"), "入口行要用资源图标（图标消费率门禁），主题色由 SettingsNavRow 统一给")
    }

    @Test
    fun mobileHostRoutesToTheRealScreen() {
        val app = live(APP)
        assertTrue(
            app.contains("SETTINGS_PAGE_AUTOMATION -> AutomationSchedulesScreen"),
            "App.kt 必须把页键路由到真屏，不能只有常量没有分支",
        )
        // 两处此前悬空的回调都在这里接上实现（ChatScreenActions 一次、Access 子页一次）。
        assertTrue(
            app.contains("onOpenAutomationConsole = { settingsPage = SETTINGS_PAGE_AUTOMATION }"),
            "App.kt 必须给悬空的 onOpenAutomationConsole 传真实现",
        )
        assertTrue(
            app.contains("automationController: AutomationController = UnavailableAutomationController"),
            "手机端默认必须是诚实不可用的端口，不能假装有一张任务表",
        )
    }

    @Test
    fun desktopHostWiresRealStoreAndCleanDanglingCallback() {
        val hosting = live(DESKTOP_HOSTING)
        assertTrue(
            hosting.contains("DesktopSettingsNav.Automation ->"),
            "桌面设置窗必须有定时任务分支（与手机共用同一屏）",
        )
        assertTrue(
            hosting.contains("host.hosting.automationController"),
            "桌面屏必须接宿主注入的真 store+runner 端口",
        )
        assertTrue(
            hosting.contains("onOpenAutomationConsole = { selectedNav = DesktopSettingsNav.Automation }"),
            "桌面接入与通道那处悬空回调必须真接到定时任务页",
        )
        val minimal = live(DESKTOP_MINIMAL)
        assertTrue(
            minimal.contains("plane?.userScheduleRunner(store)"),
            "宿主必须用 ControlPlane.userScheduleRunner(store) 造 runner，不另造执行器",
        )
        assertFalse(
            minimal.contains("autoFireEnabled = true"),
            "宿主不许打开自动触发；默认关时 UI 的「立即运行一次」是唯一派单口",
        )
    }

    @Test
    fun screenIsBackedByTheControllerNotFakeData() {
        val screen = live(SCREEN)
        assertTrue(screen.contains("controller.load()"), "列表必须读 controller（真 store），不能写死样例任务")
        assertTrue(screen.contains("controller.save("), "保存必须走 controller 的 store 原子写")
        assertTrue(screen.contains("controller.runNow("), "立即运行必须走 runner 的可判定结果")
        assertTrue(screen.contains("controller.delete("), "删除必须走 controller")
        assertTrue(screen.contains("controller.setEnabled("), "启停必须走 controller")
        assertTrue(screen.contains("controller.validateCron("), "cron 表单校验必须走 CronExpression.parse 的端口")
        assertTrue(screen.contains("controller.validateTimezone("), "时区表单校验必须走 ZoneId.of 的端口")
    }

    @Test
    fun cronFormValidationIsFailClosed() {
        val screen = live(SCREEN)
        // 必填、cron、时区、策略四道门缺一不可；任一缺失都可能把半条非法表单写进 store。
        assertTrue(screen.contains("name.isBlank()"), "name 必填")
        assertTrue(screen.contains("cron.isBlank()"), "cron 必填")
        assertTrue(screen.contains("bot.isBlank()"), "botPluginId 必填")
        assertTrue(screen.contains("prompt.isBlank()"), "prompt 必填")
        assertTrue(screen.contains("conv.isBlank()"), "convId 必填")
        assertTrue(
            screen.indexOf("return requiredText") < screen.indexOf("controller.validateCron("),
            "必填校验必须在 cron 校验之前短路，fail-closed",
        )
        assertTrue(screen.contains("policy !in controller.missedFirePolicies()"), "策略取值域必须受控")
        assertTrue(
            screen.contains("if (reason != null)") && screen.contains("error = reason"),
            "校验失败必须留在表单上给出原因，不能继续保存",
        )
    }

    @Test
    fun runResultIsHonest() {
        val adapter = live(DESKTOP_ADAPTER)
        assertTrue(
            adapter.contains("is ScheduleRunResult.Ran -> AutomationRunResult.Ran"),
            "只有 runner 真返回 Ran 时 UI 才能显示已派发",
        )
        for (kind in listOf(
            "NotFound", "Disabled", "BadCron", "BadPolicy", "InvalidTarget", "TargetMissing", "FireFailed", "Skipped",
        )) {
            assertTrue(
                adapter.contains("is ScheduleRunResult.$kind -> AutomationRunResult.NotRan"),
                "$kind 必须映射成 NotRan 带真实原因，不能冒充成功",
            )
        }
        val contract = live(CONTRACT)
        assertTrue(
            contract.contains("data class NotRan(val id: String, val reason: String)"),
            "UI 结果密封类型必须保留失败理由",
        )
    }

    @Test
    fun emptyAndErrorStatesHaveAWayOut() {
        val screen = live(SCREEN)
        assertTrue(screen.contains("sched_empty_title") && screen.contains("sched_empty_desc"), "空态要有说明")
        assertTrue(screen.contains("sched_retry"), "读失败必须有重试出路")
        assertTrue(screen.contains("loadError != null"), "读失败必须单独成态，不能静默当空表")
        assertTrue(screen.contains("tasks.isEmpty()"), "空表必须单独成态")
        // 两处空态都要有「新建」按钮（一处顶部常驻、一处空态里）。
        assertTrue(screen.contains("sched_new"), "空态必须给「新建任务」的按钮")
    }

    @Test
    fun saveAndRunAreSingleFlight() {
        val screen = live(SCREEN)
        assertTrue(screen.contains("var saving by remember(draft.id)"), "保存按钮必须有在途状态")
        assertTrue(screen.contains("if (saving) return@AppTextButton"), "重复点击保存必须直接短路")
        assertTrue(
            screen.contains("saving = true") && screen.contains("saving = false"),
            "在途标志要成对置位，异常也要在 finally 里复位",
        )
        assertTrue(screen.contains("enabled = !saving"), "保存按钮在途必须禁用")
        assertTrue(screen.contains("var runningIds by remember"), "立即运行要有按任务 id 的在途集合")
        assertTrue(screen.contains("if (task.id !in runningIds)"), "同一任务重复点立即运行必须短路")
        assertTrue(
            screen.contains("runningIds = runningIds + task.id") && screen.contains("runningIds = runningIds - task.id"),
            "运行在途标志要成对置位，异常也要复位",
        )
        assertTrue(screen.contains("enabled = !runInFlight"), "立即运行按钮在途必须禁用")
    }

    @Test
    fun failedSaveKeepsTheFormSoTypedContentIsNotLost() {
        val screen = live(SCREEN)
        assertTrue(
            screen.contains("is AutomationSave.Rejected -> error = result.reason"),
            "表单被拒要留在表单上给原因，不能关掉让用户重填",
        )
        assertTrue(
            screen.contains("is AutomationSave.Failed -> error = result.reason"),
            "写盘失败要留在表单上给原因，不能假装保存成功",
        )
        assertTrue(
            screen.indexOf("is AutomationSave.Ok ->") < screen.indexOf("is AutomationSave.Rejected ->"),
            "只有 Ok 分支才能关表单",
        )
    }

    @Test
    fun stringsAreParityBetweenLocales() {
        val zh = GuardSourceScan.read(ZH_STRINGS)
        val en = GuardSourceScan.read(EN_STRINGS)
        val keys = Regex("""<string name="(sched_\w+)"""")
        val zhKeys = keys.findAll(zh).map { it.groupValues[1] }.toSet()
        val enKeys = keys.findAll(en).map { it.groupValues[1] }.toSet()
        assertTrue(zhKeys.isNotEmpty(), "中文 strings.xml 里没有 sched_* 文案")
        assertTrue(zhKeys == enKeys, "values / values-en 的 sched_* 键必须逐项对齐：$zhKeys vs $enKeys")
    }

    private companion object {
        const val HOME = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsHomeScreen.kt"
        const val APP = "composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt"
        const val SCREEN = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/automation/AutomationSchedulesScreen.kt"
        const val CONTRACT = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/automation/AutomationController.kt"
        const val DESKTOP_HOSTING = "desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopHosting.kt"
        const val DESKTOP_MINIMAL = "desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt"
        const val DESKTOP_ADAPTER = "desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopAutomationController.kt"
        const val ZH_STRINGS = "composeApp/src/commonMain/composeResources/values/strings.xml"
        const val EN_STRINGS = "composeApp/src/commonMain/composeResources/values-en/strings.xml"

        fun live(path: String): String = GuardSourceScan.stripComments(GuardSourceScan.read(path))
    }
}
