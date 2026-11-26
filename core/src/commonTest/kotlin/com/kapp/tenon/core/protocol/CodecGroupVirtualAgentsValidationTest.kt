// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * `validateGroup` 对 `virtualAgents` 的形状/条数校验的行为钉子。
 *
 * team 字段退场后这里只剩 bot 席位的工作区/身份判据；同时新增一组**反向钉**：
 * 旧端带 `entityType` / `teamMembers` / `teamId` / `teamName` 的声明帧必须能解析
 * （未知键忽略、不整帧拒收），否则「两端同版本」的口径就只是嘴上说说。
 */
class CodecGroupVirtualAgentsValidationTest {

    private val base = GroupMeta(
        groupId = "g1",
        name = "项目研发群",
        members = listOf("node-a", "node-b"),
        rev = 3,
        updatedBy = "node-a",
        updatedTs = 1_000L,
        ownerId = "node-a",
        adminIds = emptyList(),
    )

    /** 经 `@Serializable` 编码（与生产广播同一条路径）再校验。 */
    private fun validOnWire(meta: GroupMeta): Boolean = CodecGroup.validateGroupMeta(meta)

    private fun member(
        agentId: String = "dsh",
        name: String = "dsh-teahouse-mobile",
    ) = VirtualAgentMember(
        agentId = agentId,
        hostNodeId = "node-a",
        name = name,
        defaultWsId = "ws-1",
    )

    /** 手写一条旧端格式的 info 帧（模拟老构建发出的、带 team 键的声明）。 */
    private fun legacyInfoFrame(seatJson: String): JsonObject {
        val group = (Json.parseToJsonElement(CodecGroup.groupInfoPayload(base).toString()) as JsonObject)["group"] as JsonObject
        val patched = buildJsonObject {
            group.forEach { (k, v) -> put(k, v) }
            put("virtualAgents", Json.parseToJsonElement(seatJson))
        }
        return Json.parseToJsonElement("""{"op":"info","group":$patched}""") as JsonObject
    }

    // ------------------------------------------------------------ 合法形状放行

    @Test
    fun aWellFormedDeclarationPasses() {
        val meta = base.copy(virtualAgents = listOf(member()))
        assertTrue(validOnWire(meta), "完整 bot 席位声明必须过校验")
        val decoded = Codec.decodeGroupInfo(CodecGroup.groupInfoPayload(meta))
        assertEquals("ws-1", decoded?.virtualAgents?.single()?.defaultWsId)
    }

    @Test
    fun multiSeatDeclarationsOfTheSameAgentAreAllowed() {
        val meta = base.copy(
            virtualAgents = listOf(member(name = "dsh-ws-a"), member(name = "dsh-ws-b")),
        )
        assertTrue(validOnWire(meta), "同 agent 多席位合法 —— 席位声明单位本就允许")
    }

    // ------------------------------------------------------------ 反向钉：旧 team 帧被忽略

    @Test
    fun aLegacyTeamDeclarationIsIgnoredNotRejected() {
        // 旧端格式：team 键齐全且形状合法。新代码的 data class 已没有这些字段。
        val legacySeat = """
            {"agentId":"dsh","hostNodeId":"node-a","name":"dsh",
             "entityType":"team",
             "teamMembers":[{"agentId":"coder","name":"coder","role":"编码"}],
             "teamId":"tm-7","teamName":"研发队","defaultWsId":"ws-1"}
        """.trimIndent()
        val frame = legacyInfoFrame("[$legacySeat]")
        assertTrue(
            CodecGroup.validateGroup(frame),
            "旧端 team 声明帧必须过校验：group 帧没有字段白名单，team 键按未知键忽略",
        )
        val decoded = assertNotNull(Codec.decodeGroupInfo(frame), "整帧不能被拒收")
        val seat = assertNotNull(decoded.virtualAgents?.single(), "带 team 键的声明不能被丢掉")
        assertEquals("dsh", seat.agentId)
        assertEquals("node-a", seat.hostNodeId)
        assertEquals("dsh", seat.name)
        assertEquals("ws-1", seat.defaultWsId, "工作区字段照常解出，没被 team 键挤掉")
    }

