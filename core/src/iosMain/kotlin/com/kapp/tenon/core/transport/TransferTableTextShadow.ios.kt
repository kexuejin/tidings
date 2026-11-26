// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/** iOS：截断的 Rust native verdict 通道已随 crate 剥离，装 null（Kotlin 算法为准）。 */
actual fun installPlatformTransferTableTextVerdict() {
    TransferTableTextSupport.install(null)
}
