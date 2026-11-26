// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import kotlinx.atomicfu.atomic

/**
 * 报价投递重试两处纯计算的裁决载体（Kotlin 原生算法为准，native 仅可选对账）。
 *
 * 完整剥离第一步：[kotlinOfferRetryBackoff] / [kotlinOfferBudgetExhausted] 已恢复为生产权威。
 * 这里保留 wire 编解码与 [decideBackoff] / [decideBudget] 入口；缺 hook / hook 抛错 /
 * hook 缺席一律返回 Kotlin 算法结果，不再 fail-fast；native 在场时只做可选对账并把
 * 不一致计入 [stats] 的 nativeMismatches。
 *
 * wire（与录制 carrier / JNI / C ABI 同形状，仅用于对账）：
 *   退避入 `"attempt|baseMs|capMs"` → 出十进制 Long 或 `"E"`；
 *   预算入 `"elapsedMs|budgetMs"` → 出 `"1"` / `"0"` 或 `"E"`。
 */
object TransferOfferRetrySupport {
    private val installed = atomic(false)
    private val backoffHook = atomic<((String) -> String?)?>(null)
    private val budgetHook = atomic<((String) -> String?)?>(null)
    private val nativeCalls = atomic(0L)
    private val nativeDecisions = atomic(0L)
    private val nativeErrors = atomic(0L)
    private val nativeUnavailable = atomic(0L)
    private val nativeMismatches = atomic(0L)

    /** 安装/替换两端对账 wire 来源；传 null 用于测试模拟 native 缺席。 */
    fun install(
        backoff: ((String) -> String?)?,
        budget: ((String) -> String?)?,
    ) {
        backoffHook.value = backoff
        budgetHook.value = budget
        installed.value = true
    }

    private fun ensureInstalled() {
        if (installed.value) return
        installed.value = true
        installPlatformTransferOfferRetryVerdict()
    }

    /** 退避裁决：Kotlin 算法结果为准；native 在场时可选对账，缺席/抛错不影响功能。 */
    internal fun decideBackoff(attempt: Int, baseMs: Long, capMs: Long): Long {
        val result = kotlinOfferRetryBackoff(attempt, baseMs, capMs)
        ensureInstalled()
        val verifier = backoffHook.value
        if (verifier == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val verdict = try {
            verifier("$attempt|$baseMs|$capMs")
        } catch (t: Throwable) {
            nativeErrors.incrementAndGet()
            return result
        }
        if (verdict == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        nativeCalls.incrementAndGet()
        nativeDecisions.incrementAndGet()
        if (verdict != result.toString()) nativeMismatches.incrementAndGet()
        return result
    }

    /** 预算裁决：Kotlin 算法结果为准；native 在场时可选对账，缺席/抛错不影响功能。 */
    internal fun decideBudget(elapsedMs: Long, budgetMs: Long): Boolean {
        val result = kotlinOfferBudgetExhausted(elapsedMs, budgetMs)
        ensureInstalled()
        val verifier = budgetHook.value
        if (verifier == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val verdict = try {
            verifier("$elapsedMs|$budgetMs")
        } catch (t: Throwable) {
            nativeErrors.incrementAndGet()
            return result
        }
        if (verdict == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        nativeCalls.incrementAndGet()
        nativeDecisions.incrementAndGet()
        val expected = if (result) "1" else "0"
        if (verdict != expected) nativeMismatches.incrementAndGet()
        return result
    }

    private fun failFast(cause: Throwable?): Nothing {
        throw IllegalStateException(FAIL_FAST_MESSAGE, cause)
    }

    fun stats(): Map<String, Long> = mapOf(
        "nativeCalls" to nativeCalls.value,
        "nativeDecisions" to nativeDecisions.value,
        "nativeErrors" to nativeErrors.value,
        "nativeUnavailable" to nativeUnavailable.value,
        "nativeMismatches" to nativeMismatches.value,
    )

    fun report(): String = "offerretry nativeCalls=${nativeCalls.value} " +
        "nativeDecisions=${nativeDecisions.value} nativeErrors=${nativeErrors.value} " +
        "nativeUnavailable=${nativeUnavailable.value} nativeMismatches=${nativeMismatches.value}"

    fun resetForTest() {
        nativeCalls.value = 0
        nativeDecisions.value = 0
        nativeErrors.value = 0
        nativeUnavailable.value = 0
        nativeMismatches.value = 0
    }

    /** 畸形 native wire 才抛；native 缺席走上面的 Kotlin 返回路径，不经过这里。 */
    private const val FAIL_FAST_MESSAGE = "Offer retry native returned an invalid wire; " +
        "the Kotlin algorithm is authoritative and was already applied. " +
        "The Rust native verdict seam has been removed; the Kotlin algorithm is authoritative."
}

/** 平台安装点：jvmSharedMain 装 JNI wire，iosMain 装 cinterop wire。 */
expect fun installPlatformTransferOfferRetryVerdict()

/** TransferManager.scheduleOfferRetry 唯一下游：退避计算（Kotlin 算法为准）。 */
internal fun computeOfferRetryBackoffMs(attempt: Int, baseMs: Long, capMs: Long): Long =
    TransferOfferRetrySupport.decideBackoff(attempt, baseMs, capMs)

/** TransferManager.attemptOfferRetry 唯一下游：预算判定（Kotlin 算法为准）。 */
internal fun isOfferBudgetExhausted(elapsedMs: Long, budgetMs: Long): Boolean =
    TransferOfferRetrySupport.decideBudget(elapsedMs, budgetMs)
