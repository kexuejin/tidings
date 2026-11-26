// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain.screenshot

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import com.android.tools.screenshot.PreviewTest
import com.kapp.tenon.domain.PluginCatalog
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult
import com.kapp.tenon.domain.PluginListEntry
import com.kapp.tenon.domain.PluginRunState
import com.kapp.tenon.feature.settings.SettingsPluginsSubpage
import com.kapp.tenon.ui.theme.AppTheme

/**
 * 设置 · 插件管理二级屏的截图夹具。
 *
 * 端口是纯投影：假目录只给三种可区分的真状态 —— 有插件的 READY、真零条目的 EMPTY、
 * 本机没有控制面的 ERROR。失败不画成空列表，这一点由生产投影函数保证，夹具不重抄。
 * 只接生产文案资源与 AppTheme，不新增色值、不硬编码面向用户的文字。
 *
 * 手机与桌面共用一个二级屏实现，两档帧只是画幅不同（不是拿手机帧冒充桌面证据）。
 * 六个入口全部显式传 onBack，保证返回分支进得了画面。
 */
private class PreviewPluginCatalog(private val result: PluginCatalogResult) : PluginCatalog {
    override suspend fun load(): PluginCatalogResult = result
}

private fun pluginEntry(id: String, state: PluginRunState, enabled: Boolean) = PluginListEntry(
    pluginId = id,
    name = id,
    version = "1.0.0",
    type = "single",
    state = state,
    enabled = enabled,
)

private val readyPluginCatalog = PreviewPluginCatalog(
    PluginCatalogResult.Ready(
        listOf(
            pluginEntry("ping-bot", PluginRunState.ONLINE, true),
            pluginEntry("echo-team", PluginRunState.ONLINE, true),
            pluginEntry("offline-one", PluginRunState.OFFLINE, false),
        ),
    ),
)
private val emptyPluginCatalog = PreviewPluginCatalog(PluginCatalogResult.Ready(emptyList()))
private val errorPluginCatalog = PreviewPluginCatalog(
    PluginCatalogResult.Failed(PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE),
)

@PreviewTest
@Preview(name = "settings-plugins-ready-phone", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsPhonePreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = readyPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@PreviewTest
@Preview(name = "settings-plugins-empty-phone", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsEmptyPhonePreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = emptyPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@PreviewTest
@Preview(name = "settings-plugins-no-control-plane-phone", widthDp = 393, heightDp = 852, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsNoControlPlanePhonePreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = errorPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@PreviewTest
@Preview(name = "settings-plugins-ready-desk", widthDp = 1100, heightDp = 720, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsDeskPreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = readyPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@PreviewTest
@Preview(name = "settings-plugins-empty-desk", widthDp = 1100, heightDp = 720, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsEmptyDeskPreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = emptyPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@PreviewTest
@Preview(name = "settings-plugins-no-control-plane-desk", widthDp = 1100, heightDp = 720, showBackground = true, locale = "zh-rCN")
@Composable
private fun SettingsPluginsNoControlPlaneDeskPreview() {
    AppTheme(darkTheme = false) {
        SettingsPluginsSubpage(
            catalog = errorPluginCatalog,
            onBack = {},
            modifier = Modifier.fillMaxSize(),
        )
    }
}
