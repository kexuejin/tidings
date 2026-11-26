// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

/**
 * 会话键（点对点协议 `conv_id` 规范）。
 *
 * 两种会话，**两种键**：
 * - 私聊：键就是对方 nodeId，**不加前缀**；
 * - 群聊：键是 `group:<groupId>`。
 *
 * ### 为什么私聊不加 `single:` 前缀
 * 部分实现两种都加前缀（`single:<nodeId>`），这里刻意不跟。本仓的 `messages.json`、
 * `threads`、`unreadByPeer`、`pendingByPeer`、`MessageStore` 的键**从第一版起就是裸
 * nodeId**，加前缀等于给一份已经落盘的格式做迁移，而迁移的收益只是"好看"。群聊是新东西，
 * 用新前缀不会和任何既有键冲突 —— 判据是 [isGroup]，不是"有没有前缀"。
 *
 * 这也意味着**任何键都不能靠 `split(':')` 取字段**：群 id 由对端给，可以自己含冒号。
 * 所以 [groupIdOf] 用的是 `removePrefix` 而不是切分。
 */
object ConvId {
    const val GROUP_PREFIX: String = "group:"

    /**
     * 外部 Agent 会话键前缀（`bot:<nodeId>/<agentId>`）。
     *
     * 与协议身份前缀 `bot:` 一并对齐，**硬切、无兼容层**：历史 `agent:` 会话键不再被
     * [isExternalAgent] 识别，按旧端处理（不再是外部 Agent 会话），用户已接受其失效。
     * 两端必须同版本发布；旧端不认识新键时按旧端路径处理。
     */
    const val AGENT_PREFIX: String = "bot:"
    const val QUEST_PREFIX: String = "quest:"

    /**
     * 系统保留：机主唯一专属私人助理会话键。
     *
     * 【血泪约束】：绝不含冒号（严禁起名为 "assistant:me"）。
     * ConversationProjections.kt 中有过滤规则，含有冒号的非群/非外部Agent会话会被静默过滤。
     */
    const val ASSISTANT: String = "assistant"

    /** 私聊会话键。存在的意义是让调用方不必记"私聊不加前缀"这条约定。 */
    fun single(peerId: String): String = peerId

    fun group(groupId: String): String = GROUP_PREFIX + groupId

    /** 外部节点 1:1 单聊会话键 (bot:<nodeId>/<agentId>)；只产新键，历史 agent: 键不再识别。 */
    fun externalAgent(nodeId: String, agentId: String): String = "$AGENT_PREFIX$nodeId/$agentId"

    /** 支线任务作战室与 Subagent 独立会话键 (quest:<questId> 或 quest:<questId>/<subagentId>) */
    fun quest(questId: String, subagentId: String? = null): String =
        if (subagentId == null) "$QUEST_PREFIX$questId" else "$QUEST_PREFIX$questId/$subagentId"

    fun isGroup(convId: String): Boolean = convId.startsWith(GROUP_PREFIX)

    fun isAssistant(convId: String): Boolean = convId == ASSISTANT

    fun isExternalAgent(convId: String): Boolean = convId.startsWith(AGENT_PREFIX)

    fun isQuest(convId: String): Boolean = convId.startsWith(QUEST_PREFIX)

    /** 群会话键对应的 groupId；私聊键返回 null。 */
    fun groupIdOf(convId: String): String? =
        if (isGroup(convId)) convId.removePrefix(GROUP_PREFIX) else null
}
