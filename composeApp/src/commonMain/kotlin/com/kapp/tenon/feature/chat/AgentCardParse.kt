// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/**
 * 按 cardId 折叠出**该渲染**的消息 id 集合（原位刷新的 UI 语义）。
 *
 * 只要带 `cardId` 与 `rev` 的卡片消息参与折叠；同 cardId 取 rev 最大者，
 * 同 rev 按到达序取最后一条。
 */
fun latestRevCardMessageIds(messages: List<MessageUi>): Set<String> {
    val latest = LinkedHashMap<String, Pair<Int, String>>() // cardId -> (rev, messageId)
    for (message in messages) {
        val card = message.renderCard ?: continue
        val cardId = (card["cardId"] as? JsonPrimitive)?.content ?: continue
        val rev = (card["rev"] as? JsonPrimitive)?.content?.toIntOrNull() ?: continue
        val current = latest[cardId]
        if (current == null || rev >= current.first) {
            latest[cardId] = rev to message.id
        }
    }
    return latest.values.map { it.second }.toSet()
}

/**
 * 一条带卡片负载的消息在会话流里的去向（纯 Bot 底座只认动态 A2UI 表面）：
 * - [RenderA2ui]：携带合法 `a2ui` 信封数组且为最新 rev（或无 rev 身份键）⇒ 交由 A2UI 渲染器；
 * - [Hidden]：同 `cardId` 已有更新的 `rev` ⇒ 旧版原位收起；
 * - [FallbackToText]：不含 `a2ui` 载荷（如历史旧式非 A2UI 卡片）⇒ 退化为普通文本气泡展示，不静默吞行。
 */
sealed interface CardRowOutcome {
    data class RenderA2ui(val a2ui: JsonArray, val fallbackText: String) : CardRowOutcome
    data class FallbackToText(val text: String) : CardRowOutcome
    data object Hidden : CardRowOutcome
}

/** 见 [CardRowOutcome]：`visibleCardMessageIds` 来自 [latestRevCardMessageIds]。 */
fun cardRowOutcome(message: MessageUi, visibleCardMessageIds: Set<String>): CardRowOutcome {
    val raw = message.renderCard
    val a2ui = raw?.get("a2ui") as? JsonArray
    if (a2ui != null) {
        val hasIdentity = raw["cardId"] is JsonPrimitive && (raw["rev"] as? JsonPrimitive)?.content?.toIntOrNull() != null
        return if (!hasIdentity || message.id in visibleCardMessageIds) {
            CardRowOutcome.RenderA2ui(a2ui = a2ui, fallbackText = message.text)
        } else {
            CardRowOutcome.Hidden
        }
    }
    return CardRowOutcome.FallbackToText(message.text)
}
