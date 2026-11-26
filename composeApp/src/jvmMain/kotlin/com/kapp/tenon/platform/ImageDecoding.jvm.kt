// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.platform

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jetbrains.skia.Image
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI

/**
 * 桌面走 Skia（Compose 桌面版自带）。
 *
 * `makeFromEncoded` 是**惰性**的：它只把编码数据包起来，真正的像素在第一次画的时候才解 ——
 * 所以一张大图在预览里会被直接按显示尺寸采样，而不是先整张解进内存。
 */
actual fun decodeImageBytes(bytes: ByteArray): ImageBitmap? =
    runCatching { Image.makeFromEncoded(bytes).toComposeImageBitmap() }.getOrNull()

actual suspend fun fetchRemoteImageBytes(url: String, maxBytes: Int): ByteArray? =
    withContext(Dispatchers.IO) {
        runCatching {
            val trimmed = url.trim()
            val scheme = URI(trimmed).scheme?.lowercase()
            if (scheme != "https" && scheme != "http") return@runCatching null
            val conn = (URI(trimmed).toURL().openConnection() as? HttpURLConnection) ?: return@runCatching null
            conn.instanceFollowRedirects = true
            conn.connectTimeout = 5_000
            conn.readTimeout = 8_000
            conn.setRequestProperty("Accept", "image/*")
            try {
                if (conn.responseCode !in 200..299) return@runCatching null
                val contentLength = conn.contentLengthLong
                if (contentLength > maxBytes) return@runCatching null
                conn.inputStream.use { input ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > maxBytes) return@runCatching null
                        out.write(buf, 0, n)
                    }
                    out.toByteArray()
                }
            } finally {
                conn.disconnect()
            }
        }.getOrNull()
    }
