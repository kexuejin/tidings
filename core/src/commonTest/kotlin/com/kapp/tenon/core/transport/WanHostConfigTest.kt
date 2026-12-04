// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * WAN 宿主配置的纯规则测试。
 *
 * 为什么这些用例值钱：这条链上任何一处默许（少判一个协议头、少判一次信任、指纹对不上也放行）
 * 都不会报错 —— 结果是「设置里看着配好了、节点还是走 LAN」，而用户与日志都看不出为什么。
 * 所以每个 fail-closed 分支都要有一条断言它的用例。
 */
class WanHostConfigTest {

    private fun key(seed: Int = 1): ByteArray = ByteArray(WanHostConfigRules.PUBLIC_KEY_SIZE) { (it + seed).toByte() }

    private fun pskBytes(size: Int = 32): ByteArray = ByteArray(size) { (it * 7 + 3).toByte() }

    private fun validPsk(): String = WanHostConfigRules.pskBase64(pskBytes())

    @Test
    fun endpointAcceptsWssAndLoopbackWsOnly() {
        assertNull(WanHostConfigRules.endpointProblem("wss://signal.example.com/ws"))
        assertNull(WanHostConfigRules.endpointProblem("  wss://signal.example.com/ws  "))
        // 本机联调：只有 loopback 明文被引擎接受，界面的判据必须与引擎一致。
        assertNull(WanHostConfigRules.endpointProblem("ws://127.0.0.1:8787/ws"))
        assertNull(WanHostConfigRules.endpointProblem("ws://localhost:8787/ws"))
        assertNull(WanHostConfigRules.endpointProblem("ws://[::1]:8787/ws"))

        assertEquals(WanSetupProblem.ENDPOINT_BLANK, WanHostConfigRules.endpointProblem("   "))
        assertEquals(WanSetupProblem.ENDPOINT_SCHEME, WanHostConfigRules.endpointProblem("https://signal.example.com/ws"))
        // 明文出网不许有降级路径（AGENTS §2.5 fail-closed）。
        assertEquals(WanSetupProblem.ENDPOINT_SCHEME, WanHostConfigRules.endpointProblem("ws://192.168.2.5:8787/ws"))
        assertEquals(WanSetupProblem.ENDPOINT_SCHEME, WanHostConfigRules.endpointProblem("wss://"))
    }

    @Test
    fun publicKeyHexRoundTripsAndRejectsBadInput() {
        val bytes = key()
        val hex = WanHostConfigRules.publicKeyHex(bytes)
        assertEquals(WanHostConfigRules.PUBLIC_KEY_HEX_LENGTH, hex.length)
        assertEquals(hex, hex.lowercase())
        assertTrue(hex.startsWith("0102"), "hex 按字节序拼接：$hex")

        assertTrue(WanHostConfigRules.decodePublicKey(hex)!!.contentEquals(bytes))
        // 大小写不敏感：用户从另一份界面复制来的可能是大写。
        assertTrue(WanHostConfigRules.decodePublicKey(hex.uppercase())!!.contentEquals(bytes))

        assertNull(WanHostConfigRules.decodePublicKey(hex.dropLast(2)))
        assertNull(WanHostConfigRules.decodePublicKey(hex + "00"))
        assertNull(WanHostConfigRules.decodePublicKey("zz" + hex.drop(2)))
        assertNull(WanHostConfigRules.decodePublicKey(""))
    }

    @Test
    fun fingerprintIsDerivedNotDeclared() {
        val bytes = key()
        val fingerprint = WanHostConfigRules.fingerprintOf(bytes)
        assertTrue(fingerprint.startsWith("sha256:"), "指纹形状：$fingerprint")
        assertEquals(64, fingerprint.removePrefix("sha256:").length)
        assertEquals(fingerprint, WanHostConfigRules.fingerprintOf(bytes.copyOf()))
        // 换一把公钥必须换一个指纹 —— 否则「对端身份」这个判据是假的。
        assertTrue(fingerprint != WanHostConfigRules.fingerprintOf(key(seed = 2)))
    }

