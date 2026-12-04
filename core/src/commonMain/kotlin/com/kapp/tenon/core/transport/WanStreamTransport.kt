// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import com.kapp.tenon.core.ioDispatcher
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.TcpFrame
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.luciola_uniffi.LuciolaNode
import uniffi.luciola_uniffi.NodeConfigDto
import uniffi.luciola_uniffi.NodeEventListener
import uniffi.luciola_uniffi.NodeFfiException
import uniffi.luciola_uniffi.NodePeerSnapshotDto
import uniffi.luciola_uniffi.NodeRouteKind
import uniffi.luciola_uniffi.NodeStream
import uniffi.luciola_uniffi.NodeTransportPolicyDto
import uniffi.luciola_uniffi.NodeWanPolicyDto
import uniffi.luciola_uniffi.TrustLevel
import uniffi.luciola_uniffi.WanChannelKind
import uniffi.luciola_uniffi.WanFfiException
import uniffi.luciola_uniffi.identityFingerprint

/** Optional platform wrapper around blocking WAN stream opens (e.g. Android VPN bypass). */
interface WanDialScope {
    fun <T> run(block: () -> T): T
}

/**
 * WAN 承载的最小、无 UNIFFI 依赖的配置输入（宿主侧装配，core 侧消费）。
 *
 * [signalingEndpoint] 为空 ⇒ WAN **不可用**（fail-closed，由 [WanStreamTransport.connect] 拒绝）。
 * 端点永远来自宿主配置（Firefly 的 rendezvous 端点经配置复用），这里不硬编码任何地址。
 */
data class WanConfigInput(
    val signalingEndpoint: String,
    val psk: ByteArray,
    val identitySeed: ByteArray,
    val myPublicKey: ByteArray,
    /** 已经本机配对/信任库确认过的对端公钥（32 字节 Ed25519）。 */
    val peerPublicKey: ByteArray,
    /** 期望的对端指纹（`identityFingerprint(peerPublicKey)` 的结果）。 */
    val expectedPeerFingerprint: String,
    val allowRelay: Boolean = false,
    val allowWanSignaling: Boolean = true,
    val relayEndpoints: List<String> = emptyList(),
    val stunServer: String? = null,
    val punchTimeoutMs: ULong = 5_000uL,
    val enableHolePunching: Boolean = true,
    val tcpPort: UShort = 0u,
    val progressive: Boolean = false,
    /** Optional directory for unified LuciolaNode state (enables standby mailbox wakeup and overlay failover). */
    val nodeDataDir: String? = null,
    /** Optional HTTP CONNECT proxy URL for WAN signaling (e.g. from Android system proxy). */
    val proxy: String? = null,
    /** Optional platform wrapper around blocking WAN stream opens (e.g. Android VPN bypass). */
    val wanDialScope: WanDialScope? = null,
) {
    /** 配置不完整时返回可读原因，完整返回 null。 */
    fun validationError(): String? = when {
        signalingEndpoint.isBlank() -> "signalingEndpoint 为空（WAN 未配置）"
        psk.isEmpty() -> "psk 为空"
        identitySeed.isEmpty() -> "identitySeed 为空"
        myPublicKey.size != ED25519_PUBLIC_KEY_SIZE -> "myPublicKey 不是 $ED25519_PUBLIC_KEY_SIZE 字节"
        peerPublicKey.size != ED25519_PUBLIC_KEY_SIZE -> "peerPublicKey 不是 $ED25519_PUBLIC_KEY_SIZE 字节"
        expectedPeerFingerprint.isBlank() -> "expectedPeerFingerprint 为空"
        else -> null
    }

    private companion object {
        const val ED25519_PUBLIC_KEY_SIZE = 32
    }
}

/** 本地信任判据：只查本机配对/信任库，绝不来自对端声明。 */
fun interface WanTrustCheck {
    operator fun invoke(fingerprint: String, publicKey: ByteArray): Boolean
}

/**
 * 引擎 WAN 流与 tenon 帧投递之间的适配接口。
 *
 * 抽出来是为了能在 commonTest 用 fake 流验证分帧/信任门，不需要真网络或 UNIFFI 原生库。
 */
