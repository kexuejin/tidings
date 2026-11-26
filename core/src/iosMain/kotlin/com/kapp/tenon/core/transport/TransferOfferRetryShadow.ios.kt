// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

/** iOS：报价重试的 Rust native verdict 通道已随 seam 剥离，装 null（Kotlin 算法为准）。 */
actual fun installPlatformTransferOfferRetryVerdict() {
    TransferOfferRetrySupport.install(null, null)
}
