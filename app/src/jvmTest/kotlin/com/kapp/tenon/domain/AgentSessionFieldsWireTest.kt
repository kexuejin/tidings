// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.DecodeResult
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.makeEnvelope
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * P0-2 的端到端判据：`gitBranch` / `segmentId` 必须真的过线、被接收侧投影读回。
 *
 * 为什么这条测试住在 `:app` 的 jvmTest 而不是 `WorkspaceBarTest`（`:composeApp`）：
 * [agentSessionFrom] 是 `:app` 的 `internal`，跨模块看不到。把「读回」断言放在这里，
 * 才能同时覆盖 `Codec.encode → Codec.decodeTcp → agentSessionFrom`；UI 侧那份只负责
 * 真编解码往返与像素入口，不重复造一个假的投影函数。
 *
 * 旧版 `WorkspaceBarTest` 直接 `Json.decodeFromString<AgentSessionPayload>` 解字符串，
 * 绕过了 encode / decodeTcp / validateAgentSession / sendAgentSession —— 帧根本到不了
 * 对端也能全绿（AGENTS §3「测试绕过了编解码」）。本用例是那条假绿的替代。
 */
class AgentSessionFieldsWireTest {

    /** 真往返：带两键的 payload 经完整编解码后，接收侧投影必须能读回。 */
    @Test
    fun gitBranchAndSegmentIdSurviveEncodeDecodeTcpAndAgentSessionFrom() {
        val payload = Codec.agentSessionPayload(
            sessionId = "sess-git-001",
            title = "Refactor network layer",
            wsId = "ws-relay",
            wsTitle = "teahouse-mobile",
            wsPath = "/workspace/src/teahouse-mobile",
            gitBranch = "feature/ipv6-dual-mode",
            segmentId = "seg-42",
        )
        val wire = Codec.encode(makeEnvelope(MsgTypes.AGENT_SESSION, "peer-host", payload, id = "e-git-1", ts = 1L))
        val decoded = Codec.decodeTcp(wire)
        assertTrue(decoded is DecodeResult.Ok, "带两键的 agent-session 帧被入站校验拒了：$decoded")

        val body = decoded.env.payload as JsonObject
        // 两键在解码后的载荷里必须逐字在场（而不是被 tolerantKeys 当未知键悄悄丢掉）。
        assertEquals("feature/ipv6-dual-mode", (body["gitBranch"] as JsonPrimitive).content)
        assertEquals("seg-42", (body["segmentId"] as JsonPrimitive).content)

        val session = agentSessionFrom(body, "peer-host", 1_700_000_000_000L, null)
            ?: error("agentSessionFrom 没能从解码后的载荷还原会话")
        assertEquals("feature/ipv6-dual-mode", session.gitBranch)
        assertEquals("seg-42", session.segmentId)
    }

    /** 缺键时不猜：投影保持 null，WorkspaceBar 因此不显示分支行（既有行为不变）。 */
    @Test
    fun absentFieldsStayNullAfterFullRoundTrip() {
        val payload = Codec.agentSessionPayload(sessionId = "sess-bare", state = "idle")
        val decoded = Codec.decodeTcp(Codec.encode(makeEnvelope(MsgTypes.AGENT_SESSION, "peer-host", payload)))
        assertTrue(decoded is DecodeResult.Ok, "裸会话帧不该被拒：$decoded")
        val session = agentSessionFrom(decoded.env.payload as JsonObject, "peer-host", 1L, null)
            ?: error("裸会话帧也应还原出会话行")
        assertEquals(null, session.gitBranch)
        assertEquals(null, session.segmentId)
    }

    /** 反向验证：超长分支名应被入站 codec 整帧拒，而不是靠未知键预算蒙混过关。 */
    @Test
    fun overlongBranchIsRejectedByReceiverCodec() {
        val payload = Codec.agentSessionPayload(
            sessionId = "sess-long",
            gitBranch = "a".repeat(Limits.AGENT_GIT_BRANCH + 1),
        )
        val decoded = Codec.decodeTcp(Codec.encode(makeEnvelope(MsgTypes.AGENT_SESSION, "peer-host", payload)))
        assertTrue(decoded is DecodeResult.Rejected, "超长 gitBranch 必须整帧拒收：$decoded")
    }

    /**
     * 两键必须在 `AGENT_SESSION_EXPECTED_KEYS` 里，否则对端把它们算进未知键预算：
     * 这里刻意再塞满 8 个未来键（预算上限），若两键没进白名单就是 10 个未知键 ⇒ 整帧拒收。
     * 这是「只补发送不补 expected keys」那条 P1 同源风险的行为级钉子。
     */
    @Test
    fun twoFieldsDoNotConsumeTheReceiverUnknownKeyBudget() {
        val payload = buildJsonObject {
            put("sessionId", JsonPrimitive("sess-budget"))
            put("gitBranch", JsonPrimitive("main"))
            put("segmentId", JsonPrimitive("seg-1"))
            repeat(Limits.UNKNOWN_KEYS_MAX) { put("future-$it", JsonPrimitive("v")) }
        }
        val decoded = Codec.decodeTcp(
            Codec.encode(makeEnvelope(MsgTypes.AGENT_SESSION, "peer-host", payload)),
        )
        assertTrue(
            decoded is DecodeResult.Ok,
            "两键若不在 expected keys 里会吃满未知键预算（8+2 > 8），agent-session 整帧拒收：$decoded",
        )
    }

    /**
     * 源码守卫：新参数都带默认值 null，现有调用点一行不改也能编译 —— 于是「只加 codec、
     * 不接发送链」照样全绿。这里按平衡括号取真实函数签名（剥注释），钉住全链每一层的
     * `sendAgentSession` 都带这两个参数；否则改回旧签名时本用例必须变红。
     */
    @Test
    fun sendAgentSessionSignatureCarriesBothFields() {
        data class Sig(val path: String, val marker: String)
        val declarations = listOf(
            Sig("core/src/commonMain/kotlin/com/kapp/tenon/core/session/NodeOutbound.kt", "sendAgentSession("),
            Sig("core/src/commonMain/kotlin/com/kapp/tenon/core/session/NodeRuntime.kt", "sendAgentSession("),
            Sig("app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayController.kt", "sendAgentSession("),
            Sig("app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayControllerAgentComponent.kt", "handleSendAgentSession("),
            Sig("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/Codec.kt", "agentSessionPayload("),
            Sig("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecAgent.kt", "agentSessionPayload("),
        )
        for (sig in declarations) {
            val live = GuardSourceScan.stripComments(GuardSourceScan.read(sig.path))
            val params = GuardSourceScan.parenBlockAfter(live, sig.marker)
            assertTrue(
                "gitBranch" in params && "segmentId" in params,
                sig.path + " 的 " + sig.marker + " 签名缺 gitBranch/segmentId：只补 codec 不接发送链会继续静默丢失",
            )
        }

        // 两个控制面 route 是这两个值的唯一来源（请求体）：必须读出来并透传。
        for (path in listOf(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlaneAgentRoutes.kt",
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlaneHookRoutes.kt",
        )) {
            val live = GuardSourceScan.stripComments(GuardSourceScan.read(path))
            assertTrue(
                "gitBranch" in live && "segmentId" in live,
                path + " 没有从请求体透传 gitBranch/segmentId：上游有值也到不了投递层",
            )
        }
    }
}
