// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import com.kapp.tenon.core.ioDispatcher
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.TcpFrame
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.luciola_uniffi.WanChannelKind
import uniffi.luciola_uniffi.WanConfig
import uniffi.luciola_uniffi.WanDataStream
import uniffi.luciola_uniffi.WanFfiException
import uniffi.luciola_uniffi.WanRelayConfig
import uniffi.luciola_uniffi.connectWanStream
import uniffi.luciola_uniffi.identityFingerprint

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

/** 把生产 [WanDataStream] 适配成可注入的 [WanStreamIo]。 */
internal class EngineWanStreamIo(private val stream: WanDataStream) : WanStreamIo {
    override fun read(maxBytes: UInt, timeoutMs: ULong): ByteArray = stream.read(maxBytes, timeoutMs)
    override fun write(data: ByteArray, deadlineMs: ULong) = stream.write(data, deadlineMs)
    override fun shutdown() = stream.shutdown()
    override fun channelType(): WanChannelKind = stream.channelType()
    override fun isInitiator(): Boolean = stream.isInitiator()
    override fun lastState(): String = stream.lastState()
    override fun peerFingerprint(): String = stream.peerFingerprint()
    override fun remoteAddr(): String? = stream.remoteAddr()
}

/**
 * 基于 luciola 0.13.0 `connectWanStream` 的 WAN 数据面，实现 [DatagramTransport]。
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
    // restart() 会在心跳协程里换成新流，而 send()/读循环在别的线程上读它：需要可见性。
    @Volatile private var io: WanStreamIo,
    private val expectedFingerprint: String,
    private val trustCheck: WanTrustCheck,
    private val peerPublicKey: ByteArray,
    private val dispatcher: CoroutineDispatcher,
    /**
     * 重拨入口（[restart] 用）。null = 无法重拨（测试替身，或配置已不可再用）：
     * 此时 [restart] 只做诚实下线（`canReach()` 变 false），**绝不假装自愈**。
     */
    private val redial: (() -> WanStreamIo?)? = null,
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

        /**
         * 生产入口：按 [input] 与本地信任判据建立一条 WAN 流。
         *
         * 返回 null = WAN 不可用/不受信/建流失败（fail-closed，调用方继续走 LAN 路径）。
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

            val io = dial(input, fp, trustCheck) ?: return null
            return WanStreamTransport(
                io = io,
                expectedFingerprint = fp,
                trustCheck = trustCheck,
                peerPublicKey = input.peerPublicKey,
                dispatcher = dispatcher,
                // 心跳判停摆后会调 restart()：必须能真重拨，否则 WAN 一旦断链就是
                // 「canReach 恒 true + 一帧都发不出去」的静默死流（本仓最贵那类缺陷）。
                redial = { dial(input, fp, trustCheck) },
            )
        }

        /**
         * 拨一条新流并做完握手后的三道复查；任何一道不过返回 null 且关掉刚建的流。
         *
         * 抽出来是为了 [restart] 能走**同一套判据**重拨 —— 重拨绝不能比首次拨号更宽松。
         */
        private fun dial(
            input: WanConfigInput,
            fp: String,
            trustCheck: WanTrustCheck,
        ): WanStreamIo? {
            val config = WanConfig(
                signalingEndpoint = input.signalingEndpoint.trim(),
                room = "", // 空 = 引擎按钉住的公钥 + PSK + 当前 epoch 派生
                epoch = 0uL,
                psk = input.psk,
                identitySeed = input.identitySeed,
                myPublicKey = input.myPublicKey,
                peerPublicKey = input.peerPublicKey,
                relay = WanRelayConfig(
                    allowRelay = input.allowRelay,
                    allowWanSignaling = input.allowWanSignaling,
                    relayEndpoints = input.relayEndpoints,
                    connectionTimeoutMs = 5_000uL,
                ),
                stunServer = input.stunServer,
                punchTimeoutMs = input.punchTimeoutMs,
                enableHolePunching = input.enableHolePunching,
                tcpPort = input.tcpPort,
                progressive = input.progressive,
            )
            val stream = runCatching {
                connectWanStream(config, CHUNK_BYTES, MAX_INBOUND_BYTES)
            }.getOrNull() ?: return null

            // 握手后复查：连接态 + 指纹一致 + 信任仍在（撤销必须生效）。
            val connected = stream.lastState().equals("connected", ignoreCase = true)
            val peerFp = runCatching { stream.peerFingerprint() }.getOrNull().orEmpty()
            val stillTrusted = peerFp.equals(fp, ignoreCase = true) && trustCheck(peerFp, input.peerPublicKey)
            if (!connected || !stillTrusted) {
                runCatching { stream.shutdown() }
                return null
            }
            return EngineWanStreamIo(stream)
        }

        /** 只在测试里用：构造一条"已连接"的 fake 承载，跳过 [connect] 的引擎拨号。 */
        internal fun forTest(
            io: WanStreamIo,
            expectedFingerprint: String,
            trustCheck: WanTrustCheck,
            peerPublicKey: ByteArray,
            dispatcher: CoroutineDispatcher = ioDispatcher,
            redial: (() -> WanStreamIo?)? = null,
        ): WanStreamTransport =
            WanStreamTransport(io, expectedFingerprint, trustCheck, peerPublicKey, dispatcher, redial)
    }

    override suspend fun start() {
        if (running) return
        // 启动前最后一道信任门：被撤销就不投任何一帧。
        if (!trustCheck(expectedFingerprint, peerPublicKey)) return
        running = true
        channelKind = runCatching { io.channelType() }.getOrDefault(WanChannelKind.UNKNOWN)
        initiator = runCatching { io.isInitiator() }.getOrDefault(false)
        lastRemoteAddr = runCatching { io.remoteAddr() }.getOrNull()
        readerJob = scope.launch { readLoop() }
    }

    override fun stop() {
        running = false
        readerJob?.cancel()
        readerJob = null
        runCatching { io.shutdown() }
    }

    /**
     * 自愈：关掉旧流后**重新拨号**，成功了才恢复读循环。
     *
     * 为什么不 `stop(); start()`：旧 io 已 shutdown，start() 只会让读循环立刻读到 EOF 然后
     * 退出，而 `running` 仍是 true ⇒ `canReach()` 恒 true、一帧都发不出去、日志里一句报错
     * 都没有（心跳会反复判停摆并再调一次 restart，永远转圈）。这是本仓 §3 那类静默缺陷。
     * 重拨失败就保持下线：`canReach()` = false，调用方能看见「不可达」而不是以为连着。
     */
    override suspend fun restart() {
        stop()
        // 重拨是阻塞的 JNI 调用（握手最长几十秒），不能在心跳协程所在的线程上直接压着跑。
        val fresh = withContext(dispatcher) { redial?.invoke() } ?: return
        io = fresh
        start()
    }

    override fun canReach(host: String, port: Int): Boolean = running

    override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
        if (!running || bytes.isEmpty() || bytes.size > Limits.MAX_FRAME_BYTES) return false
        // 每帧发送前都过一次本地信任门 —— 撤销发生在这条连接的生命周期内也必须生效。
        if (!trustCheck(expectedFingerprint, peerPublicKey)) return false
        val framed = TcpFrame.encode(bytes)
        return withContext(dispatcher) {
            runCatching { io.write(framed, WRITE_DEADLINE_MS) }.isSuccess
        }
    }

    private suspend fun readLoop() {
        var pending = ByteArray(0)
        while (running) {
            val chunk = try {
                io.read(CHUNK_BYTES, READ_TIMEOUT_MS)
            } catch (t: WanFfiException.Timeout) {
                continue // 本轮超时只是没有数据，不是 EOF/错误。
            } catch (t: WanFfiException) {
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
                    runCatching { io.shutdown() }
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
    }
}
