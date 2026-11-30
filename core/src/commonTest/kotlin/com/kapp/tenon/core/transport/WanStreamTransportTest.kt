// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.TcpFrame
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import uniffi.luciola_uniffi.WanChannelKind
import uniffi.luciola_uniffi.WanFfiException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * WAN 承载的 framing + 信任门测试（见 ARCHITECTURE.md「引擎级 WAN 承载」）。
 *
 * 用 fake [WanStreamIo] 跑真实 [WanStreamTransport] 的帧适配逻辑 —— 不需要真网络或
 * UNIFFI 原生库。核心是不变量：**任何一帧的投递都必须先过本地信任门**。
 */
@OptIn(ExperimentalCoroutinesApi::class)
class WanStreamTransportTest {

    private val peerKey = ByteArray(32) { (it + 1).toByte() }

    /** 可控的 fake：读队列可注入 Timeout（轮询，不算 EOF），记录写了什么、shutdown 次数。 */
    private class FakeIo : WanStreamIo {
        val chunks = ArrayDeque<ByteArray>()
        val written = mutableListOf<ByteArray>()
        var shutdownCount = 0
        var timeoutBurst = 0
        var lastState = "connected"
        var peerFp = "fp-expected"

        override fun read(maxBytes: UInt, timeoutMs: ULong): ByteArray {
            if (timeoutBurst > 0) {
                timeoutBurst--
                throw WanFfiException.Timeout("no data this round")
            }
            return chunks.removeFirstOrNull() ?: ByteArray(0)
        }
        override fun write(data: ByteArray, deadlineMs: ULong) { written.add(data) }
        override fun shutdown() { shutdownCount++ }
        override fun channelType(): WanChannelKind = WanChannelKind.HOLE_PUNCHED_DIRECT
        override fun isInitiator(): Boolean = true
        override fun lastState(): String = lastState
        override fun peerFingerprint(): String = peerFp
        override fun remoteAddr(): String? = "203.0.113.9:4444"
    }

    private fun transport(
        io: WanStreamIo,
        trusted: () -> Boolean = { true },
        dispatcher: CoroutineDispatcher,
        redial: (() -> WanStreamIo?)? = null,
    ): WanStreamTransport = WanStreamTransport.forTest(
        io = io,
        expectedFingerprint = "fp-expected",
        trustCheck = WanTrustCheck { _, _ -> trusted() },
        peerPublicKey = peerKey,
        dispatcher = dispatcher,
        redial = redial,
    )

    /**
     * 订阅 incoming 到 Channel，必须在 start() 之前调用（SharedFlow 不向迟到的订阅者重放）。
     * 返回收集 Job，测试末尾必须 cancelAndJoin() —— 否则无限收集器作为 runTest 的子协程
     * 永不结束，抛 UncompletedCoroutinesError。
     */
    private fun CoroutineScope.collectInto(t: WanStreamTransport, sink: Channel<ReceivedDatagram>): Job =
        launch { t.incoming.collect { sink.send(it) } }

    @Test
    fun aFramedChunkIsReassembledIntoOneDatagram() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        val t = transport(io, dispatcher = dispatcher)
        val body = """{"type":"msg","text":"wan hello"}""".encodeToByteArray()
        val frame = TcpFrame.encode(body)
        // 故意切成两半，验证跨 chunk 重组。
        io.chunks.add(frame.copyOfRange(0, 3))
        io.chunks.add(frame.copyOfRange(3, frame.size))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        val got = sink.receive()
        assertTrue(got.bytes.contentEquals(body), "载荷必须逐字还原")
        assertEquals("203.0.113.9:4444", got.host)
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun twoFramesInOneChunkAreSplit() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        val t = transport(io, dispatcher = dispatcher)
        val b1 = "first".encodeToByteArray()
        val b2 = "second".encodeToByteArray()
        io.chunks.add(TcpFrame.encode(b1) + TcpFrame.encode(b2))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        assertTrue(sink.receive().bytes.contentEquals(b1))
        assertTrue(sink.receive().bytes.contentEquals(b2))
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun aTimeoutChunkIsPollingNotEof() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        io.timeoutBurst = 2
        val t = transport(io, dispatcher = dispatcher)
        io.chunks.add(TcpFrame.encode("after-timeout".encodeToByteArray()))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        assertTrue(sink.receive().bytes.contentEquals("after-timeout".encodeToByteArray()),
            "超时只是本轮无数据，不该关流")
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun anOversizedLengthPrefixShutsDownAndDeliversNothing() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        val t = transport(io, dispatcher = dispatcher)
        // 长度 = MAX+1 的非法前缀，后跟一个看起来合法的帧 ——
        // 若实现只清缓冲继续读，这帧会被错误地重新同步并投递。
        val n = Limits.MAX_FRAME_BYTES + 1
        val badPrefix = byteArrayOf(
            ((n ushr 24) and 0xFF).toByte(),
            ((n ushr 16) and 0xFF).toByte(),
            ((n ushr 8) and 0xFF).toByte(),
            (n and 0xFF).toByte(),
        )
        io.chunks.add(badPrefix + TcpFrame.encode("resync-attack".encodeToByteArray()))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        assertTrue(sink.isEmpty, "非法长度后绝不能投递任何帧（含伪造的重同步帧）")
        assertTrue(io.shutdownCount >= 1, "非法长度必须 fail-loud 关闭流")
        assertFalse(t.canReach("h", 1), "关闭后 canReach 必须为 false")
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun sendRejectsEmptyAndOversizedBodies() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        val t = transport(io, dispatcher = dispatcher)
        t.start()

