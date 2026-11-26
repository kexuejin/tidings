// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.crypto

/**
 * AES-GCM seal 的生产权威入口（**只加密方向**）。
 *
 * 完整剥离后就是 Kotlin 直调，落盘密文与剥离前逐字节相同。
 * 本文件**没有**解密入口：恢复包 open 必须保持 Kotlin 原实现 —— 历史密文不在对拍覆盖内，
 * 一旦解不开不可逆。守卫测试钉住「open 路径不得出现权威入口调用」这条红线。
 */
internal fun aes256GcmSealAuthoritative(
    key: ByteArray,
    nonce: ByteArray,
    plaintext: ByteArray,
    aad: ByteArray,
): ByteArray = aes256GcmSeal(key, nonce, plaintext, aad)
