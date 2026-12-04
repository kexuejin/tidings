// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * 中继地址规范化与配对码解析。
 *
 * 反向验证：把 `normalizeRemoteRelayUrl` 里的 `hasScheme -> return null` 去掉（即允许
 * `ws://` 被补成 `https://ws://…`），`rejectsNonHttpSchemesInsteadOfPrepending` 立刻变红；
 * 把回环那条 `if (loopback) SCHEME_HTTP else return null` 改成一律放行，
 * `publicPlaintextIsRejectedButLoopbackIsNot` 立刻变红。
 */
class RemoteRelaySetupTest {

    // ---------------------------------------------------------------- normalizeRemoteRelayUrl

    @Test
    fun fillsInHttpsForABareHost() {
        // 手填最常见的样子：只有主机名与端口，没有 scheme。
        assertEquals("https://relay.example.com:8788", normalizeRemoteRelayUrl("relay.example.com:8788"))
        assertEquals("https://relay.example.com", normalizeRemoteRelayUrl("  relay.example.com  "))
    }

    @Test
    fun keepsThePathAndDropsOnlyTheTrailingSlash() {
        // 中继常常挂在子路径下（`https://host/relay`）；去掉尾斜杠只是为了让
        // RemoteRelayClient 拼 `"$baseUrl/healthz"` 时不出现双斜杠。
        assertEquals("https://example.com/relay", normalizeRemoteRelayUrl("https://example.com/relay/"))
        assertEquals("https://example.com/relay", normalizeRemoteRelayUrl("https://example.com/relay"))
    }

    @Test
    fun loopbackMayStayPlaintextButPublicHostsMayNot() {
        // 本地联调：http 对回环放行，且裸主机名补的是 http 而不是 https。
        assertEquals("http://127.0.0.1:8788", normalizeRemoteRelayUrl("http://127.0.0.1:8788"))
        assertEquals("http://127.0.0.1:8788", normalizeRemoteRelayUrl("127.0.0.1:8788"))
        assertEquals("http://localhost:8080", normalizeRemoteRelayUrl("localhost:8080"))
        // 公网明文一律拒：令牌走 Authorization 头，明文出网等于把凭据交给路上任何一台机器。
        assertNull(normalizeRemoteRelayUrl("http://relay.example.com"))
    }

    @Test
    fun rejectsNonHttpSchemesInsteadOfPrepending() {
        // 这一条是「看起来验过了」的典型：若只判前缀是否合法、不做互斥分支，
        // `ws://host` 会被拼成 `https://ws://host`，后面一切的 string 检查都通过。
        assertNull(normalizeRemoteRelayUrl("ws://relay.example.com"))
        assertNull(normalizeRemoteRelayUrl("wss://relay.example.com"))
        assertNull(normalizeRemoteRelayUrl("ftp://relay.example.com"))
        assertNull(normalizeRemoteRelayUrl("relay://abc"))
    }

    @Test
    fun rejectsEmptyWhitespaceUserinfoAndParentTraversal() {
        assertNull(normalizeRemoteRelayUrl(""))
        assertNull(normalizeRemoteRelayUrl("   "))
        // 中间有空白 = 多半把两段粘在一起了。
        assertNull(normalizeRemoteRelayUrl("https://relay example.com"))
        // userinfo 形态：界面上会原样显示 `user@host`。
        assertNull(normalizeRemoteRelayUrl("https://user:pw@relay.example.com"))
        assertNull(normalizeRemoteRelayUrl("https://relay.example.com/../admin"))
        // 只有 scheme、没有主机。
        assertNull(normalizeRemoteRelayUrl("https://"))
    }

    @Test
    fun acceptsIpv6LiteralInBrackets() {
        assertEquals("https://[2400:1]/relay", normalizeRemoteRelayUrl("[2400:1]/relay"))
        assertEquals("http://[::1]:8788", normalizeRemoteRelayUrl("[::1]:8788"))
    }

    // ---------------------------------------------------------------- parseRemoteRelayDraft

    @Test
    fun parsesTheSameRelayPayloadTheQrScannerAccepts() {
        // 与扫码共用一个解析入口。载荷形状取自 RelayControllerScanQrTest 的真实用例。
        val draft = parseRemoteRelayDraft(
            """{"type":"relay","url":"https://relay.example.com/relay","token":"tok_secret","nodeId":"agent-srv","nick":"ServerAgent"}""",
        )
        assertNotNull(draft)
        assertEquals("https://relay.example.com/relay", draft.url)
        assertEquals("tok_secret", draft.token)
        assertEquals("agent-srv", draft.nodeId)
        assertEquals("ServerAgent", draft.nick)
    }

    @Test
    fun parsesTheUriFormToo() {
        val draft = parseRemoteRelayDraft(
            "relay-pair://v1?id=agent-srv&nick=ServerAgent&relay=https://relay.example.com&token=tok_secret",
        )
        assertNotNull(draft)
        assertEquals("https://relay.example.com", draft.url)
        assertEquals("tok_secret", draft.token)
        assertEquals("agent-srv", draft.nodeId)
    }

    @Test
    fun normalizesTheUrlComingFromThePayload() {
        // 载荷里的地址同样要过规范化：中继码是人手拼/别的程序生成的，不保证带 scheme。
        val draft = parseRemoteRelayDraft("""{"type":"relay","url":"relay.example.com:8788","token":"t"}""")
        assertNotNull(draft)
        assertEquals("https://relay.example.com:8788", draft.url)
    }

    @Test
    fun rejectsANonRelayPayloadWithoutGuessing() {
        // 粘贴框里贴了局域网配对码 / 一段随便的文字：必须拒，不能"猜用户想填哪个字段"。
        assertNull(parseRemoteRelayDraft(""))
        assertNull(parseRemoteRelayDraft("hello"))
        assertNull(parseRemoteRelayDraft("192.168.1.10:17878"))
        // 载荷里地址不合法 ⇒ 整条拒（不是"存一个空地址的中继"）。
        assertNull(parseRemoteRelayDraft("""{"type":"relay","url":"ws://relay.example.com"}"""))
    }

    @Test
    fun blankTokenAndMissingNodeAreAllowed() {
        // ControlPlane 的 token 语义允许空串（回环放行）；中继同理，不能设为必填。
        val draft = parseRemoteRelayDraft("""{"type":"relay","url":"https://relay.example.com"}""")
        assertNotNull(draft)
        assertEquals("", draft.token)
        assertNull(draft.nodeId)
        assertNull(draft.nick)
    }
}
