// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import java.nio.file.Files
import java.util.Comparator
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * per-plugin token 的凭据层反向钉：注册签发 → token→pluginId 映射 → 吊销/重签失效，
 * 共享 token 走兼容降级，无/错 token fail-closed。信封字段集不在本测试里出现——它一字不改。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class PluginCallerIdentityTest {

    private val shared = "shared-token-0123456789abcdef"

    @Test
    fun registrationIssuesDistinctPerPluginTokensMappedToCaller() {
        val gate = PluginTokenGate.fromExplicit(shared)
        val a = gate.issuePerPluginToken("plugin-a")
        val b = gate.issuePerPluginToken("plugin-b")
        assertNotEquals(a, b, "每个插件的 token 必须不同，否则无法区分调用方")
        assertNotEquals(shared, a, "per-plugin token 不能等于共享 token（兼容判定会先命中共享）")
        assertEquals(2, gate.issuedPerPluginTokenCount())
        assertEquals(PluginTokenGate.PortCaller.Identified("plugin-a"), gate.resolvePortCaller(a))
        assertEquals(PluginTokenGate.PortCaller.Identified("plugin-b"), gate.resolvePortCaller(b))
    }

    @Test
    fun sharedTokenIsLegacyPathAndMissingOrInvalidTokenFailsClosed() {
        val gate = PluginTokenGate.fromExplicit(shared)
        assertEquals(PluginTokenGate.PortCaller.LegacyShared, gate.resolvePortCaller(shared))
        assertEquals(PluginTokenGate.PortCaller.Rejected, gate.resolvePortCaller(null))
        assertEquals(PluginTokenGate.PortCaller.Rejected, gate.resolvePortCaller(""))
        assertEquals(PluginTokenGate.PortCaller.Rejected, gate.resolvePortCaller("wrong-token"))
        // 没配共享 token 时连兼容路径都不存在：整门关闸。
        val unconfigured = PluginTokenGate.fromExplicit(null)
        assertEquals(PluginTokenGate.PortCaller.Rejected, unconfigured.resolvePortCaller(shared))
    }

    @Test
    fun reissueAndRevokeInvalidateOldTokens() {
        val gate = PluginTokenGate.fromExplicit(shared)
        val first = gate.issuePerPluginToken("plugin-a")
        val second = gate.issuePerPluginToken("plugin-a")
        assertNotEquals(first, second, "同 pluginId 重注册必须换 token")
        assertEquals(PluginTokenGate.PortCaller.Rejected, gate.resolvePortCaller(first), "旧 token 立即失效")
        assertEquals(PluginTokenGate.PortCaller.Identified("plugin-a"), gate.resolvePortCaller(second))
        gate.revokePerPluginToken("plugin-a")
        assertEquals(PluginTokenGate.PortCaller.Rejected, gate.resolvePortCaller(second), "注销必须吊销")
        assertEquals(0, gate.issuedPerPluginTokenCount())
    }

    @Test
    fun perPluginTokensNeverWriteToDisk() {
        val dir = Files.createTempDirectory("plugin-caller-identity-").toFile()
        try {
            val sharedFile = PluginTokenGate.ensureTokenFile(dir)
            assertTrue(sharedFile.isFile, "共享 token 文件仍由 ensureTokenFile 管理（0600 口径不变）")
            val gate = PluginTokenGate.fromFile(sharedFile)
            gate.issuePerPluginToken("plugin-a")
            gate.issuePerPluginToken("plugin-b")
            val names = Files.walk(dir.toPath()).use { stream ->
                stream.filter { Files.isRegularFile(it) }.map { it.fileName.toString() }.sorted().toList()
            }
            assertEquals(listOf("plugin-token"), names, "per-plugin token 只活内存：不许多出任何文件")
        } finally {
            val paths = Files.walk(dir.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
            paths.forEach { runCatching { Files.deleteIfExists(it) } }
        }
    }
}
