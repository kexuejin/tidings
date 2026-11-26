// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/** iOS：速度采样的 Rust native verdict 通道已随 crate 剥离，装 null（Kotlin 算法为准）。 */
actual fun installPlatformTransferSpeedVerdict() {
    TransferSpeedSupport.install(null)
}
