// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/**
 * JVM/Android：报价重试的 Rust native verdict 通道已随 seam 剥离，装 null。
 * [TransferOfferRetrySupport] 的 Kotlin 原生算法为准，缺 hook 走正常返回路径。
 */
actual fun installPlatformTransferOfferRetryVerdict() {
    TransferOfferRetrySupport.install(null, null)
}