    @Test
    fun validateReportsFirstProblemInOrder() {
        val endpoint = "wss://signal.example.com/ws"
        val hex = WanHostConfigRules.publicKeyHex(key())
        val psk = validPsk()

        assertNull(WanHostConfigRules.validate(endpoint, hex, psk))

        assertEquals(
            WanSetupProblem.ENDPOINT_SCHEME,
            WanHostConfigRules.validate("http://x", "", ""),
        )
        assertEquals(WanSetupProblem.PEER_KEY_BLANK, WanHostConfigRules.validate(endpoint, "  ", psk))
        assertEquals(WanSetupProblem.PEER_KEY_FORMAT, WanHostConfigRules.validate(endpoint, "abcd", psk))
        assertEquals(WanSetupProblem.PSK_BLANK, WanHostConfigRules.validate(endpoint, hex, " "))
        assertEquals(
            WanSetupProblem.PSK_TOO_SHORT,
            WanHostConfigRules.validate(endpoint, hex, WanHostConfigRules.pskBase64(pskBytes(8))),
        )
    }

    @Test
    fun pskDecodesUnpaddedBase64UrlToo() {
        val psk = validPsk()
        val unpadded = psk.trimEnd('=')
        assertTrue(WanHostConfigRules.decodePsk(unpadded)!!.contentEquals(WanHostConfigRules.decodePsk(psk)!!))
        assertNull(WanHostConfigRules.decodePsk(""))
        assertNull(WanHostConfigRules.decodePsk("not base64 @@@"))
    }

    @Test
    fun setupNormalizesInputAndDerivesFingerprint() {
        val bytes = key(seed = 9)
        val hexWithCase = WanHostConfigRules.publicKeyHex(bytes).uppercase()
        val setup = assertNotNull(
            WanHostConfigRules.setupOf("  wss://signal.example.com/ws  ", hexWithCase, validPsk()),
        )
        assertEquals("wss://signal.example.com/ws", setup.signalingEndpoint)
        assertEquals(WanHostConfigRules.publicKeyHex(bytes), setup.peerPublicKeyHex)
        assertEquals(WanHostConfigRules.fingerprintOf(bytes), setup.expectedPeerFingerprint)
        // 落盘形态能被读回（无 padding 也要能解）。
        assertNotNull(WanHostConfigRules.decodePsk(setup.pskBase64))
        assertNull(WanHostConfigRules.setupOf("ws://192.168.2.5/ws", hexWithCase, validPsk()))
    }

    @Test
    fun toConfigInputIsFailClosed() {
        val peerKey = key()
        val setup = assertNotNull(
            WanHostConfigRules.setupOf(
                "wss://signal.example.com/ws",
                WanHostConfigRules.publicKeyHex(peerKey),
                validPsk(),
            ),
        )
        val myKey = key(seed = 40)
        val seed = ByteArray(32) { 1 }
        val trusted: (ByteArray) -> Boolean = { it.contentEquals(peerKey) }
        val untrusted: (ByteArray) -> Boolean = { false }

        val config = assertNotNull(WanHostConfigRules.toConfigInput(setup, myKey, seed, trusted))
        assertEquals("wss://signal.example.com/ws", config.signalingEndpoint)
        assertTrue(config.peerPublicKey.contentEquals(peerKey))
        assertEquals(WanHostConfigRules.fingerprintOf(peerKey), config.expectedPeerFingerprint)
        assertEquals(setup.punchTimeoutMs.toULong(), config.punchTimeoutMs)

        assertNull(WanHostConfigRules.toConfigInput(null, myKey, seed, trusted))
        // R8 等价规则：对端不在本机 Full 信任里，条件再全也不拨。
        assertNull(WanHostConfigRules.toConfigInput(setup, myKey, seed, untrusted))
        assertNull(WanHostConfigRules.toConfigInput(setup, ByteArray(31) { 2 }, seed, trusted))
        assertNull(WanHostConfigRules.toConfigInput(setup, myKey, ByteArray(0), trusted))
        // 落盘指纹与公钥不自洽 = 配置被改坏，不许猜哪个对。
        assertNull(
            WanHostConfigRules.toConfigInput(
                setup.copy(expectedPeerFingerprint = WanHostConfigRules.fingerprintOf(key(seed = 3))),
                myKey,
                seed,
                trusted,
            ),
        )
        // 弱化后的 punchTimeout 会被夹到下限，避免「配了个 0 = 立刻超时」的假配置。
        assertEquals(
            1_000uL,
            WanHostConfigRules.toConfigInput(setup.copy(punchTimeoutMs = 0L), myKey, seed, trusted)!!.punchTimeoutMs,
        )
    }

