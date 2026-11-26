// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon

import kotlin.test.Test
import kotlin.test.assertFalse

/**
 * 布局模式切换的**纯状态机投影**（IM-DEEP-REVIEW §2 composeApp P1-2）。
 *
 * 两个覆盖层标志各由一个壳画：手机画 globalSearch、两栏画 tabletSettings；但两个
 * BackKeyHandler 无条件注册。切模式后不把两端都清掉，旧端那一个就变成「看不见但
 * 仍吃返回键」的隐形 handler。这里只断言投影本身 —— App.kt 是否真的应用了它，由
 * `AppOverlayModeSwitchGuardTest` 钉住（纯函数写而不调不算修）。
 */
class AppOverlayFlagsTest {

    @Test
    fun switchingFromPhoneToTwoPaneClearsPhoneOverlay() {
        val after = AppOverlayFlags(globalSearchOpen = true, tabletSettingsOpen = false)
            .afterLayoutModeChange()
        assertFalse(after.globalSearchOpen, "手机搜索覆盖层在切到两栏后必须清掉，否则它仍吃返回键")
        assertFalse(after.tabletSettingsOpen)
    }

    @Test
    fun switchingFromTwoPaneToPhoneClearsTabletOverlay() {
        val after = AppOverlayFlags(globalSearchOpen = false, tabletSettingsOpen = true)
            .afterLayoutModeChange()
        assertFalse(after.globalSearchOpen)
        assertFalse(after.tabletSettingsOpen, "平板设置覆盖层在切回手机后必须清掉，否则它仍吃返回键")
    }

    @Test
    fun switchingModeClearsBothOverlaysEvenIfBothWereOpen() {
        val after = AppOverlayFlags(globalSearchOpen = true, tabletSettingsOpen = true)
            .afterLayoutModeChange()
        assertFalse(after.globalSearchOpen)
        assertFalse(after.tabletSettingsOpen)
    }
}
