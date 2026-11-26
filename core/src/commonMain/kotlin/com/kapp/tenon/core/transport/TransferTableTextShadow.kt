// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import kotlinx.atomicfu.atomic

/**
 * 表格文字截断的裁决载体（Kotlin 原生算法为准，native 仅可选对账）。
 *
 * 完整剥离第一步：[kotlinTruncateTableText] 已恢复为生产权威。这里保留 [decideTruncate]
 * 入口，缺 hook / hook 抛错 / hook 缺席一律返回 Kotlin 算法结果，不再 fail-fast；native 在场
 * 时只做逐字节对账并把不一致计入 [stats] 的 nativeMismatches。
 *
 * null 输入仍是唯一的无操作路径（没有文字视图就没有可截断内容），不会触发对账。
 */
data class TruncateTableTextVerdict(val text: String?, val truncated: Boolean?)

/** 平台安装点：jvmSharedMain 装 JNI 桥，iosMain 装 cinterop 桥。 */
expect fun installPlatformTransferTableTextVerdict()

/**
 * 生产裁决：Kotlin 算法结果为准；native 在场时可选对账，缺席/抛错不影响功能。
 */
object TransferTableTextSupport {
    private val installed = atomic(false)
    private val hook = atomic<((String?) -> TruncateTableTextVerdict?)?>(null)
    private val nativeCalls = atomic(0L)
    private val nativeDecisions = atomic(0L)
    private val nativeErrors = atomic(0L)
    private val nativeUnavailable = atomic(0L)
    private val nativeMismatches = atomic(0L)

    /** 安装/替换对账来源；传 null 用于测试模拟 native 缺席。 */
    fun install(verdict: ((String?) -> TruncateTableTextVerdict?)?) {
        hook.value = verdict
        installed.value = true
    }

    private fun ensureInstalled() {
        if (installed.value) return
        installed.value = true
        installPlatformTransferTableTextVerdict()
    }

    fun decideTruncate(text: String?): Pair<String?, Boolean?> {
        // null = 这次报价根本没有文字视图，没有任何内容需要截断；不触发对账。
        if (text == null) return null to null
        val result = kotlinTruncateTableText(text)
        ensureInstalled()
        val verifier = hook.value
        if (verifier == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val verdict = try {
            verifier(text)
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
        if (verdict.text != result.first || verdict.truncated != result.second) {
            nativeMismatches.incrementAndGet()
        }
        return result
    }

    /** 旧名兼容：与 [decideTruncate] 同义。 */
    fun decide(text: String?): Pair<String?, Boolean?> = decideTruncate(text)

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

    fun resetForTest() {
        nativeCalls.value = 0
        nativeDecisions.value = 0
        nativeErrors.value = 0
        nativeUnavailable.value = 0
        nativeMismatches.value = 0
    }

    fun report(): String = "tableText nativeCalls=${nativeCalls.value} " +
        "nativeDecisions=${nativeDecisions.value} nativeErrors=${nativeErrors.value} " +
        "nativeUnavailable=${nativeUnavailable.value} nativeMismatches=${nativeMismatches.value}"

    /** 畸形 native verdict 才抛；native 缺席走上面的 Kotlin 返回路径，不经过这里。 */
    private const val FAIL_FAST_MESSAGE = "Table-text native returned an invalid verdict; " +
        "the Kotlin algorithm is authoritative and was already applied. " +
        "The Rust native verdict seam has been removed; the Kotlin algorithm is authoritative."
}
