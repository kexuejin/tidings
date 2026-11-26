// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 设备接入段的**单一实现守卫**（IM-DEEP-REVIEW §2 composeApp P1-1）。
 *
 * 为什么只能源码守卫：「三档单选 + 说明 + 待处理申请 + 批准/拒绝」在两个壳里各画一份时，
 * 两帧截图都能是绿的（这正是 `ConversationRow` 那次事故的形状）。能区分对错的只有
 * 「内容是不是只有一份、两端是不是都调它」。
 *
 * 回退方式：任一壳改回自己排版、或删掉对共享内容的调用 ⇒ 本条红。
 */
class DeviceTrustContentSingleSourceGuardTest {

    private fun live(path: String): String = GuardSourceScan.stripComments(GuardSourceScan.read(path))

    private val sharedContent =
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/DeviceTrustContent.kt"
    private val phoneShell =
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsAccessChannelSubpage.kt"
    private val desktopShell =
        "desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopTrustedDevicesPanel.kt"

    /** 语义内容只有一份，且按 §2.6 留在 feature/settings（跨模块调用故显式 public）。 */
    @Test
    fun contentLivesOnceAsInternalFeatureComponent() {
        val content = live(sharedContent)
        assertTrue(
            content.contains("public fun DeviceTrustContent("),
            "共享内容原语不见了：DeviceTrustContent 必须是 feature/settings 下显式 public 的 Composable" +
                ":desktopApp 是独立模块，internal 对它不可见",
        )
        assertTrue(
            content.contains("package com.kapp.tenon.feature.settings"),
            "共享内容不能搬进 ui/components/ —— 它是设置领域组件，不是通用组件（AGENTS §2.6）",
        )
        assertTrue(
            content.contains("DeviceTrustPolicies.VERIFY") &&
                content.contains("DeviceTrustPolicies.AUTO") &&
                content.contains("DeviceTrustPolicies.WHITELIST"),
            "三档信任单选不在共享内容里 —— 又被拆回两端各写一份",
        )
        assertTrue(content.contains("device_trust_note"), "device_trust_note 不在共享内容里")
        assertTrue(
            content.contains("device_trust_approve") && content.contains("device_trust_reject"),
            "批准/拒绝按钮不在共享内容里",
        )
    }

    /** 两个壳都必须调共享内容；只共享一半（各留一份列表）会在这里被抓到。 */
    @Test
    fun bothShellsDelegateToSharedContent() {
        assertTrue(
            live(phoneShell).contains("DeviceTrustContent("),
            "手机壳没调 DeviceTrustContent —— 它又在自己排版",
        )
        assertTrue(
            live(desktopShell).contains("DeviceTrustContent("),
            "桌面壳没调 DeviceTrustContent —— 分叉从桌面重新长回来了",
        )
    }

    /** 桌面不得再留一份内容实现；邀请二维码是插槽，不是重抄整段的借口。 */
    @Test
    fun desktopHasNoSecondContentImplementation() {
        val desk = live(desktopShell)
        assertFalse(
            desk.contains("fun DeviceTrustSection("),
            "桌面又定义了一份 DeviceTrustSection 内容实现（AGENTS §2.6 回归）",
        )
        assertFalse(
            desk.contains("DeviceTrustPolicies.VERIFY"),
            "桌面又写了一遍三档单选 —— 内容必须只留在 DeviceTrustContent",
        )
        assertFalse(
            desk.contains("device_trust_note"),
            "桌面又写了一遍 device_trust_note —— 内容必须只留在 DeviceTrustContent",
        )
    }

    /** 桌面独有的邀请二维码/复制功能必须作为可选插槽保留，不能被"共享"掉。 */
    @Test
    fun desktopInviteSurvivesAsOptionalSlot() {
        assertTrue(
            live(sharedContent).contains("inviteSlot"),
            "共享内容没有邀请插槽 —— 桌面独占块无处安放",
        )
        val desk = live(desktopShell)
        assertTrue(desk.contains("device_trust_invite_copy"), "桌面独有的邀请复制按钮在共享抽取中丢了")
        assertTrue(desk.contains("QrCodeView("), "桌面独有的邀请二维码在共享抽取中丢了")
    }
}
