// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 守卫 P0（连接页「网段探测」整卡死按钮）：连接页的三个 CIDR 回调必须是**可空槽**，
 * null 时整张卡不画；桌面宿主必须把控制器的真实方法接上。
 *
 * 现场旧态（本测试要拦住的）：`onAddScanRange: (String) -> Unit = {}` 等三个空 lambda
 * 默认值 + 桌面宿主不传 ⇒ 桌面点「添加网段」输入框被清空、看似成功实际什么都没发生。
 *
 * 反向验证：把三个默认值放回 `= {}`（或删掉 DesktopHosting 的接线），下面的测试立刻变红。
 *
 * 为什么是源码级守卫：与 [DeadButtonGuardTest] 同一取舍 —— 本仓没有 Compose UI 测试基建，
 * 「宿主没接回调时这颗按钮画不画」只能在源码文本上钉住。
 */
class SettingsConnectionSlotsGuardTest {

    private val conn = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsConnectionSubpage.kt"
    private val screen = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsScreen.kt"
    private val desktopHosting = "desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopHosting.kt"

    @Test
    fun cidrCallbacksAreNullableSlotsNotEmptyLambdas() {
        val text = GuardSourceScan.stripComments(GuardSourceScan.read(conn))
        // 可空槽：null = 本平台没有这条出口。
        assertTrue(
            text.contains("onAddScanRange: ((String) -> Unit)? = null"),
            "onAddScanRange 必须是可空槽（null = 不画），不能是空 lambda 默认值。",
        )
        assertTrue(
            text.contains("onRemoveScanRange: ((String) -> Unit)? = null"),
            "onRemoveScanRange 必须是可空槽。",
        )
        assertTrue(
            text.contains("onTriggerCidrScan: ((String?) -> Unit)? = null"),
            "onTriggerCidrScan 必须是可空槽。",
        )
        // 旧形态：空 lambda 默认值 —— 一颗按下去没反应的按钮。
        assertFalse(
            text.contains("onAddScanRange: (String) -> Unit = {}"),
            "连接页又出现了空 lambda 默认值的 CIDR 回调 —— 它会在没接回调的宿主上画一排死按钮。",
        )
        assertFalse(
            text.contains("onTriggerCidrScan: (String?) -> Unit = {}"),
            "连接页又出现了空 lambda 默认值的 CIDR 回调。",
        )
    }

    @Test
    fun cidrCardIsGatedOnAllThreeCallbacksBeingWired() {
        val text = GuardSourceScan.stripComments(GuardSourceScan.read(conn))
        val gated = GuardSourceScan.bracedBlockAfter(
            text,
            "if (addRange != null && removeRange != null && triggerScan != null)",
        )
        assertTrue(
            gated.contains("cidr_section_title"),
            "CIDR 卡必须整体包在「三个回调都已接上」的判据里：null = 整张卡不画，" +
                "而不是画出来让它按下去没反应。",
        )
        assertTrue(
            gated.contains("addRange(target)"),
            "「添加网段」按钮必须调用宿主递进来的真实动作。",
        )
        assertTrue(
            gated.contains("removeRange(entry.cidr)") && gated.contains("triggerScan("),
            "「删除 / 立即探测」必须走接好的回调，不是空实现。",
        )
    }

    @Test
    fun mobileShellForwardsTheSlotsUnchanged() {
        val text = GuardSourceScan.stripComments(GuardSourceScan.read(screen))
        assertTrue(
            text.contains("onAddScanRange: ((String) -> Unit)? = null"),
            "SettingsScreen 的转发参数也必须是可空槽（它把空 lambda 默认值顶到连接页就是死按钮）。",
        )
        val connCall = GuardSourceScan.parenBlockAfter(text, "SettingsConnectionSubpage(")
        assertTrue(
            connCall.contains("onAddScanRange = onAddScanRange") &&
                connCall.contains("onTriggerCidrScan = onTriggerCidrScan"),
            "SettingsScreen 必须把三个槽原样转发给连接子页。",
        )
    }

