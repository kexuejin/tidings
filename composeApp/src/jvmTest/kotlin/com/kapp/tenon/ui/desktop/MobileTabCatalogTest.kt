// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.desktop

import com.kapp.tenon.domain.AgentSlice
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult
import com.kapp.tenon.domain.PluginListEntry
import com.kapp.tenon.domain.PluginRunState
import com.kapp.tenon.domain.model.AgentSessionKey
import com.kapp.tenon.domain.model.AgentSessionUi
import com.kapp.tenon.feature.settings.pluginFailureText
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.set_plugins_error_no_control_plane
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 桌面/平板底导 Bot 与插件页的「屏幕级」测试。
 *
 * 本仓没有 compose ui-test 基建，所以分两层钉：
 * ① 纯投影函数（见 [MobileCatalogUi] 一组）直接喂真值，证明读不到不会被画成空列表；
 * ② 源码守卫钉住 DesktopShell 不再写死空表、三处调用点真的传了 catalog、
 *    以及空态/错误态各有原因文案（§2.7-3）。
 */
class MobileTabCatalogTest {

    @Test
    fun `desktop shell must not hardcode empty bot and plugin names`() {
        val shell = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopShell.kt")
        assertTrue(
            !shell.contains("botNames = emptyList()"),
            "DesktopShell 仍把 botNames 写死成空表 —— Bot 页永远空态",
        )
        assertTrue(
            !shell.contains("pluginNames = emptyList()"),
            "DesktopShell 仍把 pluginNames 写死成空表 —— 插件页永远空态",
        )
        assertTrue(
            shell.contains("botNames = bottomNavBotNames") &&
                shell.contains("pluginNames = mobilePluginUi.names"),
            "MobileTabScreen 必须真的收到投影后的名字，而不只是壳里算了一遍却没传",
        )
    }

    @Test
    fun `desktop shell must derive names from the real catalog`() {
        val shell = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopShell.kt")
        assertTrue(shell.contains("pluginCatalog"), "DesktopShell 没接 controller.pluginCatalog 这条真数据源")
        assertTrue(shell.contains("mobileCatalogUi("), "DesktopShell 没把端口结果投影成底导页状态")
        assertTrue(shell.contains("mobileBotNames("), "DesktopShell 没从真实会话派生 Bot 名字")
    }

    @Test
    fun `all three desktop shell hosts inject the real catalog`() {
        val tablet = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt")
        val main = strip("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopWindow.kt")
        val peer = strip("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopPeerWindow.kt")
        listOf(tablet, main, peer).forEach { source ->
            assertTrue(
                source.contains("pluginCatalog = controller.pluginCatalog"),
                "宿主没有把 controller.pluginCatalog 交给 DesktopShell",
            )
        }
    }

    @Test
    fun `empty and failed states carry a reason and a way out`() {
        val nav = strip("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/MobileNavigation.kt")
        assertTrue(nav.contains("mobile_bots_empty_hint"), "Bot 空态没有原因与出路")
        assertTrue(nav.contains("mobile_plugins_empty_hint"), "插件空态没有原因与出路")
        assertTrue(nav.contains("pluginFailureText("), "读不到插件列表时没有把失败原因画出来")
        assertTrue(nav.contains("set_plugins_loading"), "加载态必须如实标注，不能画成空列表")
    }

    private fun plugin(id: String, name: String) = PluginListEntry(
        pluginId = id,
        name = name,
        version = "1.0.0",
        type = "single",
        state = PluginRunState.ONLINE,
        enabled = true,
    )

    @Test
    fun `ready catalog yields real plugin names`() {
        val ui = mobileCatalogUi(
            PluginCatalogResult.Ready(listOf(plugin("ping-bot", "Ping Bot"), plugin("echo", "Echo"))),
        )
        assertEquals(MobileCatalogLoad.READY, ui.load)
        assertEquals(listOf("Ping Bot", "Echo"), ui.names)
        assertEquals(null, ui.failure)
    }

    @Test
    fun `failed catalog is never presented as an empty list`() {
        val ui = mobileCatalogUi(
            PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE),
        )
        assertEquals(MobileCatalogLoad.FAILED, ui.load)
        assertEquals(PluginCatalogFailure.BAD_RESPONSE, ui.failure)
        assertTrue(ui.names.isEmpty(), "失败没有名字可列，但档位必须是 FAILED，不能是 EMPTY")
    }

    @Test
    fun `no local control plane uses the settings screen honest reason`() {
        val ui = mobileCatalogUi(
            PluginCatalogResult.Failed(PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE),
        )
        assertEquals(MobileCatalogLoad.FAILED, ui.load)
        assertEquals(
            Res.string.set_plugins_error_no_control_plane,
            pluginFailureText(checkNotNull(ui.failure)),
            "底导与设置页必须给同一句「本机没有控制面」的原因",
        )
    }

    @Test
    fun `null result is loading not empty`() {
        val ui = mobileCatalogUi(null)
        assertEquals(MobileCatalogLoad.LOADING, ui.load)
        assertEquals(emptyList<String>(), ui.names)
    }

    @Test
    fun `truly empty ready catalog stays empty`() {
        val ui = mobileCatalogUi(PluginCatalogResult.Ready(emptyList()))
        assertEquals(MobileCatalogLoad.EMPTY, ui.load)
        assertEquals(null, ui.failure)
    }

    @Test
    fun `bot names come from reported sessions not a fabricated catalogue`() {
        val slice = AgentSlice(
            agentSessions = mapOf(
                AgentSessionKey("host-b", "s-1") to AgentSessionUi("host-b", "s-1", alias = "  DSH  "),
                AgentSessionKey("host-a", "s-2") to AgentSessionUi("host-a", "s-2", agentKind = "Echo"),
                AgentSessionKey("host-a", "s-3") to AgentSessionUi("host-a", "s-3", agentKind = "Echo"),
            ),
        )
        assertEquals(listOf("DSH", "Echo"), mobileBotNames(slice))
    }

    private fun strip(path: String): String =
        GuardSourceScan.stripComments(GuardSourceScan.read(path))
}
