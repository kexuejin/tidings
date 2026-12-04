// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import com.kapp.tenon.core.crypto.HmacSha256
import kotlinx.serialization.Serializable
import uniffi.luciola_uniffi.identityFingerprint
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * 引擎级 WAN 承载的**宿主配置**（不是「连接开关」）。
 *
 * 本仓明确不为传输形态提供偏好开关（AGENTS §2.5：传输形态是协议事实，不是设置项）。
 * 这份配置存在的前提是「自建或复用的信令端点 + 两机约定的共享密钥」这些**外部条件**
 * 只有宿主知道；没有它们引擎无处会合，有它们也不代表一定能打通（跨网成功率由 NAT 决定）。
 * 因此它的语义是：**声明外部条件**，默认不存在（null = WAN 不可用），配置不全或对端
 * 不在本机信任库时一律 fail-closed 回落 LAN —— 不是「打开跨网」。
 *
 * 敏感字段（[pskBase64]）由宿主存进自己的安全存储，**不进** `settings.json`
 * （设置文件是可导出的明文 JSON）。[expectedPeerFingerprint] 由本端按公钥算出后一起落盘，
 * 用于拨号前比对声明指纹 —— 不信对端自述。
 */
@Serializable
data class WanHostSetup(
    /** 信令端点：`wss://host/path`；本机联调允许 loopback 的 `ws://`（与引擎判据一致）。 */
    val signalingEndpoint: String = "",
    /** 对端 Ed25519 公钥，64 位 hex。 */
    val peerPublicKeyHex: String = "",
    /** 期望的对端指纹 `sha256:<hex>`，保存时由本端按公钥算出。 */
    val expectedPeerFingerprint: String = "",
    /** 两机约定同一值的共享密钥（base64url，解密后至少 16 字节）。 */
    val pskBase64: String = "",
    /** 让引擎在中继通道可用时走中继（跨网常见路径）；false = 只接受直连/打洞结果。 */
    val allowRelay: Boolean = true,
    /** 中继端点（发行方提供的缺省，不是用户填的）。空 = 只用信令端点自带的中继。 */
    val relayEndpoints: List<String> = emptyList(),
    /** STUN 服务器；null = 用引擎缺省。 */
    val stunServer: String? = null,
    /** 等待对端候选的预算；跨网弱网下 5s 常常不够。 */
    val punchTimeoutMs: Long = 15_000L,
)

/**
 * 发行方提供的**基础设施缺省**（信令端点、中继端点、STUN、打洞预算）。
 *
 * ## 为什么这些不是用户在设置页里填的字段
 *
 * 用户知道的是「我这台设备和那一台要打通」，不知道也管不了 wss 地址、STUN 服务器与
 * 打洞预算 —— 那些是**发行方的基础设施**，不是用户的外部条件。把它们做成输入框，
 * 结果是每个人都要抄一堆自己看不懂的串，抄错的表现是「配了但一直不通」（本仓 §3 的形状）。
 *
 * 所以分两层：**基础设施**由本类在构建/发行时定下（宿主读自己的配置）；**每台对端**
 * 的条件（公钥、共享密钥）在配对时自动派生（见 [WanHostConfigRules.setupFromPairing]）。
 * 用户在界面上只**看**结果，不填任何一格。
 *
 * [signalingEndpoint] 默认为空 = 本发行版没有跨网承载能力（fail-closed，LAN 行为零变化）。
 * tenon core 依旧**不硬编码任何 rendezvous 地址** —— 值只可能来自宿主。
 */
