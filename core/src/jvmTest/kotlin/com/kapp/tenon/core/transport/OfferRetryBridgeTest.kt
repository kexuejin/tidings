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
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 报价重试纯计算的 JVM 接线判据：Kotlin 原生算法为唯一权威（Rust native 已剥离）。
 *
 * - 缺 hook / hook 缺席：Kotlin 退避/预算算法照常算出，不崩、不猜错值；
 * - 注入 verdict：只做对账，不改写 Kotlin 结论，不一致如实记账。
 *
 * 恢复的 Kotlin 算法与 golden 的逐字节对拍由 RestoredKotlinAlgorithmsParityTest 钉住。
 */
class OfferRetryBridgeTest {
    private data class Case(val fn: String, val wire: String, val ok: String)

    private fun goldenFile(): File {
        System.getProperty("tenon.offerRetry.golden")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        var dir = File(System.getProperty("user.dir"))
        repeat(6) {
            val candidate = dir.resolve("core/src/jvmTest/resources/rust-strip-golden/offer-retry.jsonl")
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return File("core/src/jvmTest/resources/rust-strip-golden/offer-retry.jsonl")
        }
        return File("core/src/jvmTest/resources/rust-strip-golden/offer-retry.jsonl")
    }

    private fun loadCases(): List<Case> {
        val file = goldenFile()
        assertTrue(file.isFile, "golden 不存在：${file.path} —— 没验到，不冒充通过")
        val json = Json { ignoreUnknownKeys = true }
        return file.readLines().filter { it.isNotBlank() }.map { line ->
            val obj = json.parseToJsonElement(line).jsonObject
            Case(
                obj.getValue("fn").jsonPrimitive.content,
                (obj.getValue("args") as JsonArray)[0].jsonPrimitive.content,
                obj.getValue("ok").jsonPrimitive.content,
            )
        }
    }

    @BeforeTest
    fun setUp() {
        TransferOfferRetrySupport.resetForTest()
        installPlatformTransferOfferRetryVerdict()
    }

    @AfterTest
    fun tearDown() {
        installPlatformTransferOfferRetryVerdict()
        TransferOfferRetrySupport.resetForTest()
    }

    @Test
    fun missingNativeUsesKotlinAlgorithm() {
        installPlatformTransferOfferRetryVerdict()
        TransferOfferRetrySupport.resetForTest()
        assertEquals(2_000L, computeOfferRetryBackoffMs(1, 2_000L, 60_000L), "缺 native：Kotlin 退避照常算出，不崩")
        assertEquals(true, isOfferBudgetExhausted(120_000L, 120_000L), "预算包含边界")
        assertTrue((TransferOfferRetrySupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun absentHookUsesKotlinAlgorithm() {
        TransferOfferRetrySupport.install(null, null)
        TransferOfferRetrySupport.resetForTest()
        assertEquals(32_000L, computeOfferRetryBackoffMs(5, 2_000L, 60_000L))
        assertEquals(false, isOfferBudgetExhausted(119_999L, 120_000L))
        assertTrue((TransferOfferRetrySupport.stats()["nativeUnavailable"] ?: 0L) > 0L)
    }

    @Test
    fun injectedNativeOnlyReconciles() {
        TransferOfferRetrySupport.install({ "1234" }, { "1" })
        TransferOfferRetrySupport.resetForTest()
        assertEquals(2_000L, computeOfferRetryBackoffMs(1, 2_000L, 60_000L), "Kotlin 为准；注入 native 不得改写")
        assertEquals(false, isOfferBudgetExhausted(0L, 120_000L))
        val stats = TransferOfferRetrySupport.stats()
        assertEquals(2L, stats["nativeCalls"])
        assertTrue((stats["nativeMismatches"] ?: 0L) > 0L, "native 只做对账，不一致必须记账")
    }
}