    @Test
    fun runnableProblemExplainsWhyNot() {
        val peerKey = key()
        val setup = assertNotNull(
            WanHostConfigRules.setupOf(
                "wss://signal.example.com/ws",
                WanHostConfigRules.publicKeyHex(peerKey),
                validPsk(),
            ),
        )
        val trusted: (ByteArray) -> Boolean = { it.contentEquals(peerKey) }

        assertEquals(WanSetupProblem.ENDPOINT_BLANK, WanHostConfigRules.runnableProblem(null, trusted))
        assertEquals(WanSetupProblem.PEER_NOT_TRUSTED, WanHostConfigRules.runnableProblem(setup) { false })
        assertEquals(
            WanSetupProblem.PEER_KEY_FORMAT,
            WanHostConfigRules.runnableProblem(setup.copy(expectedPeerFingerprint = "sha256:00")) { true },
        )
        assertNull(WanHostConfigRules.runnableProblem(setup, trusted))
    }

    @Test
    fun codecRoundTripsAndTreatsDamageAsAbsent() {
        val setup = assertNotNull(
            WanHostConfigRules.setupOf(
                "wss://signal.example.com/ws",
                WanHostConfigRules.publicKeyHex(key()),
                validPsk(),
                allowRelay = false,
                punchTimeoutMs = 9_000L,
            ),
        )
        val encoded = WanHostSetupCodec.encode(setup)
        // 每个字段都要落盘：少了 encodeDefaults，改成默认值的字段会凭空消失。
        assertTrue(encoded.contains("allowRelay"), encoded)
        assertTrue(encoded.contains("punchTimeoutMs"), encoded)
        assertEquals(setup, WanHostSetupCodec.decode(encoded))

        // 未知字段被忽略（新版本写的文件在旧版本读回时不该整份作废）。
        val withUnknown = encoded.trimEnd().removeSuffix("}") + ",\"futureField\":1}"
        assertEquals(setup, WanHostSetupCodec.decode(withUnknown))

        assertNull(WanHostSetupCodec.decode(null))
        assertNull(WanHostSetupCodec.decode("   "))
        assertNull(WanHostSetupCodec.decode("{"))
    }

    /**
     * 配对即得：公钥来自二维码、共享密钥由配对密钥派生 —— 界面一格都不用填。
     *
     * 反向验证：把 [WanHostConfigRules.setupFromPairing] 改成直接返回 secret 当 PSK，
     * [pskIsDerivedNotThePairingSecretItself] 立刻红。
     */
    @Test
    fun pairingDerivesTheWholeSetupWithoutAnyUserInput() {
        val defaults = WanHostDefaults(
            signalingEndpoint = "wss://signal.example.com/ws",
            relayEndpoints = listOf(" turn:relay.example.com:3478 "),
            stunServer = " stun:stun.example.com:3478 ",
            allowRelay = true,
            punchTimeoutMs = 20_000L,
        )
        val peer = key()
        val secret = ByteArray(WanHostConfigRules.MIN_PSK_BYTES) { (it + 11).toByte() }

        val setup = assertNotNull(WanHostConfigRules.setupFromPairing(peer, secret, defaults))
        assertEquals("wss://signal.example.com/ws", setup.signalingEndpoint)
        assertEquals(WanHostConfigRules.publicKeyHex(peer), setup.peerPublicKeyHex)
        // 指纹是本端按公钥算的，不是从对端描述里抄的。
        assertEquals(WanHostConfigRules.fingerprintOf(peer), setup.expectedPeerFingerprint)
        // 基础设施缺省跟着一起落盘（漏传等于中继永远不生效）。
        assertEquals(listOf("turn:relay.example.com:3478"), setup.relayEndpoints)
        assertEquals("stun:stun.example.com:3478", setup.stunServer)
        assertEquals(20_000L, setup.punchTimeoutMs)
    }