        assertFalse(t.send(ByteArray(0), "h", 1), "空帧不许写")
        assertFalse(t.send(ByteArray(Limits.MAX_FRAME_BYTES + 1), "h", 1), "超帧不许写")
        assertTrue(io.written.isEmpty())

        assertTrue(t.send("ok".encodeToByteArray(), "h", 1))
        assertEquals(1, io.written.size)
        assertEquals(TcpFrame.LENGTH_PREFIX_BYTES + 2, io.written[0].size)
        t.stop()
    }

    // ---- 信任门：这是本轮最关键的判据 ----

    @Test
    fun aRevokedTrustStopsInboundDelivery() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        // 信任门调用序：① start ② 第一帧投递前 ③ 第二帧投递前。
        // 从第三次起返回 false，模拟「连接期间信任被撤销」。
        var calls = 0
        val t = WanStreamTransport.forTest(
            io = io,
            expectedFingerprint = "fp-expected",
            trustCheck = WanTrustCheck { _, _ -> ++calls < 3 },
            peerPublicKey = peerKey,
            dispatcher = dispatcher,
        )
        io.chunks.add(TcpFrame.encode("before-revoke".encodeToByteArray()))
        io.chunks.add(TcpFrame.encode("after-revoke".encodeToByteArray()))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        // 第一帧在信任仍有效时投递；第二帧前信任撤销 ⇒ 不投递且读循环退出。
        val first = sink.receive()
        assertEquals("before-revoke", first.bytes.decodeToString())
        assertTrue(sink.isEmpty, "信任撤销后绝不能投递任何帧")
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun untrustedTransportNeverStartsItsReader() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val io = FakeIo()
        val t = transport(io, trusted = { false }, dispatcher = dispatcher)
        io.chunks.add(TcpFrame.encode("should-not-arrive".encodeToByteArray()))

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()

        assertTrue(sink.isEmpty, "启动时不信任 = 连读循环都不开")
        t.stop()
        collector.cancelAndJoin()
    }

    // ---- restart 语义：断链后不能留一条「canReach=true 但一帧都发不出去」的静默死流 ----

    @Test
    fun restartRedialsAndKeepsDelivering() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val first = FakeIo()
        val second = FakeIo()
        var dials = 0
        val t = transport(first, dispatcher = dispatcher, redial = { if (++dials == 1) second else null })

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = collectInto(t, sink)
        t.start()
        t.stop()

        second.chunks.add(TcpFrame.encode("after-redial".encodeToByteArray()))
        t.restart()

        assertEquals("after-redial", sink.receive().bytes.decodeToString(),
            "重拨成功必须换上新流并继续投递（不能停在旧 io 的 EOF 上）")
        assertTrue(first.shutdownCount >= 1, "旧流必须被关掉，不许泄漏")
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun restartWithoutRedialGoesHonestlyDown() = runTest(UnconfinedTestDispatcher()) {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val t = transport(FakeIo(), dispatcher = dispatcher, redial = { null })

        t.start()
        t.restart()

        assertFalse(t.canReach("h", 1), "重拨失败必须诚实下线（canReach=false），不许假装还连着")
        t.stop()
    }

    @Test
    fun missingConfigIsUnavailable() {
        val noEndpoint = WanConfigInput(
            signalingEndpoint = "",
            psk = ByteArray(16), identitySeed = ByteArray(32),
            myPublicKey = ByteArray(32), peerPublicKey = peerKey,
            expectedPeerFingerprint = "fp",
        )
        assertTrue(noEndpoint.validationError()?.contains("signalingEndpoint") == true)
        val shortKey = noEndpoint.copy(signalingEndpoint = "wss://rendezvous.example", peerPublicKey = ByteArray(8))
        assertTrue(shortKey.validationError()?.contains("peerPublicKey") == true)
    }
}
