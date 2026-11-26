// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.util.concurrent.ConcurrentHashMap

/** 端口处理器抛出的可预期执行失败：映射为 spec 的 PORT_EXECUTION_FAILED，不伪装成成功。 */
class PortExecutionException(message: String) : Exception(message)

/**
 * 宿主端口注册表 + 代理面。
 *
 * **本步只注册测试端口**（`echo` / `ping` / `sum`），供 port-invoke 往返对拍。生产端口
 * `runTask` / `runGateChecks` / `autoMergeDecider` 以及任何写端口**一律不注册**——
 * 生产端口待灰度授权才注册。野端口（未声明/未注册）在 [invoke] 里 fail-closed 返回
 * `PORT_NOT_DECLARED`；[registerTestPort] 还硬性拒绝 spec 点名的高危写端口名。
 *
 * callId 记录在在途表 [inFlight]：取消按 callId 关联（[cancel] → `CANCELLED`）；端口真正
 * 跑过超时预算 [PortInvokeProtocol.Parsed.Request.timeoutMs] 走 `TIMEOUT`。
 *
 * ## 诚实边界：超时不是「真超时」
 *
 * handler 是同步 `(JsonObject) -> JsonObject`，跑在调用方线程上，**没有任何中断点**。
 * 这里的 `elapsedMs > timeoutMs` 只能在 handler 返回**之后**判负——它守住的是「超预算的
 * 结果绝不当成功返回」（fail-closed），不是「到点掐断一个卡住的 handler」。真超时要把
 * handler 改成 suspend / 独立协程并定义跨进程取消语义，那是契约改动，不在本步授权。
 *
 * 幂等的最小正确解：在途期间同 callId 重入落 `BAD_REQUEST`；完成后在途条目即移除。spec
 * `callId.idempotency = PLUGIN_GENERATED_UNIQUE` 要求插件自己生成唯一 id，所以「已完成
 * callId 永久去重」既不是契约要求，也需要另一张有界回执表 + 语义裁决，不做。
 *
 * @param elapsedNanos 单调时钟，测试可注入确定值模拟“端口跑超预算”，不靠固定 delay 赌时序。
 */
