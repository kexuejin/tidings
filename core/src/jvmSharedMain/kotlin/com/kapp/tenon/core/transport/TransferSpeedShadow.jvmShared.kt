// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/**
 * JVM/Android：速度采样的 Rust native verdict 通道已随 crate 剥离，装 null。
 * [TransferSpeedSupport] 的 Kotlin 原生算法为准，缺 hook 走正常返回路径。
 */
actual fun installPlatformTransferSpeedVerdict() {
    TransferSpeedSupport.install(null)
}

/** JVM：逐位还原 EMA（与 Rust f64::from_bits 同口径）。 */
actual fun transferSpeedDoubleFromBits(bits: Long): Double = java.lang.Double.longBitsToDouble(bits)

/** JVM：逐位取 EMA（保留 NaN 载荷，与 Rust f64::to_bits 同口径）。 */
actual fun transferSpeedDoubleToRawBits(value: Double): Long = java.lang.Double.doubleToRawLongBits(value)
