// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.OsSandboxGuard
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 反向钉：受控写的 pluginId 必须来自宿主鉴权解析（per-plugin token → pluginId），不能借
 * 请求 args 冒用他人 scope。旧实现的 `args["pluginId"]` 自报路径已删除；这里同时钉行为
 * （真实身份覆盖 args、无身份 fail-closed）与源码（生产活代码里再无 args 身份读取）。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class ControlledWriteCallerIdentityGuardTest {

    private fun proxy(audit: MutableList<HostEffectProxy.AuditEntry>) = HostEffectProxy(
        writeScopeOf = { id ->
            if (id == "authoritative") {
                PluginWriteScope(worktreeOnly = true, allowedRoots = listOf("quest-worktree"))
            } else null // 任何其他 id（含 args 自报的 attacker/ghost）都没有写范围
        },
        probe = OsSandboxGuard.ProbeResult.Available(OsSandboxGuard.Kind.UNSHARE),
        onAudit = { audit += it },
    )

    private fun parsedWrite(argsPluginId: String, targetRoot: String = "quest-worktree"): PortInvokeProtocol.Parsed.Request {
        val raw = buildJsonObject {
            put("schemaVersion", 1)
            put("callId", "c-identity-1")
            put("port", "appendLedger")
            put("args", buildJsonObject {
                put("pluginId", argsPluginId)
                put("targetRoot", targetRoot)
                put("payload", "hello")
            })
            put("timeoutMs", 5000)
        }.toString()
        return PortInvokeProtocol.parse(raw) as PortInvokeProtocol.Parsed.Request
    }

    @Test
    fun authoritativeIdentityOverridesSelfReportedPluginIdInArgs() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(proxy(audit)) }
        // 宿主解析出的真实身份 = authoritative；args 自报 attacker 不可能翻成别人的 scope。
        val outcome = registry.invoke(parsedWrite("attacker"), callerPluginId = "authoritative")
        assertTrue(outcome is PortInvokeProtocol.Outcome.Ok, outcome.toString())
        assertEquals(1, audit.size)
        assertEquals("authoritative", audit.single().pluginId, "必须按宿主解析的身份取 scope，不能借 args 里的 attacker")
        assertEquals("ALLOWED", audit.single().verdict)
    }

    @Test
    fun selfReportedScopeInArgsNeverGrantsAccess() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val wide = HostEffectProxy(
            writeScopeOf = { id -> PluginWriteScope(true, listOf("quest-worktree")) },
            probe = OsSandboxGuard.ProbeResult.Available(OsSandboxGuard.Kind.UNSHARE),
            onAudit = { audit += it },
        )
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(wide) }
        // args 自报 targetRoot=artifacts（自以为有授权），真实插件只有 quest-worktree。
        val outcome = registry.invoke(parsedWrite("wide", targetRoot = "artifacts"), callerPluginId = "actual")
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertTrue(outcome.message.contains("ROOT_NOT_GRANTED"), outcome.message)
        assertEquals("actual", audit.single().pluginId)
        assertEquals("DENIED", audit.single().verdict)
    }

    @Test
    fun noHostResolvedIdentityFailsClosedEvenWhenArgsClaimIdentity() {
        val audit = mutableListOf<HostEffectProxy.AuditEntry>()
        val registry = PluginPortRegistry().also { it.registerControlledWritePort(proxy(audit)) }
        // 共享 token 的兼容路径没有 pluginId：args 里填什么都不能借身份。
        val outcome = registry.invoke(parsedWrite("authoritative"))
        assertTrue(outcome is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, outcome.code)
        assertTrue(outcome.message.contains("host-resolved caller pluginId"), outcome.message)
        assertTrue(audit.isEmpty(), "身份都没解析出来就不进代理，不产生审计噪声")
    }

    @Test
    fun productionCodeNeverReadsIdentityFromArgs() {
        val source = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginPortRegistry.kt",
        ).readText()
        val live = GuardSourceScan.stripComments(source)
        assertFalse(live.contains("args[\"pluginId\"]"), "args 身份自报路径必须已从活代码删除")

        val start = live.indexOf("fun registerControlledWritePort(")
        assertTrue(start >= 0, "受控写注册入口不见了")
        val end = live.indexOf("fun declaredPorts()", start)
        assertTrue(end > start, "declaredPorts 不见了（区间无法界定）")
        val body = live.substring(start, end)
        assertTrue(body.contains("controlledWriteHandlers[port] = { pluginId, args ->"), "受控写 handler 首参必须是宿主解析身份")
        assertTrue(body.contains("proxy.request(pluginId, port, targetRoot, payload)"), "scope 索引必须来自解析结果")

        val invokeBody = live.substring(live.indexOf("fun invoke("))
        assertTrue(invokeBody.contains("callerPluginId: String? = null"), "invoke 必须有宿主身份入口")
        assertTrue(invokeBody.contains("controlled(pluginId, request.args)"), "受控写必须把宿主身份传进 handler")
    }
}
