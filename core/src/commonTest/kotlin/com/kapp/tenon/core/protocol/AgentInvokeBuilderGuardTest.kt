// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * IM-DEEP-REVIEW-2026-11-24B §2 core P1-3：`agentInvokePayload` 构造期互斥。
 *
 * 接收端 `validateInvoke` 对 op 两态字段互斥有硬判据，但构造器原来不校验 ——
 * 能产出「op=task 带 actionId」「op=action 带 prompt」的帧，发送侧一切正常、
 * 对端整帧拒收。对照 `CodecChannel.channelPayload` 与 `CodecMsg.groupTextPayload`
 * 都在构造期 `require`，这里补同一条不变量。
 */
class AgentInvokeBuilderGuardTest {

    private val invokeId = "inv-1"
    private val agentId = "gpu-runner"
    private val requestedBy = "11111111-1111-4111-8111-111111111111"
    private val deadlineMs = 30_000L

    @Test
    fun aTaskCannotCarryActionOnlyFields() {
        assertFailsWith<IllegalArgumentException>("op=task 带 actionId 会被每个接收端整帧拒收") {
            Codec.agentInvokePayload(
                invokeId = invokeId,
                op = CodecInvoke.InvokeOps.TASK,
                agentId = agentId,
                requestedBy = requestedBy,
                deadlineMs = deadlineMs,
                prompt = "run the suite",
                actionId = "act-1",
                cardId = "card-1",
                cardRev = 1,
                decidedBy = requestedBy,
            )
        }
    }

    @Test
    fun anActionCannotCarryTheTaskPrompt() {
        assertFailsWith<IllegalArgumentException>("op=action 带 prompt 会被每个接收端整帧拒收") {
            Codec.agentInvokePayload(
                invokeId = invokeId,
                op = CodecInvoke.InvokeOps.ACTION,
                agentId = agentId,
                requestedBy = requestedBy,
                deadlineMs = deadlineMs,
                prompt = "run the suite",
                actionId = "act-1",
                cardId = "card-1",
                cardRev = 1,
                decidedBy = requestedBy,
            )
        }
    }

    @Test
    fun bothLegalShapesStillProduceFramesThatPassInboundValidation() {
        val task = Codec.agentInvokePayload(
            invokeId = invokeId,
            op = CodecInvoke.InvokeOps.TASK,
            agentId = agentId,
            requestedBy = requestedBy,
            deadlineMs = deadlineMs,
            prompt = "run the suite",
        ) as JsonObject
        val action = Codec.agentInvokePayload(
            invokeId = invokeId,
            op = CodecInvoke.InvokeOps.ACTION,
            agentId = agentId,
            requestedBy = requestedBy,
            deadlineMs = deadlineMs,
            actionId = "act-1",
            cardId = "card-1",
            cardRev = 1,
            decidedBy = requestedBy,
        ) as JsonObject
        assertEquals(CodecInvoke.InvokeOps.TASK, task["op"]?.jsonPrimitive?.content)
        assertEquals(CodecInvoke.InvokeOps.ACTION, action["op"]?.jsonPrimitive?.content)
        assertTrue(Codec.validatePayload(MsgTypes.AGENT_INVOKE, task))
        assertTrue(Codec.validatePayload(MsgTypes.AGENT_INVOKE, action))
    }
}