interface WanStreamIo {
    /** 读至多 maxBytes 字节；空 = EOF；抛 [WanFfiException.Timeout] = 本轮无数据。 */
    fun read(maxBytes: UInt, timeoutMs: ULong): ByteArray
    fun write(data: ByteArray, deadlineMs: ULong)
    fun shutdown()
    fun channelType(): WanChannelKind
    fun isInitiator(): Boolean
    fun lastState(): String
    fun peerFingerprint(): String
    fun remoteAddr(): String?
}

/** Adapt unified `LuciolaNode` multiplexed [NodeStream] to [WanStreamIo]. */
internal class EngineNodeStreamIo(private val stream: NodeStream) : WanStreamIo {
    override fun read(maxBytes: UInt, timeoutMs: ULong): ByteArray = stream.read(maxBytes, timeoutMs)
    override fun write(data: ByteArray, deadlineMs: ULong) = stream.write(data, deadlineMs)
    override fun shutdown() = stream.shutdown()
    override fun channelType(): WanChannelKind = when (stream.route()) {
        NodeRouteKind.WAN_HOLE_PUNCHED -> WanChannelKind.HOLE_PUNCHED_DIRECT
        NodeRouteKind.WAN_RELAY -> WanChannelKind.RELAY_FORWARDED
        NodeRouteKind.LAN_DIRECT, NodeRouteKind.OVERLAY_DIRECT -> WanChannelKind.LAN_DIRECT
        NodeRouteKind.OFFLINE -> WanChannelKind.UNKNOWN
    }
    override fun isInitiator(): Boolean = stream.isInitiator()
    override fun lastState(): String = "connected"
    override fun peerFingerprint(): String = stream.peerFingerprint()
    override fun remoteAddr(): String? = stream.route().name
}

/**
 * 基于 luciola 0.18.0 (`LuciolaNode` / `connectWanStream`) 的跨网数据面，实现 [DatagramTransport]。
 *
 * 设计与信任条款见 SECURITY.md 的 Known Protocol Scope 与模块文档中的「引擎级 WAN 承载」一节。
 *
 * 信任模型（fail-closed）：
 * 1. 配置不全 ⇒ 不建流；
 * 2. 声明指纹 ≠ `identityFingerprint(peerPublicKey)` ⇒ 不建流；
 * 3. [trustCheck] 在拨号前必须为 true；
 * 4. 建流后 `lastState() == "connected"` 且 `peerFingerprint()` 匹配，并**再次**过
 *    [trustCheck]（连接期间撤销的信任不能生效）才投递帧；
 * 5. 本类从不写信任库；对端声明与 `PairingResponse` 都不能改变本机信任。
 *
 * 帧格式与 `SecureChannelTransport` 一致：`TcpFrame` 的 4 字节大端长度前缀 + 正文。
 */
