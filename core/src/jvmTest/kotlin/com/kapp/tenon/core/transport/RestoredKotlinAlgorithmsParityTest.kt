// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.session.SessionGroupTitleSupport
import com.kapp.tenon.core.session.clampGroupTitle
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 四个恢复的 Kotlin 原生算法与 Rust verdict（录制 golden）的**真跑逐字节对拍**。
 *
 * 这是「恢复对了」的证据：Kotlin 算法直接在 JVM 上跑，不加载任何 native 库，逐条读取仓库
 * 里的 golden corpus（它们就是 Rust oracle 重放一致的权威期望）。任何一处算法被改错，
 * 对应测试必须红 —— 反向注入验证见本文件末尾的 [restoreProofInjectOneWrongCoefficient]。
 */
class RestoredKotlinAlgorithmsParityTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun golden(relative: String): File {
        var dir = File(System.getProperty("user.dir"))
        repeat(8) {
            val candidate = dir.resolve(relative)
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return File(relative)
        }
        return File(relative)
    }

    private fun rows(relative: String): List<JsonObject> {
        val file = golden(relative)
        assertTrue(file.isFile, "golden 不存在：${file.path} —— 没验到，不冒充通过")
        return file.readLines().filter { it.isNotBlank() }.map { json.parseToJsonElement(it).jsonObject }
    }

    private fun JsonElement?.isUndefined(): Boolean =
        this == null || this is JsonNull || (this is JsonObject && containsKey("\$undefined"))

    private fun JsonElement?.nullableString(): String? = when (this) {
        null, JsonNull -> null
        is JsonObject -> if (containsKey("\$undefined")) null else error("期望纯量，实际：$this")
        is JsonPrimitive -> content.takeIf { it != "null" }
        else -> error("期望纯量，实际：$this")
    }

    private fun JsonElement?.nullableLong(): Long? = nullableString()?.toLongOrNull()

    // ------------------------------------------------------------------ golden 对拍

    /** truncate-table-text：235 条，UTF-8 边界回退 + 未截断不带键。 */
    @Test
    fun truncateTableTextMatchesGoldenBitForBit() {
        val cases = rows("core/src/jvmTest/resources/rust-strip-golden/truncate-table-text.jsonl")
        assertEquals(235, cases.size, "golden 条数变了：少录/多录")
        val mismatches = cases.mapNotNull { row ->
            val args = row.getValue("args") as JsonArray
            val ok = row.getValue("ok") as JsonArray
            val text = args.getOrNull(0).nullableString()
            val flag = when (val raw = ok.getOrNull(1).nullableString()) {
                null -> null
                "true" -> true
                "false" -> false
                else -> error("未知截断标记：$raw")
            }
            val expected = ok.getOrNull(0).nullableString() to flag
            val actual = kotlinTruncateTableText(text)
            if (actual != expected) "${row["id"]?.jsonPrimitive?.content}: expected=$expected actual=$actual" else null
        }
        assertTrue(mismatches.isEmpty(), "Kotlin 截断算法与 golden 不一致（${mismatches.size}）：${mismatches.take(5)}")
        println("[RESTORE-PARITY] truncateTableText ${cases.size}/${cases.size} 逐字节一致")
    }

    /** transfer-speed：304 条，EMA 原始 IEEE-754 位、perFile 规范串、短间隔原样返回。 */
    @Test
    fun nextTransferSpeedMatchesGoldenBitForBit() {
        val cases = rows("core/src/jvmTest/resources/rust-strip-golden/transfer-speed.jsonl")
        assertEquals(304, cases.size, "golden 条数变了：少录/多录")
        val mismatches = cases.mapNotNull { row ->
            val args = row.getValue("args") as JsonArray
            val ok = row.getValue("ok") as JsonArray
            val prev = if (args.getOrNull(0).isUndefined()) null else {
                TransferSpeedSample(
                    nowMs = args[0].jsonPrimitive.content.toLong(),
                    perFile = decodePerFile(args.getOrNull(2).nullableString() ?: ""),
                    emaBps = args.getOrNull(1)?.nullableLong()?.let(::transferSpeedDoubleFromBits),
                )
            }
            val next = kotlinNextTransferSpeed(
                prev,
                args.getOrNull(3).nullableString() ?: "",
                args.getOrNull(4).nullableLong() ?: 0L,
                args.getOrNull(5).nullableLong() ?: 0L,
            )
            val actual = Triple(
                next.nowMs.toString(),
                next.emaBps?.let { transferSpeedDoubleToRawBits(it).toString() },
                encodePerFile(next.perFile),
            )
            val expected = Triple(
                ok.getOrNull(0).nullableString() ?: "",
                ok.getOrNull(1).nullableString(),
                ok.getOrNull(2).nullableString() ?: "",
            )
            if (actual != expected) "${row["id"]?.jsonPrimitive?.content}: expected=$expected actual=$actual" else null
        }
        assertTrue(mismatches.isEmpty(), "Kotlin EMA 算法与 golden 不一致（${mismatches.size}）：${mismatches.take(5)}")
        println("[RESTORE-PARITY] nextTransferSpeed ${cases.size}/${cases.size} 逐字节一致（EMA 原始位）")
    }

    /** group-title：180 条，trim / 空即 null / 32 字节上限 / 无省略号。 */
    @Test
    fun clampGroupTitleMatchesGoldenBitForBit() {
        val cases = rows("core/src/jvmTest/resources/rust-strip-golden/group-title.jsonl")
        assertEquals(180, cases.size, "golden 条数变了：少录/多录")
        val mismatches = cases.mapNotNull { row ->
            val args = row.getValue("args") as JsonArray
            val raw = args.getOrNull(0).nullableString()
            val expected = row.getValue("ok").nullableString()
            val actual = kotlinClampGroupTitle(raw)
            if (actual != expected) "${row["id"]?.jsonPrimitive?.content}: raw=$raw expected=$expected actual=$actual" else null
        }
        assertTrue(mismatches.isEmpty(), "Kotlin 标题裁字与 golden 不一致（${mismatches.size}）：${mismatches.take(5)}")
        println("[RESTORE-PARITY] clampGroupTitle ${cases.size}/${cases.size} 逐字节一致")
    }

    /** offer-retry：381 条，shl 低 6 位回绕 + budget 包含边界 + 畸形 wire → E。 */
    @Test
    fun offerRetryMatchesGoldenBitForBit() {
        val cases = rows("core/src/jvmTest/resources/rust-strip-golden/offer-retry.jsonl")
        assertEquals(381, cases.size, "golden 条数变了：少录/多录")
        val mismatches = cases.mapNotNull { row ->
            val fn = row.getValue("fn").jsonPrimitive.content
            val wire = (row.getValue("args") as JsonArray)[0].jsonPrimitive.content
            val expected = row.getValue("ok").jsonPrimitive.content
            val parts = wire.split('|')
            val actual = if (fn == "offerRetryBackoffWire") {
                val attempt = parts.getOrNull(0)?.toIntOrNull()
                val base = parts.getOrNull(1)?.toLongOrNull()
                val cap = parts.getOrNull(2)?.toLongOrNull()
                if (attempt == null || base == null || cap == null) "E" else kotlinOfferRetryBackoff(attempt, base, cap).toString()
            } else {
                val elapsed = parts.getOrNull(0)?.toLongOrNull()
                val budget = parts.getOrNull(1)?.toLongOrNull()
                if (elapsed == null || budget == null) "E" else if (kotlinOfferBudgetExhausted(elapsed, budget)) "1" else "0"
            }
            if (actual != expected) "$fn($wire): expected=$expected actual=$actual" else null
        }
        assertTrue(mismatches.isEmpty(), "Kotlin 退避/预算与 golden 不一致（${mismatches.size}）：${mismatches.take(5)}")
        println("[RESTORE-PARITY] offerRetry ${cases.size}/${cases.size} 逐字节一致")
    }

    // ------------------------------------------------------------------ wire helper（与录制 carrier 同形）

    private val hexChars = "0123456789abcdef"

    private fun hex(value: String): String = buildString {
        for (byte in value.encodeToByteArray()) {
            val v = byte.toInt() and 0xff
            append(hexChars[v shr 4]); append(hexChars[v and 0x0f])
        }
    }

    private fun decodePerFile(encoded: String): Map<String, Long> {
        if (encoded.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, Long>()
        for (part in encoded.split(',')) {
            val at = part.indexOf('=')
            if (at <= 0) continue
            val keyHex = part.substring(0, at)
            if (keyHex.length % 2 != 0) continue
            val nibbles = keyHex.map { Character.digit(it, 16) }
            if (nibbles.any { it < 0 }) continue
            val bytes = ByteArray(keyHex.length / 2) { i -> ((nibbles[i * 2] shl 4) or nibbles[i * 2 + 1]).toByte() }
            val value = part.substring(at + 1).toLongOrNull() ?: continue
            out[bytes.decodeToString()] = value
        }
        return out
    }

    private fun encodePerFile(perFile: Map<String, Long>): String =
        perFile.entries.sortedBy { hex(it.key) }.joinToString(",") { "${hex(it.key)}=${it.value}" }

    // ------------------------------------------------------------------ 缺 native fail-closed（反向验证的反面）

    /** 缺 native 时四功能必须照常走 Kotlin 算法、不崩 —— 这是剥离 Rust 前要钉死的核心判据。 */
    @Test
    fun missingNativeKeepsAllFourFunctionsWorking() {
        TransferTableTextSupport.install(null)
        TransferSpeedSupport.install(null)
        SessionGroupTitleSupport.install(null)
        TransferOfferRetrySupport.install(null, null)

        val (text, truncated) = truncateTableText("中".repeat(2000))
        assertEquals(4095, text?.let { it.encodeToByteArray().size })
        assertEquals(true, truncated)

        val speed = nextTransferSpeed(null, "f", 500_000L, 1_000L)
        assertEquals(null, speed.emaBps)
        assertEquals(1_000L, speed.nowMs)

        assertEquals(32, clampGroupTitle("a".repeat(64))?.length)
        assertEquals(32_000L, computeOfferRetryBackoffMs(5, 2_000L, 60_000L))
        assertEquals(true, isOfferBudgetExhausted(120_000L, 120_000L))

        assertTrue((TransferTableTextSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
        assertTrue((TransferSpeedSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
        assertTrue((SessionGroupTitleSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
        assertTrue((TransferOfferRetrySupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    /** native 在场但故意给出相反 verdict 时，生产结果仍等于 Kotlin 算法，不一致进台账。 */
    @Test
    fun nativeDisagreementDoesNotChangeKotlinResult() {
        TransferTableTextSupport.install { TruncateTableTextVerdict("WRONG", false) }
        TransferSpeedSupport.install { "9999|1|0|" }
        SessionGroupTitleSupport.install { "1WRONG" }
        TransferOfferRetrySupport.install({ "999" }, { "0" })

        assertEquals("abc" to null, truncateTableText("abc"))
        assertEquals(null, nextTransferSpeed(null, "f", 1L, 1L).emaBps)
        assertEquals("title", clampGroupTitle("title"))
        assertEquals(2_000L, computeOfferRetryBackoffMs(1, 2_000L, 60_000L))

        assertTrue((TransferTableTextSupport.stats()["nativeMismatches"] ?: 0L) > 0L)
        assertTrue((TransferSpeedSupport.stats()["nativeMismatches"] ?: 0L) > 0L)
        assertTrue((SessionGroupTitleSupport.stats()["nativeMismatches"] ?: 0L) > 0L)
        assertTrue((TransferOfferRetrySupport.stats()["nativeMismatches"] ?: 0L) > 0L)
    }

    /**
     * 反向验证说明（本测试自身不注入）：验证时把 [kotlinNextTransferSpeed] 的系数 `0.4` 临时改为
     * `0.5`，`nextTransferSpeedMatchesGoldenBitForBit` 必须出现 mismatch；恢复为 `0.4` 后重新全绿。
     * 执行记录写入 design/runtime-evidence/rust-strip-step1-kotlin-algorithms-restored.md。
     */
    private fun restoreProofInjectOneWrongCoefficient() = Unit
}
