// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 双路承载：跨网在前、局域网在后。
 *
 * 这一层存在的原因是一起**真实退化**：`NodeRuntime` 全节点只有一条数据面，而跨网流是
 * 「先装配、后台拨号」。工厂若直接返回跨网流，局域网那条就被整条替换 —— 拨不通时
 * 同一个房间的另一部手机也发不出去（发送侧 `SendOutcome` 一切正常，接收侧什么都没有）。
 *
 * 所以这里逐条钉住四件事：能不能交帧（`send`）、心跳判停摆的判据（`canReach`）、
 * 入站是否两条都收得到、以及 `stop()` 之后两条都被停掉。
 */
class DualPathTransportTest {

    @Test
    fun sendPrefersThePrimaryPathWhenItCanReach() = runTest {
        val primary = FakeTransport(reachable = true)
        val fallback = FakeTransport(reachable = true)
        val dual = DualPathTransport(primary, fallback, backgroundScope)
        dual.start()

        assertTrue(dual.send(byteArrayOf(1), "10.0.0.1", 17878))
        assertEquals(1, primary.sent.size)
        assertEquals(0, fallback.sent.size, "跨网能交帧时不该再走局域网")
    }

    /** **本条是这层存在的理由**：跨网拨不通时，局域网必须照常工作。 */
    @Test
    fun sendFallsBackToLanWhenTheWanPathIsNotUp() = runTest {
        val primary = FakeTransport(reachable = false)
        val fallback = FakeTransport(reachable = true)
        val dual = DualPathTransport(primary, fallback, backgroundScope)
        dual.start()

        assertTrue(dual.send(byteArrayOf(2), "192.168.1.10", 17878))
        assertEquals(0, primary.sent.size)
        assertEquals(1, fallback.sent.size, "跨网没通时局域网这一帧必须发得出去")
    }

    /** 跨网"能交帧"但当场返回 false（会话掉了）⇒ 这一帧仍然要落到局域网。 */
    @Test
    fun sendFallsBackWhenThePrimaryRefusesTheFrame() = runTest {
        val primary = FakeTransport(reachable = true, acceptSend = false)
        val fallback = FakeTransport(reachable = true)
        val dual = DualPathTransport(primary, fallback, backgroundScope)
        dual.start()

        assertTrue(dual.send(byteArrayOf(3), "10.0.0.1", 17878))
        assertEquals(1, primary.sent.size)
        assertEquals(1, fallback.sent.size)
    }

    /**
     * `canReach` 必须是「或」：心跳用它判「有目标却一帧都没交出去」＝ 传输泵停摆。
     * 比 `send` 条件更窄会数出永远发不出去的目标（真机现场：targets 恒定、sent 恒 0），
     * 更宽会让一台健康节点被误判成停摆、每两轮 restart 一次。
     */
    @Test
    fun canReachIsTheUnionOfBothPaths() = runTest {
        val dual = DualPathTransport(
            FakeTransport(reachable = false),
            FakeTransport(reachable = true),
            backgroundScope,
        ).also { it.start() }
        assertTrue(dual.canReach("192.168.1.10", 17878))

        val onlyWan = DualPathTransport(
            FakeTransport(reachable = true),
            FakeTransport(reachable = false),
            backgroundScope,
        ).also { it.start() }
        assertTrue(onlyWan.canReach("10.0.0.1", 17878))

        val neither = DualPathTransport(
            FakeTransport(reachable = false),
            FakeTransport(reachable = false),
            backgroundScope,
        ).also { it.start() }
        assertFalse(neither.canReach("10.0.0.1", 17878))
    }

