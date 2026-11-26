// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 速度采样薄桥的共同行为：Kotlin 原生 EMA/Map 算法为准，native verdict 只做可选对账；
 * 缺 verdict 时照常返回 Kotlin 采样结果，不崩。
 * 恢复算法与 304 条 golden 的逐字节对拍在 RestoredKotlinAlgorithmsParityTest。
 */
class TransferSpeedSampleTest {

    @AfterTest
    fun restore() {
        installPlatformTransferSpeedVerdict()
        TransferSpeedSupport.resetForTest()
    }

    @Test
    fun firstSampleUsesKotlinAlgorithmWithNativeReconciliation() {
        var input: String? = null
        TransferSpeedSupport.install { wire ->
            input = wire
            "1000|0||6631=0"
        }
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(null, "f1", 0L, 1_000L)
        assertNull(s.emaBps)
        assertEquals(0L, s.totalDone)
        assertEquals(1_000L, s.nowMs)
        assertTrue(input!!.startsWith("0|0|0||"), "prev 缺席必须以 0|0|0 进 wire：$input")
        assertEquals(1L, TransferSpeedSupport.stats()["nativeCalls"])
    }

    @Test
    fun agreeingNativeVerdictRecordsNoMismatch() {
        // 800000.0 的原始 IEEE-754 位（用位而不是浮点文本，钉住逐字节口径）
        val bits = "4695119159766286336"
        TransferSpeedSupport.install { "2000|1|$bits|6632=500000,6631=0" }
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(
            TransferSpeedSample(1_000L, mapOf("f1" to 0L), 1_000_000.0),
            "f2",
            500_000L,
            2_000L,
        )
        assertEquals(800_000.0, s.emaBps!!, 0.0)
        assertEquals(500_000L, s.perFile.getValue("f2"))
        assertEquals(2_000L, s.nowMs)
        assertEquals(1L, TransferSpeedSupport.stats()["nativeCalls"])
        assertEquals(0L, TransferSpeedSupport.stats()["nativeMismatches"], "native 与 Kotlin 一致时不记账分歧")
    }

    @Test
    fun missingVerdictUsesKotlinAlgorithm() {
        TransferSpeedSupport.install(null)
        TransferSpeedSupport.resetForTest()
        val s = nextTransferSpeed(null, "f1", 0L, 1_000L)
        assertEquals(1_000L, s.nowMs)
        assertEquals(null, s.emaBps)
        assertEquals(0L, s.totalDone)
        assertTrue((TransferSpeedSupport.stats()["nativeUnavailable"] ?: 0L) > 0L, "缺 native 必须记账，但不崩")
    }

    @Test
    fun totalDoneSumsAllFilesInOneTransfer() {
        val s = TransferSpeedSample(
            1_000L,
            mapOf("f1" to 1_000_000L, "f2" to 500_000L),
            null,
        )
        assertEquals(1_500_000L, s.totalDone)
    }
}
