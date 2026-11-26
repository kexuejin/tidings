// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.crypto

/**
 * [TlsPin.parse] 的生产权威入口。
 *
 * 完整剥离后就是 Kotlin 直调：形状与 TlsPin.parse 一字不变，绝不抛错、不截断。
 * 这是握手校验的**只读解析**，不碰密文加解密；ArtifactVerify / AES seal/open 不在本入口内。
 */
object TlsPinAuthority {
    fun parse(raw: String?): TlsPin? = TlsPin.parse(raw)
}