@Serializable
data class WanHostDefaults(
    val signalingEndpoint: String = "",
    val relayEndpoints: List<String> = emptyList(),
    val stunServer: String? = null,
    /** 跨网常见路径要经中继；关掉它等于只接受直连/打洞结果。 */
    val allowRelay: Boolean = true,
    /** 等对端候选的预算；跨网弱网下 5s 常常不够。 */
    val punchTimeoutMs: Long = 15_000L,
) {
    /** 本发行版有没有跨网能力。空端点 = 没有（界面据此不画这一段）。 */
    val available: Boolean get() = signalingEndpoint.isNotBlank()

    companion object {
        /**
         * 发行方的缺省值 —— 构建期注入（见 `core/build.gradle.kts` 的
         * `generateWanPublisherDefaults`）：不传参数时是 luciola 官方部署的公共信令
         * Worker（上游对外的服务质量，与 Firefly 的 `DEFAULT_SIGNALING_ENDPOINT` 同址），
         * `-Ptenon.wan.signaling=wss://…` 换成自己的，`-Ptenon.wan.offline=true` 整段关闭
         * （此时 `available` 为 false，卡不画、WAN 不装配）。
         *
         * 三端宿主都拿它当构造参数缺省，所以**同一个安装包的手机与桌面查的是同一处服务**。
         */
        val publisher: WanHostDefaults = WanHostDefaults(
            signalingEndpoint = WanPublisherDefaults.SIGNALING_ENDPOINT,
            relayEndpoints = listOfNotNull(WanPublisherDefaults.RELAY_ENDPOINT.ifBlank { null }),
            stunServer = WanPublisherDefaults.STUN_SERVER.ifBlank { null },
        )
    }
}

/**
 * WAN 共享密钥的派生标签。**两端必须同一个串**：一端改了就再也对不上。
 *
 * 为什么要派生、不直接拿配对密钥当 PSK：配对密钥是「证明你看过这张码」的凭据，
 * 它出现在二维码里、被拍过照、进过剪贴板；拿它直接当数据面的长期密钥等于让同一个
 * 秘密承担两种用途。HMAC 标签做**域分离**：即使配对密钥泄露，也推不出 WAN 的 PSK。
 */
internal const val WAN_PSK_DERIVATION_LABEL: String = "tenon-wan-psk-v1"

/**
 * WAN 配置的问题码。UI 负责翻译成文案（控制器与 core 不产出用户可见字符串）。
 */
enum class WanSetupProblem {
    /** 端点为空白。 */
    ENDPOINT_BLANK,

    /** 端点不是 `wss://`，也不是本机 loopback 的 `ws://`。 */
    ENDPOINT_SCHEME,

    /** 对端公钥空白。 */
    PEER_KEY_BLANK,

    /** 对端公钥不是 64 位 hex。 */
    PEER_KEY_FORMAT,

    /** 共享密钥空白。 */
    PSK_BLANK,

    /** 共享密钥解码后不足 16 字节（被截断的粘贴最常见的形态）。 */
    PSK_TOO_SHORT,

    /** 对端公钥不在本机信任库的 Full 档 —— 先走 LAN 完成配对，再声明 WAN 条件。 */
    PEER_NOT_TRUSTED,
}

/**
 * WAN 宿主配置的纯规则（三端壳共用，无 IO、无 UI 文案）。
 *
 * 抽成纯函数是为了让「界面输入 → 落盘配置 → 引擎输入」这条链在 commonTest 里可验，
 * 而不必为每端壳写一遍等价逻辑（复制三份必然漂移）。
 */
object WanHostConfigRules {
    /** Ed25519 公钥字节数。 */
    const val PUBLIC_KEY_SIZE: Int = 32

    /** 公钥 hex 字符数。 */
    const val PUBLIC_KEY_HEX_LENGTH: Int = PUBLIC_KEY_SIZE * 2

    /** 共享密钥最小字节数（与配对密钥同一档，128 位）。 */
    const val MIN_PSK_BYTES: Int = 16

    /** 打洞预算上限：再长就不该阻塞一次启动（真机 ANR 的教训见 WanStreamTransport.start）。 */
    const val MAX_PUNCH_TIMEOUT_MS: Long = 60_000L

    private const val SCHEME_WSS = "wss://"
    private const val SCHEME_WS = "ws://"

