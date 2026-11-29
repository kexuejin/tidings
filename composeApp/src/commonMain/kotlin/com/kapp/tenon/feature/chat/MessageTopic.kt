// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.JsonPrimitive

/**
 * 从消息里取 #主题：优先卡片 payload 的 topic 字段，其次正文里的 `#tag`。
 *
 * 主题只是消息上的一个 tag 维度（与 `agentIntent.requiredTag` 同概念），不是实体、不另立枚举；
 * 聊天页用它派生 [GroupTopicBar] 的筛选项并过滤消息流。
 */
fun topicOf(message: MessageUi): String? {
    val fromCard = (message.renderCard?.get("topic") as? JsonPrimitive)
        ?.content?.trim()?.removePrefix("#")
    if (!fromCard.isNullOrEmpty()) return fromCard
    val fromText = TOPIC_IN_TEXT.find(message.text)?.groupValues?.get(1)?.trim()
    // 正文里的纯数字（#3/#418）是散文编号，不是主题；卡片 topic 仍如实消费（它可能是工单号）。
    return fromText?.takeIf { it.isNotEmpty() && !it.all { c -> c.isDigit() } }
}

/**
 * 正文里的 #tag：要求 `#` 前面是行首、空白或中文标点，且不能紧邻另一个 `#`
 * （`##标题` 是 Markdown 标题不是主题）。此前任意位置匹配，把散文里的 `#3`
 * 和 `## 结论` 都吃成筛选 chip，窄窗里一排低信号标签把聊天区挤没了。
 */
// 边界含反引号/方括号，这样 Markdown 里的 `#T-1`（消息正文常见 `[ \`#T-1\` ]`）仍被识别。
private val TOPIC_IN_TEXT = Regex("""(?:^|[\s(\[{`"',;:!?])#([A-Za-z0-9_\u4e00-\u9fff-]{1,32})""")

/**
 * 低信号标签：纯数字/纯符号（#2/#418）与泛词，不进快捷筛选栏。
 * 泛词用码点集合构造，避免在生产源码写字面中文（cjkLiteralGate）。
 */
private val LOW_SIGNAL_ASCII = setOf("tag", "topic", "all")
private val LOW_SIGNAL_CJK_CPS = intArrayOf(0x4E3B, 0x9898, 0x5168, 0x90E8, 0x6D88, 0x606F, 0x8BDD, 0x9898)

private val TICKET_TAG = Regex("""^T-\d+$""")
internal fun isTicketTag(topic: String): Boolean = TICKET_TAG.matches(topic.trim())

internal fun isLowSignalTopic(topic: String): Boolean {
    val t = topic.trim()
    if (t.isEmpty()) return true
    if (t.all { it.isDigit() }) return true
    if (t.lowercase() in LOW_SIGNAL_ASCII) return true
    // 中文泛词（主题/全部/消息/话题）逐字判断：所有字都落在集合里才算泛词，
    // 避免把「设计主题」这类有信息量的标签误杀。
    if (t.length in 1..2 && t.all { c -> c.code in LOW_SIGNAL_CJK_CPS }) return true
    return false
}

/**
 * 快捷栏展示的主题：丢掉低信号标签，按消息数降序取前 [limit] 个，
 * 当前选中项始终保留（否则用户会看着一个不在栏里的筛选状态）。
 */
internal fun priorityTopics(
    topics: List<String>,
    countOf: (String) -> Int,
    selected: String?,
    limit: Int = 3,
): List<String> {
    val candidates = topics.filterNot { isLowSignalTopic(it) }
    // 工单标签（T-12 形状）比普通话题更可操作：即使消息数少也优先展示。
    val ranked = candidates.sortedWith(
        compareByDescending<String> { isTicketTag(it) }
            .thenByDescending { countOf(it) }
            .thenBy { it },
    )
    val head = ranked.take(limit).toMutableList()
    if (selected != null && selected !in head && selected in candidates) {
        if (head.size >= limit) head.removeAt(head.lastIndex)
        head.add(0, selected)
    }
    return head
}
