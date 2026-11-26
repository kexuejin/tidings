// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.platform

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jetbrains.skia.Image
import platform.Foundation.NSData
import platform.Foundation.NSURL
import platform.Foundation.dataWithContentsOfURL
import platform.posix.memcpy

/**
 * iOS 与桌面同一条路：Compose Multiplatform 在 iOS 上也是 Skia。
 *
 * `makeFromEncoded` 是**惰性**的：它只把编码数据包起来，真正的像素在第一次画的时候才解 ——
 * 所以一张大图在预览里会被直接按显示尺寸采样，而不是先整张解进内存。
 */
actual fun decodeImageBytes(bytes: ByteArray): ImageBitmap? =
    runCatching { Image.makeFromEncoded(bytes).toComposeImageBitmap() }.getOrNull()

@OptIn(ExperimentalForeignApi::class)
actual suspend fun fetchRemoteImageBytes(url: String, maxBytes: Int): ByteArray? =
    withContext(Dispatchers.Default) {
        runCatching {
            val trimmed = url.trim()
            if (!trimmed.startsWith("https://", ignoreCase = true) &&
                !trimmed.startsWith("http://", ignoreCase = true)
            ) {
                return@runCatching null
            }
            val nsUrl = NSURL.URLWithString(trimmed) ?: return@runCatching null
            val data = NSData.dataWithContentsOfURL(nsUrl) ?: return@runCatching null
            val len = data.length.toInt()
            if (len <= 0 || len > maxBytes) return@runCatching null
            val bytesPtr = data.bytes ?: return@runCatching null
            val out = ByteArray(len)
            out.usePinned { pinned ->
                memcpy(pinned.addressOf(0), bytesPtr, len.toULong())
            }
            out
        }.getOrNull()
    }