class PluginPortRegistry(
    private val elapsedNanos: () -> Long = { System.nanoTime() },
) {

    private data class CallRecord(val callId: String, @Volatile var cancelled: Boolean = false)

    private val handlers = ConcurrentHashMap<String, (JsonObject) -> JsonObject>()
    /** 受控写端口单独装：handler 第一参是宿主鉴权解析出的 pluginId，绝不接受 args 自报身份。 */
    private val controlledWriteHandlers = ConcurrentHashMap<String, (String, JsonObject) -> JsonObject>()
    private val inFlight = ConcurrentHashMap<String, CallRecord>()
    private val cancelledCallIds = ConcurrentHashMap.newKeySet<String>()

    init {
        registerTestPort("ping") {
            buildJsonObject { put("pong", true) }
        }
        registerTestPort("echo") { args ->
            buildJsonObject { put("echo", args) }
        }
        registerTestPort("sum") { args ->
            val a = (args["a"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
                ?: throw PortExecutionException("sum requires integer 'a'")
            val b = (args["b"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
                ?: throw PortExecutionException("sum requires integer 'b'")
            buildJsonObject { put("sum", a + b) }
        }
    }

    /** 只登记测试端口；spec 点名的高危写端口即便被显式要求登记也拒（不越权）。 */
    fun registerTestPort(name: String, handler: (JsonObject) -> JsonObject) {
        require(name.isNotBlank()) { "port name must not be blank" }
        require(name !in PortInvokeProtocol.forbiddenPorts) {
            "FORBIDDEN_DIRECT_PLUGIN_INVOKE: $name must never be registered on the port-invoke surface"
        }
        handlers[name] = handler
    }

    /**
     * 注册**最小受控写代理端口**（本步只有一个 `appendLedger`，写内存台账）。默认构造器不调用它，
     * 因此既有「只注册 echo/ping/sum」的断言不变；只有显式装配代理面的宿主才拿到受控写能力。
     * 注册同样守 fail-closed：受控写端口名不得落在 spec 点名的高危清单里。
     *
     * ## 调用方 pluginId 只从宿主鉴权上下文来，绝不从 args 读
     *
     * 受控写 handler 的首参是 [invoke] 传入的 `callerPluginId`——它来自注册签发的 per-plugin
     * token → pluginId 映射（见 `ControlPlanePortInvokeRoutes`）。旧实现从 `args["pluginId"]`
     * 取身份，等于插件自报「我是谁」、能借他人 writeScope；那条路径已删除。`args` 仍只提供
     * `targetRoot` / `payload` 等端口入参。没有权威身份时 [invoke] 直接 fail-closed，不执行。
     *
     * 诚实边界：受控写端口**只在测试装配、生产未挂**；本项修的是潜伏缺陷，不宣称生产写已开放。
     */
    fun registerControlledWritePort(proxy: HostEffectProxy) {
        WriteScopeProtocol.assertNoOverlapWithForbiddenPorts()
        WriteScopeProtocol.controlledWritePorts.forEach { port ->
            require(port !in PortInvokeProtocol.forbiddenPorts) {
                "FORBIDDEN_DIRECT_PLUGIN_INVOKE: controlled write port $port is also a high-risk write port"
            }
            require(!handlers.containsKey(port)) { "controlled write port $port collides with a registered port" }
            controlledWriteHandlers[port] = { pluginId, args ->
                val targetRoot = (args["targetRoot"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                    ?: throw PortExecutionException("controlled write requires a 'targetRoot' symbol")
                val payload = (args["payload"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
                when (val outcome = proxy.request(pluginId, port, targetRoot, payload)) {
                    is PortInvokeProtocol.Outcome.Ok -> outcome.result
                    is PortInvokeProtocol.Outcome.Error ->
                        throw PortExecutionException("CONTROLLED_WRITE_DENIED: " + outcome.message)
                }
            }
        }
    }

    /** 当前已注册端口——供对拍与诚实边界核对（本步只应是测试端口 + 显式装配的受控写端口）。 */
    fun declaredPorts(): Set<String> = handlers.keys + controlledWriteHandlers.keys

    fun isInFlight(callId: String): Boolean = inFlight.containsKey(callId)

    /** 按 callId 取消：在途则翻它自己的记录；预先取消则记入一次性集合，下次调用即 CANCELLED。 */
    fun cancel(callId: String): Boolean {
        inFlight[callId]?.cancelled = true
        cancelledCallIds.add(callId)
        return true
    }

    /**
     * 端口调用的唯一入口：白名单 / 在途 / 取消 / 超时 / 执行失败均 fail-closed。
     *
     * [callerDeclaredPorts] 是**调用方 manifest 声明的端口白名单**（spec
     * `manifestPorts.undeclaredPolicy = REJECT_FAIL_CLOSED` 的运行期执行点）。非 null 时，
     * 任何不在该集合里的端口一律 `PORT_NOT_DECLARED`，即便 handler 已注册也不执行。
     * [callerPluginId] 是宿主鉴权解析出的真实调用方 id，只供受控写端口取 writeScope；
     * null（共享 token 兼容路径）时受控写 fail-closed，绝不退回 `args` 自报身份。
     *
     * 两个参数都来自鉴权上下文，不是请求内容：上层从 per-plugin token → pluginId 映射解析，
     * 再按台账取该插件 manifest。往请求信封加 pluginId 属于协议改动（三栈 parity 会被破坏），
     * 从 args 读则是让插件给自己授权——两条都不做。
     */
    fun invoke(
        request: PortInvokeProtocol.Parsed.Request,
        callerDeclaredPorts: Set<String>? = null,
        callerPluginId: String? = null,
    ): PortInvokeProtocol.Outcome {
        val callId = request.callId
        // 高危写端口的**运行期**硬拒（双保险）：解析层 parse() 已拒一次、注册层 registerTestPort 已拒
        // 一次，这里再对「手构的 Parsed.Request / 未来误注册的 handler」收口。即便端口名被注册，
        // 只要它落在 spec 点名的高危清单里，宿主这一层就不给任何执行机会（fail-closed）。
        if (request.port in PortInvokeProtocol.forbiddenPorts) {
            return PortInvokeProtocol.Outcome.Error(
                PortInvokeProtocol.BAD_REQUEST,
                "FORBIDDEN_DIRECT_PLUGIN_INVOKE at host route layer: port ${request.port} is a high-risk write port; " +
                    "host proxy only (double insurance: register-time + invoke-time)",
            )
        }
        if (callerDeclaredPorts != null && request.port !in callerDeclaredPorts) {
            return PortInvokeProtocol.Outcome.Error(
                PortInvokeProtocol.PORT_NOT_DECLARED,
                "port ${request.port} is not declared in the caller's manifest ports (REJECT_FAIL_CLOSED)",
            )
        }
        if (cancelledCallIds.remove(callId)) {
            return PortInvokeProtocol.Outcome.Error(PortInvokeProtocol.CANCELLED, "call $callId was cancelled")
        }
        val record = CallRecord(callId)
        if (inFlight.putIfAbsent(callId, record) != null) {
            return PortInvokeProtocol.Outcome.Error(
                PortInvokeProtocol.BAD_REQUEST,
                "callId $callId is already in flight (plugin-generated callIds must be unique)",
            )
        }
        // P1-2 取消竞态收口：cancel 可能正好落在上面 set.remove 之后、这次 putIfAbsent 之前——
        // 那时 inFlight 还没有条目，cancel 翻不到在途标志，只写进了 set。插入后再查一次 set，
        // 消费掉这次取消并撤掉刚插入的在途条目：取消标志在「插入前」与「插入后」都可见，
        // 那次 cancel 绝不会被执行掉。
        if (cancelledCallIds.remove(callId)) {
            inFlight.remove(callId, record)
            return PortInvokeProtocol.Outcome.Error(PortInvokeProtocol.CANCELLED, "call $callId was cancelled")
        }
        val started = elapsedNanos()
        try {
            if (record.cancelled) {
                return PortInvokeProtocol.Outcome.Error(PortInvokeProtocol.CANCELLED, "call $callId was cancelled")
            }
            val result = try {
                val controlled = controlledWriteHandlers[request.port]
                if (controlled != null) {
                    // 受控写：scope 索引必须是宿主鉴权解析出的 id。args 里哪怕塞了别人的
                    // pluginId 也不读；无身份则整条 fail-closed（不是退回自报身份）。
                    val pluginId = callerPluginId?.takeIf { it.isNotBlank() }
                        ?: return PortInvokeProtocol.Outcome.Error(
                            PortInvokeProtocol.UNAUTHORIZED,
                            "controlled write requires a host-resolved caller pluginId; " +
                                "self-reported args pluginId is never accepted (fail-closed)",
                        )
                    controlled(pluginId, request.args)
                } else {
                    val handler = handlers[request.port]
                        ?: return PortInvokeProtocol.Outcome.Error(
                            PortInvokeProtocol.PORT_NOT_DECLARED,
                            "port ${request.port} is not declared/registered on this host (only test ports this step)",
                        )
                    handler(request.args)
                }
            } catch (e: PortExecutionException) {
                return PortInvokeProtocol.Outcome.Error(
                    PortInvokeProtocol.PORT_EXECUTION_FAILED,
                    e.message ?: "port execution failed",
                )
            }
            if (record.cancelled) {
                return PortInvokeProtocol.Outcome.Error(PortInvokeProtocol.CANCELLED, "call $callId was cancelled")
            }
            val elapsedMs = (elapsedNanos() - started) / 1_000_000L
            if (elapsedMs > request.timeoutMs) {
                return PortInvokeProtocol.Outcome.Error(
                    PortInvokeProtocol.TIMEOUT,
                    "port ${request.port} exceeded timeoutMs=${request.timeoutMs} (elapsed ${elapsedMs}ms)",
                )
            }
            // 最后一次在途标志检查：cancel 若落在超时判定之后、返回之前，仍按 CANCELLED 收口，
            // 不给「取消已生效却返回成功」留缝。同步 handler 仍无法被真中断（见类 KDoc）。
            if (record.cancelled) {
                return PortInvokeProtocol.Outcome.Error(PortInvokeProtocol.CANCELLED, "call $callId was cancelled")
            }
            return PortInvokeProtocol.Outcome.Ok(result)
        } finally {
            inFlight.remove(callId, record)
        }
    }
}