    /** 两条承载的入站都要进同一个流 —— 否则跨网进来的那一条帧没人收，用户看到「没收到」。 */
    @Test
    fun incomingMergesBothPaths() = runTest {
        val primary = FakeTransport(reachable = true)
        val fallback = FakeTransport(reachable = true)
        val dual = DualPathTransport(primary, fallback, backgroundScope)
        dual.start()

        // 先订阅、再发：`MutableSharedFlow` 在没有订阅者时直接丢弃发射，
        // 反复用 `first()` 收集会撞上「两帧都在两次订阅之间到达」的窗口。
        val seen = mutableListOf<Int>()
        val collector = backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            dual.incoming.take(2).collect { seen += it.bytes[0].toInt() }
        }
        primary.emit(ReceivedDatagram(byteArrayOf(9), "10.0.0.1", 1))
        fallback.emit(ReceivedDatagram(byteArrayOf(7), "192.168.1.10", 2))

        withTimeout(5_000) { collector.join() }
        assertEquals(listOf(9, 7), seen, "两条承载的入站都要进同一个流，且按到达顺序")
    }

    /** 本机真的绑了端口的只有局域网那条；跨网流是外拨，没有本地端口。 */
    @Test
    fun boundPortComesFromTheLanPath() = runTest {
        val dual = DualPathTransport(
            FakeTransport(reachable = false, boundPort = -1),
            FakeTransport(reachable = true, boundPort = 17879),
            backgroundScope,
        )
        assertEquals(17879, dual.boundPort)
    }

    /** 节点停了就要两条都停：跨网流的读循环与退避重拨不能活过节点。 */
    @Test
    fun stopStopsBothPaths() = runTest {
        val primary = FakeTransport(reachable = true)
        val fallback = FakeTransport(reachable = true)
        val dual = DualPathTransport(primary, fallback, backgroundScope)
        dual.start()
        dual.stop()
        assertTrue(primary.stopped)
        assertTrue(fallback.stopped)
    }

    /**
     * 合并流的**订阅顺序**：`start()` 里必须先起泵、再 start 两条承载。
     * 反过来的话，`bind` 完成到泵订阅之间到达的第一帧会被 `MutableSharedFlow` 直接丢掉 ——
     * 那正是配对的第一个自证帧（丢了就等不到放行）。
     */
    @Test
    fun startSubscribesBeforeStartingThePaths() = runTest {
        val fallback = FakeTransport(reachable = true, emitOnStart = true)
        val dual = DualPathTransport(FakeTransport(reachable = false), fallback, backgroundScope)
        // 先订阅合并流（与 `NodeRuntime` 的顺序一致：先订阅、再 start），再 start。
        val received = mutableListOf<Int>()
        val collector = backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            dual.incoming.take(1).collect { received += it.bytes[0].toInt() }
        }
        dual.start()
        withTimeout(5_000) { collector.join() }
        assertEquals(listOf(42), received, "start 期间到的第一帧不能被丢掉")
    }

    // ------------------------------------------------------------------ 替身

    private class FakeTransport(
        private val reachable: Boolean,
        private val acceptSend: Boolean = true,
        override val boundPort: Int = -1,
        /** 模拟「bind 完成、帧立刻就到了」：在 start() 里同步发一帧。 */
        private val emitOnStart: Boolean = false,
    ) : DatagramTransport {

        private val _incoming = MutableSharedFlow<ReceivedDatagram>(
            replay = 0,
            extraBufferCapacity = 16,
            onBufferOverflow = BufferOverflow.DROP_OLDEST,
        )
        override val incoming: SharedFlow<ReceivedDatagram> = _incoming.asSharedFlow()

        val sent = mutableListOf<ByteArray>()
        var stopped = false
            private set
        var started = false
            private set

        override suspend fun start() {
            started = true
            if (emitOnStart) _incoming.emit(ReceivedDatagram(byteArrayOf(42), "127.0.0.1", 1))
        }

        override fun stop() {
            stopped = true
        }

        override suspend fun restart() = Unit

        override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
            // 先记账再决定成败：这样测试能区分「没试过」与「试了但被拒」。
            sent += bytes
            return acceptSend
        }

        override fun canReach(host: String, port: Int): Boolean = reachable

        suspend fun emit(datagram: ReceivedDatagram) = _incoming.emit(datagram)
    }
}
