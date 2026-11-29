// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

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

    /** 纯数字与泛词是散文/Markdown 噪声，不该变成筛选 chip。 */
    @Test
    fun proseHashTokenIsNotATopic() {
        assertNull(topicOf(MessageUi(id = "m", peerId = "g", mine = false, text = "看 #3 那条", at = 1)))
        assertNull(topicOf(MessageUi(id = "m", peerId = "g", mine = false, text = "#418 修复完成", at = 1)))
        assertNull(topicOf(MessageUi(id = "m", peerId = "g", mine = false, text = "## 结论", at = 1)))
        assertEquals("设计", topicOf(MessageUi(id = "m", peerId = "g", mine = false, text = "配色见 #设计", at = 1)))
    }

    /** 快捷栏最多 3 个高价值主题，选中项始终保留。 */
    @Test
    fun priorityTopicsKeepsOnlyTopThreeAndTheSelection() {
        val all = listOf("#2", "#3", "#418", "T-1", "T-2", "设计", "teahouse-mobile", "主题")
            .map { it.removePrefix("#") }
        val counts = mapOf("T-1" to 9, "T-2" to 7, "设计" to 5, "teahouse-mobile" to 3, "2" to 12)
        val countOf: (String) -> Int = { counts[it] ?: 1 }
        val top = priorityTopics(all, countOf, selected = null)
        assertEquals(listOf("T-1", "T-2", "设计"), top, "低信号 #2/#418/#主题 被排除，工单标签优先，按数量取前三")
        val withSelection = priorityTopics(all, countOf, selected = "teahouse-mobile")
        assertTrue("teahouse-mobile" in withSelection, "选中的主题即使不在前三也必须出现在栏里")
        assertEquals(3, withSelection.size, "总数不超过 3")
    }
}
