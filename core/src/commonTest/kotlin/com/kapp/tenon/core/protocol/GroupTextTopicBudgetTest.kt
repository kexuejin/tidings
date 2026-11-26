// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * IM-DEEP-REVIEW-2026-11-24B §2 core P1-4（latent）：topic 的发送侧预算。
 *
 * 接收端 `validateMsg` 按 [Limits.AGENT_CHANNEL_TAG] 拒超长 topic，构造侧原来只
 * 查空与 `#` 前缀 —— 下一个接 #主题 的调用方会产出注定被拒的帧。这里把
 * 「不产出注定被拒的帧」钉在唯一构造点，且与接收侧同一份 [Limits]。
 */
class GroupTextTopicBudgetTest {

    @Test
    fun anOverlongTopicIsClampedToTheReceiverBudget() {
        val raw = "t".repeat(Limits.AGENT_CHANNEL_TAG + 8)
        val payload = Codec.groupTextPayload("hi", "grp-1", 1, topic = raw) as JsonObject
        val topic = payload["topic"]?.jsonPrimitive?.content
        assertEquals(Limits.AGENT_CHANNEL_TAG, topic?.length ?: -1, "超长 topic 必须在发送侧收敛到接收侧预算")
        assertTrue(Codec.validatePayload(MsgTypes.MSG, payload), "收敛后的帧必须过入站校验")
    }

    @Test
    fun aBoundaryTopicIsLeftUntouched() {
        val raw = "t".repeat(Limits.AGENT_CHANNEL_TAG)
        val payload = Codec.groupTextPayload("hi", "grp-1", 1, topic = raw) as JsonObject
        assertEquals(raw, payload["topic"]?.jsonPrimitive?.content)
        assertTrue(Codec.validatePayload(MsgTypes.MSG, payload))
    }

    @Test
    fun aHashtagTopicIsStillDroppedRatherThanEncoded() {
        val payload = Codec.groupTextPayload("hi", "grp-1", 1, topic = "#release") as JsonObject
        assertEquals(null, payload["topic"]?.jsonPrimitive?.content)
        assertTrue(Codec.validatePayload(MsgTypes.MSG, payload))
    }
}
