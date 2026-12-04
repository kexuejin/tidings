// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.desktop

import com.kapp.tenon.core.protocol.DeviceTrustPolicies
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.transport.DatagramTransport
import com.kapp.tenon.core.transport.DiscoveryEngine
import com.kapp.tenon.core.transport.LuciolaTransportFactory
import com.kapp.tenon.core.transport.PeerRegistry
import com.kapp.tenon.core.transport.ScreenChannelHost
import com.kapp.tenon.core.transport.SecureStateStore
import com.kapp.tenon.core.transport.WanConfigInput
import com.kapp.tenon.core.transport.WanHostConfigRules
import com.kapp.tenon.core.transport.WanHostDefaults
import com.kapp.tenon.core.transport.WanHostSetup
import com.kapp.tenon.core.transport.WanHostSetupCodec
import com.kapp.tenon.core.transport.WanTrustCheck
import com.kapp.tenon.domain.LuciolaQrInfo
import com.kapp.tenon.platform.LuciolaHost
import kotlinx.coroutines.CoroutineScope
import java.io.File
import java.security.SecureRandom
import java.util.Base64

/**
 * 桌面宿主的 luciola 实现。**恒启用** —— 这里没有开关。
 *
 * ## 为什么删掉了 `TENON_LUCIOLA` 门
 *
 * 曾经它默认关，只有设了 `TENON_LUCIOLA=1` 才建工厂。而手机侧
 * （`RelaySettings.experimentalLuciola`）默认**开** —— 两端各自一个开关、彼此不知道对方的
 * 值，真机上的结果就是「手机跑安全信道、桌面跑 legacy」：消息能通（都回落明文 UDP），
 * 在线状态却互相骗人（手机按加密链路判在线、桌面按 presence 帧判），排查起来像网络故障。
 *
 * 传输形态是**协议事实**，不是两端各自的偏好：一旦可以一端开一端关，就必然出现
 * 「谁也说不清现在跑的是哪条路」的状态。所以现在恒为 luciola，legacy 传输已从
 * `NodeRuntime` 移除。
 *
 * 身份 seed 与信任库都落在数据目录的 luciola/ 下(受限文件,不是 SharedPreferences)。
 */
