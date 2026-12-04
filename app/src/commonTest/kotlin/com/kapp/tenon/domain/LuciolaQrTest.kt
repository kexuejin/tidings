// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * luciola 段嵌进现有 Tenon 二维码:老端忽略未知键,新端读得到公钥与配对密钥。
 *
 * 三条纪律:
 *  - 同一个码双栈(不能为 luciola 另印一张码);
 *  - 码仍然能被版本 8 编码器画出来(否则真机扫不出,见 [QR_PAYLOAD_MAX_BYTES]);
 *  - luciola 段坏掉只丢这一段,整张码照旧可配(老主机的码本来就没有它)。
 */
class LuciolaQrTest {

    private val publicKey = ByteArray(32) { (it * 7 + 1).toByte() }
    private val secret = ByteArray(16) { (it * 13 + 3).toByte() }
    private val info = assertNotNull(LuciolaQrInfo.of(publicKey, secret))

    private fun payload(
        addresses: List<String> = listOf("192.168.1.10"),
        nick: String? = "mac-mini",
        tlsPin: String? = "sha256:" + "ab".repeat(32),
        luciola: LuciolaQrInfo? = info,
    ): String? = qrPairingPayloadForAddresses(
        nodeId = "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
        addresses = addresses,
        port = 17878,
        tlsPin = tlsPin,
        nick = nick,
        luciola = luciola,
    )

    @Test
    fun luciolaSectionRoundTrips() {
        val text = assertNotNull(payload(), "带 luciola 段的码必须画得出来")
        assertTrue(text.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${text.length}")
        assertTrue(!text.contains("\"p\":"), "开了 luciola 就不印 legacy pin(预算装不下两者)")
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer)
        assertEquals(info.publicKey, parsed.luciola?.publicKey)
        assertEquals(info.secret, parsed.luciola?.secret)
        assertEquals(17878, parsed.port)
    }

    /**
     * 信令端点跟着码走（客户端不内置地址）。判据：
     *  - 出码方写了就一定要读回来（换部署不用发版靠这条）；
     *  - 没写时是 null，不许"猜一个"（猜错 = 静默连到主机不在的域）；
     *  - 带了这个键之后码**仍然装得下且可解析**。
     */
    @Test
    fun signalingHostRidesInTheSameCode() {
        val withHost = assertNotNull(
            LuciolaQrInfo.of(publicKey, secret, signalingHost = "signal.example.com"),
        )
        val text = assertNotNull(payload(luciola = withHost), "带端点的码必须画得出来")
        assertTrue(text.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${text.length}")
        assertTrue(text.contains("\"w\":\"signal.example.com\""), "端点键没写进码: $text")
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer)
        assertEquals("signal.example.com", parsed.luciola?.signalingHost)
        assertEquals(withHost.publicKey, parsed.luciola?.publicKey)
        assertEquals(withHost.secret, parsed.luciola?.secret)

        // 没带端点 ⇒ 读回来是 null（不许回退成某个内建值）。
        assertNull(assertNotNull(parseQr(assertNotNull(payload())) as? ParsedQr.LanPeer).luciola?.signalingHost)
    }

