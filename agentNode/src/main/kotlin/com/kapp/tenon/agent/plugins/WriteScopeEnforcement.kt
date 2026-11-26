// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.OsSandboxGuard

/**
 * 插件写权限的**能力判定与如实记账**（P3-FOUNDATION 第 4 步）。
 *
 * 能力探测复用 [OsSandboxGuard.probe]，不另造一套。判据只有一条：能不能真正做路径级写隔离。
 * - macOS / seatbelt + 声明了 worktree → `path-enforced`（profile 写 deny file-write* + subpath 放行）；
 * - Linux / unshare（只隔离网络）或探活失败 → `network-only`，**如实标注未强制路径隔离**并 warn；
 * - 没有声明 worktree 范围 → 即使有 seatbelt 能力也不强行称「已强制」（没有可限制的路径）。
 *
 * Linux / unavailable 不是 error 拦死——原 Kotlin 插件本就没有路径隔离——但必须在注册/派单时
 * 记录 [Decision.writeEnforcement] 并 warn。绝不把 network-only 记成假绿。
 */
object WriteScopeEnforcement {

    data class Decision(
        /** 机器可读：`path-enforced` 或 `network-only`（取值来自 spec 投影）。 */
        val writeEnforcement: String,
        /** 是否真的对插件进程做了路径级写限制（只有 seatbelt + worktree 声明才为 true）。 */
        val pathRestricted: Boolean,
        /** 探测到的能力种类（SEATBELT / UNSHARE / UNAVAILABLE）。 */
        val capability: String,
        /** 未强制时的 warn 文案；已强制为 null。 */
        val warning: String?,
    ) {
        val isNetworkOnly: Boolean get() = writeEnforcement == WriteScopeProtocol.networkOnlyValue
    }

    /** 在途记账：pluginId → 最近一次派单的强制决策（宿主侧内存台账，不碰真库）。 */
    private val recorded = java.util.concurrent.ConcurrentHashMap<String, Decision>()

    fun decide(probe: OsSandboxGuard.ProbeResult, scope: PluginWriteScope?): Decision = when (probe) {
        is OsSandboxGuard.ProbeResult.Available -> when (probe.kind) {
            OsSandboxGuard.Kind.SEATBELT ->
                if (scope?.worktreeOnly == true) {
                    Decision(WriteScopeProtocol.pathEnforcedValue, true, "SEATBELT", null)
                } else {
                    networkOnly("SEATBELT", "no worktree-only scope declared; nothing to path-restrict")
                }
            OsSandboxGuard.Kind.UNSHARE ->
                networkOnly("UNSHARE", "Linux unshare isolates the network only; no OS path-level write isolation")
        }
        is OsSandboxGuard.ProbeResult.Unavailable ->
            networkOnly("UNAVAILABLE", "sandbox probe unavailable: " + probe.reason)
    }

    private fun networkOnly(capability: String, why: String): Decision = Decision(
        writeEnforcement = WriteScopeProtocol.networkOnlyValue,
        pathRestricted = false,
        capability = capability,
        warning = "writeEnforcement=network-only ($capability): $why — plugin writes are NOT OS-path-restricted " +
            "(honest status, not an error: the original Kotlin plugin had no path isolation either)",
    )

    /** 注册/派单时调用：记录决策；network-only 时把 warn 交给宿主日志，不抛错拦死。 */
    fun record(pluginId: String, probe: OsSandboxGuard.ProbeResult, scope: PluginWriteScope?, warn: (String) -> Unit): Decision {
        val decision = decide(probe, scope)
        recorded[pluginId] = decision
        decision.warning?.let(warn)
        return decision
    }

    fun recorded(pluginId: String): Decision? = recorded[pluginId]

    /** 仅供测试隔离：清空在途记账。 */
    fun clear() = recorded.clear()
}
