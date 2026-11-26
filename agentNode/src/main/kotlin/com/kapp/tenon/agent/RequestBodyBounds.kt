// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import java.io.ByteArrayOutputStream
import java.io.InputStream

/**
 * 控制面请求体的统一有界读（CORE-CODE-REVIEW §2 agentNode P1-3）。
 *
 * `HttpExchange.requestBody` 的长度没有上限，而旧写法 `exchange.requestBody.readBytes()`
 * 会把整段先拉进堆再判断长度 —— 控制面绑回环、生产 token 为空时鉴权恒真，于是一个
 * 本机进程发一个超大 POST 就是**不需要密钥的 OOM**。
 *
 * 这份实现原本住在 webhook 路由文件里；提到这里让 JSON 路由、port-invoke、webhook
 * 三条入口共用同一个有界读 —— 同一个向量不许修一处漏两处。超限一律回 413，语义
 * 与 webhook 保持一致。
 */

/** JSON 类路由单条请求体的上限，与 webhook 同一口径：宽裕，但把堆占用钉死。 */
internal const val MAX_JSON_BODY_BYTES: Int = 8 * 1024 * 1024

/**
 * 读一个请求体，超过 [limit] 字节返回 null（调用方回 413）。
 *
 * 分块读而不是 `readBytes()`：后者先把整段拉进堆再判断长度，判出来的时候
 * 内存已经付出去了。这里最多持有 limit + 一个缓冲区。
 *
 * 不看 `Content-Length`：它可以缺失、可以撒谎，真正的判据只能是「我读到了多少」。
 */
internal fun readBoundedBody(input: InputStream, limit: Int): ByteArray? {
    val out = ByteArrayOutputStream(minOf(limit, 64 * 1024))
    val buf = ByteArray(8 * 1024)
    var total = 0
    while (true) {
        val n = input.read(buf)
        if (n < 0) break
        total += n
        if (total > limit) return null
        out.write(buf, 0, n)
    }
    return out.toByteArray()
}