    /**
     * 昵称与端点抢同一笔 153 字节预算，取舍是**端点整份优先**（不是"看长度再决定"）：
     *  - 端点决定跨网能不能找到对方；昵称只影响配对**之前**显示的 `node-xxxx`，
     *    配对成功后真名会把它顶掉（`PeerRegistry.replacesSyntheticName`）；
     *  - 长度相关的降级会造出"有时带昵称、有时不带"的码，两端行为难解释。
     * 所以只要码里带端点，昵称一律不写；不带端点时昵称照旧（受 32 字节上限保护）。
     */
    @Test
    fun endpointDisplacesTheNickEntirely() {
        val withoutHost = assertNotNull(payload())
        assertTrue(withoutHost.contains("\"k\":"), "没端点时昵称必须照旧在码里: $withoutHost")

        val host = assertNotNull(LuciolaQrInfo.of(publicKey, secret, signalingHost = "signal.example.com"))
        val withHostText = assertNotNull(payload(luciola = host))
        assertTrue(withHostText.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${withHostText.length}")
        assertTrue(!withHostText.contains("\"k\":"), "带端点时昵称不该再占预算: $withHostText")
        assertTrue(withHostText.contains("\"w\":\"signal.example.com\""), "端点被裁掉了: $withHostText")
        val parsed = assertNotNull(parseQr(withHostText) as? ParsedQr.LanPeer)
        assertEquals("signal.example.com", parsed.luciola?.signalingHost)
        assertTrue(parsed.candidates.isNotEmpty(), "地址候选必须留着（否则码连不上）")
        assertTrue(parsed.nick == null, "码里没有昵称，解析端不该凭空造一个: ${parsed.nick}")

        // 短主机名（20 字符）刚好还在 153 字节里 —— 这是这条特性**能用**的边界。
        val edgeHost = assertNotNull(LuciolaQrInfo.of(publicKey, secret, signalingHost = "a".repeat(20)))
        val edgeText = assertNotNull(payload(luciola = edgeHost))
        assertTrue(edgeText.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${edgeText.length}")
        assertEquals(
            "a".repeat(20),
            assertNotNull(parseQr(edgeText) as? ParsedQr.LanPeer).luciola?.signalingHost,
            "20 字符主机名必须还在码里",
        )

        // 长主机名（`*.workers.dev` 那种，37 字符）装不下 —— **降级必须是显式的**：
        // 丢掉端点、把昵称装回去，码照旧可扫。这条不是「端点跟着码走生效」，而是它让位于
        // 「有一张能扫的码」。以前这里只断言 `assertNotNull(parseQr(...))`：端点进没进码
        // 都能过，等于断言了不可区分的东西（本仓 §4 假绿形态 2）。
        val longHost = assertNotNull(
            LuciolaQrInfo.of(publicKey, secret, signalingHost = "luciola-signaling.example.workers.dev"),
        )
        val longText = assertNotNull(payload(luciola = longHost), "长主机名也必须给出一张能扫的码")
        assertTrue(longText.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${longText.length}")
        val longParsed = assertNotNull(parseQr(longText) as? ParsedQr.LanPeer)
        assertNull(longParsed.luciola?.signalingHost, "装不下时端点必须整条丢掉，不许写半个")
        assertTrue(longText.contains("\"k\":"), "端点让位之后昵称要回来: $longText")
    }

    /**
     * 超长昵称**按码点截断**，不许把汉字劈成半个字节：那会让载荷变成乱码，
     * 或者让整段 JSON 在解析端判坏（整个码作废）。截断后仍要能读出来。
     */
    @Test
    fun overlongNickIsTruncatedOnCharacterBoundaries() {
        val longNick = "客厅那台Mac mini（书房备用机，2024 年换的）"
        val text = assertNotNull(payload(nick = longNick), "超长昵称不该让码画不出来")
        assertTrue(text.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${text.length}")
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer, "截断后仍必须是合法载荷")
        val nick = assertNotNull(parsed.nick, "昵称该留着，只是变短")
        assertTrue(nick.encodeToByteArray().size <= 32, "昵称超过 32 字节: $nick")
        assertTrue(longNick.startsWith(nick), "截断必须是最长前缀，不能乱切: $nick")
        assertTrue(!nick.any { it == '\uFFFD' }, "截断切坏了字符: $nick")
    }

    /** `w` 有值但没有 `l` 段 ⇒ 只当未知键忽略，不废整张码（老端/坏段同一处理）。 */
    @Test
    fun signalingHostWithoutLuciolaSectionIsIgnored() {
        val text = assertNotNull(payload(luciola = null))
        val injected = text.replace("{\"v\":", "{\"w\":\"signal.example.com\",\"v\":")
        assertTrue(injected != text, "前缀没变，注入没生效: $text")
        val parsed = assertNotNull(parseQr(injected) as? ParsedQr.LanPeer, "多一个未知键不该废掉整张码")
        assertNull(parsed.luciola, "没有 l 段就没有 luciola 段")
        assertTrue(parsed.candidates.isNotEmpty(), "未知键不该带走候选")
    }

    @Test
    fun legacyQrWithoutLuciolaStillParses() {
        val text = assertNotNull(payload(luciola = null))
        assertTrue(!text.contains("\"l\":"), "没开实验信道就不许写这个键")
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer)
        assertNull(parsed.luciola)
        assertTrue(text.contains("\"p\":"), "没开 luciola 时 legacy pin 必须照旧在码里")
    }

    @Test
    fun malformedLuciolaSectionDoesNotBreakTheCode() {
        val text = assertNotNull(payload())
        // 把公钥段改成非法 base64:解析端只该丢掉 luciola 段,其余照旧。
        val broken = text.replace(info.publicKey, "!!!not-base64!!!")
        val parsed = assertNotNull(parseQr(broken) as? ParsedQr.LanPeer, "坏 luciola 段不该废掉整张码")
        assertNull(parsed.luciola)
        assertTrue(parsed.candidates.isNotEmpty(), "坏 luciola 段不该带走候选")
    }

    @Test
    fun luciolaInfoRejectsWrongKeySizes() {
        assertNull(LuciolaQrInfo.of(ByteArray(31), secret))
        assertNull(LuciolaQrInfo.of(ByteArray(33), secret))
        assertNull(LuciolaQrInfo.of(publicKey, ByteArray(15)))
        assertNull(LuciolaQrInfo.of(publicKey, ByteArray(17)))
    }

    @Test
    fun luciolaSectionCostsCandidatesButStaysWithinBudget() {
        val many = listOf("192.168.1.10", "2001:db8:1100::5", "10.0.0.7", "100.101.102.103")
        val text = assertNotNull(payload(addresses = many, nick = null), "多候选时至少留得下一条")
        assertTrue(text.length <= QR_PAYLOAD_MAX_BYTES, "超预算: ${text.length}")
        assertTrue(text.contains("\"l\":"))
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer)
        assertTrue(parsed.candidates.isNotEmpty())
        assertEquals(info.publicKey, parsed.luciola?.publicKey)
    }

    // ---------------------------------------------------------------- 只带公钥的码

    @Test
    fun publicKeyOnlyCodeRoundTripsWithoutASecret() {
        val only = assertNotNull(LuciolaQrInfo.ofPublicKeyOnly(publicKey))
        assertEquals("", only.secret)

        val encoded = assertNotNull(encodeLuciolaQrInfo(only))
        assertEquals(only.publicKey, encoded, "只带公钥时不写冒号，省一个字节也少一种歧义")

        val decoded = assertNotNull(decodeLuciolaQrInfo(encoded))
        assertEquals(only.publicKey, decoded.publicKey)
        assertEquals("", decoded.secret, "没有密钥就是空串，不许编一个出来")

        // 走一遍整张码：解析出来仍是「有公钥、无密钥」。
        val text = assertNotNull(payload(luciola = only))
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer)
        assertEquals(only.publicKey, parsed.luciola?.publicKey)
        assertEquals("", parsed.luciola?.secret)
    }