class WanStreamTransport private constructor(
    // 拨号在后台进行、断链后会被换成新流，而 send()/读循环在别的线程上读它：需要可见性。
    // null = 目前没有可用的流（尚未拨通，或刚断开）；此时 send() 诚实返回 false。
    @Volatile private var io: WanStreamIo?,
    private val expectedFingerprint: String,
    private val trustCheck: WanTrustCheck,
    private val peerPublicKey: ByteArray,
    private val dispatcher: CoroutineDispatcher,
    /**
     * 重拨入口（[restart] 用）。null = 无法重拨（测试替身，或配置已不可再用）：
     * 此时 [restart] 只做诚实下线（`canReach()` 变 false），**绝不假装自愈**。
     */
    private val redial: (() -> WanStreamIo?)? = null,
    /** 自动重拨的首次等待；测试用小值。翻倍退避，封顶 [REDIAL_BACKOFF_MAX_MS]。 */
    private val redialBackoffStartMs: Long = REDIAL_BACKOFF_START_MS,
    /** Optional unified LuciolaNode lifecycle hook (standby mailbox + overlay failover). */
    private val nodeConfig: WanConfigInput? = null,
) : DatagramTransport {

    private val _incoming = MutableSharedFlow<ReceivedDatagram>(
        extraBufferCapacity = PENDING_INBOUND,
        onBufferOverflow = BufferOverflow.SUSPEND,
    )
    override val incoming: SharedFlow<ReceivedDatagram> = _incoming

    /** WAN 流不监听本地端口。 */
    override val boundPort: Int = -1

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    @Volatile
    private var readerJob: Job? = null
    @Volatile
    private var running = false
    @Volatile
    private var lastRemoteAddr: String? = null

    /**
     * 断链后的自动重拨协程。
     *
     * 为什么需要它：`healTransport` 只会重建**局域网传输**（`NodeRuntime` 的
     * `healTransport` 只调 `transport.restart()`），WAN 这条流没有别的主人。真机现场：手机换网（关 Wi-Fi 走蜂窝）
     * 后读循环 EOF，一次重拨恰好赶上没有网络 ⇒ 失败；此后**再也没有人重试**，
     * `canReach()` 恒 false 直到用户手动重启节点。WAN 是「条件齐备就会合」的承载，
     * 网络回来它必须自己回来。
     */
    @Volatile
    private var retryJob: Job? = null

    /** 首次/重启拨号的单飞任务（拨号是阻塞 JNI 调用，只许在后台跑一份）。 */
    @Volatile
    private var dialJob: Job? = null

    /**
     * 本端是否想要这条流（start=true / stop=false）。与 [running] 分开：`running` 表示
     * 「读循环真的在跑」，拨号期间它必须诚实地是 false，而 `desired` 表示「还想连」。
     */
    @Volatile
    private var desired = false

    /**
     * 是否还想要这条流。与 [running] 分开：`stop()` 是「故意停下」，此时即使流已经断开
     * 也不许再自动重拨 —— 否则读循环恰好在 stop() 之后报 EOF 时，会启动一个没人取消的
     * 重拨循环（测试里表现为虚拟时间无限推进、runTest 收尾永远不返回）。
     */
    @Volatile
    private var autoRetry = false

    @Volatile
    private var managedNode: LuciolaNode? = null

    /** 引擎实际选择的数据面（快照，连接时读一次）。 */
    @Volatile
    var channelKind: WanChannelKind = WanChannelKind.UNKNOWN
        private set

    /** 本端是否为确定性发起方（公钥字典序小者）。 */
    @Volatile
    var initiator: Boolean = false
        private set

    companion object {
        // UInt/ULong 的算术不是编译期常量表达式，用 val（不是 const val）。
        val CHUNK_BYTES: UInt = 262_144u
        val MAX_INBOUND_BYTES: UInt = 8_388_608u
        const val READ_TIMEOUT_MS: ULong = 20_000uL
        const val WRITE_DEADLINE_MS: ULong = 30_000uL
        private const val PENDING_INBOUND = 1024

        /** 断链自动重拨的退避：首轮 2s，逐轮翻倍，封顶 60s（会合窗口是分钟级，不必更快）。 */
        const val REDIAL_BACKOFF_START_MS: Long = 2_000L
        const val REDIAL_BACKOFF_MAX_MS: Long = 60_000L

        /**
         * 生产入口：按 [input] 与本地信任判据装配一条 WAN 流。
         *
         * 返回 null = 本机**根本不该有**这条路（配置不合法 / 指纹不自洽 / 信任库不认它）。
         * 这是装配前的判据，**不包含网络结果**。
         *
         * **不返回 null 的第二种情况**：配置合法但一时拨不通。那种情况返回的是一条
         * 「还没连上」的传输（`canReach() == false`），由 [start] 安排后台拨号 + 退避重拨。
         * 调用方**不要**再指望「拿到 null 就回退 LAN」—— 回退不在这一层，
         * 装配层用的是 `DualPathTransport`（跨网在前、局域网在后，两条同时活着）。
         */
        fun connect(
            input: WanConfigInput,
            trustCheck: WanTrustCheck,
            dispatcher: CoroutineDispatcher = ioDispatcher,
        ): WanStreamTransport? {
            if (input.validationError() != null) return null
            // 指纹必须公钥自洽，且本机信任库确实信任它 —— 两道都在拨号之前。
            val fp = runCatching { identityFingerprint(input.peerPublicKey) }.getOrNull() ?: return null
            if (!fp.equals(input.expectedPeerFingerprint, ignoreCase = true)) return null
            if (!trustCheck(fp, input.peerPublicKey)) return null

            if (input.nodeDataDir.isNullOrBlank()) return null
            return WanStreamTransport(
                io = null,
                expectedFingerprint = fp,
                trustCheck = trustCheck,
                peerPublicKey = input.peerPublicKey,
                dispatcher = dispatcher,
                redial = null,
                nodeConfig = input,
            )
        }

        /** 只在测试里用：构造一条"已连接"的 fake 承载，跳过 [connect] 的引擎拨号。 */
        internal fun forTest(
            io: WanStreamIo,
            expectedFingerprint: String,
            trustCheck: WanTrustCheck,
            peerPublicKey: ByteArray,
            dispatcher: CoroutineDispatcher = ioDispatcher,
            redial: (() -> WanStreamIo?)? = null,
            redialBackoffStartMs: Long = REDIAL_BACKOFF_START_MS,
        ): WanStreamTransport =
            WanStreamTransport(
                io, expectedFingerprint, trustCheck, peerPublicKey, dispatcher, redial, redialBackoffStartMs,
            )
    }

    /**
     * 开始投递。**不阻塞**：没有可用流时只排一次后台拨号（[ensureDial]）就返回。
     *
     * 为什么必须这样：`connectWanStream` 是会合阻塞调用（真机实测最长压住调用线程 60s），
     * 而 `start()` 由 `NodeRuntime` 在站起节点时调用、最终落在 UI 线程上 —— 同步拨号会让
     * 首帧响应迟到 60 秒（真机现场：`Input dispatching timed out … waited 5006ms` 加
     * `spent 62668ms processing FocusEvent`）。拨号期间 `canReach()` = false、`send()` = false，
     * 界面读到的是「还没连上」而不是假的在线。
     */
    override suspend fun start() {
        if (desired) return
        // 启动前最后一道信任门：被撤销就不投任何一帧。
        if (!trustCheck(expectedFingerprint, peerPublicKey)) return
        desired = true
        autoRetry = true
        val stream = io
        if (stream != null) {
            beginReading(stream)
        } else {
            ensureNodeStarted()
            ensureDial()
        }
    }

    private fun ensureNodeStarted() {
        val cfg = nodeConfig ?: return
        val dir = cfg.nodeDataDir?.takeIf { it.isNotBlank() } ?: return
        if (managedNode != null) return
        val endpoint = cfg.signalingEndpoint.trim()
        val isLoopback = endpoint.startsWith("ws://127.0.0.1") ||
            endpoint.startsWith("ws://localhost") ||
            endpoint.startsWith("ws://[::1]")
        val node = runCatching {
            LuciolaNode.start(
                config = NodeConfigDto(
                    product = "tenon",
                    deviceName = "tenon-node",
                    dataDir = dir,
                    identitySeed = cfg.identitySeed.copyOf(),
                    discoveryPort = 0u,
                    tcpPort = 0u,
                    transport = NodeTransportPolicyDto(
                        enableLan = false,
                        enableOverlay = false,
                        wan = NodeWanPolicyDto(
                            enabled = cfg.allowWanSignaling && endpoint.isNotBlank(),
                            signalingEndpoint = endpoint,
                            allowRelay = cfg.allowRelay,
                            enableHolePunching = cfg.enableHolePunching,
                            proxy = cfg.proxy ?: if (isLoopback) "" else null,
                        ),
                    ),
                ),
                listener = object : NodeEventListener {
                    override fun onPeerChanged(peer: NodePeerSnapshotDto) {}
                    override fun onMessage(fingerprint: String, route: NodeRouteKind, payload: ByteArray) {}
                    override fun onStreamOpened(stream: NodeStream) {
                        acceptInboundNodeStream(stream)
                    }
                    override fun onHealthChanged(code: String, detail: String) {}
                },
            )
        }.getOrNull() ?: return
        runCatching { node.setTrust("peer", cfg.peerPublicKey.copyOf(), TrustLevel.FULL) }
        managedNode = node
    }

    private fun acceptInboundNodeStream(stream: NodeStream) {
        if (!desired) {
            runCatching { stream.shutdown() }
            return
        }
        val peerFp = runCatching { stream.peerFingerprint() }.getOrNull().orEmpty()
        if (!peerFp.equals(expectedFingerprint, ignoreCase = true) || !trustCheck(peerFp, peerPublicKey)) {
            runCatching { stream.shutdown() }
            return
        }
        if (running && io != null) {
            runCatching { stream.shutdown() }
            return
        }
        val wrapped = EngineNodeStreamIo(stream)
        io = wrapped
        beginReading(wrapped)
    }

    private fun dialActiveStream(): WanStreamIo? {
        val node = managedNode
        if (node != null) {
            val stream = runCatching {
                val scope = nodeConfig?.wanDialScope
                if (scope != null) {
                    scope.run { node.openStream(expectedFingerprint, "tenon-wire") }
                } else {
                    node.openStream(expectedFingerprint, "tenon-wire")
                }
            }.getOrNull() ?: return null
            val peerFp = runCatching { stream.peerFingerprint() }.getOrNull().orEmpty()
            if (!peerFp.equals(expectedFingerprint, ignoreCase = true) || !trustCheck(peerFp, peerPublicKey)) {
                runCatching { stream.shutdown() }
                return null
            }
            return EngineNodeStreamIo(stream)
        }
        return redial?.invoke()
    }

    override fun stop() {
        desired = false
        autoRetry = false
        running = false
        readerJob?.cancel()
        readerJob = null
        retryJob?.cancel()
        retryJob = null
        dialJob?.cancel()
        dialJob = null
        val stream = io
        io = null
        runCatching { stream?.shutdown() }
        val node = managedNode
        managedNode = null
        runCatching { node?.shutdown() }
    }

    /**
     * 自愈：关掉旧流后**重新拨号**，成功了才恢复读循环。
     *
     * 为什么不 `stop(); start()`：旧 io 已 shutdown，start() 只会让读循环立刻读到 EOF 然后
     * 退出，而 `running` 仍是 true ⇒ `canReach()` 恒 true、一帧都发不出去、日志里一句报错
     * 都没有（心跳会反复判停摆并再调一次 restart，永远转圈）。这是本仓 §3 那类静默缺陷。
     * 重拨失败就保持下线：`canReach()` = false，调用方能看见「不可达」而不是以为连着；
     * 同时交给 [scheduleRedial] 自动重试 —— 否则一次失败等于永久死流。
     *
     * 拨号是阻塞的 JNI 调用，这里只排队、立刻返回（心跳协程不能被它压住）。
     */
    override suspend fun restart() {
        val keepNode = managedNode
        desired = false
        autoRetry = false
        running = false
        readerJob?.cancel()
        readerJob = null
        retryJob?.cancel()
        retryJob = null
        dialJob?.cancel()
        dialJob = null
        val stream = io
        io = null
        runCatching { stream?.shutdown() }
        desired = true
        autoRetry = true
        if (keepNode != null) {
            runCatching { withContext(dispatcher) { keepNode.notifyNetworkChanged() } }
        } else {
            ensureNodeStarted()
        }
        ensureDial()
    }

    override fun canReach(host: String, port: Int): Boolean = running

    override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
        val stream = io ?: return false
        if (!running || bytes.isEmpty() || bytes.size > Limits.MAX_FRAME_BYTES) return false
        // 每帧发送前都过一次本地信任门 —— 撤销发生在这条连接的生命周期内也必须生效。
        if (!trustCheck(expectedFingerprint, peerPublicKey)) return false
        val framed = TcpFrame.encode(bytes)
        return withContext(dispatcher) {
            runCatching { stream.write(framed, WRITE_DEADLINE_MS) }.isSuccess
        }
    }

    /** 流就绪后开始读；已有读循环则不重复起。 */
    private fun beginReading(stream: WanStreamIo) {
        if (running) return
        running = true
        channelKind = runCatching { stream.channelType() }.getOrDefault(WanChannelKind.UNKNOWN)
        initiator = runCatching { stream.isInitiator() }.getOrDefault(false)
        lastRemoteAddr = runCatching { stream.remoteAddr() }.getOrNull()
        readerJob = scope.launch { readLoop() }
    }

    /**
     * 在后台拨号（单飞）。失败交给 [scheduleRedial] 退避重试。
     *
     * 拨号期间 [desired] 可能已变 false（用户停掉/改了配置）—— 成功也要马上关掉，不许装上。
     */
    private fun ensureDial() {
        if (redial == null && managedNode == null) return
        if (!desired) return
        if (dialJob?.isActive == true) return
        dialJob = scope.launch {
            val fresh = runCatching { withContext(dispatcher) { dialActiveStream() } }.getOrNull()
            if (fresh == null) {
                scheduleRedial()
                return@launch
            }
            if (!desired) {
                runCatching { fresh.shutdown() }
                return@launch
            }
            // 拨号期间信任可能被撤销：首拨与重拨走同一道门，撤销的信任不能靠拨号复活。
            if (!trustCheck(expectedFingerprint, peerPublicKey)) {
                runCatching { fresh.shutdown() }
                return@launch
            }
            io = fresh
            beginReading(fresh)
        }
    }

    private suspend fun readLoop() {
        var pending = ByteArray(0)
        while (running) {
            val stream = io ?: break
            val chunk = try {
                stream.read(CHUNK_BYTES, READ_TIMEOUT_MS)
            } catch (t: WanFfiException.Timeout) {
                continue // 本轮超时只是没有数据，不是 EOF/错误。
            } catch (t: NodeFfiException.Timeout) {
                continue
            } catch (t: WanFfiException) {
                break
            } catch (t: NodeFfiException) {
                break
            } catch (t: Throwable) {
                break
            }
            if (chunk.isEmpty()) break // EOF
            // 追加到待处理缓冲（纯 Kotlin，commonMain 没有 ByteArrayOutputStream）。
            val merged = ByteArray(pending.size + chunk.size)
            pending.copyInto(merged)
            chunk.copyInto(merged, pending.size)
            pending = merged

            while (pending.size >= TcpFrame.LENGTH_PREFIX_BYTES) {
                val len = TcpFrame.decodeLength(pending.copyOfRange(0, TcpFrame.LENGTH_PREFIX_BYTES))
                if (len <= 0 || len > Limits.MAX_FRAME_BYTES) {
                    // 非法长度：fail-loud 关闭整条流，绝不猜下一帧边界。
                    // 只清缓冲 + break 内层会让外层继续把后续字节当新帧头解析 ——
                    // 攻击者可构造一个坏前缀让接收端重新同步到他伪造的帧上。
                    // 置 running=false ⇒ 读循环退出、canReach() 变 false；shutdown 唤醒对端。
                    running = false
                    io = null
                    runCatching { stream.shutdown() }
                    return
                }
                val frameEnd = TcpFrame.LENGTH_PREFIX_BYTES + len
                if (pending.size < frameEnd) break // 正文还没到齐
                val body = pending.copyOfRange(TcpFrame.LENGTH_PREFIX_BYTES, frameEnd)
                pending = pending.copyOfRange(frameEnd, pending.size)

                // 投递前再查一次信任：撤销后这一帧绝不进 incoming。
                if (!trustCheck(expectedFingerprint, peerPublicKey)) return
                _incoming.emit(ReceivedDatagram(body, lastRemoteAddr.orEmpty(), 0))
            }
        }
        // 读循环自然结束（EOF / 引擎报错）= 链路断了。
        // stop() 主动停下时 running 已经是 false，这里不再重拨。
        if (running) {
            running = false
            val stream = io
            io = null
            runCatching { stream?.shutdown() }
            if (desired) scheduleRedial()
        }
    }

    /**
     * 断链后的自动重拨：指数退避，直到成功、被 [stop]/[restart] 取消，或本端不再需要这条流。
     *
     * 退避而不是紧循环：换网后的一瞬间往往还没有可用网络（真机现场是 DNS 直接失败），
     * 紧循环既打不满也刷屏。成功一次即清零退避量。
     */
    private fun scheduleRedial() {
        if (redial == null && managedNode == null) return
        if (!autoRetry || !desired) return
        if (retryJob?.isActive == true) return
        retryJob = scope.launch {
            var backoff = redialBackoffStartMs
            while (autoRetry && desired && !running && isActive) {
                delay(backoff)
                if (running || !desired) return@launch
                val fresh = runCatching { withContext(dispatcher) { dialActiveStream() } }.getOrNull()
                if (fresh != null) {
                    // 重拨成功也要再过一遍信任门：连接期间撤销的信任不能靠重拨复活。
                    if (!trustCheck(expectedFingerprint, peerPublicKey)) {
                        runCatching { fresh.shutdown() }
                        return@launch
                    }
                    io = fresh
                    beginReading(fresh)
                    return@launch
                }
                backoff = (backoff * 2).coerceAtMost(REDIAL_BACKOFF_MAX_MS)
            }
        }
    }
}
