// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.platform

import com.kapp.tenon.core.transport.DatagramTransport
import com.kapp.tenon.core.transport.DiscoveryEngine
import com.kapp.tenon.core.transport.PeerRegistry
import com.kapp.tenon.core.transport.ScreenChannelHost
import com.kapp.tenon.core.protocol.DeviceTrustPolicies
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.transport.WanConfigInput
import com.kapp.tenon.core.transport.WanHostDefaults
import com.kapp.tenon.core.transport.WanHostSetup
import com.kapp.tenon.core.transport.WanTrustCheck
import com.kapp.tenon.domain.LuciolaQrInfo
import kotlinx.coroutines.CoroutineScope

/**
 * luciola 传输宿主契约。三端各有实现（桌面 JVM / Android / iOS，见各壳的 *LuciolaHost）；
 * 壳没接（默认 null）即整条走 legacy。
 *
 * 三个都在**宿主侧**：共享层不该知道 luciola 的 UNIFFI 绑定与密钥落盘方式。
 * 传输与发现必须**同时**给：只给一半（有加密信道却没有发现，或反之）比 legacy 还糟，
 * [com.kapp.tenon.domain.RelayController] 会拒绝这种组合。
 */
interface LuciolaHost {
    /**
     * 二维码里要带的 luciola 段（公钥 + 配对密钥）；null = 本机此刻没准备好
     * （未开启 / 身份还没初始化）—— 码退回 legacy 形态，行为不变。
     */
    fun pairingInfo(): LuciolaQrInfo?

    /**
     * 扫码回调：把「对端地址 + 已核对的公钥 + 配对密钥」写进信任库。
     *
     * 返回 false = 本机没开 luciola / 写入失败；调用方应给出可读提示，而不是静默。
     */
    fun pairPeer(host: String, port: Int, info: LuciolaQrInfo): Boolean

    /**
     * 装配前的运行时参数（本机档案 + 发现/信道端口）。控制器在构造 NodeRuntime 之前调用；
     * 宿主据此 lazily 建工厂（身份与信任库在宿主自己的目录里）。
     */
    fun configure(profile: Profile, udpPort: Int)

    /**
     * 设备接入信任模式：`verify`（默认）/ `auto` / `whitelist`。见 `DeviceTrustPolicies`。
     *
     * 它回答的是「**没有二维码密钥的入站配对**该怎么办」，与「这台设备能用我的哪些 agent」
     * （`AgentGrantPolicies`）是两套。默认实现给最严档：没接这一层的宿主不该被默认放宽。
     */
    fun deviceTrustPolicy(): String = DeviceTrustPolicies.VERIFY

    /** 切档。取值不在三档之内返回 false（**不静默归一**：界面点 A、判据读 B 是本仓栽过的静默）。 */
    fun setDeviceTrustPolicy(raw: String): Boolean = false

    /** 待处理的「无密钥配对申请」：nodeId → `展示名|来源地址`。空 = 没人申请。 */
    fun pendingPairingRequests(): Map<String, String> = emptyMap()

    /** 批准一条申请。只记 nodeId —— 公钥必须来自对端自己那次握手，界面不能替它预置。 */
    fun approveSecretlessPairing(nodeId: String): Boolean = false

    /** 拒绝一条申请（对端会在自己的重试窗口里放弃）。 */
    fun rejectSecretlessPairing(nodeId: String): Boolean = false

    /** 指定端点是否已经完成配对（钉住公钥）。 */
    fun isEndpointPaired(host: String, port: Int): Boolean = true

    /** 发起侧算出的 6 位核对码（TOFU 学到对端公钥后非空）。 */
    fun outboundPairingSas(host: String, port: Int): String? = null

    /**
     * 引擎级 WAN 数据面的配置（luciola `connectWanStream`）。
     *
     * **默认 null = WAN 不可用**（fail-closed；条款见 SECURITY.md 的 Known Protocol Scope 与模块文档的「引擎级 WAN 承载」一节）。
     * 宿主若支持 WAN，须从**自己的配置目录**读出信令端点/PSK/已配对对端公钥与指纹后返回非空值；
     * tenon core 不硬编码任何 rendezvous 地址。没有实现这一层的宿主（含本轮三端壳）一律返回 null，
     * LAN 行为零变化。
     */
    fun wanConfig(): WanConfigInput? = null

    /**
     * 本发行版提供的**基础设施缺省**（信令端点、中继端点、STUN、打洞预算）。
     *
     * 默认空 = 这个发行版没有跨网承载能力（fail-closed，LAN 行为零变化）。
     * 这些值属于**发行方**，不属于用户：设置页从不让人填它们（见 [WanHostDefaults] 的 KDoc）。
     * 每台对端的条件（公钥、共享密钥）由配对自动派生，走
     * [com.kapp.tenon.core.transport.WanHostConfigRules.setupFromPairing]。
     */
    fun wanDefaults(): WanHostDefaults = WanHostDefaults.publisher

    /**
     * 已保存的 WAN 宿主配置（引擎级外部条件：信令端点 + 对端公钥 + 共享密钥）。
     *
     * 默认 null = 本机没有这份配置（WAN 不可用）。它**不是**连接偏好开关：
     * 见 [com.kapp.tenon.core.transport.WanHostSetup] 的 KDoc 与 AGENTS §2.5（传输形态是协议
     * 事实，不是设置项；这里声明的是「外部条件在不在」）。敏感字段由宿主存进自己的安全存储。
     */
    fun wanSetup(): WanHostSetup? = null

    /**
     * 保存/清除 WAN 宿主配置。`false` = 本宿主不支持这一层，或写入失败。
     *
     * 调用方必须把 false 当成「没保存」如实报错 —— 默认实现就是 false，因为一个
     * 没有安全存储的宿主不该假装存下了密钥。
     */
    fun saveWanSetup(setup: WanHostSetup?): Boolean = false

    /**
     * WAN 信任判据：只查本机配对/信任库，判定 [fingerprint] / [publicKey] 是否为已信任对端。
     *
     * 默认 `{ _, _ -> false }` = 一个都不信（fail-closed）。宿主若支持 WAN 必须覆盖它，
     * 且它的实现**绝不能写信任** —— 对端声明或 `PairingResponse` 都不能改变本机信任库（R8 等价规则）。
     */
    fun wanTrustCheck(): WanTrustCheck = WanTrustCheck { _, _ -> false }

    /** 传输面装配（NodeRuntime 注入用）。 */
    fun transportFactory(): ((PeerRegistry) -> DatagramTransport)?

    /** 发现面装配（NodeRuntime 注入用）。profile 由运行时给（含运行时才知道的 luciolaPort）。 */
    fun discoveryFactory(): ((PeerRegistry, () -> Profile) -> DiscoveryEngine)?

    /**
     * 画面信道装配（NodeRuntime 注入用）。
     *
     * @param listenPort 画面会话的监听端口；null = 本机只拨不听（手机按平台能力决定）。
     * 返回 null = 本机不提供画面信道 ⇒ 运行时继续走 legacy 的 17879/17882。
     */
    fun screenChannelHostFactory(
        scope: CoroutineScope,
        listenPort: Int?,
    ): ((PeerRegistry) -> ScreenChannelHost)?
}
