// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * 传输帧最高位拒收的 jvmTest 钉子。
 *
 * 合法帧由 encode 保证 offset/upTo >= 0（最高位为 0）；最高位为 1 的帧只可能来自
 * 损坏或恶意构造。两端 decode 都必须拒收这类帧，否则 Rust 侧会把伪造的巨大 upTo
 * 当成"已连续收全"。本测试同时断言边界合法帧（最高位 0，含 Long.MAX_VALUE）不受影响。
 */
class HighBitFrameRejectionTest {
    private fun be32(n: Int): ByteArray = ByteArray(4) { i -> ((n ushr (24 - i * 8)) and 0xFF).toByte() }

    private fun chunkFrame(tid: String, rawNum: ByteArray, payload: ByteArray): ByteArray =
        "TDCH".encodeToByteArray() +
            byteArrayOf(1, (tid.length ushr 8).toByte(), tid.length.toByte()) +
            tid.encodeToByteArray() + rawNum + be32(payload.size) + payload

    private fun ackFrame(tid: String, rawNum: ByteArray): ByteArray =
        "TDCA".encodeToByteArray() +
            byteArrayOf(1, (tid.length ushr 8).toByte(), tid.length.toByte()) +
            tid.encodeToByteArray() + rawNum

    /** 8 字节大端无符号数值；用原始字节构造，才能造出 encode 不允许产生的高位帧。 */
    private fun rawU64(vararg bytes: Int): ByteArray = ByteArray(8) { i -> bytes.getOrElse(i) { 0 }.toByte() }

    private val highBitValues = listOf(
        rawU64(0x80, 0, 0, 0, 0, 0, 0, 0),            // 有符号解读 = Long.MIN_VALUE
        rawU64(0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF), // = -1
        rawU64(0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE), // = -2
    )

    @Test
    fun highBitChunkFramesAreRejected() {
        for (raw in highBitValues) {
            assertNull(FileChunkFrame.decode(chunkFrame("hi-bit", raw, byteArrayOf(1, 2))),
                "高位 offset 帧必须拒收：${raw.joinToString("") { "%02x".format(it.toInt() and 0xFF) }}")
        }
    }

    @Test
    fun highBitAckFramesAreRejected() {
        for (raw in highBitValues) {
            assertNull(FileChunkAck.decode(ackFrame("hi-bit", raw)),
                "高位 upTo 帧必须拒收：${raw.joinToString("") { "%02x".format(it.toInt() and 0xFF) }}")
        }
    }

    @Test
    fun legalBoundaryFramesAreStillAccepted() {
        val max = rawU64(0x7F, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF)
        val chunk = FileChunkFrame.decode(chunkFrame("legal", max, byteArrayOf(1, 2)))
        assertNotNull(chunk)
        assertEquals(Long.MAX_VALUE, chunk.offset)
        val ack = FileChunkAck.decode(ackFrame("legal", max))
        assertNotNull(ack)
        assertEquals(Long.MAX_VALUE, ack.ackedUpTo)

        val zero = rawU64()
        assertEquals(0L, FileChunkFrame.decode(chunkFrame("legal", zero, byteArrayOf()))!!.offset)
        assertEquals(0L, FileChunkAck.decode(ackFrame("legal", zero))!!.ackedUpTo)
    }

    @Test
    fun encodeStillRejectsNegativeNumbers() {
        // 收紧只发生在 decode；encode 契约不变（合法帧最高位永远为 0）。
        var threw = false
        try { FileChunkFrame.encode("t", -1, byteArrayOf(1)) } catch (e: IllegalArgumentException) { threw = true }
        assertEquals(true, threw)
        threw = false
        try { FileChunkAck.encode("t", -1) } catch (e: IllegalArgumentException) { threw = true }
        assertEquals(true, threw)
    }
}
