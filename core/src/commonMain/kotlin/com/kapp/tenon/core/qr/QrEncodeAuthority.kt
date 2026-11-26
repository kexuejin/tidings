// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.qr

/**
 * [QrEncoder] 的生产权威入口。
 *
 * 完整剥离后这里就是 Kotlin 直调：矩阵由 [QrEncoder] 原实现产出，不再经过 native
 * 双跑裁决层。返回值与剥离前逐字节相同（剥离前的裁决只在两侧逐字节一致时才采信）。
 *
 * 不改 QrEncoder.kt 本身：录制 golden 的裸 kotlinc 只能编译它 + 标准库，入口只发生在调用侧。
 */
object QrEncodeAuthority {
    fun encode(text: String, mask: Int? = null): QrEncoder.QrCode =
        if (mask == null) QrEncoder.encode(text) else QrEncoder.encode(text, mask)
}