class DesktopLuciolaHost(
    private val dataDirectory: () -> String,
    /**
     * 发行方提供的基础设施缺省（信令/中继/STUN/打洞预算）。默认空 = 本发行版没有跨网能力。
     * 桌面与手机同一套缺省，避免「同一张网里两端对 WAN 的认知不一样」。
     */
    private val wanInfrastructure: WanHostDefaults = WanHostDefaults.publisher,
) : LuciolaHost {
    private val lock = Any()
    private var factory: LuciolaTransportFactory? = null
    /**
     * 工厂是**按 (nodeId, udpPort) 复用**的，不按整个 Profile。
     *
     * ## 为什么（真机现场）
     *
     * `NodeRuntime` 启动后会把 `profile.tcpPort` 改写成真正绑上的端口 ⇒ Profile 变了；
     * 若这里按「Profile 相等」判复用，就会**重建工厂**，而传输层还挂在上一个实例上。
     * 表现：扫码/邀请配对明明写进了信任库（新实例已落盘），这一轮却仍然
     * `[luciola] pin lookup … pinned=false` + `[xport] send refused … (no session / unpaired)`，
     * 要等重启才好 —— 「配了但没生效」。
     *
     * 工厂真正用到的只有 nodeId（配对帧里的身份）与 udpPort（信道监听口），所以按这两项复用。
     */
    private var configuredKey: String? = null

    override fun configure(profile: Profile, udpPort: Int) {
        installNativeLibraryPath()
        synchronized(lock) {
            val key = profile.nodeId + "|" + udpPort
            if (factory != null && configuredKey == key) return
            val dir = File(dataDirectory(), "luciola").apply { mkdirs() }
            val seedFile = File(dir, "ed25519-seed.hex")
            val stateFile = File(dir, "state.json")
            factory = LuciolaTransportFactory(
                profile = profile,
                udpPort = udpPort,
                seedPersist = { readOrCreateSeed(seedFile) },
                stateStore = object : SecureStateStore {
                    override fun load(): String? = stateFile.takeIf { it.exists() }?.readText()
                    override fun save(value: String) {
                        stateFile.writeText(value)
                    }
                },
            )
            configuredKey = key
            // 启动证据:真实进程日志里能看到这一行,冒烟/排障据此判断实验信道到底有没有装配。
            println("[luciola] host configured port=" + udpPort + " fp=" + factory!!.fingerprint.take(12))
        }
    }

    override fun pairingInfo(): LuciolaQrInfo? =
        factory?.let { LuciolaQrInfo.of(
            it.publicKey,
            it.pairSecretBytes(),
            // 把自己的跨网端点带进码里：换部署不用发版，也不靠客户端内置地址猜。
            WanHostConfigRules.pairingHostOf(wanInfrastructure.signalingEndpoint),
        ) }

    override fun pairPeer(host: String, port: Int, info: LuciolaQrInfo): Boolean {
        val f = factory ?: return false
        // LuciolaQrInfo 里是 **base64url 无填充**（二维码省字节形态）,不是标准 base64。
        val publicKey = runCatching { Base64.getUrlDecoder().decode(info.publicKey) }.getOrNull() ?: return false
        val secret = runCatching { Base64.getUrlDecoder().decode(info.secret) }.getOrNull() ?: return false
        val ok = runCatching { f.pairPeer(host, port, publicKey, secret = secret) }.isSuccess
        // 配对成功即自动写下跨网条件（公钥来自这张码，共享密钥由配对密钥派生）——
        // 设置页不提供任何填写入口。后配的对端覆盖前一条（WAN 同时只服务一个对端）。
        if (ok && secret.isNotEmpty()) {
            WanHostConfigRules.setupFromPairing(
                publicKey,
                secret,
                wanInfrastructure,
                signalingHost = info.signalingHost,
            )
                ?.let { if (!saveWanSetup(it)) println("[luciola] wan auto-provision failed") }
        }
        return ok
    }

    private fun currentFactory(): LuciolaTransportFactory? = synchronized(lock) { factory }

    override fun deviceTrustPolicy(): String =
        currentFactory()?.deviceTrustPolicy() ?: DeviceTrustPolicies.VERIFY

    override fun setDeviceTrustPolicy(raw: String): Boolean =
        currentFactory()?.setDeviceTrustPolicy(raw) ?: false

    override fun pendingPairingRequests(): Map<String, String> =
        currentFactory()?.pendingPairingRequests().orEmpty()

    override fun approveSecretlessPairing(nodeId: String): Boolean =
        currentFactory()?.approveSecretlessPairing(nodeId) ?: false

    override fun rejectSecretlessPairing(nodeId: String): Boolean =
        currentFactory()?.rejectSecretlessPairing(nodeId) ?: false

    override fun isEndpointPaired(host: String, port: Int): Boolean =
        currentFactory()?.isPaired(host, port) ?: true

    override fun outboundPairingSas(host: String, port: Int): String? =
        currentFactory()?.outboundPairingSas(host, port)

    // ------------------------------------------------------------------ WAN 配置

    /**
     * 引擎级 WAN 配置：读本机保存的宿主配置后交给工厂做 fail-closed 装配
     * （配置缺失 / 字段不合法 / 对端非 Full 信任 ⇒ null，LAN 行为不变）。
     */
    override fun wanDefaults(): WanHostDefaults = wanInfrastructure

    override fun wanConfig(): WanConfigInput? = factory?.wanConfigFrom(
        setup = wanSetup(),
        nodeDataDir = File(File(dataDirectory(), "luciola"), "node").apply { mkdirs() }.absolutePath,
    )

    /** WAN 信任判据：只查本机 TrustStore，不写信任。未装配工厂时一个都不信。 */
    override fun wanTrustCheck(): WanTrustCheck =
        factory?.wanTrustCheck() ?: WanTrustCheck { _, _ -> false }

    /**
     * 已保存的 WAN 宿主配置，落在数据目录根部的 `wan.json`（与 `luciola/` 下的 seed /
     * 信任库同一套应用目录，不是设置文件）。
     *
     * 读不出来 / 文件损坏 / IO 异常一律 null —— 视为「未配置」，绝不宽松放行。
     */
    override fun wanSetup(): WanHostSetup? {
        val file = wanSetupFile()
        if (!file.isFile) return null
        return try {
            WanHostSetupCodec.decode(file.readText())
        } catch (e: Throwable) {
            println("[luciola] wan config unreadable: " + e::class.simpleName)
            null
        }
    }

    /**
     * 保存 / 清除 WAN 宿主配置。任何异常都返回 false（调用方必须如实报「没保存」）。
     *
     * 先写 `wan.json.tmp` 再 rename：中途失败不会留下半截 JSON（那份会被解码成 null，
     * 下次启动看起来像「用户没配置过」）。写完尽力把权限收到 600 —— 非 POSIX 平台
     * 不支持就忽略（`setPosixFilePermissions` 抛异常，被 runCatching 吞掉）。
     *
     * 这份文件里有共享密钥，失败日志只打异常类型，绝不打内容。
     */
    override fun saveWanSetup(setup: WanHostSetup?): Boolean {
        val file = wanSetupFile()
        return try {
            if (setup == null) {
                // 目标状态已经成立（本来就没有配置文件）也算清除成功。
                if (!file.exists()) return true
                val deleted = file.delete()
                if (!deleted) println("[luciola] wan config clear failed")
                deleted
            } else {
                file.parentFile?.mkdirs()
                val tmp = File(file.absolutePath + WAN_TMP_SUFFIX)
                tmp.writeText(WanHostSetupCodec.encode(setup))
                tightenFilePermissions(tmp)
                // 目标已存在时 Windows 上 renameTo 会失败：先删再试一次（POSIX 上首次即成功）。
                val renamed = tmp.renameTo(file) || (file.delete() && tmp.renameTo(file))
                if (!renamed) {
                    tmp.delete()
                    println("[luciola] wan config save failed: rename")
                    return false
                }
                tightenFilePermissions(file)
                true
            }
        } catch (e: Throwable) {
            println("[luciola] wan config save failed: " + e::class.simpleName)
            false
        }
    }

    private fun wanSetupFile(): File = File(dataDirectory(), WAN_FILE_NAME)

    /** 尽力用于密钥文件：仅 POSIX 平台会生效，失败不影响功能。 */
    private fun tightenFilePermissions(file: File) {
        runCatching {
            java.nio.file.Files.setPosixFilePermissions(
                file.toPath(),
                java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"),
            )
        }
    }

    override fun transportFactory(): ((PeerRegistry) -> DatagramTransport)? =
        factory?.let { f -> ({ registry: PeerRegistry -> f.createTransport(registry) }) }

    override fun discoveryFactory(): ((PeerRegistry, () -> Profile) -> DiscoveryEngine)? =
        factory?.let { f -> ({ registry: PeerRegistry, profile: () -> Profile -> f.createDiscovery(registry, profile) }) }

    override fun screenChannelHostFactory(
        scope: CoroutineScope,
        listenPort: Int?,
    ): ((PeerRegistry) -> ScreenChannelHost)? =
        factory?.let { f ->
            ({ registry: PeerRegistry -> f.createScreenChannelHost(registry, scope, listenPort ?: -1) })
        }

    /** 造一个「扫过码的手机」用的发起侧:配对信息 + 发起配对。 */
    suspend fun requestPairing(transport: DatagramTransport, host: String, port: Int, nodeId: String): Boolean {
        val f = factory ?: return false
        return transport.requestPairing(host, port, nodeId)
    }

    companion object {
        /** WAN 宿主配置文件名（数据目录根部）。 */
        private const val WAN_FILE_NAME = "wan.json"

        /** 原子写的中转后缀：先写它再 rename，避免半截文件。 */
        private const val WAN_TMP_SUFFIX = ".tmp"

        /**
         * 让 JNA/uniffi 找到原生库:安装包内置在 `compose.application.resources.dir/native`,
         * 开发机可用 TENON_LUCIOLA_NATIVE 指到 Rust 构建产物。必须在首次触碰
         * luciola 之前调用(否则 uniffi 已尝试加载并失败)。
         */
        internal fun installNativeLibraryPath() {
            val candidates = buildList {
                System.getenv("TENON_LUCIOLA_NATIVE")
                    ?.takeIf { it.isNotBlank() }
                    ?.let(::add)
                System.getProperty("compose.application.resources.dir")
                    ?.let { File(it, "native") }
                    ?.takeIf { it.isDirectory }
                    ?.let { add(it.absolutePath) }
            }
            if (candidates.isEmpty()) return
            val existing = System.getProperty("jna.library.path")
            val path = (candidates + listOfNotNull(existing?.takeIf { it.isNotBlank() }))
                .joinToString(File.pathSeparator)
            System.setProperty("jna.library.path", path)
        }

        private fun readOrCreateSeed(file: File): String {
            if (file.exists()) return file.readText().trim()
            val hex = ByteArray(32).also { SecureRandom().nextBytes(it) }
                .joinToString("") { "%02x".format(it) }
            file.runCatching {
                writeText(hex)
                // 尽力而为:POSIX 下收成 600(Windows 上 setReadable 返回 false,不影响功能)。
                setReadable(false, false)
                setReadable(true, true)
                setWritable(false, false)
                setWritable(true, true)
            }
            return hex
        }
    }
}
