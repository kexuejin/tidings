// SPDX-License-Identifier: GPL-3.0-only
@file:OptIn(ExperimentalForeignApi::class)

package com.kapp.tenon.core.transport

import kotlinx.cinterop.DoubleVar
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.LongVar
import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.pointed
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.value

/** iOS：逐位还原 EMA（与 Rust f64::from_bits / JVM longBitsToDouble 同口径）。 */
actual fun transferSpeedDoubleFromBits(bits: Long): Double = memScoped {
    val storage = alloc<LongVar>()
    storage.value = bits
    storage.ptr.reinterpret<DoubleVar>().pointed.value
}

/** iOS：逐位取 EMA（保留 NaN 载荷，与 Rust f64::to_bits 同口径）。 */
actual fun transferSpeedDoubleToRawBits(value: Double): Long = memScoped {
    val storage = alloc<DoubleVar>()
    storage.value = value
    storage.ptr.reinterpret<LongVar>().pointed.value
}
