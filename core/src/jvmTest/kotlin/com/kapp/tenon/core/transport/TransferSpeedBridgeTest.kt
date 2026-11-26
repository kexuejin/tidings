// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import java.io.File
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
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
 * 速度采样的 JVM 接线判据：Kotlin 原生算法为唯一权威（Rust native 已剥离）。
 *
 * - 缺 hook / hook 缺席：Kotlin 原生算法为准，照常产出采样、不崩；
 * - 注入 verdict：只做对账，不改写 Kotlin 结论，不一致如实记账。
 *
 * 恢复的 Kotlin 算法与 golden 的逐字节对拍由 RestoredKotlinAlgorithmsParityTest 钉住。
 */
class TransferSpeedBridgeTest {
    private data class Case(
        val id: String,
        val prevNowMs: Long?,
        val prevEmaBits: Long?,
        val prevPerFile: String?,
        val fileId: String,
        val done: Long,
        val nowMs: Long,
        val expected: Triple<String, String?, String>,
    )

    private fun goldenFile(): File {
        System.getProperty("tenon.speed.golden")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        var dir = File(System.getProperty("user.dir"))
        repeat(6) {
            val candidate = dir.resolve("core/src/jvmTest/resources/rust-strip-golden/transfer-speed.jsonl")
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return File("core/src/jvmTest/resources/rust-strip-golden/transfer-speed.jsonl")
        }
        return File("core/src/jvmTest/resources/rust-strip-golden/transfer-speed.jsonl")
    }

    private fun JsonElement?.nullablePrimitive(): String? = when (this) {
        null, JsonNull -> null
        is JsonPrimitive -> content.takeIf { it != "null" }
        is JsonObject -> if (containsKey("\$undefined")) null else error("golden 字段不是纯量：$this")
        else -> error("golden 字段不是纯量：$this")
    }

    private fun loadCases(): List<Case> {
        val file = goldenFile()
        assertTrue(file.isFile, "golden 不存在：${file.path} —— 没验到，不冒充通过")
        val json = Json { ignoreUnknownKeys = true }
        return file.readLines().filter { it.isNotBlank() }.mapIndexed { index, line ->
            val obj = json.parseToJsonElement(line).jsonObject
            val args = obj.getValue("args") as JsonArray
            val ok = obj.getValue("ok") as JsonArray
            Case(
                id = obj.getValue("id").jsonPrimitive.content.ifBlank { "case-$index" },
                prevNowMs = args.getOrNull(0).nullablePrimitive()?.toLongOrNull(),
                prevEmaBits = args.getOrNull(1).nullablePrimitive()?.toLongOrNull(),
                prevPerFile = args.getOrNull(2).nullablePrimitive(),
                fileId = args.getOrNull(3).nullablePrimitive() ?: "",
                done = args.getOrNull(4).nullablePrimitive()?.toLongOrNull() ?: 0L,
                nowMs = args.getOrNull(5).nullablePrimitive()?.toLongOrNull() ?: 0L,
                expected = Triple(
                    ok[0].nullablePrimitive() ?: "",
                    ok.getOrNull(1).nullablePrimitive(),
                    ok.getOrNull(2).nullablePrimitive() ?: "",
                ),
            )
        }
    }

    private fun hex(value: String): String = buildString {
        for (byte in value.toByteArray()) {
            val v = byte.toInt() and 0xff
            append(HEX[v shr 4])
            append(HEX[v and 0x0f])
        }
    }

    private fun inputWire(c: Case): String {
        val ema = c.prevEmaBits
        return listOf(
            if (c.prevNowMs == null) "0" else "1",
            (c.prevNowMs ?: 0L).toString(),
            if (ema == null) "0" else "1",
            ema?.toString() ?: "",
            c.prevPerFile ?: "",
            hex(c.fileId),
            c.done.toString(),
            c.nowMs.toString(),
        ).joinToString("|")
    }

    private fun decodePerFile(encoded: String): Map<String, Long> {
        if (encoded.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, Long>()
        for (part in encoded.split(',')) {
            val at = part.indexOf('=')
            if (at <= 0) continue
            val keyHex = part.substring(0, at)
            if (keyHex.length % 2 != 0) continue
            if (keyHex.any { Character.digit(it, 16) < 0 }) continue
            val bytes = ByteArray(keyHex.length / 2) { i ->
                ((Character.digit(keyHex[i * 2], 16) shl 4) or Character.digit(keyHex[i * 2 + 1], 16)).toByte()
            }
            val value = part.substring(at + 1).toLongOrNull() ?: continue
            out[bytes.decodeToString()] = value
        }
        return out
    }

    private fun sample(c: Case): TransferSpeedSample? = c.prevNowMs?.let { now ->
        TransferSpeedSample(
            now,
            decodePerFile(c.prevPerFile ?: ""),
            c.prevEmaBits?.let { java.lang.Double.longBitsToDouble(it) },
        )
    }

    @BeforeTest
    fun setUp() {
        TransferSpeedSupport.resetForTest()
        installPlatformTransferSpeedVerdict()
    }

    @AfterTest
    fun tearDown() {
        installPlatformTransferSpeedVerdict()
        TransferSpeedSupport.resetForTest()
    }

    @Test
    fun missingNativeUsesKotlinAlgorithm() {
        installPlatformTransferSpeedVerdict()
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(null, "f1", 500_000L, 1_500L)
        assertEquals(null, s.emaBps, "首个采样 Kotlin 算法给出 null，不崩也不编造速度")
        assertEquals(1_500L, s.nowMs)
        assertEquals(500_000L, s.perFile.getValue("f1"))
        assertTrue((TransferSpeedSupport.stats()["nativeUnavailable"] ?: 0L) > 0L, "缺 native 必须记账")
    }

    @Test
    fun absentHookUsesKotlinAlgorithm() {
        TransferSpeedSupport.install(null)
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(null, "f1", 0L, 1_000L)
        assertEquals(1_000L, s.nowMs)
        assertEquals(null, s.emaBps)
        assertTrue((TransferSpeedSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun injectedNativeOnlyReconciles() {
        TransferSpeedSupport.install { "2000|1|4695119159766286336|6632=500000" }
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(null, "f2", 500_000L, 2_000L)
        assertEquals(null, s.emaBps, "Kotlin 为准：首采样没有基准，注入 native 不得改写")
        assertEquals(2_000L, s.nowMs)
        assertEquals(500_000L, s.perFile.getValue("f2"))
        assertEquals(1L, TransferSpeedSupport.stats()["nativeCalls"])
        assertTrue((TransferSpeedSupport.stats()["nativeMismatches"] ?: 0L) > 0L, "native 只做对账，不一致必须记账")
    }

    private companion object {
        const val HEX = "0123456789abcdef"
    }
}
