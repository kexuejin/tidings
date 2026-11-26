// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import kotlinx.atomicfu.atomic

/**
 * 采样 EMA 的裁决载体（Kotlin 原生算法为准，native 仅可选对账）。
 *
 * 完整剥离第一步：Kotlin 算法已在 [kotlinNextTransferSpeed] 恢复为生产权威。这里保留
 * [decideNextSpeed] 入口与 wire 编解码，缺 hook / hook 抛错 / hook 缺席一律返回 Kotlin 结果，
 * 不再 fail-fast；native 在场时只做逐字节对账并把不一致计入 [stats] 的 nativeMismatches。
 *
 * wire（与 rust-anything 录制 carrier / JNI / C ABI 同形状）用于**对账**，不用于裁决：
 * EMA 用原始 IEEE-754 位承载，perFile 用 hex(UTF-8 key)=value 的规范串承载。
 */
object TransferSpeedSupport {
    private val installed = atomic(false)
    private val hook = atomic<((String) -> String?)?>(null)
    private val nativeCalls = atomic(0L)
    private val nativeDecisions = atomic(0L)
    private val nativeErrors = atomic(0L)
    private val nativeUnavailable = atomic(0L)
    private val nativeMismatches = atomic(0L)

    /** 安装/替换对账用 wire 来源；传 null 用于测试模拟 native 缺席。 */
    fun install(verdict: ((String) -> String?)?) {
        hook.value = verdict
        installed.value = true
    }

    private fun ensureInstalled() {
        if (installed.value) return
        installed.value = true
        installPlatformTransferSpeedVerdict()
    }

    /**
     * 生产裁决：Kotlin 算法结果为准；native 在场时可选对账，缺席/抛错不影响功能。
     */
    internal fun decideNextSpeed(
        prev: TransferSpeedSample?,
        fileId: String,
        done: Long,
        nowMs: Long,
    ): TransferSpeedSample {
        val result = kotlinNextTransferSpeed(prev, fileId, done, nowMs)
        ensureInstalled()
        val verifier = hook.value
        if (verifier == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val wire = try {
            verifier(encodeInput(prev, fileId, done, nowMs))
        } catch (t: Throwable) {
            nativeErrors.incrementAndGet()
            return result
        }
        if (wire == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val native = parseOutput(wire) ?: throw IllegalStateException(FAIL_FAST_MESSAGE)
        nativeCalls.incrementAndGet()
        nativeDecisions.incrementAndGet()
        if (native.nowMs != result.nowMs ||
            bitsOf(native.emaBps) != bitsOf(result.emaBps) ||
            native.perFile != result.perFile
        ) {
            nativeMismatches.incrementAndGet()
        }
        return result
    }

    private fun bitsOf(value: Double?): Long? = value?.let(::transferSpeedDoubleToRawBits)

    private fun failFast(cause: Throwable?): Nothing {
        throw IllegalStateException(FAIL_FAST_MESSAGE, cause)
    }

    private fun hex(value: String): String = buildString {
        for (byte in value.encodeToByteArray()) {
            val v = byte.toInt() and 0xff
            append(HEX[v shr 4])
            append(HEX[v and 0x0f])
        }
    }

    private fun unhex(value: String): String? {
        if (value.length % 2 != 0) return null
        val bytes = ByteArray(value.length / 2)
        for (i in bytes.indices) {
            val hi = hexDigit(value[i * 2])
            val lo = hexDigit(value[i * 2 + 1])
            if (hi < 0 || lo < 0) return null
            bytes[i] = ((hi shl 4) or lo).toByte()
        }
        return bytes.decodeToString()
    }

    private fun encodePerFile(perFile: Map<String, Long>): String =
        perFile.entries.sortedBy { hex(it.key) }
            .joinToString(",") { "${hex(it.key)}=${it.value}" }

    private fun decodePerFile(encoded: String): Map<String, Long>? {
        if (encoded.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, Long>()
        for (part in encoded.split(',')) {
            val at = part.indexOf('=')
            if (at < 0) return null
            val key = unhex(part.substring(0, at)) ?: return null
            val value = part.substring(at + 1).toLongOrNull() ?: return null
            out[key] = value
        }
        return out
    }

    private fun encodeInput(
        prev: TransferSpeedSample?,
        fileId: String,
        done: Long,
        nowMs: Long,
    ): String {
        val ema = prev?.emaBps
        val perFile = prev?.perFile?.let(::encodePerFile) ?: ""
        return listOf(
            if (prev == null) "0" else "1",
            (prev?.nowMs ?: 0L).toString(),
            if (ema == null) "0" else "1",
            ema?.let { transferSpeedDoubleToRawBits(it).toString() } ?: "",
            perFile,
            hex(fileId),
            done.toString(),
            nowMs.toString(),
        ).joinToString("|")
    }

    private fun parseOutput(wire: String): TransferSpeedSample? {
        val parts = wire.split('|')
        if (parts.size != 4) return null
        val outNowMs = parts[0].toLongOrNull() ?: return null
        val ema = when (parts[1]) {
            "0" -> if (parts[2].isEmpty()) null else return null
            "1" -> transferSpeedDoubleFromBits(parts[2].toLongOrNull() ?: return null)
            else -> return null
        }
        val perFile = decodePerFile(parts[3]) ?: return null
        return TransferSpeedSample(outNowMs, perFile, ema)
    }

    fun stats(): Map<String, Long> = mapOf(
        "nativeCalls" to nativeCalls.value,
        "nativeDecisions" to nativeDecisions.value,
        "nativeErrors" to nativeErrors.value,
        "nativeUnavailable" to nativeUnavailable.value,
        "nativeMismatches" to nativeMismatches.value,
    )

    fun resetForTest() {
        nativeCalls.value = 0
        nativeDecisions.value = 0
        nativeErrors.value = 0
        nativeUnavailable.value = 0
        nativeMismatches.value = 0
    }

    fun report(): String = "speed nativeCalls=${nativeCalls.value} " +
        "nativeDecisions=${nativeDecisions.value} nativeErrors=${nativeErrors.value} " +
        "nativeUnavailable=${nativeUnavailable.value} nativeMismatches=${nativeMismatches.value}"

    private const val HEX = "0123456789abcdef"

    private fun hexDigit(c: Char): Int = when (c) {
        in '0'..'9' -> c - '0'
        in 'a'..'f' -> c - 'a' + 10
        in 'A'..'F' -> c - 'A' + 10
        else -> -1
    }

    /** 畸形 native wire 时才抛：native 缺席走上面的 Kotlin 返回路径，不经过这里。 */
    private const val FAIL_FAST_MESSAGE = "Transfer speed native returned a malformed wire; " +
        "the Kotlin algorithm is authoritative and was already applied. " +
        "The Rust native verdict seam has been removed; the Kotlin algorithm is authoritative."
}

/** 平台安装点：jvmSharedMain 装 JNI 桥，iosMain 装 cinterop 桥。 */
expect fun installPlatformTransferSpeedVerdict()

/**
 * 64 位 IEEE-754 **原始位**互换：JVM 与 Kotlin/Native 两端都必须逐位精确。
 * 不能用 Kotlin 的 `Double.toBits()` —— 它会把 NaN 的有效载荷折叠成规范 NaN。
 */
internal expect fun transferSpeedDoubleFromBits(bits: Long): Double
internal expect fun transferSpeedDoubleToRawBits(value: Double): Long
