// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.VirtualAgentMember
import com.kapp.tenon.core.protocol.seatsMatchingToken

/**
 * 一条群文本的**bot 席位点名目标**（从已退场的团队派单路由中摘出的非 team 部分）。
 *
 * 团队形态的 Member / Team / ProfileTeam / 名册歧义分支随团队概念整体删除；
 * 席位点名与跨席位重名的 fail-closed 判据一字未改地保留 —— 那是 bot 身份/路由层
 * 的能力，删掉会让「@ 了没反应」与「随机挑一个执行」两种真机故障回来。
 */
sealed interface PromptTarget {
    data object None : PromptTarget

    /** 点的是席位（`@<席位名>` / `@<席位 agentId>`）：既有单 bot 派单。 */
    data class Seat(val seat: VirtualAgentMember) : PromptTarget {
        val hostNodeId: String get() = seat.hostNodeId
    }

    /** 同时点了多个席位 / 命中跨席位重名 —— 不执行，给一句可读提示。 */
    data object Ambiguous : PromptTarget
}

/**
 * 从正文与可 @ token 池解析席位目标。
 *
 * 宿主自报的裸 kind 不在群元数据里（映射不出席位）⇒ 跳过，由路由层按既有行为处理。
 * 跨席位重名 ⇒ [PromptTarget.Ambiguous]（fail-closed，绝不按字母序随机挑一个）。
 */
fun resolvePromptTarget(
    text: String,
    group: GroupMeta?,
    matchableTokens: Set<String>,
): PromptTarget {
    if (group == null) return PromptTarget.None
    val mentioned = RelayController.mentionedAgentKeys(text, matchableTokens)
    val targets = LinkedHashSet<PromptTarget>()
    for (token in mentioned) {
        val seats = group.seatsMatchingToken(token)
        when (seats.size) {
            0 -> Unit
            1 -> targets += PromptTarget.Seat(seats.single())
            else -> return PromptTarget.Ambiguous
        }
    }
    return when (targets.size) {
        0 -> PromptTarget.None
        1 -> targets.single()
        else -> PromptTarget.Ambiguous
    }
}

/**
 * 这一单派单该带的**点名键**：`mentionedAgentKeys(...).firstOrNull()` 返回最短的
 * 档案键（执行侧据此直接找得到驱动，见 GroupMentionKeySourceTest）。
 * 席位档仍过滤到该席位的 token，避免别的命中把点名事实带偏。
 */
fun addressedAgentKey(target: PromptTarget?, text: String, agentKinds: Set<String>): String? {
    val mentioned = RelayController.mentionedAgentKeys(text, agentKinds)
    return when (target) {
        is PromptTarget.Seat -> mentioned
            .filter { it == target.seat.name.trim().lowercase() || it == target.seat.agentId.trim().lowercase() }
            .minByOrNull { it.length }
            ?: target.seat.name.trim().lowercase().takeIf { it.isNotEmpty() }
        else -> mentioned.firstOrNull()
    }
}
