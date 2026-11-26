// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon

/**
 * 两个**壳专属**覆盖层标志的纯投影（IM-DEEP-REVIEW §2 composeApp P1-2）。
 *
 * `globalSearchOpen` 只有手机分支画，`tabletSettingsOpen` 只有两栏分支画，但两个
 * `BackKeyHandler` 是无条件注册的。布局模式一换，旧端那个标志没有对应的渲染分支
 * 消费，却仍占着返回键 —— 「看不见但吃返回键」。把切换后的状态写成纯函数，
 * 才能不靠 Compose 就断言它（见 `AppOverlayFlagsTest`）；App.kt 里的
 * `LaunchedEffect(twoPane)` 负责把这个投影写回（见 `AppOverlayModeSwitchGuardTest`）。
 */
internal data class AppOverlayFlags(
    val globalSearchOpen: Boolean,
    val tabletSettingsOpen: Boolean,
) {
    /**
     * 布局模式切换（含首次进入）后的标志：两端都清。
     *
     * 不按"从哪端切到哪端"区分 —— 只要模式变了，任何一端专属的覆盖层都不该留到
     * 另一端。这与 `nav.scanning` 那条既有修法同形，只是覆盖层有两个标志要对称清。
     */
    fun afterLayoutModeChange(): AppOverlayFlags = AppOverlayFlags(
        globalSearchOpen = false,
        tabletSettingsOpen = false,
    )
}
