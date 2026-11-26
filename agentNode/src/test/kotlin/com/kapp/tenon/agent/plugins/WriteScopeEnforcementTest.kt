// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.OsSandboxGuard
import com.kapp.tenon.agent.drivers.OsSandboxGuard.NetworkPolicy
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * P3-FOUNDATION 第 4 步：写范围声明的宿主强制点。
 *
 * 覆盖 ① macOS seatbelt profile 的路径级写限制（worktree 放行 / 主仓 deny）；② 默认 profile
 * 维持原网络隔离行为（不写任何 file-write 规则）；③ 跨平台能力表诚实（固定 os 参数模拟，
 * 不依赖本机真机环境）；④ profile 注入 / 穿越路径 fail-closed。
 *
 * **验证边界**：本测试只做 profile **文本级**断言；本环境不跑真 `sandbox-exec`，不假称真机强制。
 */
class WriteScopeEnforcementTest {

    private val worktree = "/synthetic/quest-worktree"
    private val mainRepo = "/synthetic/main-repo"

    @AfterTest
    fun clean() = WriteScopeEnforcement.clear()

    @Test
    fun seatbeltProfileRestrictsWritesToWorktreeAndDeniesMainRepo() {
        val profile = OsSandboxGuard.seatbeltProfile(
            NetworkPolicy.OPEN,
            OsSandboxGuard.WriteScopePaths(worktree),
        )
        assertTrue(profile.contains("(version 1)") && profile.contains("(allow default)"), "原有网络骨架保留")
        assertTrue(profile.contains("(deny file-write*)"), "声明 worktree 后必须默认拒所有文件写")
        assertTrue(
            profile.contains("(allow file-write* (subpath \"$worktree\"))"),
            "只放行声明的 worktree 子路径：$profile",
        )
        assertFalse(
            profile.contains("(allow file-write* (subpath \"$mainRepo\"))"),
            "主仓路径不得出现在可写白名单里（ff-only 合流 / SQLDelight 库都在主仓）",
        )
        assertFalse(profile.contains("/Users/") || profile.contains("/Volumes/"), "profile 不许夹带个人路径")
    }

    @Test
    fun extraRootsAreAllowedOnlyWhenExplicitlyDeclared() {
        val profile = OsSandboxGuard.seatbeltProfile(
            NetworkPolicy.AIR_GAPPED,
            OsSandboxGuard.WriteScopePaths(worktree, listOf("$worktree/artifacts")),
        )
        assertTrue(profile.contains("(allow file-write* (subpath \"$worktree/artifacts\"))"))
        assertFalse(profile.contains("$mainRepo"), "附加根也要显式声明，主仓仍不在放行内")
        assertTrue(profile.contains("(deny network*)"), "网络策略与写策略正交：air-gapped 仍然断网")
    }

    @Test
    fun defaultProfileKeepsTheOriginalNetworkOnlyBehavior() {
        val profile = OsSandboxGuard.seatbeltProfile(NetworkPolicy.OPEN)
        assertFalse(profile.contains("file-write"), "默认（writeScope=null）不许写任何文件写规则——维持原样")
        assertTrue(profile.contains("(allow network*)"), "OPEN 档网络行为不变")
    }

    @Test
    fun writeScopePathRejectsInjectionTraversalAndRelativePaths() {
        assertFailsWith<IllegalArgumentException> { OsSandboxGuard.WriteScopePaths("$worktree\") (allow file-write*) ;") }
        assertFailsWith<IllegalArgumentException> { OsSandboxGuard.WriteScopePaths("$worktree/../main-repo") }
        assertFailsWith<IllegalArgumentException> { OsSandboxGuard.WriteScopePaths("relative/worktree") }
        assertFailsWith<IllegalArgumentException> { OsSandboxGuard.WriteScopePaths(worktree, listOf("/tmp/bad\npath")) }
    }

    private fun probeFor(osName: String, exitCode: Int = 0): OsSandboxGuard.ProbeResult =
        OsSandboxGuard.probe(
            osName = osName,
            runCommand = { _, _ -> OsSandboxGuard.CommandResult(exitCode, "tenon-probe-ok", "") },
        )

    private val scope = PluginWriteScope(worktreeOnly = true, allowedRoots = listOf("quest-worktree"))

    @Test
    fun capabilityTableIsHonestAcrossPlatforms() {
        val mac = WriteScopeEnforcement.decide(probeFor("Mac OS X"), scope)
        assertEquals(WriteScopeProtocol.pathEnforcedValue, mac.writeEnforcement)
        assertTrue(mac.pathRestricted, "macOS seatbelt + worktree 声明才允许写『已强制路径隔离』")
        assertEquals("SEATBELT", mac.capability)
        assertEquals(null, mac.warning)

        val linux = WriteScopeEnforcement.decide(probeFor("Linux"), scope)
        assertEquals(WriteScopeProtocol.networkOnlyValue, linux.writeEnforcement)
        assertFalse(linux.pathRestricted, "Linux unshare 只隔离网络，不许假称路径已强制")
        assertEquals("UNSHARE", linux.capability)
        assertNotNull(linux.warning)

        val unavailable = WriteScopeEnforcement.decide(probeFor("Plan 9"), scope)
        assertEquals(WriteScopeProtocol.networkOnlyValue, unavailable.writeEnforcement)
        assertFalse(unavailable.pathRestricted)
        assertEquals("UNAVAILABLE", unavailable.capability)

        val failedProbe = WriteScopeEnforcement.decide(probeFor("Mac OS X", exitCode = 1), scope)
        assertEquals(WriteScopeProtocol.networkOnlyValue, failedProbe.writeEnforcement, "探活失败也必须如实 network-only")
    }

    @Test
    fun noDeclaredWorktreeScopeNeverClaimsPathEnforcement() {
        val mac = WriteScopeEnforcement.decide(probeFor("Mac OS X"), null)
        assertEquals(WriteScopeProtocol.networkOnlyValue, mac.writeEnforcement, "没有可限制的路径就不许称已强制")
        assertFalse(mac.pathRestricted)
    }

    @Test
    fun recordWarnsOnlyForNetworkOnlyAndKeepsDecision() {
        val warnings = mutableListOf<String>()
        val decision = WriteScopeEnforcement.record("plugin-a", probeFor("Linux"), scope, warnings::add)
        assertTrue(decision.isNetworkOnly)
        assertEquals(1, warnings.size, "network-only 必须 warn 一次")
        assertTrue(warnings.first().contains("network-only"))
        assertEquals(decision, WriteScopeEnforcement.recorded("plugin-a"))

        warnings.clear()
        WriteScopeEnforcement.record("plugin-b", probeFor("Mac OS X"), scope, warnings::add)
        assertEquals(0, warnings.size, "path-enforced 不需要 warn")
    }
}
