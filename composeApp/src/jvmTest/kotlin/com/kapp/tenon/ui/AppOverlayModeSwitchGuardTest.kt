// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * 布局模式切换的覆盖层守卫（IM-DEEP-REVIEW §2 composeApp P1-2）。
 *
 * `globalSearchOpen` 只有手机分支画、`tabletSettingsOpen` 只有两栏分支画，但两个
 * `BackKeyHandler` 无条件注册。切模式后不清标志，旧端那一个就变成「看不见但仍吃
 * 返回键」的隐形 handler。这条钉的是 App.kt 真的在 `LaunchedEffect(twoPane)` 里
 * 应用了纯状态机投影 —— 只写个没人调的纯函数不算修。
 *
 * 回退方式：删掉投影调用或只清其中一个标志 ⇒ 本条红。
 */
class AppOverlayModeSwitchGuardTest {

    private val appPath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt"

    @Test
    fun modeSwitchEffectClearsBothOverlayFlags() {
        val live = GuardSourceScan.stripComments(GuardSourceScan.read(appPath))
        val effect = GuardSourceScan.bracedBlockAfter(live, "LaunchedEffect(twoPane)")
        assertTrue(
            effect.contains("afterLayoutModeChange()"),
            "LaunchedEffect(twoPane) 没有应用覆盖层投影：切模式后旧端标志仍会吃返回键",
        )
        assertTrue(
            effect.contains("globalSearchOpen =") && effect.contains("tabletSettingsOpen ="),
            "模式切换必须把两个覆盖层标志都写回；只清一个会留下隐形 handler",
        )
    }
}
