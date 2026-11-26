// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.ui.components

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.DecodeResult
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.makeEnvelope
import com.kapp.tenon.domain.model.AgentSessionUi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WorkspaceBarTest {

    /**
     * P0-2 旧版是假绿：直接 `Json.decodeFromString<AgentSessionPayload>(jsonElement.toString())`，
     * 绕过 `Codec.encode` / `decodeTcp` / `validateAgentSession` / `sendAgentSession` —— 帧
     * 根本到不了对端也能全绿。这里改成真编解码往返：载荷必须过信封编码 + TCP 入站校验，
     * 解码后的 JSON 里两键逐字在场，WorkspaceBar 才有东西可显示。
     *
     * 「解码后由 agentSessionFrom 读回 gitBranch/segmentId」的断言住在 :app 的 jvmTest
     * （AgentSessionFieldsWireTest）—— 那个投影函数是 :app 的 internal，跨模块看不到。
     */
    @Test
    fun gitBranchAndSegmentIdSurviveRealWireRoundTrip() {
        val payload = Codec.agentSessionPayload(
            sessionId = "sess-git-001",
            title = "Refactor network layer",
            wsId = "ws-relay",
            wsTitle = "teahouse-mobile",
            wsPath = "/workspace/src/teahouse-mobile",
            gitBranch = "feature/ipv6-dual-mode",
            segmentId = "seg-42",
        )
        val wire = Codec.encode(makeEnvelope(MsgTypes.AGENT_SESSION, "peer-host", payload, id = "e-ui-1", ts = 1L))
        val decoded = Codec.decodeTcp(wire)
        assertTrue(decoded is DecodeResult.Ok, "带两键的 agent-session 帧被入站校验拒了：$decoded")

        val body = decoded.env.payload as JsonObject
        assertEquals("feature/ipv6-dual-mode", (body["gitBranch"] as JsonPrimitive).content)
        assertEquals("seg-42", (body["segmentId"] as JsonPrimitive).content)
        assertEquals("teahouse-mobile", (body["wsTitle"] as JsonPrimitive).content)
    }

    @Test
    fun testAgentSessionUiModelDefaults() {
        val session = AgentSessionUi(
            peerId = "peer-host",
            sessionId = "sess-01",
            gitBranch = "main",
            segmentId = "seg-1",
        )
        assertEquals("main", session.gitBranch)
        assertEquals("seg-1", session.segmentId)

        val bareSession = AgentSessionUi(
            peerId = "peer-host",
            sessionId = "sess-02",
        )
        assertNull(bareSession.gitBranch)
        assertNull(bareSession.segmentId)
    }
}
