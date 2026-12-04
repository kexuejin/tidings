// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

/**
 * 中继配置在设置页上的**只读快照**。
 *
 * 为什么不是三个散落字段：这几个读数必须来自同一次读（配了什么、这次连上没有、
 * 本机有没有条件连），分开传就会出现「已配置 + 在线 + 没有 HTTP 通路」这种自相矛盾的
 * 组合 —— 与 [WanHostStatus] 同一条纪律（诊断字段要么如实、要么不存在）。
 *
 * [online] 是**健康检查的结果**，不是「配置了就在线」：中继是另一台机器上的服务，
 * 它挂了的时候这里必须如实说离线。
 */
data class RemoteRelayStatus(
    /** 已保存的配置；null = 未配置。 */
    val configured: RemoteRelayConfig? = null,
    /** 本次运行的中继探活结果（配置为 null 时恒为 false）。 */
    val online: Boolean = false,
    /** 本机已知的、会让它「配了也连不上」的原因；null = 没有这类问题。 */
    val problem: RemoteRelayProblem? = null,
) {
    val isConfigured: Boolean get() = configured != null
}

/** 中继「配了也连不上」的本机原因。 */
enum class RemoteRelayProblem {
    /**
     * 这台设备的平台层没有 HTTP 通路（`AppPlatform.httpClient` 回落到占位实现）。
     *
     * 为什么不静默：`RemoteRelayClient` 的每个请求都在 `runCatching` 里，抛出来的
     * `PlatformCapabilityUnavailable` 会被吞成「false / 空列表」—— 界面上就变成
     * 「配好了，但一直离线」，用户只会怀疑地址填错了。这一格就是为了让那句话有出处。
     */
    NoHttpClient,
}

/**
 * 「本机有没有能连中继的 HTTP 通路」→ 对应的说明原因（没有就返回 null）。
 *
 * 抽成纯函数是为了能被单测直接钉住两个方向：真机三端都没有 override `httpClient`
 * （只有 `InMemoryAppPlatform` 有），所以这条判据在真机上是**常态**而不是边角情况；
 * 而它一旦写反（把「有」判成「没有」），界面就会对着一台好设备说「你连不上」。
 */
fun remoteRelayProblemFor(hasHttpPath: Boolean): RemoteRelayProblem? =
    if (hasHttpPath) null else RemoteRelayProblem.NoHttpClient

/** 粘贴中继配对码后解析出的草稿（还没保存）。 */
data class RemoteRelayDraft(
    val url: String,
    val token: String = "",
    val nodeId: String? = null,
    val nick: String? = null,
)

private const val SCHEME_HTTPS = "https://"
private const val SCHEME_HTTP = "http://"

/**
 * 中继地址的规范化（唯一的判据来源）。
 *
 * 为什么必须有这一道：[RemoteRelayClient] 只做 `trim().removeSuffix("/")` 就直接拼
 * `"$baseUrl/healthz"`，**不校验 scheme** —— 用户手填 `relay.example.com:8788` 会拼出
 * 一个没有 scheme 的地址，平台 HTTP 实现要么抛、要么当成相对路径。而设置子页上没有
 * 横幅宿主，非法值只能在这里拒掉，否则用户点完「保存」看不到任何反应，配置却已经落盘了。
 *
 * 规则（与 `WanHostConfigRules.endpointProblem` 同口径）：
 * - 只认 `https://`；本机回环地址额外允许 `http://`（本地联调），公网明文一律拒 ——
 *   令牌走的是 `Authorization` 头，明文出网等于把凭据交给路上任何一台机器。
 * - 没写 scheme 时补：回环地址补 `http://`，其余补 `https://`（手填 `host:port` 是常态）。
 * - authority 里出现 `@`（URL 的 userinfo 形态）一律拒：否则界面会把 `user@host` 原样显示。
 * - 其余 scheme（`ws://` / `ftp://` / 手滑拼出来的）一律拒 —— 不拒的话下面的补全逻辑会
 *   拼成 `https://ws://…`，那是最典型的「看起来验过了」。
 *
 * @return 规范化后的地址（无尾斜杠）；不合法返回 null。
 */
fun normalizeRemoteRelayUrl(raw: String): String? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    // 空白中间出现 = 多半是把两段粘在一起了，不是地址。
    if (trimmed.any { it.isWhitespace() }) return null

    val lower = trimmed.lowercase()
    val hasScheme = trimmed.contains("://")
    val body = if (hasScheme) trimmed.substringAfter("://") else trimmed

    val authority = body.substringBefore('/')
    if (authority.isEmpty()) return null
    // userinfo（`https://user:pw@host`）与父目录穿越：都不该出现在配置里。
    // 判 `..` 要看整段 body 而不是只判 authority —— 只判 host 的话 `/../admin` 会漏过去。
    if (authority.contains('@')) return null
    if (body.contains("..")) return null

    val host = if (authority.startsWith("[")) {
        authority.substringAfter('[').substringBefore(']')
    } else {
        authority.substringBefore(':')
    }.lowercase()
    if (host.isEmpty()) return null
    val loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0:0:0:0:0:0:0:1"

    val scheme = when {
        hasScheme && lower.startsWith(SCHEME_HTTPS) -> SCHEME_HTTPS
        // 明文只对回环放行（本地联调）；公网地址一律要求 https。
        hasScheme && lower.startsWith(SCHEME_HTTP) -> if (loopback) SCHEME_HTTP else return null
        // 写了别的 scheme（ws/ftp/自定义）：拒，不要"猜用户想说什么"。
        hasScheme -> return null
        loopback -> SCHEME_HTTP
        else -> SCHEME_HTTPS
    }
    return (scheme + body).trimEnd('/')
}

/**
 * 把「中继配对码」原文解析成可直接保存的草稿；不是中继码就返回 null。
 *
 * 为什么复用 [parseQr] 而不是另写一套解析：扫码路径走的就是它
 * （`handleQrCode` 里的 `is ParsedQr.RemoteRelay ->` 分支）。两套解析必然分叉 ——
 * 迟早出现「贴进去能配好、扫进来配不好」这种只在一条路上复现的缺陷。
 *
 * [ParsedQr.RemoteRelay.lan] 在这里被**有意忽略**：中继码里那个局域网地址是给扫码
 * 场景准备的（扫完顺手记一条手工节点）。设置页手填时用户就在看着自己的配置，
 * 悄悄多出一台节点比少一条记录更糟 —— 要加局域网节点请走扫码。
 */
fun parseRemoteRelayDraft(raw: String): RemoteRelayDraft? {
    val parsed = parseQr(raw) as? ParsedQr.RemoteRelay ?: return null
    val url = normalizeRemoteRelayUrl(parsed.url) ?: return null
    return RemoteRelayDraft(
        url = url,
        token = parsed.token.trim(),
        nodeId = parsed.nodeId?.trim()?.ifEmpty { null },
        nick = parsed.nick?.trim()?.ifEmpty { null },
    )
}
