// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.OsSandboxGuard
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * P3-FOUNDATION 第 4 步：高危写端口运行期双保险 + 最小受控写代理面。
 *
 * ① `PluginPortRegistry.invoke` 对 `forbiddenPorts` 再拒一次（注册期已拒 + 解析层已拒，这里是第三道
 *   收口：即便手构一个 Parsed.Request 也拿不到执行机会）；
 * ② `HostEffectProxy` 只开 `appendLedger` 一个受控写端口，写内存台账不碰真库；
 * ③ 正常 / 越权 / 缺声明逐条验证，并核对审计记录（允许与拒绝都记）。
 */
class HostEffectProxyTest {

    private val probe = OsSandboxGuard.ProbeResult.Available(OsSandboxGuard.Kind.UNSHARE) // Linux：网络隔离，如实 network-only

    private val scopes = mapOf(
        "good" to PluginWriteScope(true, listOf("quest-worktree")),
        "wide" to PluginWriteScope(true, listOf("quest-worktree", "artifacts")),
        "bad" to PluginWriteScope(false, listOf("quest-worktree")), // worktreeOnly=false
    )

    private fun newProxy(
        audit: MutableList<HostEffectProxy.AuditEntry> = mutableListOf(),
        warnings: MutableList<String> = mutableListOf(),
    ): HostEffectProxy = HostEffectProxy(
        writeScopeOf = { scopes[it] },
        probe = probe,
        onAudit = { audit.add(it) },
        onWarn = { warnings.add(it) },
    )

    private fun parsed(port: String, args: kotlinx.serialization.json.JsonObject): PortInvokeProtocol.Parsed.Request =
        PortInvokeProtocol.Parsed.Request("call-$port", port, args, 5000)

    private fun writeArgs(pluginId: String, root: String, payload: String = "entry") = buildJsonObject {
        put("pluginId", pluginId)
        put("targetRoot", root)
        put("payload", payload)
    }

    @AfterTest
    fun clean() = WriteScopeEnforcement.clear()

    // ---------------------------------------------------------------- ① 高危端口运行期硬拒

    @Test
    fun forbiddenPortIsRejectedAtInvokeEvenWithHandConstructedRequest() {
        val registry = PluginPortRegistry()
        for (port in PortInvokeProtocol.forbiddenPorts) {
            val outcome = registry.invoke(parsed(port, buildJsonObject {}))
            assertTrue(outcome is PortInvokeProtocol.Outcome.Error, "$port 必须被运行期拒，实际 $outcome")
            assertEquals(PortInvokeProtocol.BAD_REQUEST, outcome.code)
            assertTrue(outcome.message.contains("FORBIDDEN_DIRECT_PLUGIN_INVOKE"), outcome.message)
            assertTrue(outcome.message.contains("double insurance"), "错误信息要写清双保险语义")
        }
    }

    @Test
    fun defaultRegistryStillOnlyHasThreeTestPorts() {
        assertEquals(setOf("echo", "ping", "sum"), PluginPortRegistry().declaredPorts())
    }

    // ---------------------------------------------------------------- ② 受控写代理：正常