    /** 派生而不是复用：PSK 不能等于配对密钥本身（域分离）。 */
    @Test
    fun pskIsDerivedNotThePairingSecretItself() {
        val secret = ByteArray(WanHostConfigRules.MIN_PSK_BYTES) { (it + 11).toByte() }
        val psk = assertNotNull(WanHostConfigRules.derivePskFromPairingSecret(secret))
        assertTrue(psk.size >= WanHostConfigRules.MIN_PSK_BYTES)
        assertTrue(!psk.contentEquals(secret), "PSK 必须与配对密钥不同值（域分离）")
        // 同一输入必须逐字节稳定：两端各算一次，结果不等就永远会合不上。
        assertTrue(psk.contentEquals(WanHostConfigRules.derivePskFromPairingSecret(secret)))
    }

    /** 没有基础设施（发行版未提供信令端点）⇒ 不产出配置，保持 LAN。 */
    @Test
    fun pairingWithoutInfrastructureStaysUnconfigured() {
        val secret = ByteArray(WanHostConfigRules.MIN_PSK_BYTES) { 1 }
        assertNull(WanHostConfigRules.setupFromPairing(key(), secret, WanHostDefaults()))
        // 端点非法同样拒绝（不能把坏地址写进配置等运行期才发现）。
        assertNull(
            WanHostConfigRules.setupFromPairing(
                key(),
                secret,
                WanHostDefaults(signalingEndpoint = "http://signal.example.com"),
            ),
        )
        // 公钥长度不对 / 配对密钥太短：都不猜。
        assertNull(
            WanHostConfigRules.setupFromPairing(
                ByteArray(16),
                secret,
                WanHostDefaults(signalingEndpoint = "wss://signal.example.com/ws"),
            ),
        )
        assertNull(
            WanHostConfigRules.setupFromPairing(
                key(),
                ByteArray(8),
                WanHostDefaults(signalingEndpoint = "wss://signal.example.com/ws"),
            ),
        )
    }

    /** 中继与 STUN 必须真的进引擎输入 —— 这是「设置了中继却从不生效」的那条路径。 */
    @Test
    fun relayAndStunReachTheEngineInput() {
        val peer = key()
        val setup = assertNotNull(
            WanHostConfigRules.setupFromPairing(
                peer,
                ByteArray(WanHostConfigRules.MIN_PSK_BYTES) { 3 },
                WanHostDefaults(
                    signalingEndpoint = "wss://signal.example.com/ws",
                    relayEndpoints = listOf("turn:relay.example.com:3478"),
                    stunServer = "stun:stun.example.com:3478",
                    allowRelay = true,
                ),
            ),
        )
        val input = assertNotNull(
            WanHostConfigRules.toConfigInput(
                setup = setup,
                myPublicKey = key(2),
                identitySeed = ByteArray(32) { 5 },
                isFullTrusted = { it.contentEquals(peer) },
            ),
        )
        assertTrue(input.allowRelay)
        assertEquals(listOf("turn:relay.example.com:3478"), input.relayEndpoints)
        assertEquals("stun:stun.example.com:3478", input.stunServer)
    }

    /**
     * 码里的端点必须能**原样往返**：主机出码时写出去的那串，扫码端要还原成同一个 URL。
     * 这条挡的是「出码方带 `wss://`、解析方又补一遍」这类拼串错 —— 那会让两端连到
     * 不同 endpoint，表现是「配对成功、跨网永远连不上」。
     */
    @Test
    fun pairingHostRoundTripsThroughTheQrForm() {
        val endpoint = "wss://signal.example.com/ws"
        val host = assertNotNull(WanHostConfigRules.pairingHostOf(endpoint))
        assertEquals("signal.example.com", host, "码里只放主机形态(scheme 与 /ws 都不进码)")
        assertEquals(endpoint, WanHostConfigRules.endpointFromPairingHost(host))
        // 手写码常漏 /ws：补固定入口，而不是拼出一个会 404 的根路径。
        assertEquals(
            "wss://signal.example.com/ws",
            WanHostConfigRules.endpointFromPairingHost("signal.example.com"),
        )
        // 端口要活着通过。
        assertEquals(
            "wss://signal.example.com:8443/ws",
            WanHostConfigRules.endpointFromPairingHost("signal.example.com:8443"),
        )
        // 非 /ws 路径必须原样留住（自建 relay 可能挂在别的入口上）。
        assertEquals(
            "wss://signal.example.com/tunnel",
            WanHostConfigRules.endpointFromPairingHost("signal.example.com/tunnel"),
        )
    }

