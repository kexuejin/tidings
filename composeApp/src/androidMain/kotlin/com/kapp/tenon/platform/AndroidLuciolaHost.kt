// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.platform

import android.content.Context
import com.kapp.tenon.core.protocol.DeviceTrustPolicies
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.transport.AndroidLuciolaNetworkGuard
import com.kapp.tenon.core.transport.DatagramTransport
import com.kapp.tenon.core.transport.DiscoveryEngine
import com.kapp.tenon.core.transport.LuciolaTransportFactory
import com.kapp.tenon.core.transport.PeerRegistry
import com.kapp.tenon.core.transport.ScreenChannelHost
import com.kapp.tenon.core.transport.SecureStateStore
import com.kapp.tenon.core.transport.WanConfigInput
import com.kapp.tenon.core.transport.WanDialScope
import com.kapp.tenon.core.transport.WanHostSetup
import com.kapp.tenon.core.transport.WanHostConfigRules
import com.kapp.tenon.core.transport.WanHostDefaults
import com.kapp.tenon.core.transport.WanHostSetupCodec
import com.kapp.tenon.core.transport.WanTrustCheck
import com.kapp.tenon.domain.LuciolaQrInfo
import kotlinx.coroutines.CoroutineScope
import java.io.File
import java.security.SecureRandom
import java.util.Base64

/**
 * Android 宿主的 luciola 实现:身份 seed 与信任库落在应用私有 filesDir(卸载即清)。
 *
 * 原生库来自 luciola-android AAR 的 jniLibs —— JNA 在 Android 上需要显式把
 * `nativeLibraryDir` 交给它(否则只会在 /system/lib 里找)。
 */
class AndroidLuciolaHost(
    private val context: Context,
    private val enabled: Boolean = true,
    /**
     * 发行方提供的基础设施缺省（信令/中继/STUN/打洞预算）。默认空 = 本发行版没有跨网能力，
     * 设置页据此不画这一段，LAN 行为零变化。
     */
    private val wanInfrastructure: WanHostDefaults = WanHostDefaults.publisher,
) : LuciolaHost {
    private val lock = Any()
    private var factory: LuciolaTransportFactory? = null
    private var networkGuard: AndroidLuciolaNetworkGuard? = null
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
        if (!enabled) return
        installNativeLibraryPath()
        synchronized(lock) {
            if (networkGuard == null) {
                networkGuard = AndroidLuciolaNetworkGuard(context).also { it.start() }
            }
            val key = profile.nodeId + "|" + udpPort
            if (factory != null && configuredKey == key) return
            val dir = File(context.filesDir, "luciola").apply { mkdirs() }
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
        // 二维码里是 base64url 无填充。
        val publicKey = runCatching { Base64.getUrlDecoder().decode(info.publicKey) }.getOrNull() ?: return false
        val secret = runCatching { Base64.getUrlDecoder().decode(info.secret) }.getOrNull() ?: return false
        val ok = runCatching { f.pairPeer(host, port, publicKey, secret = secret) }.isSuccess
        // 配对成功即**自动**把跨网条件写下来：对端公钥来自这张码，共享密钥由配对密钥派生。
        // 用户一格都不用填（见 WanHostDefaults 的 KDoc）。失败不改变配对结果本身。
        if (ok && secret.isNotEmpty()) provisionWanFromPairing(publicKey, secret, info.signalingHost)
        return ok
    }

    /**
     * 配对后自动落盘 WAN 配置。**只在发行版具备信令端点时**才写（否则保持未配置 = 只走 LAN）。
     *
     * 后配的对端会覆盖前一条：WAN 配置是「当前这一个是跨网对端」，多对端同时跨网会需要
     * 多份流，那是另一个特性，不在这一层假装支持。
     */
    private fun provisionWanFromPairing(
        peerPublicKey: ByteArray,
        pairingSecret: ByteArray,
        signalingHost: String?,
    ) {
        val setup = WanHostConfigRules.setupFromPairing(
            peerPublicKey,
            pairingSecret,
            wanDefaults(),
            signalingHost = signalingHost,
        )
            ?: return
        if (!saveWanSetup(setup)) println("[luciola] wan auto-provision failed")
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

    override fun wanDefaults(): WanHostDefaults = wanInfrastructure

    /**
     * 引擎级 WAN 配置：读本机保存的宿主配置后交给工厂做 fail-closed 装配
     * （配置缺失 / 字段不合法 / 对端非 Full 信任 ⇒ null，LAN 行为不变）。
     */
    override fun wanConfig(): WanConfigInput? = factory?.wanConfigFrom(
        setup = wanSetup(),
        nodeDataDir = File(File(context.filesDir, "luciola"), "node").apply { mkdirs() }.absolutePath,
        proxy = AndroidLuciolaNetworkGuard.defaultSystemHttpProxy(context),
        wanDialScope = object : WanDialScope {
            override fun <T> run(block: () -> T): T = networkGuard?.withWanNetwork(block) ?: block()
        },
    )

    /** WAN 信任判据：只查本机 TrustStore，不写信任。未装配工厂时一个都不信。 */
    override fun wanTrustCheck(): WanTrustCheck =
        factory?.wanTrustCheck() ?: WanTrustCheck { _, _ -> false }

    /**
     * 已保存的 WAN 宿主配置，落在**应用私有目录** `luciola/wan.json`（其他 app 读不到）。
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
                file.writeText(WanHostSetupCodec.encode(setup))
                true
            }
        } catch (e: Throwable) {
            println("[luciola] wan config save failed: " + e::class.simpleName)
            false
        }
    }

    private fun wanSetupFile(): File = File(File(context.filesDir, "luciola"), "wan.json")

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

    private fun installNativeLibraryPath() {
        val nativeDir = context.applicationInfo?.nativeLibraryDir ?: return
        if (nativeDir.isBlank()) return
        val existing = System.getProperty("jna.library.path")
        val path = listOfNotNull(nativeDir, existing?.takeIf { it.isNotBlank() })
            .joinToString(File.pathSeparator)
        System.setProperty("jna.library.path", path)
    }

    private fun readOrCreateSeed(file: File): String {
        if (file.exists()) return file.readText().trim()
        val hex = ByteArray(32).also { SecureRandom().nextBytes(it) }
            .joinToString("") { "%02x".format(it) }
        file.runCatching { writeText(hex) }
        return hex
    }
}