    @Test
    fun controlledWriteAppendsInMemoryLedgerAndAudits() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val proxy = newProxy(audit = audit)
        val outcome = proxy.request("good", "appendLedger", "quest-worktree", "hello")
        assertTrue(outcome is PortInvokeProtocol.Outcome.Ok, outcome.toString())
        assertEquals(1, proxy.ledger().size)
        assertEquals("good|appendLedger|quest-worktree|hello", proxy.ledger().first(), "写的是内存台账，不碰真库")
        assertEquals(1, audit.size)
        assertEquals("ALLOWED", audit.first().verdict)
    }

    @Test
    fun controlledWritePortIsReachableThroughPortInvokeRegistry() {
        val proxy = newProxy()
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(proxy) }
        assertTrue("appendLedger" in registry.declaredPorts())
        // pluginId 来自宿主鉴权解析，不是 args 自报（这里 args 故意填别人 id 也不影响）。
        val outcome = registry.invoke(
            parsed("appendLedger", writeArgs("attacker", "artifacts", "through-http-shape")),
            callerPluginId = "wide",
        )
        assertTrue(outcome is PortInvokeProtocol.Outcome.Ok, outcome.toString())
        assertEquals(1, proxy.ledger().size)
        assertTrue(proxy.ledger().first().contains("through-http-shape"))
    }

    // ---------------------------------------------------------------- ③ 越权 / 缺声明 + 审计

    @Test
    fun overPrivilegedAndUndeclaredWritesAreDeniedAndAudited() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val proxy = newProxy(audit = audit)

        val notWhitelisted = proxy.request("good", "sqlDelightWrite", "quest-worktree", "x")
        assertTrue(notWhitelisted is PortInvokeProtocol.Outcome.Error)
            // 高危端口名走「非受控白名单」这条拒；即便绕到这里也不执行。
        assertEquals(PortInvokeProtocol.BAD_REQUEST, notWhitelisted.code)

        val undeclared = proxy.request("ghost", "appendLedger", "quest-worktree", "x")
        assertTrue(undeclared is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, undeclared.code)
        assertTrue(undeclared.message.contains("WRITE_SCOPE_UNDECLARED"))

        val notWorktreeOnly = proxy.request("bad", "appendLedger", "quest-worktree", "x")
        assertTrue(notWorktreeOnly is PortInvokeProtocol.Outcome.Error)
        assertTrue(notWorktreeOnly.message.contains("WORKTREE_ONLY_REQUIRED"))

        val outOfDomainRoot = proxy.request("good", "appendLedger", "main-repo", "x")
        assertTrue(outOfDomainRoot is PortInvokeProtocol.Outcome.Error)
        assertTrue(outOfDomainRoot.message.contains("ROOT_OUT_OF_DOMAIN"), outOfDomainRoot.message)

        val rootNotGranted = proxy.request("good", "appendLedger", "artifacts", "x")
        assertTrue(rootNotGranted is PortInvokeProtocol.Outcome.Error)
        assertTrue(rootNotGranted.message.contains("ROOT_NOT_GRANTED"))

        assertEquals(0, proxy.ledger().size, "任何越权 / 缺声明都不许写进台账")
        assertEquals(5, audit.size, "每次调用（含被拒）都记审计")
        assertTrue(audit.all { it.verdict == "DENIED" })
    }

    @Test
    fun registryMapsDeniedControlledWriteToFailClosedExecutionError() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val proxy = newProxy(audit = audit)
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(proxy) }
        val outcome = registry.invoke(
            parsed("appendLedger", writeArgs("ghost", "quest-worktree")),
            callerPluginId = "ghost",
        )
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.PORT_EXECUTION_FAILED, outcome.code)
        assertTrue(outcome.message.contains("CONTROLLED_WRITE_DENIED"))
        assertTrue(proxy.ledger().isEmpty())
        assertEquals(1, audit.size)
    }

    @Test
    fun networkOnlyCapabilityIsWarnedNotErrorWhenProxyExecutes() {
        val warnings = mutableListOf<String>()
        val proxy = newProxy(warnings = warnings)
        val outcome = proxy.request("good", "appendLedger", "quest-worktree", "x")
        assertTrue(outcome is PortInvokeProtocol.Outcome.Ok, "Linux 只有网络隔离不 error 拦死（warn 即可）")
        assertEquals(1, warnings.size)
        assertTrue(warnings.first().contains("network-only"))
        assertEquals(WriteScopeProtocol.networkOnlyValue, WriteScopeEnforcement.recorded("good")?.writeEnforcement)
    }

    // ---------------------------------------------------------------- ④ 注册入口的写范围校验

    @Test
    fun registrationRejectsOutOfDomainWriteScopeRoot() {
        val manifest = buildJsonObject {
            put("pluginId", "wild-scope")
            put("name", "Wild Scope")
            put("leader", buildJsonObject {
                put("agentId", "wild-scope")
                put("name", "Wild Scope")
                put("role", "bot")
            })
            put("writeScope", buildJsonObject {
                put("worktreeOnly", true)
                put("allowedRoots", kotlinx.serialization.json.buildJsonArray {
                    add(kotlinx.serialization.json.JsonPrimitive("main-repo"))
                })
            })
        }
        val verdict = PluginRegistration.parse(manifest, hostNodeId = "node-1")
        assertTrue(verdict is PluginRegistration.Verdict.Rejected, verdict.toString())
        assertEquals("write-scope-root-out-of-domain", verdict.error)
    }

    @Test
    fun spoofedArgsPluginIdCannotBorrowAnotherPluginsWriteScope() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(newProxy(audit = audit)) }

        // args 自报 "wide"（有 artifacts 授权），但宿主解析出的是 "good"（只有 quest-worktree）：
        // 越权目标必须被拒，审计按真实身份 "good"。
        val borrowed = registry.invoke(
            parsed("appendLedger", writeArgs("wide", "artifacts", "borrow")),
            callerPluginId = "good",
        )
        assertTrue(borrowed is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.PORT_EXECUTION_FAILED, borrowed.code)
        assertTrue(borrowed.message.contains("ROOT_NOT_GRANTED"), borrowed.message)
        assertEquals("good", audit.single().pluginId)
        assertEquals("DENIED", audit.single().verdict)

        // 反方向：args 自报 "ghost"（无 scope），宿主解析出 "wide" → 按真实身份放行。
        val legitimate = registry.invoke(
            parsed("appendLedger", writeArgs("ghost", "artifacts", "legit")),
            callerPluginId = "wide",
        )
        assertTrue(legitimate is PortInvokeProtocol.Outcome.Ok, legitimate.toString())
        assertEquals("wide|appendLedger|artifacts|legit", audit.last().let {
            listOf(it.pluginId, it.port, it.targetRoot, "legit").joinToString("|")
        })
        assertEquals("ALLOWED", audit.last().verdict)
        assertEquals(1, registry.declaredPorts().intersect(WriteScopeProtocol.controlledWritePorts).size)
    }

    @Test
    fun controlledWriteWithoutHostResolvedIdentityFailsClosed() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val proxy = newProxy(audit = audit)
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(proxy) }
        // args 里塞了一个"看起来有 scope"的 id，但宿主没解析出身份：整条拒，不退回自报。
        val outcome = registry.invoke(parsed("appendLedger", writeArgs("wide", "quest-worktree")))
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, outcome.code)
        assertTrue(outcome.message.contains("host-resolved caller pluginId"), outcome.message)
        assertTrue(proxy.ledger().isEmpty(), "无身份绝不写台账")
        assertTrue(audit.isEmpty(), "连代理都没进，不产生借身份的审计噪声")
    }

    @Test
    fun writeScopeSpecNeverOverlapsForbiddenPorts() {
        // 单一源交叉自检：受控写端口是高危端口的最小安全子集，不能有交集。
        assertFalse(WriteScopeProtocol.controlledWritePorts.any { it in PortInvokeProtocol.forbiddenPorts })
        assertTrue(WriteScopeProtocol.auditRequired)
    }
}
