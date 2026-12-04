// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.TcpFrame
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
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

        /**
         * 「队列空时抛 Timeout 而不是返回 EOF」。
         *
         * 为什么需要它：`timeoutBurst` 是**先抛再取**，设成一个大值会让已经塞进队列的帧
         * 永远读不到（重拨成功这件事就验不了）。而返回 EOF 又会让读循环把这次重拨判成
         * 又一次断链。两个都要：空了就当成「暂时没数据」，有数据就照常交付。
         */
        var neverEof = false
        var lastState = "connected"
        var peerFp = "fp-expected"

        override fun read(maxBytes: UInt, timeoutMs: ULong): ByteArray {
            if (timeoutBurst > 0) {
                timeoutBurst--
                throw WanFfiException.Timeout("no data this round")
            }
            val next = chunks.removeFirstOrNull()
            if (next != null) return next
            if (neverEof) throw WanFfiException.Timeout("no data this round")
            return ByteArray(0)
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
        redialBackoffStartMs: Long = WanStreamTransport.REDIAL_BACKOFF_START_MS,
    ): WanStreamTransport = WanStreamTransport.forTest(
        io = io,
        expectedFingerprint = "fp-expected",
        trustCheck = WanTrustCheck { _, _ -> trusted() },
        peerPublicKey = peerKey,
        dispatcher = dispatcher,
        redial = redial,
        redialBackoffStartMs = redialBackoffStartMs,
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
    fun sendRejectsEmptyAndOversizedBodies() = runTest(StandardTestDispatcher()) {
        // Standard：start() 只把读循环排进队列，不在这里就跑完 —— 断言的是 send() 自己的
        // 帧预算判据，而不是"读循环恰好读到 EOF 之后的行为"。
        val dispatcher = StandardTestDispatcher(testScheduler)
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

    /**
     * 流自己断了（读循环 EOF，例如换网/对端掉线）必须能自己回来。
     *
     * 真机现场：手机从 Wi-Fi 切蜂窝时读循环 EOF，一次重拨恰好赶上没有网络 ⇒ 失败；
     * 而 `NodeRuntime.healTransport` 只重建局域网传输，WAN 这条流没人重试，
     * 于是一次失败 = 永久死流，直到用户手动重启节点。自动重拨就是补这一个缺口。
     *
     * 用真调度器 + 轮询（不用虚拟时间）：这条逻辑的全部意义就是「在真实时间里等网络回来」，
     * 虚拟时间下它只会把一个无限重试循环推进到永远，测不到东西（runTest 收尾永不返回）。
     */
    @Test
    fun streamLossRedialsAutomaticallyAndResumesDelivery() = runBlocking {
        val first = FakeIo()
        // 与 `redialKeepsRetrying…` 同一条纪律：第二血流绝不能自己 EOF。它若在「healed 帧
        // 塞进去之前」先 EOF，读循环会把这次重拨判成又一次断链 —— 在真时间 + 10ms 退避下
        // 就是「每 3 轮红 1 次」的那类偶发红（`testStabilityGate` 抓的就是它）。
        val second = FakeIo().apply { neverEof = true }
        var dials = 0
        val t = transport(
            first,
            dispatcher = Dispatchers.Default,
            redial = { if (++dials == 1) second else null },
            redialBackoffStartMs = 10L,
        )

        val sink = Channel<ReceivedDatagram>(Channel.UNLIMITED)
        val collector = launch(Dispatchers.Default) { t.incoming.collect { sink.send(it) } }
        t.start()

        withTimeout(5_000L) { while (t.canReach("h", 1)) delay(5L) }
        assertFalse(t.canReach("h", 1), "读循环已 EOF：canReach 必须先诚实变 false，不能假装还连着")

        second.chunks.add(TcpFrame.encode("healed".encodeToByteArray()))
        val got = withTimeout(5_000L) { sink.receive() }

        assertEquals("healed", got.bytes.decodeToString(),
            "退避到点后必须自己重拨成功并继续投递，不需要外部再调 restart()")
        assertTrue(first.shutdownCount >= 1, "坏掉的旧流必须关掉，不许泄漏")
        t.stop()
        collector.cancelAndJoin()
    }

    @Test
    fun redialKeepsRetryingUntilItSucceeds() = runBlocking {
        val first = FakeIo()
        val second = FakeIo()
        // 重拨成功之后这条流必须**一直活着**，否则 canReach 只是闪一下 true：
        // 空的 FakeIo 一被读就 EOF，读循环转手就把 running 置 false 再挂下一次重拨，
        // 于是下面那个轮询能不能看到 true 全靠调度运气（稳定性门上就是这样偶发红的）。
        // 让它在无数据时报 Timeout（= 正常的"本轮没数据"）而不是 EOF，判据才落在
        // 「重拨成功了」而不是「轮询恰好撞进了那个窗口」。
        second.timeoutBurst = Int.MAX_VALUE
        var dials = 0
        // 前两次拨不上（模拟「网络还没回来」），第三次恢复。
        val t = transport(
            first,
            dispatcher = Dispatchers.Default,
            redial = { if (++dials < 3) null else second },
            redialBackoffStartMs = 10L,
        )
        t.start()

        withTimeout(5_000L) { while (!t.canReach("h", 1)) delay(5L) }

        // 失败两次后第三次成：断言「到成功那一刻至少试了 3 次」。不写 == 3 —— 重拨成功后
        // 循环已经退出，但 `dials` 是跨线程读的计数，多读一次不该让断言变红。
        assertTrue(dials >= 3, "拨不上要持续重试（退避翻倍），网络回来那一刻要能抓住（实际 $dials 次）")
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
