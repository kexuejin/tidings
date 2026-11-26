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
 * 表格文字截断的 JVM 接线判据：Kotlin 原生算法为唯一权威（Rust native 已剥离）。
 *
 * - 缺 hook / hook 缺席：Kotlin UTF-8 边界截断照常生效，不崩、不放行未截断的超限文本；
 * - 注入 verdict：只做对账，不改写 Kotlin 结论，不一致如实记账。
 *
 * 恢复的 Kotlin 算法与 golden 的逐字节对拍由 RestoredKotlinAlgorithmsParityTest 钉住。
 */
class TransferTableTextBridgeTest {
    private data class Case(val id: String, val text: String?, val expected: Pair<String?, Boolean?>)

    private fun goldenFile(): File {
        System.getProperty("tenon.tableText.golden")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        var dir = File(System.getProperty("user.dir"))
        repeat(6) {
            val candidate = dir.resolve("core/src/jvmTest/resources/rust-strip-golden/truncate-table-text.jsonl")
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return File("core/src/jvmTest/resources/rust-strip-golden/truncate-table-text.jsonl")
        }
        return File("core/src/jvmTest/resources/rust-strip-golden/truncate-table-text.jsonl")
    }

    /**
     * JsonNull 是 JsonPrimitive 的子类，content 是 "null" 字符串 —— 必须显式判空。
     * 录制器还有一条 `{"$undefined":true}` 的生成用例，与 Rust oracle 同口径按 null 处理。
     */
    private fun JsonElement?.nullableText(): String? = when (this) {
        null, JsonNull -> null
        is JsonPrimitive -> content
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
                text = args.firstOrNull().nullableText(),
                expected = ok[0].nullableText() to ok[1].nullableText()?.let { it == "true" },
            )
        }
    }

    private fun parseWire(wire: String): Pair<String?, Boolean?> = when (wire.firstOrNull()) {
        'N' -> null to null
        '0' -> wire.substring(1) to null
        '1' -> wire.substring(1) to true
        else -> error("非法 wire：$wire")
    }

    @BeforeTest
    fun setUp() {
        TransferTableTextSupport.resetForTest()
        installPlatformTransferTableTextVerdict()
    }

    @AfterTest
    fun tearDown() {
        installPlatformTransferTableTextVerdict()
        TransferTableTextSupport.resetForTest()
    }

    @Test
    fun missingNativeUsesKotlinAlgorithm() {
        installPlatformTransferTableTextVerdict()
        TransferTableTextSupport.resetForTest()

        // 缺 native：Kotlin UTF-8 边界截断照常生效，不崩、不放行未截断的超限帧。
        val (text, truncated) = TransferTableTextSupport.decideTruncate("x".repeat(4097))
        assertEquals(4096, text?.length)
        assertEquals(true, truncated)
        assertTrue((TransferTableTextSupport.stats()["nativeUnavailable"] ?: 0L) > 0L, "缺 native 必须记账")

        // 生产薄桥同样走 Kotlin 算法。
        val (text2, truncated2) = truncateTableText("y".repeat(4097))
        assertEquals(4096, text2?.length)
        assertEquals(true, truncated2)
        // null 从来没有可截断的内容。
        assertEquals(null to null, truncateTableText(null))
    }

    @Test
    fun absentHookUsesKotlinAlgorithm() {
        TransferTableTextSupport.install(null)
        TransferTableTextSupport.resetForTest()
        assertEquals("abc" to null, TransferTableTextSupport.decideTruncate("abc"))
        assertTrue((TransferTableTextSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun injectedNativeOnlyReconciles() {
        TransferTableTextSupport.install { TruncateTableTextVerdict("INJECTED", true) }
        TransferTableTextSupport.resetForTest()
        assertEquals(
            "abc" to null,
            TransferTableTextSupport.decideTruncate("abc"),
            "Kotlin 算法为准；注入 native 不得改写结论",
        )
        val stats = TransferTableTextSupport.stats()
        assertEquals(1L, stats["nativeCalls"])
        assertTrue((stats["nativeMismatches"] ?: 0L) > 0L, "native 只做对账，不一致必须记账")
    }
}
