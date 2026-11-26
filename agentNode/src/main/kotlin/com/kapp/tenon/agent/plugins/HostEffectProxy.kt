// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.OsSandboxGuard
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Collections

/**
 * 宿主副作用代理面（host-side effect proxy）的**最小证明**（P3-FOUNDATION 第 4 步）。
 *
 * 插件经 port-invoke 请求一个受控写端口；宿主先校验调用方插件的 [PluginWriteScope] + 操作在
 * 受控白名单内（从 [WriteScopeProtocol] 投影），才执行写；**每一次调用都记审计**（允许与拒绝都记）。
 * 本步只开 `appendLedger` 一个端口，写**内存台账**，不碰真库、不碰宿主主仓——它证明代理机制可行，
 * 不是高危写端口的别名。真 DB 写端口待灰度。
 *
 * @param writeScopeOf 调用方插件 id → 注册时声明的写范围。宿主注册表是权威，绝不从请求 args 里
 *   读调用方自己填的 scope（那是让插件给自己授权）。
 * @param probe 复用 [OsSandboxGuard.probe] 的结果；只决定 `writeEnforcement` 记账与 warn，
 *   **不**因为 Linux 只有网络隔离就 error 拦死（原 Kotlin 插件本就没路径隔离）。
 */
class HostEffectProxy(
    private val writeScopeOf: (String) -> PluginWriteScope?,
    private val probe: OsSandboxGuard.ProbeResult,
    private val onAudit: (AuditEntry) -> Unit = {},
    private val onWarn: (String) -> Unit = {},
) {

    data class AuditEntry(
        val pluginId: String,
        val port: String,
        val targetRoot: String,
        val verdict: String,
        val reason: String,
    )

    private val ledger = Collections.synchronizedList(mutableListOf<String>())
    private val audits = Collections.synchronizedList(mutableListOf<AuditEntry>())

    init {
        // fail-closed 自检：受控写端口与高危写端口不得有交集（构建期 gate 钉同一条）。
        WriteScopeProtocol.assertNoOverlapWithForbiddenPorts()
    }

    /**
     * 受控写请求；返回 spec 的 outcome（成功带 result，拒绝带 error code），不伪造成功。
     */
    fun request(pluginId: String, operation: String, targetRoot: String, payload: String): PortInvokeProtocol.Outcome {
        fun deny(code: String, reason: String): PortInvokeProtocol.Outcome {
            audits.add(AuditEntry(pluginId, operation, targetRoot, "DENIED", reason))
            onAudit(audits.last())
            return PortInvokeProtocol.Outcome.Error(code, reason)
        }

        if (operation !in WriteScopeProtocol.controlledWritePorts) {
            return deny(
                PortInvokeProtocol.BAD_REQUEST,
                "CONTROLLED_WRITE_NOT_WHITELISTED: $operation is not a controlled write port",
            )
        }
        val scope = writeScopeOf(pluginId)
            ?: return deny(
                PortInvokeProtocol.UNAUTHORIZED,
                "WRITE_SCOPE_UNDECLARED: plugin $pluginId declared no writeScope (fail-closed)",
            )
        // 注册/派单时如实记账强制能力；network-only 只 warn，不 error 拦死。
        WriteScopeEnforcement.record(pluginId, probe, scope, onWarn)
        if (!scope.worktreeOnly) {
            return deny(
                PortInvokeProtocol.UNAUTHORIZED,
                "WORKTREE_ONLY_REQUIRED: plugin $pluginId did not declare worktreeOnly=true",
            )
        }
        if (targetRoot !in WriteScopeProtocol.allowedRoots) {
            return deny(
                PortInvokeProtocol.UNAUTHORIZED,
                "ROOT_OUT_OF_DOMAIN: $targetRoot is not a symbolic root from the write-scope spec",
            )
        }
        if (targetRoot !in scope.allowedRoots) {
            return deny(
                PortInvokeProtocol.UNAUTHORIZED,
                "ROOT_NOT_GRANTED: plugin $pluginId declared allowedRoots=${scope.allowedRoots}, not $targetRoot",
            )
        }
        // 唯一真正的写：内存台账，不碰真库 / 主仓。
        ledger.add(listOf(pluginId, operation, targetRoot, payload).joinToString("|"))
        val entry = AuditEntry(pluginId, operation, targetRoot, "ALLOWED", "controlled write to in-memory ledger")
        audits.add(entry)
        onAudit(entry)
        return PortInvokeProtocol.Outcome.Ok(
            buildJsonObject {
                put("appended", true)
                put("entries", ledger.size)
            },
        )
    }

    /** 内存台账快照（测试与诚实边界核对用；不落盘、不进真库）。 */
    fun ledger(): List<String> = synchronized(ledger) { ledger.toList() }

    /** 审计快照：允许与拒绝都在内。 */
    fun auditLog(): List<AuditEntry> = synchronized(audits) { audits.toList() }
}
