// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * 纯 Bot 底座 A2UI 卡片动作真通路的**接线守卫**：
 * 手机壳（`App.kt`）与桌面壳（`DesktopChatPane.kt`）必须都把 `onA2uiCardAction`
 * 接到同一个域层入口 `controller.handleA2uiCardAction(`。
 */
class CardActionWiringGuardTest {

    private val appShell = "composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt"
    private val desktopShell =
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopChatPane.kt"

    private fun live(path: String): String = GuardSourceScan.stripComments(GuardSourceScan.read(path))

    @Test
    fun bothShellsWireA2uiCardActionsToTheSameDomainEntry() {
        for (path in listOf(appShell, desktopShell)) {
            val source = live(path)
            assertTrue(
                source.contains("onA2uiCardAction = {"),
                "生产壳必须接 A2UI 卡片动作通路（$path）：传 null = 按钮点击无回调",
            )
            assertTrue(
                source.contains("controller.handleA2uiCardAction("),
                "A2UI 卡片动作必须走同一个域层入口 handleA2uiCardAction（$path）",
            )
        }
    }

    /** 桌面 pane 拿的是 DesktopPaneActions 接口 —— 它必须暴露 handleA2uiCardAction。 */
    @Test
    fun paneActionsInterfaceExposesA2uiCardAction() {
        val source = live("app/src/commonMain/kotlin/com/kapp/tenon/domain/DesktopPaneActions.kt")
        assertTrue(
            source.contains("fun handleA2uiCardAction("),
            "DesktopPaneActions 必须暴露 handleA2uiCardAction：缺了它桌面壳没有可接的成员",
        )
    }
}
