// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/**
 * JVM/Android：截断的 Rust native verdict 通道已随 crate 剥离，装 null。
 * [TransferTableTextSupport] 的 Kotlin 原生算法为准，缺 hook 走正常返回路径。
 */
actual fun installPlatformTransferTableTextVerdict() {
    TransferTableTextSupport.install(null)
}