    @Test
    fun malformedLegacyTeamKeysAreIgnoredToo() {
        // 更强的反向钉：旧键的形状/取值完全不对（数字、字符串、布尔、对象），
        // 也不许把整帧拖下水 —— 这正是「未知键忽略」与「严格白名单」的分水岭。
        val legacySeat = """
            {"agentId":"dsh","hostNodeId":"node-a","name":"dsh",
             "entityType":42,"teamMembers":"not-an-array",
             "teamId":false,"teamName":{},"defaultWsId":"ws-1"}
        """.trimIndent()
        val frame = legacyInfoFrame("[$legacySeat]")
        assertTrue(CodecGroup.validateGroup(frame), "未知键的取值不参与本端校验（含错误类型）")
        val seat = assertNotNull(Codec.decodeGroupInfo(frame)?.virtualAgents?.single())
        assertEquals("ws-1", seat.defaultWsId)
    }

    // ------------------------------------------------------------ 越界拒绝整帧

    @Test
    fun tooManyDeclarationsRejectTheFrame() {
        val seats = (1..(Limits.GROUP_MAX_VIRTUAL_AGENTS + 1)).map {
            member(agentId = "agent-$it", name = "agent-$it")
        }
        val meta = base.copy(virtualAgents = seats)
        assertFalse(validOnWire(meta), "声明条数超 GROUP_MAX_VIRTUAL_AGENTS 拒整帧")
    }

    @Test
    fun malformedShapesRejectTheFrame() {
        val full = """{"agentId":"dsh","hostNodeId":"node-a","name":"dsh"}"""
        assertTrue(legacyInfoFrame("[$full]").let(::checkFrame), "最小合法声明放行（对照组）")
        assertFalse(
            legacyInfoFrame("""[{"hostNodeId":"node-a","name":"dsh"}]""").let(::checkFrame),
            "缺 agentId 拒整帧",
        )
        assertFalse(
            legacyInfoFrame("""[{"agentId":"dsh","hostNodeId":"node-a","name":"${"n".repeat(Limits.NICK + 1)}"}]""").let(::checkFrame),
            "超长 name 拒整帧",
        )
        assertFalse(
            legacyInfoFrame("""[{"agentId":"dsh","hostNodeId":42,"name":"dsh"}]""").let(::checkFrame),
            "形状不对（hostNodeId 非串）拒整帧",
        )
        assertFalse(
            legacyInfoFrame("""[{"agentId":"dsh","hostNodeId":"node-a","name":"dsh","allowedWorkspaces":[{"wsId":"ws-1"}]}]""").let(::checkFrame),
            "白名单条目缺 title 拒整帧",
        )
        assertFalse(
            legacyInfoFrame("""[{"agentId":"dsh","hostNodeId":"node-a","name":"dsh","defaultWsId":42}]""").let(::checkFrame),
            "defaultWsId 非串拒整帧",
        )
        assertTrue(
            legacyInfoFrame("""[{"agentId":"dsh","hostNodeId":"node-a","name":"dsh","defaultWsId":null}]""").let(::checkFrame),
            "defaultWsId 显式 null 放行",
        )
    }

    private fun checkFrame(frame: JsonObject): Boolean = CodecGroup.validateGroup(frame)

    // ------------------------------------------------------------ 发送侧同一判据

    @Test
    fun theSendSideRunsTheSameValidation() {
        val good = base.copy(virtualAgents = listOf(member()))
        assertTrue(CodecGroup.validateGroupMeta(good), "发送侧：合法元数据放行")
        val bad = base.copy(
            virtualAgents = listOf(
                member().copy(name = "n".repeat(Limits.NICK + 1)),
            ),
        )
        assertFalse(CodecGroup.validateGroupMeta(bad), "发送侧：超预算元数据拦截 —— 不产出注定被拒的帧")
    }
}
