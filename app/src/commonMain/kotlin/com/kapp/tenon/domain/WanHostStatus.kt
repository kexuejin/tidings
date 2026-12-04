// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.transport.WanHostSetup
import com.kapp.tenon.core.transport.WanSetupProblem

/**
 * WAN 承载在设置页上的**只读快照**。
 *
 * 为什么不是三四个散落的字段：这四件事必须来自同一次读数（配置、本机判据、是否已生效、
 * 本平台支不支持），分开传会出现「已配置 + 未生效 + 不支持」这种自相矛盾的组合，
 * 而本仓对自相矛盾的诊断字段是有明确禁令的（`dialLastError` 一类的教训）。
 *
 * [active] 是**本次运行**的事实（引擎真的把流建起来了，与 caps 里的 `wan1` 同源），
 * 不是「配置存在」的同义词 —— 跨网能否打通由 NAT 决定，本机说不出保证。
 */
data class WanHostStatus(
    /** 本平台是否实现了这一层（没有实现的宿主整张卡不画）。 */
    val supported: Boolean,
    /** 已保存的配置；null = 未配置。 */
    val setup: WanHostSetup?,
    /**
     * 本机已知的、会让它**不生效**的原因；null = 条件齐备（不代表网络一定通）。
     * 未配置时也是 null（界面按 [setup] 区分「没配」与「配了但不生效」）。
     */
    val problem: WanSetupProblem?,
    /** 本次运行是否真的建起了引擎 WAN 流。 */
    val active: Boolean,
)
