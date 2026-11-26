// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

import com.kapp.tenon.core.transport.kotlinClampGroupTitle
import kotlinx.atomicfu.atomic

/**
 * 群会话标题的裁决载体（Kotlin 原生算法为准，native 仅可选对账）。
 *
 * 完整剥离第一步：[kotlinClampGroupTitle] 已恢复为生产权威（trim、空即 null、按 UTF-16
 * 字符退到 32 字节内、无省略号）。这里保留 [decideTitle] 入口与 wire 编解码；缺 hook /
 * hook 抛错 / hook 缺席一律返回 Kotlin 算法结果，不再 fail-fast；native 在场时只做可选
 * 对账并把不一致计入 [stats] 的 nativeMismatches。
 */
object SessionGroupTitleSupport {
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
        installPlatformSessionGroupTitleVerdict()
    }

    /** 生产裁决：Kotlin 算法结果为准；native 在场时可选对账，缺席/抛错不影响功能。 */
    internal fun decideTitle(raw: String?): String? {
        val result = kotlinClampGroupTitle(raw)
        if (raw == null) return result
        ensureInstalled()
        val verifier = hook.value
        if (verifier == null) {
            nativeUnavailable.incrementAndGet()
            return result
        }
        val verdict = try {
            verifier(encodeInput(raw))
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
        if (verdict != outcomeWire(result)) nativeMismatches.incrementAndGet()
        return result
    }

    private fun encodeInput(raw: String?): String = if (raw == null) "0" else "1$raw"

    private fun outcomeWire(value: String?): String = if (value == null) "0" else "1$value"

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

    fun report(): String = "grouptitle nativeCalls=${nativeCalls.value} " +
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
    private const val FAIL_FAST_MESSAGE = "Group title native returned an invalid wire; " +
        "the Kotlin algorithm is authoritative and was already applied. " +
        "The Rust native verdict seam has been removed; the Kotlin algorithm is authoritative."
}

/** 平台安装点：jvmSharedMain 装 JNI wire，iosMain 装 cinterop wire。 */
expect fun installPlatformSessionGroupTitleVerdict()
