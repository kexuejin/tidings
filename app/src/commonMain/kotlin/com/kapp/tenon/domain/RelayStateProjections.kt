// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.domain.model.PeerUi
import com.kapp.tenon.navigation.AppRoutes

/**
 * Phase 4 的**跨面派生投影**（纯函数，见蓝图 §4.4.3）。
 *
 * 有些派生天生跨面：会话行要显示对端昵称/在线态、页签徽标要把会话面与 agent 面的数
 * 拼在一起、agent 宿主条目要同时看节点表与工作区声明。它们**不能**塞进任何一个切片 ——
 * 那会让那个片退化成「改什么都会变」的聚合，切片语义当场失效。
 *
 * 处理方式：输入是切片，输出是渲染模型，函数是纯的（无副作用、不持有状态、不碰 Compose）。
 * 界面用 `remember(sliceA, sliceB, …) { projection(...) }` 组合调用。
 */

/**
 * 节点表里的 agent 条目 + 本机宿主（只有在它声明了工作区时才算 agent 宿主）。
 *
 * 与 [RelayUiState.agentPeers] 逐字同义：来源只有节点表的 `isAgent` 与工作区声明，
 * 先到先得、不合成。
 */
fun agentPeers(agent: AgentSlice, node: NodeSlice, settings: SettingsSlice): List<PeerUi> {
    val selfNodeId = settings.settings.nodeId
    val hostNode = if (agent.agentWorkspaces.keys.any { it.peerId == selfNodeId }) {
        PeerUi(
            nodeId = selfNodeId,
            nick = settings.settings.nick.ifBlank { selfNodeId.take(8) },
            platform = "",
            caps = listOf(MsgTypes.CAP_AGENT, MsgTypes.CAP_AGENT_WORKSPACE),
            online = true,
        )
    } else {
        null
    }
    return node.peers.filter { it.isAgent } + listOfNotNull(hostNode)
}

/**
 * 底栏徽标：只有会话一项，取未读总数。
 *
 * 为什么它是独立的纯投影而不是 `App.kt` 里的私有函数：截图门禁在 `androidApp` 模块，
 * 它渲染的是**同一个** `CompactScaffold`，必须喂**同一份**徽标数字。私有函数跨不了模块，
 * 门禁就只能自己算一遍 —— 于是"门禁绿了、应用上却是另一回事"又回来了。放在 `:app` 的
 * `domain` 包（引入 `navigation`，不反过来）保持依赖方向朝上。
 *
 * 这里原来还给 Agent 页签算过「属于 Agent 的待处理数」。那个页签随 agent 残留屏一并撤销，
 * 徽标分支也已删（原型 bot 化：导航 5→4）。未读为 0 时不放进 map，页签就不画空徽标。
 * 后三个入参保留是为了不打断截图预览与 `App.kt` 的既有调用形状；本函数只读 `chat`。
 */
fun navBadges(
    chat: ChatSlice,
    agent: AgentSlice,
    node: NodeSlice,
    settings: SettingsSlice,
): Map<String, Int> = buildMap {
    val unread = chat.unreadByPeer.values.sum()
    if (unread > 0) put(AppRoutes.CONVERSATIONS, unread)
}
