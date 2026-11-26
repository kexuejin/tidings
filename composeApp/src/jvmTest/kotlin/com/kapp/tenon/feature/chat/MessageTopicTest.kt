// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** 聊天按 #主题筛选的取数纪律：卡片 payload 优先、正文 `#tag` 退回、普通消息无主题。 */
class MessageTopicTest {

    @Test
    fun topicComesFromCardPayloadFirst() {
        val card = JsonObject(mapOf("topic" to JsonPrimitive("#设计")))
        val message = MessageUi(
            id = "m-1", peerId = "group:g1", mine = false,
            text = "顺带 #bug", at = 1, card = card,
        )
        assertEquals("设计", topicOf(message), "卡片 topic 优先于正文，并去掉 # 前缀")
    }

    @Test
    fun topicFallsBackToHashTagInText() {
        val message = MessageUi(id = "m-2", peerId = "group:g1", mine = false, text = "修一下 #bug", at = 2)
        assertEquals("bug", topicOf(message))
    }

    @Test
    fun plainMessageHasNoTopic() {
        val message = MessageUi(id = "m", peerId = "p", mine = true, text = "在吗", at = 1)
        assertNull(topicOf(message))
    }

    @Test
    fun emptyCardTopicDoesNotHideTextTopic() {
        val card = JsonObject(mapOf("topic" to JsonPrimitive("  ")))
        val message = MessageUi(
            id = "m-3", peerId = "group:g1", mine = false,
            text = "看这里 #登录", at = 3, card = card,
        )
        assertEquals("登录", topicOf(message), "空白卡片 topic 不能把正文主题吞掉")
    }
}
