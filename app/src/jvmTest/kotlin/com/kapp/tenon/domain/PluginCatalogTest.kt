// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 插件列表端口的纯函数测试。
 *
 * 这里不渲染 Compose（本仓没有 ui-test 基建），而是把「屏幕看到什么」拆成两步：
 * 控制面 body → [parsePluginStates] → 屏幕状态投影。前端若把失败伪装成空列表、
 * 或把未知状态猜成在线，下面这些用例会先红。
 */
class PluginCatalogTest {

    @Test
    fun `maps real control plane status domain onto run states`() {
        assertEquals(PluginRunState.ONLINE, "online".toRunState())
        assertEquals(PluginRunState.OFFLINE, "offline".toRunState())
        assertEquals(PluginRunState.INSTALLED, "installed".toRunState())
        assertEquals(PluginRunState.DISABLED, "disabled".toRunState())
        assertEquals(PluginRunState.UNKNOWN, "running".toRunState())
        assertEquals(PluginRunState.UNKNOWN, null.toRunState())
    }

    @Test
    fun `parses installed plus registered rows without inventing fields`() {
        val body = """
            {"ok":true,"plugins":[
              {"pluginId":"ping-bot","name":"Ping Bot","version":"0.1.0","type":"single",
               "enabled":true,"status":"online","httpPort":39123},
              {"pluginId":"echo-team-plugin","name":"Echo Team","version":"1.0.0","type":"team",
               "enabled":false,"status":"offline"}
            ]}
        """.trimIndent()
        val result = parsePluginStates(body)
        val ready = result as? PluginCatalogResult.Ready ?: error("expected Ready, got $result")
        assertEquals(2, ready.entries.size)
        assertEquals(
            PluginListEntry(
                pluginId = "ping-bot",
                name = "Ping Bot",
                version = "0.1.0",
                type = "single",
                state = PluginRunState.ONLINE,
                enabled = true,
            ),
            ready.entries[0],
        )
        assertEquals(PluginRunState.OFFLINE, ready.entries[1].state)
        assertEquals(false, ready.entries[1].enabled)
    }

    @Test
    fun `empty plugin array is a real empty state not a failure`() {
        val result = parsePluginStates("""{"ok":true,"plugins":[]}""")
        val ready = result as? PluginCatalogResult.Ready ?: error("expected Ready, got $result")
        assertTrue(ready.entries.isEmpty())
    }

    @Test
    fun `bad bodies fail closed instead of returning a half list`() {
        listOf(
            """not json""",
            """{"plugins":[]}""",
            """{"ok":false,"plugins":[]}""",
            """{"ok":true}""",
            """{"ok":true,"plugins":[{"pluginId":"x"}]}""",
        ).forEach { body ->
            val result = parsePluginStates(body)
            assertTrue(
                result is PluginCatalogResult.Failed &&
                    result.reason == PluginCatalogFailure.BAD_RESPONSE,
                "坏 body 必须判 BAD_RESPONSE：$body → $result",
            )
        }
    }

    @Test
    fun `default catalog reports missing control plane instead of fake rows`() = runBlocking {
        val result = NoLocalControlPlaneCatalog.load()
        assertTrue(result is PluginCatalogResult.Failed)
        assertEquals(PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE, result.reason)
    }
}