    /** 回环地址才允许明文 ws（本地联调）；其余一律 wss —— 与 [endpointProblem] 同一判据。 */
    @Test
    fun pairingHostKeepsLoopbackPlaintextAndNothingElse() {
        assertEquals(
            "ws://127.0.0.1:8787/ws",
            WanHostConfigRules.endpointFromPairingHost("127.0.0.1:8787"),
        )
        assertEquals(
            "ws://[::1]:8787/ws",
            WanHostConfigRules.endpointFromPairingHost("[::1]:8787"),
        )
        // 公网主机名不许被降级成明文。
        assertEquals(
            "wss://signal.example.com/ws",
            WanHostConfigRules.endpointFromPairingHost("signal.example.com"),
        )
        assertNull(WanHostConfigRules.endpointFromPairingHost("   "))
        assertNull(
            WanHostConfigRules.pairingHostOf("http://signal.example.com/ws"),
            "非 wss/ws 的端点不该被写进码",
        )
    }

    /**
     * scheme 大小写不敏感：`endpointProblem` 用 `lowercase()` 判（`WSS://` 合法），
     * 出码/解析若按敏感前缀处理就会把 `WSS://host` 整串当主机名写进码 ——
     * 一张配对成功、跨网永远连不上的码。
     */
    @Test
    fun pairingHostTreatsSchemeCaseInsensitively() {
        assertEquals(
            "Signal.Example.com",
            WanHostConfigRules.pairingHostOf("WSS://Signal.Example.com/ws"),
            "大写 scheme 也必须只留下主机形态(主机名大小写原样保留)",
        )
        assertEquals(
            "wss://Signal.Example.com/ws",
            WanHostConfigRules.endpointFromPairingHost("Signal.Example.com"),
            "主机名大小写要原样保留(域名虽然不敏感,但把用户写的串改掉会让人对不上)",
        )
        // 大写 scheme 的码值也能解回来（老码/手写码里可能出现）。
        assertEquals(
            "wss://signal.example.com/ws",
            WanHostConfigRules.endpointFromPairingHost("WSS://signal.example.com"),
        )
    }

    /** 一段解析端绝不该拨的串：userinfo、父目录、超长主机名。 */
    @Test
    fun pairingHostRejectsUndeployableAuthorities() {
        assertNull(
            WanHostConfigRules.endpointFromPairingHost("user:pass@signal.example.com"),
            "userinfo 不是主机名",
        )
        assertNull(WanHostConfigRules.endpointFromPairingHost(".."), "父目录不是主机名")
        assertNull(
            WanHostConfigRules.endpointFromPairingHost("a".repeat(WanHostConfigRules.MAX_SIGNALING_HOST_CHARS + 1)),
            "超长主机名会变成不可诊断的超时",
        )
        assertEquals(
            WanSetupProblem.ENDPOINT_SCHEME,
            WanHostConfigRules.endpointProblem("wss://user:pw@signal.example.com/ws"),
            "带 userinfo 的端点不许判合法",
        )
    }

    /**
     * 卡片与引擎必须读**同一组**「实际生效值」：落盘值可能是旧版本写的 `0`
     * 或手改的 `300000`，引擎会夹进 1s..60s；卡若照抄落盘值就会出现
     * 「卡说 0s、实际 1s」这种自相矛盾的读数，而两边都不报错。
     */
    @Test
    fun effectiveValuesMatchWhatTheEngineActuallyUses() {
        val setup = WanHostSetup(
            signalingEndpoint = "wss://signal.example.com/ws",
            peerPublicKeyHex = "00",
            expectedPeerFingerprint = "sha256:00",
            pskBase64 = "AA==",
            relayEndpoints = listOf("  ", "wss://relay.example.com", ""),
            stunServer = "   ",
            punchTimeoutMs = 0L,
        )
        assertEquals(listOf("wss://relay.example.com"), WanHostConfigRules.effectiveRelayEndpoints(setup))
        assertNull(WanHostConfigRules.effectiveStunServer(setup), "空白 STUN 等价于没配")
        assertEquals(1_000L, WanHostConfigRules.effectivePunchTimeoutMs(setup))

        val tooBig = setup.copy(punchTimeoutMs = 300_000L)
        assertEquals(WanHostConfigRules.MAX_PUNCH_TIMEOUT_MS, WanHostConfigRules.effectivePunchTimeoutMs(tooBig))
    }

