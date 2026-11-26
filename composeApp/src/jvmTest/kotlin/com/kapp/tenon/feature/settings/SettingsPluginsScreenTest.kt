// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult
import com.kapp.tenon.domain.PluginListEntry
import com.kapp.tenon.domain.PluginRunState
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.set_plugins_empty_title
import com.kapp.tenon.generated.resources.set_plugins_error_bad_response
import com.kapp.tenon.generated.resources.set_plugins_error_http
import com.kapp.tenon.generated.resources.set_plugins_error_no_control_plane
import com.kapp.tenon.generated.resources.set_plugins_error_transport
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * 插件管理屏的「屏幕级」测试。
 *
 * 本仓没有 compose ui-test 基建，所以「列表 / 空态 / 错误态」分两层钉：
 * ① [pluginScreenState] / [pluginCounts] 是对屏幕可见状态的纯投影，直接喂真值；
 * ② 源码守卫钉住入口、路由、三态文案、主题色与「不造假数据」这条线。
 */
class SettingsPluginsScreenTest {

    private fun entry(id: String, enabled: Boolean) = PluginListEntry(
        pluginId = id,
        name = id,
        version = "1.0.0",
        type = "single",
        state = if (enabled) PluginRunState.ONLINE else PluginRunState.DISABLED,
        enabled = enabled,
    )

    @Test
    fun `loading result maps to loading state`() {
        assertEquals(PluginScreenState.LOADING, pluginScreenState(null))
    }

    @Test
    fun `non empty list maps to ready with honest counts`() {
        val result = PluginCatalogResult.Ready(
            listOf(entry("ping-bot", true), entry("echo-team", true), entry("offline-one", false)),
        )
        assertEquals(PluginScreenState.READY, pluginScreenState(result))
        assertEquals(2 to 3, pluginCounts(result.entries))
    }

    @Test
    fun `truly empty list maps to empty state with a way out`() {
        val result = PluginCatalogResult.Ready(emptyList())
        assertEquals(PluginScreenState.EMPTY, pluginScreenState(result))
        val source = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsPluginsSubpage.kt")
        assertTrue(source.contains("set_plugins_empty_body"), "空态必须给安装路径，而不是一句「暂无数据」")
        assertTrue(source.contains("set_plugins_retry"), "空态也要能重新读一次")
    }

    @Test
    fun `every failure reason has a distinct user visible explanation`() {
        val texts = PluginCatalogFailure.entries.map { pluginFailureText(it) }
        assertEquals(PluginCatalogFailure.entries.size, texts.toSet().size)
        assertEquals(Res.string.set_plugins_error_no_control_plane, texts[0])
        assertEquals(Res.string.set_plugins_error_transport, texts[1])
        assertEquals(Res.string.set_plugins_error_http, texts[2])
        assertEquals(Res.string.set_plugins_error_bad_response, texts[3])
        PluginCatalogFailure.entries.forEach {
            assertNotEquals(Res.string.set_plugins_empty_title, pluginFailureText(it))
        }
    }

    @Test
    fun `settings home exposes the plugins entry with the prototype grid icon`() {
        val source = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsHomeScreen.kt")
        assertTrue(source.contains("SETTINGS_PAGE_PLUGINS"), "设置首页没有插件管理入口")
        assertTrue(source.contains("Res.drawable.ic_grid"), "原型入口图标是 grid")
        assertTrue(source.contains("set_plugins_title"))
    }

    @Test
    fun `mobile route and desktop window both reach the same screen`() {
        val app = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt")
        assertTrue(app.contains("SETTINGS_PAGE_PLUGINS -> SettingsPluginsSubpage("))
        val nav = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopSettingsChrome.kt")
        assertTrue(nav.contains("Plugins(") && nav.contains("set_plugins_title"))
        val hosting = strip("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopHosting.kt")
        assertTrue(hosting.contains("DesktopSettingsNav.Plugins ->"))
        assertTrue(hosting.contains("SettingsPluginsSubpage("))
    }

    @Test
    fun `desktop shell injects the real catalog and mobile keeps the honest default`() {
        val main = strip("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/Main.kt")
        assertTrue(main.contains("controller.pluginCatalog = ControlPlanePluginCatalog("))
        val catalog = strip("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/ControlPlanePluginCatalog.kt")
        assertTrue(catalog.contains("/v1/plugin/states"), "桌面必须直连真实状态端点")
        assertTrue(catalog.contains("HttpURLConnection"), "桌面读路径走回环 HTTP")
        val screen = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsPluginsSubpage.kt")
        assertTrue(screen.contains("catalog: PluginCatalog"))
    }

    @Test
    fun `no fake plugin rows or hardcoded colors in the new screen`() {
        val screen = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsPluginsSubpage.kt")
        listOf("Claude Code", "Echo Mock", "已启用 5", "已安装 6").forEach { fake ->
            assertTrue(!screen.contains(fake), "界面里出现了原型的假数据：$fake")
        }
        assertTrue(!screen.contains("Color("), "颜色必须走 MaterialTheme")
        assertTrue(!Regex("#[0-9A-Fa-f]{6}").containsMatchIn(screen), "不得硬编码色值")
        assertTrue(screen.contains("MaterialTheme.colorScheme"), "颜色走主题变量")
    }

    @Test
    fun `both locales carry the same plugin strings`() {
        val keys = { path: String ->
            Regex("""<string name="(set_plugins_[a-z_]+)"""")
                .findAll(GuardSourceScan.read(path))
                .map { it.groupValues[1] }
                .toSet()
        }
        val zh = keys("composeApp/src/commonMain/composeResources/values/strings.xml")
        val en = keys("composeApp/src/commonMain/composeResources/values-en/strings.xml")
        assertTrue(zh.size >= 20, "插件管理文案资源太少（zh=${zh.size}）")
        assertEquals(zh, en, "中英文案 key 必须对账")
        assertTrue(zh.containsAll(setOf("set_plugins_empty_body", "set_plugins_error_no_control_plane")))
    }

    private fun strip(path: String): String =
        GuardSourceScan.stripComments(GuardSourceScan.read(path))
}
