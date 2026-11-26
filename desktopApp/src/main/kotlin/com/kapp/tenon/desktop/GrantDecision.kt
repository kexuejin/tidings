// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

/**
 * 面板上人按下的一个授权决定：**先写本机台账、再回帧**用的同一份事实。
 *
 * 抽成一个数据类而不是 8 个形参：它既是可信设备面板（TrustedDeviceDecisions）的入参，
 * 也是 agent-grant 帧的载荷形状 —— 两处用同一个值，就不会出现「台账记的和发出去的不是
 * 同一件事」。
 *
 * 它原本住在编排层，是编排与壳之间的交接模型。编排主体移除后，它的唯一消费者是桌面
 * 可信设备面板与最小装配里的 `GrantReplySender` 适配层；发帧实现只有控制面
 * `ControlPlane.sendGrantReply` 一份。于是把它落到壳层，和消费者同包，不再有跨层反向依赖。
 */
data class GrantDecision(
    val nodeId: String,
    val state: String,
    val scope: String,
    val agentKey: String? = null,
    val wsId: String? = null,
    val access: String? = null,
    val isMyDevice: Boolean? = null,
    val delegatedApproval: Boolean? = null,
)