    /**
     * **码里的端点优先**：主机换部署/自建中继时不用发版，扫码方也不会照本机缺省去连一个
     * 主机根本不在的域。缺省仍要参与校验（码里没写时用它）。
     */
    @Test
    fun codeCarriedEndpointOverridesTheBuildDefault() {
        val peer = key(7)
        val secret = ByteArray(16) { 9 }
        val defaults = WanHostDefaults(
            signalingEndpoint = "wss://build.example.com/ws",
            allowRelay = true,
        )
        val fromCode = assertNotNull(
            WanHostConfigRules.setupFromPairing(
                peer, secret, defaults, signalingHost = "custom.example.com/ws",
            ),
        )
        assertEquals("wss://custom.example.com/ws", fromCode.signalingEndpoint)

        // 码里没有 ⇒ 用本机缺省（原有行为不变）。
        val fromDefaults = assertNotNull(WanHostConfigRules.setupFromPairing(peer, secret, defaults))
        assertEquals("wss://build.example.com/ws", fromDefaults.signalingEndpoint)
    }

    /**
     * 码里写了端点却解不出来 ⇒ **不写配置**，绝不能"悄悄退回缺省"：
     * 那会变成「码说 A、实际连 B」，既连不上又让人以为配好了。
     */
    @Test
    fun unusableCodeEndpointRefusesToProvision() {
        val defaults = WanHostDefaults(signalingEndpoint = "wss://build.example.com/ws")
        assertNull(
            WanHostConfigRules.setupFromPairing(
                key(7), ByteArray(16) { 9 }, defaults, signalingHost = "http://bad.example.com/ws",
            ),
            "解不出的端点不许退回缺省",
        )
    }

    /**
     * 生成物与取值口径对拍：`WanPublisherDefaults` 是构建期注入的载体，
     * `WanHostDefaults.publisher` 是宿主取用的那一份 —— 中间任何一次「顺手改个字段名」
     * 都会让发布包里三个地址静默变成空串（WAN 关闭，且没有任何报错）。
     */
    @Test
    fun publisherDefaultsAreUsableOrHonestlyEmpty() {
        // 不是同义反复的来历断言：这里判的是「生成出来的那三个常量**能不能用**」。
        // 只对拍 `WanHostDefaults.publisher == WanPublisherDefaults` 等于把初始化表达式抄一遍，
        // 三个常量全空时它照样绿（KP-4 的假绿形态）。
        assertEquals(WanPublisherDefaults.SIGNALING_ENDPOINT, WanHostDefaults.publisher.signalingEndpoint)
        val endpoint = WanPublisherDefaults.SIGNALING_ENDPOINT
        if (endpoint.isBlank()) {
            assertFalse(
                WanHostDefaults.publisher.available,
                "没有端点时必须诚实地不可用(整张卡不画)，不许画一张空的跨网卡",
            )
        } else {
            assertNull(
                WanHostConfigRules.endpointProblem(endpoint),
                "发布缺省端点必须先过端点判据（wss 或本机回环 ws），否则 WAN 永远装配不起来: $endpoint",
            )
            assertTrue(WanHostDefaults.publisher.available)
            assertEquals(
                listOfNotNull(WanPublisherDefaults.RELAY_ENDPOINT.ifBlank { null }),
                WanHostDefaults.publisher.relayEndpoints,
            )
            assertEquals(
                WanPublisherDefaults.STUN_SERVER.ifBlank { null },
                WanHostDefaults.publisher.stunServer,
            )
        }
    }
}