    /** 端点两端空白去掉；协议头保持原样（大小写由 [endpointProblem] 判）。 */
    fun normalizeEndpoint(raw: String): String = raw.trim()

    /** 公钥转小写 hex（落盘与展示都用这个形态）。 */
    fun publicKeyHex(bytes: ByteArray): String =
        bytes.joinToString(separator = "") { b -> ((b.toInt() and 0xFF) + 0x100).toString(16).substring(1) }

    /** 64 位 hex → 32 字节；大小写不敏感，长度或字符不对返回 null。 */
    fun decodePublicKey(hex: String): ByteArray? {
        val clean = hex.trim()
        if (clean.length != PUBLIC_KEY_HEX_LENGTH) return null
        val out = ByteArray(PUBLIC_KEY_SIZE)
        for (i in 0 until PUBLIC_KEY_SIZE) {
            val hi = hexDigit(clean[i * 2])
            val lo = hexDigit(clean[i * 2 + 1])
            if (hi < 0 || lo < 0) return null
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    /** 对端指纹（`sha256:<hex>`），本端按公钥算出。 */
    fun fingerprintOf(publicKey: ByteArray): String = identityFingerprint(publicKey)

    @OptIn(ExperimentalEncodingApi::class)
    private fun decodeBase64(raw: String): ByteArray? {
        val clean = raw.trim()
        if (clean.isEmpty()) return null
        return runCatching {
            val padded = when (clean.length % 4) {
                0 -> clean
                2 -> "$clean=="
                3 -> "$clean="
                else -> return null
            }
            Base64.UrlSafe.decode(padded)
        }.getOrNull()
    }

    /** 共享密钥解码后的字节；空白或非法 base64 返回 null。 */
    @OptIn(ExperimentalEncodingApi::class)
    fun decodePsk(raw: String): ByteArray? = decodeBase64(raw)

    /** 共享密钥的「用户可复制」形态（base64url，无 padding 也能被 [decodePsk] 读回）。 */
    @OptIn(ExperimentalEncodingApi::class)
    fun pskBase64(bytes: ByteArray): String = Base64.UrlSafe.encode(bytes)

    /**
     * 端点判据：必须是 `wss://`；唯一例外是本机 loopback 的 `ws://`
     * （开发时对接本地 signaling worker，引擎自身也只接受这一种明文）。
     */
    fun endpointProblem(raw: String): WanSetupProblem? {
        val endpoint = normalizeEndpoint(raw)
        if (endpoint.isEmpty()) return WanSetupProblem.ENDPOINT_BLANK
        val lower = endpoint.lowercase()
        // authority 里带 `@` 是 URL 的 userinfo 形态（`wss://user:pw@host`）：两种 scheme 都要拒。
        // 不拒的话下面按 ':' 切出来的「主机」是 `user`，而界面会把 `user@host` 原样显示出来。
        if (endpoint.substringAfter("://").substringBefore('/').contains('@')) {
            return WanSetupProblem.ENDPOINT_SCHEME
        }
        if (lower.startsWith(SCHEME_WSS)) {
            return if (endpoint.length > SCHEME_WSS.length) null else WanSetupProblem.ENDPOINT_SCHEME
        }
        if (!lower.startsWith(SCHEME_WS)) return WanSetupProblem.ENDPOINT_SCHEME
        // authority 里 IPv6 字面量带方括号（`ws://[::1]:8787/ws`），不能按第一个 ':' 切 ——
        // 那样会把 `[` 当成主机名、把本机 loopback 误判成远程明文（真机上就是「本地联调
        // 明明通却存不进去」）。先认方括号，再让其余情况按 ':' 去端口。
        val rest = endpoint.substring(SCHEME_WS.length)
        val authority = rest.substringBefore('/')
        val host = if (authority.startsWith("[")) {
            authority.substringAfter('[').substringBefore(']')
        } else {
            authority.substringBefore(':')
        }.lowercase()
        val loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0:0:0:0:0:0:0:1"
        return if (loopback) null else WanSetupProblem.ENDPOINT_SCHEME
    }

    /**
     * 码里 `w`（信令端点主机形态）允许的最大字符数。
     *
     * 防的不是预算（预算由二维码候选裁剪逐条试装），而是「把一段 4 KiB 的垃圾当主机名
     * 拿去拨号」—— 那是不可诊断的超时，不是错误。
     */
    const val MAX_SIGNALING_HOST_CHARS: Int = 255

    /** 界面输入的整体校验：返回第一条问题，全合法返回 null。 */
    fun validate(
        endpoint: String,
        peerPublicKeyHex: String,
        pskBase64: String,
    ): WanSetupProblem? {
        endpointProblem(endpoint)?.let { return it }
        if (peerPublicKeyHex.isBlank()) return WanSetupProblem.PEER_KEY_BLANK
        decodePublicKey(peerPublicKeyHex) ?: return WanSetupProblem.PEER_KEY_FORMAT
        if (pskBase64.isBlank()) return WanSetupProblem.PSK_BLANK
        val psk = decodePsk(pskBase64) ?: return WanSetupProblem.PSK_BLANK
        if (psk.size < MIN_PSK_BYTES) return WanSetupProblem.PSK_TOO_SHORT
        return null
    }

    /**
     * 把界面输入规范化成可落盘的配置（公钥小写、指纹本端算）。输入不合法返回 null。
     *
     * 指纹必须在这里算：它是对端的身份判据，不能由用户填、也不能由对端声明覆盖。
     */
    fun setupOf(
        endpoint: String,
        peerPublicKeyHex: String,
        pskBase64: String,
        allowRelay: Boolean = true,
        punchTimeoutMs: Long = 15_000L,
    ): WanHostSetup? {
        if (validate(endpoint, peerPublicKeyHex, pskBase64) != null) return null
        val publicKey = decodePublicKey(peerPublicKeyHex) ?: return null
        val psk = decodePsk(pskBase64) ?: return null
        return WanHostSetup(
            signalingEndpoint = normalizeEndpoint(endpoint),
            peerPublicKeyHex = publicKeyHex(publicKey),
            expectedPeerFingerprint = fingerprintOf(publicKey),
            pskBase64 = pskBase64(psk),
            allowRelay = allowRelay,
            punchTimeoutMs = punchTimeoutMs,
        )
    }

    /**
     * 运行时装配（fail-closed）：配置缺失、字段不合法、对端不在本机信任库的 Full 档，
     * 一律返回 null —— 调用方沿用 LAN，不产生「半开」的连接形态。
     */
    fun toConfigInput(
        setup: WanHostSetup?,
        myPublicKey: ByteArray,
        identitySeed: ByteArray,
        isFullTrusted: (ByteArray) -> Boolean,
    ): WanConfigInput? {
        if (setup == null) return null
        if (endpointProblem(setup.signalingEndpoint) != null) return null
        val peerPublicKey = decodePublicKey(setup.peerPublicKeyHex) ?: return null
        val psk = decodePsk(setup.pskBase64) ?: return null
        if (psk.size < MIN_PSK_BYTES) return null
        if (myPublicKey.size != PUBLIC_KEY_SIZE) return null
        if (identitySeed.isEmpty()) return null
        // 信任判据是唯一入口：对端声明、PairingResponse 都不能让这里变 true（R8 等价规则）。
        if (!isFullTrusted(peerPublicKey)) return null
        val expectedFingerprint = fingerprintOf(peerPublicKey)
        // 落盘指纹与公钥不自洽 = 配置被改坏，不猜哪个对。
        if (!expectedFingerprint.equals(setup.expectedPeerFingerprint.trim(), ignoreCase = true)) return null
        return WanConfigInput(
            signalingEndpoint = normalizeEndpoint(setup.signalingEndpoint),
            psk = psk,
            identitySeed = identitySeed.copyOf(),
            myPublicKey = myPublicKey.copyOf(),
            peerPublicKey = peerPublicKey,
            expectedPeerFingerprint = expectedFingerprint,
            allowRelay = setup.allowRelay,
            /* 中继端点与 STUN 是**基础设施**，跟着配置一起进引擎 —— 这里漏传等于中继永远不生效。 */
            relayEndpoints = effectiveRelayEndpoints(setup),
            stunServer = effectiveStunServer(setup),
            punchTimeoutMs = effectivePunchTimeoutMs(setup).toULong(),
        )
    }

    /**
     * 引擎**实际**会用的中继端点：去掉空白项与首尾空格。
     *
     * 卡片与 [toConfigInput] 必须共用这一组（本仓 §2.4「一个事实只有一个来源」）：
     * 各写一份的下场是卡上说「中继 2 个」、引擎拿到 0 个，而两边都不报错。
     */
    fun effectiveRelayEndpoints(setup: WanHostSetup): List<String> =
        setup.relayEndpoints.map { it.trim() }.filter { it.isNotEmpty() }

    /** 引擎**实际**会用的 STUN：空白串等价于没配（引擎拿到 null）。 */
    fun effectiveStunServer(setup: WanHostSetup): String? = setup.stunServer?.trim()?.ifEmpty { null }

    /**
     * 引擎**实际**会用的打洞预算（毫秒）。
     *
     * 落盘值可能是旧版本写的 `0` 或手改的 `300000`，引擎会夹进 `1_000..60_000`；
     * 卡片若直接显示落盘值，就会出现「卡说 0s、实际 1s」这种自相矛盾的读数。
     */
    fun effectivePunchTimeoutMs(setup: WanHostSetup): Long =
        setup.punchTimeoutMs.coerceIn(1_000L, MAX_PUNCH_TIMEOUT_MS)

    /**
     * 配置里的端点 → 二维码能装下的**主机形态**（去掉 scheme 与尾部斜杠）。
     *
     * 只带 `host[:port][/path]`：`wss://` 是两端共同约定，loopback 的 `ws://` 由
     * [endpointFromPairingHost] 按地址回推，所以这两段不必进码（预算 153 字节）。
     * 非法端点返回 null —— 宁可码里没有这一项，也不塞一个扫出来拨不通的地址。
     */
    fun pairingHostOf(signalingEndpoint: String): String? {
        val endpoint = signalingEndpoint.trim()
        if (endpoint.isEmpty()) return null
        if (endpointProblem(endpoint) != null) return null
        // 大小写不敏感：`endpointProblem` 用 `lowercase()` 判 scheme（`WSS://` 合法），
        // 这里若用敏感前缀，就会把 `WSS://host` 整串当成"主机形态"写进码，
        // 而扫码端拼回 `wss://WSS://host` —— 一张配对成功、跨网永远连不上的码。
        val lower = endpoint.lowercase()
        val host = (when {
            lower.startsWith(SCHEME_WSS) -> endpoint.substring(SCHEME_WSS.length)
            lower.startsWith(SCHEME_WS) -> endpoint.substring(SCHEME_WS.length)
            else -> endpoint
        })
            .trimEnd('/')
            .removeSuffix("/ws")
        // `/ws` 是两端共同约定（[endpointFromPairingHost] 会补回去），不进码能省 3 字节 ——
        // 二维码版本 8 只有 153 字节，这 3 字节正好决定「昵称还能不能留在码里」。
        return host.ifBlank { null }
    }

    /**
     * [pairingHostOf] 的逆：码里的主机形态 → 端点 URL。
     *
     * 规则与 [endpointProblem] 判据一致 —— 回环地址才允许明文 `ws://`（本地调试），
     * 其余一律 `wss://`；没写路径时补 `/ws`（Worker 的固定入口）。
     * 认不出/不合法的返回 null（调用方据此退回自己的缺省）。
     */
    fun endpointFromPairingHost(signalingHost: String): String? {
        val raw = signalingHost.trim()
        if (raw.isEmpty()) return null
        // 只认 `wss://` / `ws://`；别的 scheme（http/https/手滑拼出来的）一律拒 ——
        // 否则下面的补全逻辑会拼成 `wss://http://…`，而 [endpointProblem] 只看前缀，
        // 会把这种明显坏掉的地址判成合法（本仓最贵的就是这类"看起来验过了"）。
        if (raw.length > MAX_SIGNALING_HOST_CHARS) return null
        // 大小写不敏感（`WSS://` 与 `wss://` 是同一个东西）；别的 scheme 一律拒 ——
        // 否则下面的补全逻辑会拼成 `wss://http://…`，而 [endpointProblem] 只看前缀，
        // 会把这种明显坏掉的地址判成合法（本仓最贵的就是这类"看起来验过了"）。
        val lower = raw.lowercase()
        if (raw.contains("://") && !lower.startsWith(SCHEME_WSS) && !lower.startsWith(SCHEME_WS)) return null
        if (raw.any { it.isWhitespace() }) return null
        // 顶层父目录（`..`）与 userinfo（`@`）：两张都在 authority 里，拨号前一律拒。
        val rawAuthority = raw.substringAfter("://").substringBefore('/')
        if (rawAuthority.contains('@') || rawAuthority.contains("..")) return null
        // 容忍老码/手写码里带了 scheme。
        val withScheme = when {
            // scheme 统一成小写（`WSS://` 与 `wss://` 是同一个东西，而引擎侧的 URL 解析
            // 不该依赖「大写 scheme 也认」这个假设）；主机名大小写原样保留。
            lower.startsWith(SCHEME_WSS) -> SCHEME_WSS + raw.substring(raw.indexOf("://") + 3)
            lower.startsWith(SCHEME_WS) -> SCHEME_WS + raw.substring(raw.indexOf("://") + 3)
            else -> {
                val authority = raw.substringBefore('/')
                val bareHost = if (authority.startsWith("[")) {
                    authority.substringAfter('[').substringBefore(']')
                } else {
                    authority.substringBefore(':')
                }.lowercase()
                val loopback = bareHost == "localhost" || bareHost == "127.0.0.1" ||
                    bareHost == "::1" || bareHost == "0:0:0:0:0:0:0:1"
                (if (loopback) "ws://" else "wss://") + raw
            }
        }
        val trimmed = withScheme.trimEnd('/')
        val withPath = if (trimmed.substringAfter("://").contains('/')) trimmed else "$trimmed/ws"
        return if (endpointProblem(withPath) == null) withPath else null
    }

    /**
     * 这条配置在运行时会不会真的生效（只判本机已知条件，不判网络）：
     * 配置齐全 + 对端 Full 信任。UI 用它解释「已配置但未生效」。
     */
    fun runnableProblem(setup: WanHostSetup?, isFullTrusted: (ByteArray) -> Boolean): WanSetupProblem? {
        if (setup == null) return WanSetupProblem.ENDPOINT_BLANK
        validate(setup.signalingEndpoint, setup.peerPublicKeyHex, setup.pskBase64)?.let { return it }
        val peerPublicKey = decodePublicKey(setup.peerPublicKeyHex) ?: return WanSetupProblem.PEER_KEY_FORMAT
        if (!isFullTrusted(peerPublicKey)) return WanSetupProblem.PEER_NOT_TRUSTED
        val derived = fingerprintOf(peerPublicKey)
        if (!derived.equals(setup.expectedPeerFingerprint.trim(), ignoreCase = true)) {
            return WanSetupProblem.PEER_KEY_FORMAT
        }
        return null
    }

    /**
     * 由**配对材料**派生出这条对端的 WAN 配置 —— 界面一格都不用填。
     *
     * 输入全部来自二维码/配对帧：对端 Ed25519 公钥 + 两机共享的配对密钥。
     * 输出是一份可以直接落盘的 [WanHostSetup]；分配方的基础设施缺省由 [defaults] 提供。
     *
     * 返回 null 的条件（全部 fail-closed，调用方据此**不写**配置、保持 LAN）：
     * 本发行版没有信令端点、公钥不是 32 字节、配对密钥不足 [MIN_PSK_BYTES]。
     */
    fun setupFromPairing(
        peerPublicKey: ByteArray,
        pairingSecret: ByteArray,
        defaults: WanHostDefaults,
        /** 二维码里带的主机形态端点（[pairingHostOf] 的产物）；空 = 用 [defaults] 的。 */
        signalingHost: String? = null,
    ): WanHostSetup? {
        // 码里带的端点优先：它一定比本机构建缺省更接近「这台主机真的在用的那一个」——
        // 换部署/自建 relay 时不用发版，也不会出现「客户端照缺省连、主机在另一个域上等」。
        // 码里的值同样要过 [endpointProblem]，坏地址不许覆盖好的缺省。
        val fromCode = signalingHost?.trim().orEmpty()
        // 码里明确指定了端点却解不出合法 URL ⇒ **不写配置**，而不是悄悄退回本机缺省：
        // 那会变成「码说 A、实际连 B」，两种结果都很糟（连不上，或连到不该连的服务）。
        val endpoint = if (fromCode.isEmpty()) {
            defaults.signalingEndpoint
        } else {
            endpointFromPairingHost(fromCode) ?: return null
        }
        if (endpointProblem(endpoint) != null) return null
        if (peerPublicKey.size != PUBLIC_KEY_SIZE) return null
        val psk = derivePskFromPairingSecret(pairingSecret) ?: return null
        return WanHostSetup(
            signalingEndpoint = normalizeEndpoint(endpoint),
            peerPublicKeyHex = publicKeyHex(peerPublicKey),
            expectedPeerFingerprint = fingerprintOf(peerPublicKey),
            pskBase64 = pskBase64(psk),
            allowRelay = defaults.allowRelay,
            relayEndpoints = defaults.relayEndpoints.map { it.trim() }.filter { it.isNotEmpty() },
            stunServer = defaults.stunServer?.trim()?.ifEmpty { null },
            punchTimeoutMs = defaults.punchTimeoutMs.coerceIn(1_000L, MAX_PUNCH_TIMEOUT_MS),
        )
    }

    /**
     * 配对密钥 → WAN 共享密钥（32 字节）。
     *
     * HMAC-SHA256 以**固定标签为密钥**、配对密钥为消息：域分离（见
     * [WAN_PSK_DERIVATION_LABEL]），且两端算出来逐字节一致（纯 commonMain 实现，
     * 桌面/Android/iOS 同一份，不依赖平台摘要）。
     */
    fun derivePskFromPairingSecret(pairingSecret: ByteArray): ByteArray? {
        if (pairingSecret.size < MIN_PSK_BYTES) return null
        return HmacSha256(WAN_PSK_DERIVATION_LABEL.encodeToByteArray()).compute(pairingSecret)
    }

    private fun hexDigit(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> ch - 'a' + 10
        in 'A'..'F' -> ch - 'A' + 10
        else -> -1
    }
}

/**
 * [WanHostSetup] 的落盘编解码（三端壳共用，避免各写一份字段名）。
 *
 * `ignoreUnknownKeys` = 新版本写的未知字段在旧版本读回时被忽略而不是整份丢弃；
 * `encodeDefaults` = 每个字段都要落盘（少了它，换成默认值的字段会从文件里消失，
 * 下次启动读回默认值 —— 表面上一样，实际无法区分「未设」与「设成默认」）。
 */
object WanHostSetupCodec {
    private val json = kotlinx.serialization.json.Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = true
    }

    fun encode(setup: WanHostSetup): String = json.encodeToString(WanHostSetup.serializer(), setup)

    /** 读回配置；空白、损坏、字段类型不对都返回 null（= 未配置，fail-closed）。 */
    fun decode(raw: String?): WanHostSetup? {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) return null
        return runCatching { json.decodeFromString(WanHostSetup.serializer(), text) }.getOrNull()
    }
}