    @Test
    fun publicKeyOnlyRejectsBadShapes() {
        assertNull(LuciolaQrInfo.ofPublicKeyOnly(ByteArray(31)))
        assertNull(decodeLuciolaQrInfo(info.publicKey + ":"), "空密钥段不是合法编码")
        assertNull(decodeLuciolaQrInfo(info.publicKey + ":" + info.secret + ":extra"))
        assertNull(decodeLuciolaQrInfo("!!!not-base64!!!"))
    }
    /** `w` 是对象/数组时只当坏段丢掉，**不许**让整张码变得不认识（那是最糟的降级）。 */
    @Test
    fun malformedSignalingHostDoesNotKillTheCode() {
        val text = assertNotNull(payload())
        val injected = text.replace("{\"v\":", "{\"w\":{\"a\":1},\"v\":")
        assertTrue(injected != text, "前缀没变，注入没生效: $text")
        val parsed = assertNotNull(parseQr(injected) as? ParsedQr.LanPeer, "坏 w 不该废掉整张码")
        assertNull(parsed.luciola?.signalingHost, "坏 w 只丢掉这一段")
        assertTrue(parsed.candidates.isNotEmpty(), "坏 w 不该带走候选")
    }

    /**
     * 昵称按**码点**截断：星平面字符（emoji）必须整个留下或整个丢掉。
     * 按 UTF-16 char 切会切出孤立代理 —— 载荷写出去既是乱码，也会让解析端把整段判坏。
     */
    @Test
    fun emojiNickIsTruncatedOnCodePointBoundaries() {
        val emojiNick = "\uD83D\uDE00".repeat(10) // 10 个 😀，每个 4 字节 = 40 字节
        val text = assertNotNull(payload(nick = emojiNick), "emoji 昵称不该让码画不出来")
        val parsed = assertNotNull(parseQr(text) as? ParsedQr.LanPeer, "截断后仍必须是合法载荷")
        val nick = assertNotNull(parsed.nick, "昵称该留着，只是变短")
        assertTrue(nick.encodeToByteArray().size <= 32, "昵称超过 32 字节: $nick")
        assertTrue(emojiNick.startsWith(nick), "截断必须是最长前缀: $nick")
        assertTrue(nick.length % 2 == 0, "截断切出了孤立代理: $nick")
        assertTrue(!nick.any { it == '\uFFFD' }, "截断切坏了字符: $nick")
    }
}
