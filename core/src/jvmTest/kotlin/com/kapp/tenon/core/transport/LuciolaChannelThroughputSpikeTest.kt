// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import uniffi.luciola_uniffi.SecureSession
import uniffi.luciola_uniffi.SecureSessionListener
import uniffi.luciola_uniffi.identityFromSeed
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.Test
import com.kapp.tenon.core.testing.TestPorts
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Before

/**
 * 文件/投屏数据面迁移的**可行性量具**：直接压 luciola 的 SecureSession，
 * 用 64KB 帧测回环吞吐与 64 帧有界队列的行为。
 *
 * 这个用例**不改生产代码**，只为回答设计问题：
 *  - 8MB/64KB 帧在单条信道上要多久（决定分块大小与窗口）；
 *  - send 返回 false（队列满）时的退避节奏是否够用。
 */
class LuciolaChannelThroughputSpikeTest {

    /** 真引擎用例：本机没有 luciola 原生库时跳过（不是失败），配了却用不了则失败。 */
    @Before
    fun requireLuciolaNative() = LuciolaNativeGuard.assumeAvailable()

    private fun freePort(): Int = ServerSocket(0).use { it.localPort }

    /**
     * 端口选出来之后**必须证实引擎真的把它占住了** —— 判据与实现见
     * [com.kapp.tenon.core.testing.TestPorts.awaitTcpHeld]（反证：能重新 bind ⇒ 没人在听）。
     *
     * 本用例额外需要"换端口重来"，因为 `SecureSession` 换端口要换一个实例，
     * 所以循环留在这里，判据不另写一份。
     */

    @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
    @Test
    fun sixtyFourKbFramesOverSecureSession() = runBlocking {
        val seedClient = ByteArray(32) { 7 }
        val seedServer = ByteArray(32) { 9 }
        val serverIdentity = identityFromSeed(seedServer)

        val chunk = ByteArray(64 * 1024) { (it % 251).toByte() }
        val frames = 192 // 12 MB
        val totalBytes = (chunk.size.toLong() * frames)
        val received = AtomicLong(0)
        val done = CompletableDeferred<Unit>()

        val serverListener = object : SecureSessionListener {
            override fun onState(state: String, detail: String?) {}
            override fun onMessage(message: ByteArray, peerFingerprint: String, remoteAddr: String?) {
                val now = received.addAndGet(message.size.toLong())
                if (now >= totalBytes && !done.isCompleted) done.complete(Unit)
            }
        }
        val clientListener = object : SecureSessionListener {
            override fun onState(state: String, detail: String?) {}
            override fun onMessage(message: ByteArray, peerFingerprint: String, remoteAddr: String?) {}
        }

        var server: SecureSession? = null
        var client: SecureSession? = null
        var port = 0
        val attempts = mutableListOf<String>()
        while (attempts.size < MAX_PORT_ATTEMPTS) {
            val candidate = freePort()
            val candidateServer = SecureSession(seedServer)
            candidateServer.listen(candidate.toUShort(), null, serverListener)
            if (!TestPorts.awaitTcpHeld(candidate)) {
                attempts += "$candidate:listen-failed"
                runCatching { candidateServer.disconnect() }
                continue
            }
            val candidateClient = SecureSession(seedClient)
            candidateClient.connect(
                listOf("127.0.0.1"), candidate.toUShort(), serverIdentity.publicKey, false, clientListener,
            )
            val connected = withTimeoutOrNull(CONNECT_PER_ATTEMPT_MS) {
                while (!candidateClient.isConnected()) delay(20)
                true
            } == true
            if (connected) {
                server = candidateServer
                client = candidateClient
                port = candidate
                break
            }
            attempts += "$candidate:no-handshake"
            runCatching { candidateClient.disconnect() }
            runCatching { candidateServer.disconnect() }
        }
        val liveServer = server
        val liveClient = client
        if (liveServer == null || liveClient == null) {
            throw AssertionError(
                "换了 ${MAX_PORT_ATTEMPTS} 个端口都没建起会话（每次握手预算 ${CONNECT_PER_ATTEMPT_MS}ms）：" +
                    "attempts=$attempts —— 先看端口是不是都被占着，再怀疑握手本身。",
            )
        }

        // 投递预算不是断言（§2.7-6）：断言是「字节一个不少地到达」，见 [LuciolaTestBudgets]。
        var queueFullRetries = 0
        val started = System.nanoTime()
        for (i in 0 until frames) {
            while (!liveClient.send(chunk)) {
                queueFullRetries++
                delay(1)
            }
        }
        val delivered = withTimeoutOrNull(LuciolaTestBudgets.SETTLE_MS) { done.await() } != null
        if (!delivered) {
            throw AssertionError(
                "12MB 在 ${LuciolaTestBudgets.SETTLE_MS}ms 内没到齐：" +
                    "received=${received.get()}/${totalBytes} 字节，queueFullRetries=$queueFullRetries",
            )
        }
        val elapsedMs = (System.nanoTime() - started) / 1_000_000
        val mbps = totalBytes.toDouble() / (1024.0 * 1024.0) / (elapsedMs / 1000.0)
        println(
            "THROUGHPUT frames=$frames chunk=64KB total=" + (totalBytes / 1024 / 1024) +
                "MB port=" + port + " attempts=" + (attempts.size + 1) +
                " elapsed=" + elapsedMs + "ms mbps=" + String.format("%.2f", mbps) +
                " queueFullRetries=" + queueFullRetries,
        )
        assertEquals(totalBytes, received.get())
        assertTrue(elapsedMs > 0)
        liveClient.disconnect()
        liveServer.disconnect()
    }

    private companion object {
        /** 端口被抢时换一个再来：5 次足够，再多说明是引擎侧起不来，不该靠重试掩盖。 */
        const val MAX_PORT_ATTEMPTS = 5

        /** 单次握手的等待上限：真死锁时 20s 就该判定这轮没成，而不是平均摊到 90s。 */
        const val CONNECT_PER_ATTEMPT_MS = 20_000L
    }
}