    @Test
    fun desktopHostWiresTheRealControllerMethods() {
        val text = GuardSourceScan.read(desktopHosting)
        val connCall = GuardSourceScan.parenBlockAfter(text, "SettingsConnectionSubpage(")
        assertTrue(
            connCall.contains("onAddScanRange = controller::addScanRange"),
            "桌面连接页必须接上 controller::addScanRange —— 不传的话桌面上那排按钮又按下去没反应。",
        )
        assertTrue(
            connCall.contains("onRemoveScanRange = controller::removeScanRange"),
            "桌面连接页必须接上 controller::removeScanRange。",
        )
        assertTrue(
            connCall.contains("onTriggerCidrScan = controller::triggerCidrScan"),
            "桌面连接页必须接上 controller::triggerCidrScan。",
        )
    }

    /**
     * 公网中继卡：三个槽必须同时是**可空槽**、整卡被三者门住、两个壳都接线。
     *
     * 为什么单列一条：这张卡与 CIDR 卡踩的是同一个坑，但后果更隐蔽 —— 只有状态没有
     * 保存/清除时，卡会被画出来、按钮都在、按下去什么都不发生（因为宿主没给出口），
     * 而用户会以为「中继配好了」，然后对着永远离线的节点找网络问题。
     *
     * 反向验证：把三个参数改回非空的 `= {}` 默认值、或删掉任一壳的接线，这条立刻变红。
     */
    @Test
    fun remoteRelaySlotsAreNullableAndWiredOnBothShells() {
        val connText = GuardSourceScan.stripComments(GuardSourceScan.read(conn))
        assertTrue(
            connText.contains(
                "onSubmitRemoteRelay: ((url: String, token: String, nodeId: String?, nick: String?) -> Unit)? = null",
            ),
            "onSubmitRemoteRelay 必须是可空槽（null = 整张卡不画），不能是空 lambda。",
        )
        assertTrue(
            connText.contains("onClearRemoteRelay: (() -> Unit)? = null"),
            "onClearRemoteRelay 必须是可空槽。",
        )
        // 卡片整块被「三者都在」门住。
        val gated = GuardSourceScan.bracedBlockAfter(
            connText,
            "if (remoteRelayStatus != null && onSubmitRemoteRelay != null && onClearRemoteRelay != null)",
        )
        assertTrue(
            gated.contains("SettingsRemoteRelayCard("),
            "中继卡必须整体包在「三个槽都已接上」的判据里。",
        )
        assertTrue(
            gated.contains("onSubmit = onSubmitRemoteRelay") && gated.contains("onClear = onClearRemoteRelay"),
            "中继卡必须调用宿主递进来的真实动作。",
        )

        // 移动壳：参数可空 + 原样转发。
        val screenText = GuardSourceScan.stripComments(GuardSourceScan.read(screen))
        assertTrue(
            screenText.contains(
                "onSubmitRemoteRelay: ((url: String, token: String, nodeId: String?, nick: String?) -> Unit)? = null",
            ),
            "SettingsScreen 的转发参数也必须是可空槽。",
        )
        val mobileCall = GuardSourceScan.parenBlockAfter(screenText, "SettingsConnectionSubpage(")
        assertTrue(
            mobileCall.contains("onSubmitRemoteRelay = onSubmitRemoteRelay") &&
                mobileCall.contains("onClearRemoteRelay = onClearRemoteRelay"),
            "SettingsScreen 必须把中继的两个出口原样转发给连接子页。",
        )

        // 桌面壳：直接调子页，必须接真实方法（否则桌面没有这张卡的入口）。
        val desktopText = GuardSourceScan.read(desktopHosting)
        val desktopCall = GuardSourceScan.parenBlockAfter(desktopText, "SettingsConnectionSubpage(")
        assertTrue(
            desktopCall.contains("controller.setRemoteRelay("),
            "桌面连接页必须接上 controller.setRemoteRelay —— 不接的话桌面上没有中继录入入口。",
        )
        assertTrue(
            desktopCall.contains("controller.clearRemoteRelay()"),
            "桌面连接页必须接上 controller.clearRemoteRelay。",
        )
    }
}
