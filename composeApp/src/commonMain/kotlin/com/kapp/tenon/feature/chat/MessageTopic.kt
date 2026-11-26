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
    return fromText?.takeIf { it.isNotEmpty() }
}

private val TOPIC_IN_TEXT = Regex("""#([A-Za-z0-9_\u4e00-\u9fff-]{1,32})""")
