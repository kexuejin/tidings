// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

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
 * 群会话标题的 JVM 接线判据：Kotlin 原生算法为唯一权威（Rust native 已剥离）。
 *
 * - 缺 hook / hook 缺席：Kotlin 裁字算法照常生效，不崩、不编造标题；
 * - 注入 verdict：只做对账，不改写 Kotlin 结论，不一致如实记账。
 *
 * 恢复的 Kotlin 算法与 golden 的逐字节对拍由 RestoredKotlinAlgorithmsParityTest 钉住。
 */
class GroupTitleBridgeTest {
    private data class Case(val id: String, val raw: String?, val expectedWire: String)

    private fun goldenFile(): File {
        System.getProperty("tenon.groupTitle.golden")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        var dir = File(System.getProperty("user.dir"))
        repeat(6) {
            val candidate = dir.resolve("core/src/jvmTest/resources/rust-strip-golden/group-title.jsonl")
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return File("core/src/jvmTest/resources/rust-strip-golden/group-title.jsonl")
        }
        return File("core/src/jvmTest/resources/rust-strip-golden/group-title.jsonl")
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
            val raw = (obj.getValue("args") as JsonArray).getOrNull(0).nullablePrimitive()
            val ok = obj.getValue("ok").nullablePrimitive()
            Case(obj.getValue("id").jsonPrimitive.content.ifBlank { "case-$index" }, raw,
                if (ok == null) "0" else "1$ok")
        }
    }

    @BeforeTest
    fun setUp() {
        SessionGroupTitleSupport.resetForTest()
        installPlatformSessionGroupTitleVerdict()
    }

    @AfterTest
    fun tearDown() {
        installPlatformSessionGroupTitleVerdict()
        SessionGroupTitleSupport.resetForTest()
    }

    @Test
    fun missingNativeUsesKotlinAlgorithm() {
        installPlatformSessionGroupTitleVerdict()
        SessionGroupTitleSupport.resetForTest()
        val title = clampGroupTitle("a".repeat(64))
        assertEquals(32, title?.length, "缺 native：Kotlin 按 32 字节退到上限，不崩")
        assertTrue((SessionGroupTitleSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun absentHookUsesKotlinAlgorithm() {
        SessionGroupTitleSupport.install(null)
        SessionGroupTitleSupport.resetForTest()
        assertEquals("title", clampGroupTitle("title"))
        assertEquals(null, clampGroupTitle("   "))
        assertTrue((SessionGroupTitleSupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun injectedNativeOnlyReconciles() {
        SessionGroupTitleSupport.install { "1INJECTED" }
        SessionGroupTitleSupport.resetForTest()
        assertEquals("whatever", clampGroupTitle("whatever"), "Kotlin 为准；注入 native 不得改写")
        assertEquals(1L, SessionGroupTitleSupport.stats()["nativeCalls"])
        assertTrue((SessionGroupTitleSupport.stats()["nativeMismatches"] ?: 0L) > 0L, "native 只做对账，不一致必须记账")
        SessionGroupTitleSupport.install { "0" }
        assertEquals("whatever", clampGroupTitle("whatever"))
    }
}
