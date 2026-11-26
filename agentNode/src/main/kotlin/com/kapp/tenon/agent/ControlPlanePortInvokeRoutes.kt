// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import com.kapp.tenon.agent.plugins.PluginTokenGate.PortCaller
import com.kapp.tenon.agent.plugins.PortInvokeProtocol
import com.kapp.tenon.agent.plugins.PortInvokeProtocol.Outcome
import com.kapp.tenon.agent.plugins.PortInvokeProtocol.Parsed
import com.sun.net.httpserver.HttpExchange

/**
 * P3-FOUNDATION 宿主 port-invoke 路由资源（与 [ControlPlanePluginGateway] 同包、同一网关层）。
 *
 * 放在独立文件而不是继续塞进 `ControlPlanePluginGateway.kt`，是因为控制面文件有 800 行硬门禁
 * （`ControlPlaneRouteSplitTest.everyControlPlaneFileStaysUnderTheLineBudget`）——按资源再切一刀
 * 是仓库明写的纪律，不是这次为了过门禁的权宜。
 *
 * 与 register/unregister 不同，这条路由**不是**「排在 authorized 之前」的特例：分发器里它排在
 * `authorized()` 之后，这里又过一遍插件 token（不另造鉴权体系）。双锁只挡在解析之前；信封
 * 校验与端口解析全在 [PortInvokeProtocol] / 端口注册表，本处理器
 * 不拼第二份字段清单、不注册生产端口。
 *
 * ## 调用方身份只从鉴权上下文来
 *
 * 注册回执签发的 per-plugin token 经同一 Bearer 槽进入 [PluginTokenGate.resolvePortCaller]，
 * 解析出真实 pluginId 后才去台账取该插件 manifest 的 `ports`（端口白名单）与写范围索引
 * （受控写）。**绝不从请求 args 读 pluginId** —— args 是端口入参、可伪造；信封字段集封闭，
 * 也不给信封加身份字段。只持共享 token 的旧插件走兼容降级（无身份、不享受 per-plugin 检查）。
 */
internal fun ControlPlane.pluginPortInvoke(exchange: HttpExchange) {
    // 先读原始体、尽力回显 callId：鉴权失败发生在完整信封解析之前，但契约要求响应 callId
    // 与请求同值（幂等/取消关联）。不解析、不执行任何端口逻辑，只取一个关联 id。
    //
    // P1-3：这里**排在鉴权之前**，所以读必须是**有界**的 —— 旧写法 `readBytes()` 整段
    // 入堆，本机任意进程不需要插件 token 就能用超大 POST 打 OOM。与 JSON 路由 / webhook
    // 共用同一份 readBoundedBody，超限同码 413；鉴权顺序不动（保住 callId 回显契约）。
    val bytes = readBoundedBody(exchange.requestBody, MAX_JSON_BODY_BYTES)
    if (bytes == null) {
        respond(
            exchange, 413,
            errorJson("payload-too-large", "request body exceeds " + MAX_JSON_BODY_BYTES + " bytes"),
        )
        return
    }
    val raw = bytes.decodeToString()
    val echoId = PortInvokeProtocol.echoCallId(raw)
    if (!pluginTokenGate.isConfigured()) {
        respond(
            exchange, 401,
            PortInvokeProtocol.errorResponse(
                echoId, PortInvokeProtocol.UNAUTHORIZED,
                "plugin token is not configured: set TENON_PLUGIN_TOKEN (fail-closed by design)",
            ),
        )
        return
    }
    val caller = pluginTokenGate.resolvePortCaller(presentedPluginToken(exchange))
    if (caller is PortCaller.Rejected) {
        respond(
            exchange, 401,
            PortInvokeProtocol.errorResponse(
                echoId, PortInvokeProtocol.UNAUTHORIZED,
                "port-invoke requires a valid plugin token: shared TENON_PLUGIN_TOKEN or the " +
                    "per-plugin token issued in the register receipt (Bearer / X-Tenon-Token)",
            ),
        )
        return
    }
    when (val parsed = PortInvokeProtocol.parse(raw)) {
        is Parsed.Rejection -> respond(
            exchange, 400,
            PortInvokeProtocol.errorResponse(parsed.callIdForEcho, parsed.code, parsed.message),
        )
        is Parsed.Request -> {
            // 身份 → 白名单 / scope 索引：Identified 才取台账；LegacyShared 明确降级为 null，
            // 保持既有插件的调用路径（受控写端口生产未挂，故不回退任何现存能力）。
            val callerPluginId: String?
            val identityDeclaredPorts: Set<String>?
            when (caller) {
                is PortCaller.Identified -> {
                    val entry = plugins.get(caller.pluginId)
                    if (entry == null) {
                        respond(
                            exchange, 401,
                            PortInvokeProtocol.errorResponse(
                                parsed.callId, PortInvokeProtocol.UNAUTHORIZED,
                                "per-plugin token resolves to plugin \"" + caller.pluginId +
                                    "\" which is no longer registered (fail-closed)",
                            ),
                        )
                        return
                    }
                    callerPluginId = caller.pluginId
                    identityDeclaredPorts = entry.manifest.ports.toSet()
                }
                is PortCaller.LegacyShared -> {
                    callerPluginId = null
                    identityDeclaredPorts = null
                }
                is PortCaller.Rejected -> return // 上面已答 401，sealed 穷尽只是编译期收口
            }
            // 测试装配的显式接缝优先；生产默认 null，白名单/身份完全来自上面解析结果。
            val declared = portCallerDeclaredPortsOf?.invoke(exchange) ?: identityDeclaredPorts
            when (val outcome = portRegistry.invoke(parsed, declared, callerPluginId)) {
                is Outcome.Ok -> respond(exchange, 200, PortInvokeProtocol.okResponse(parsed.callId, outcome.result))
                is Outcome.Error -> respond(
                    exchange, 400,
                    PortInvokeProtocol.errorResponse(parsed.callId, outcome.code, outcome.message),
                )
            }
        }
    }
}
