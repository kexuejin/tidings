// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.FileTransfer
import com.kapp.tenon.core.protocol.Limits

/**
 * 四个「Rust 唯一实现」函数的 Kotlin 原生算法（完整剥离第一步的保命恢复）。
 *
 * 这些实现逐行取自各自迁移提交之前的 Kotlin 生产源码（原函数体），并与 Rust 规格
 * 逐字节对齐：
 *  - [kotlinTruncateTableText] ← `crates/truncate-table-text/src/pure.rs::truncate_table_text`
 *  - [kotlinNextTransferSpeed] ← `crates/transfer-speed/src/pure.rs::next_transfer_speed`
 *  - [kotlinClampGroupTitle]   ← `crates/session/src/lib.rs::clamp_group_title`
 *  - [kotlinOfferRetryBackoff] / [kotlinOfferBudgetExhausted]
 *                              ← `crates/transport/src/offer_retry.rs`
 *
 * 生产薄桥（TransferManager / NodeOutbound / Support）保持原签名不变；Support 以这里的
 * Kotlin 算法为准，native hook 只在装了的时候做可选对账。缺 native 时四个功能照常跑，
 * 不再 fail-fast。golden 逐字节对拍见 `:core:jvmTest` 的 RestoredKotlinAlgorithmsParityTest。
 */

/** 采样间隔下限：两次事件挨得太近就不重算，沿用上次 EMA（速率读数才有秒级稳定性）。 */
internal const val RESTORED_SPEED_SAMPLE_INTERVAL_MS: Long = 500L

/**
 * 表格文字按**字节**截断，并如实报告"截过"（UTF-8 字符边界回退，无省略号）。
 *
 * 上限 `TABLE_TEXT_LIMIT_BYTES`（4096，与 TCP 控制帧体同限）；切点必须是 UTF-8 起始字节，
 * 续字节高两位是 `10`。返回 `(上线文本, 是否截断)`；只有真的截过才带 `true`。
 */
internal fun kotlinTruncateTableText(text: String?): Pair<String?, Boolean?> {
    if (text == null) return null to null
    val bytes = text.encodeToByteArray()
    val limit = FileTransfer.TABLE_TEXT_LIMIT_BYTES
    if (bytes.size <= limit) return text to null
    var end = limit
    while (end > 0 && (bytes[end].toInt() and 0xC0) == 0x80) end--
    return bytes.decodeToString(0, end) to true
}

/**
 * 由上一次采样推出下一次。EMA 系数 0.4/0.6；首个采样无基准 ⇒ [TransferSpeedSample.emaBps] 为 null。
 *
 * 逐行对齐 Rust：
 *  - `elapsed = nowMs - prev.nowMs`（Long 回绕，Rust `wrapping_sub`）；
 *  - `elapsed < 500` ⇒ **原样返回 prev**（连本次 perFile 更新也丢弃）；
 *  - `inst = (sum(perFile) - prev.totalDone).coerceAtLeast(0) * 1000.0 / elapsed`；
 *  - `ema = old?.let { inst * 0.4 + it * 0.6 } ?: inst`（操作数顺序与 Rust 一致，原始 IEEE-754 位）。
 */
internal fun kotlinNextTransferSpeed(
    prev: TransferSpeedSample?,
    fileId: String,
    done: Long,
    nowMs: Long,
): TransferSpeedSample {
    val perFile = (prev?.perFile ?: emptyMap()) + (fileId to done)
    if (prev == null) return TransferSpeedSample(nowMs, perFile, null)
    val elapsed = nowMs - prev.nowMs
    if (elapsed < RESTORED_SPEED_SAMPLE_INTERVAL_MS) return prev
    val inst = (perFile.values.sum() - prev.totalDone).coerceAtLeast(0L) * 1000.0 / elapsed
    val ema = prev.emaBps?.let { inst * 0.4 + it * 0.6 } ?: inst
    return TransferSpeedSample(nowMs, perFile, ema)
}

/**
 * 群会话标题截断：trim → 空即 null → 超 32 字节按 UTF-16 字符 `dropLast(1)` 退到上限内、
 * 不加省略号 → 空即 null。与 `clamp_utf8` 语义不同（后者带省略号）。
 */
internal fun kotlinClampGroupTitle(raw: String?): String? {
    val t = raw?.trim().orEmpty()
    if (t.isEmpty()) return null
    if (Codec.utf8ByteLength(t) <= Limits.GROUP_NAME) return t
    var out = t
    while (out.isNotEmpty() && Codec.utf8ByteLength(out) > Limits.GROUP_NAME) out = out.dropLast(1)
    return out.ifEmpty { null }
}

/**
 * 报价重试退避：`minOf(baseMs shl (attempt - 1), capMs)`。
 *
 * Kotlin `Long.shl(Int)` 把移位位数截到低 6 位，`attempt - 1` 是回绕的 Int 减法 —— 与 Rust
 * `wrapping_sub(1) as u32` + `wrapping_shl` 逐位一致（attempt=0/64/65/Int.MIN 的回绕边界）。
 */
internal fun kotlinOfferRetryBackoff(attempt: Int, baseMs: Long, capMs: Long): Long =
    minOf(baseMs shl (attempt - 1), capMs)

/** 报价投递预算：`elapsed >= budget`，含恰好等于预算的边界。 */
internal fun kotlinOfferBudgetExhausted(elapsedMs: Long, budgetMs: Long): Boolean =
    elapsedMs >= budgetMs
