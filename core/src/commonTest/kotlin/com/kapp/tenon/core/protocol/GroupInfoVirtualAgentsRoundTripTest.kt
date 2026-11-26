// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * **`group.info` 的编码与解码必须对 `virtualAgents` 一致。**
 *
 * ## 真机事故（2026-10-22）
 *
 * 编码走 `@Serializable`（`Codec.groupInfoPayload`），解码是**手写逐字段解析**
 * （`Codec.decodeGroupInfo`）。加 `virtualAgents` 时只加进了 data class，解码那一侧漏了。
 *
 * 于是发送端编码出完整数组、接收端解出 null → `GroupMerge` 的同 rev 补全例外永远
 * 看到 `incomingHasAgents = false`，手机上群里永远 0 个 agent。排查了很久才定位，
 * 因为线上数据是对的、落库结果是空的。这条测试做一次往返：编出来的必须能解回去。
 *
 * team 字段退场后，这里同时钉住反向口径：旧端带 team 键的帧走「未知键忽略」而非拒收。
 */
class GroupInfoVirtualAgentsRoundTripTest {

    private fun meta(agents: List<VirtualAgentMember>?) = GroupMeta(
        groupId = "grp-1",
        name = "协同群",
        members = listOf("self", "host-a"),
        rev = 7,
        updatedBy = "self",
        updatedTs = 1_000L,
        virtualAgents = agents,
    )

    /** **核心判据：编码再解码，`virtualAgents` 必须一条不少地回来。** */
    @Test
    fun virtualAgentsSurviveTheEncodeDecodeRoundTrip() {
        val original = meta(
            listOf(
                VirtualAgentMember(
                    agentId = "DSH",
                    hostNodeId = "host-a",
                    name = "dsh-teahouse-mobile",
                    defaultWsId = "ws-e9b18063d183",
                ),
            ),
        )
        val payload = Codec.groupInfoPayload(original)
        val decoded = assertNotNull(Codec.decodeGroupInfo(payload), "info 载荷必须能解回来")
        assertEquals(
            1,
            decoded.virtualAgents?.size,
            "virtualAgents 在解码时丢了 —— 编码用 @Serializable、解码是手写，加字段只加了一边",
        )
        val agent = decoded.virtualAgents!!.single()
        assertEquals("DSH", agent.agentId)
        assertEquals("host-a", agent.hostNodeId)
        assertEquals("dsh-teahouse-mobile", agent.name)
        assertEquals("ws-e9b18063d183", agent.defaultWsId)
    }

    /**
     * **工作区白名单与默认工作区必须原样解回来。**
     *
     * 解码是手写逐字段，编码是 `@Serializable` —— 漏解的症状与当年 `virtualAgents`
     * 整个丢失同型：线上数据完整、落库全空、授权面板（非宿主侧只见 id 与标题）失效。
     * 所以这条走**解码**断言，不只断言 JSON 里有键。
     */
    @Test
    fun workspaceGrantsSurviveTheRoundTrip() {
        val original = meta(
            listOf(
                VirtualAgentMember(
                    agentId = "dev-bot",
                    hostNodeId = "host-a",
                    name = "dev-bot",
                    allowedWorkspaces = listOf(
                        GroupWorkspaceInfo(wsId = "ws-mobile", title = "Teahouse Mobile"),
                        GroupWorkspaceInfo(wsId = "ws-backend", title = "Teahouse Backend", description = "后端服务"),
                    ),
                    defaultWsId = "ws-mobile",
                ),
                VirtualAgentMember(
                    agentId = "solo",
                    hostNodeId = "host-a",
                    name = "solo",
                ),
            ),
        )
        val payload = Codec.groupInfoPayload(original)
        val decoded = assertNotNull(Codec.decodeGroupInfo(payload))
        val seat = assertNotNull(
            decoded.virtualAgents?.firstOrNull { it.agentId == "dev-bot" },
            "席位必须解回来",
        )
        assertEquals(2, seat.allowedWorkspaces.size, "allowedWorkspaces 在解码时丢了 —— 非宿主设备的授权面板会全空")
        assertEquals(GroupWorkspaceInfo(wsId = "ws-backend", title = "Teahouse Backend", description = "后端服务"), seat.allowedWorkspaces.last())
        assertEquals("ws-mobile", seat.defaultWsId, "defaultWsId 在解码时丢了")

        val solo = assertNotNull(decoded.virtualAgents?.firstOrNull { it.agentId == "solo" })
        assertEquals(emptyList(), solo.allowedWorkspaces)
        assertNull(solo.defaultWsId)
    }

    /**
     * **员工档案引用与员工名必须原样解回来**（员工先创建、群只负责添加）。
     *
     * `employeeId` 是宿主本机档案的键，`employeeName` 是它的广播快照；席位自己的
     * `name` 是**本群 @ token**（撞名时可以是别名）。漏解 `employeeName` 的症状是
     * 「手机上永远以为没有别名」，漏解 `employeeId` 则是「非宿主设备不知道它有档案」。
     */
    @Test
    fun employeeProfileReferenceAndNameSurviveTheRoundTrip() {
        val original = meta(
            listOf(
                VirtualAgentMember(
                    agentId = "dsh-029bbbf3",
                    hostNodeId = "host-a",
                    name = "dsh-coder-2",
                    employeeId = "emp-7f3a",
                    employeeName = "前端小王",
                    defaultWsId = "ws-mobile",
                ),
            ),
        )
        val decoded = assertNotNull(Codec.decodeGroupInfo(Codec.groupInfoPayload(original)))
        val seat = assertNotNull(decoded.virtualAgents?.single(), "席位必须解回来")
        assertEquals("emp-7f3a", seat.employeeId, "employeeId 在解码时丢了 —— 员工档案与席位的关联断掉")
        assertEquals("前端小王", seat.employeeName, "employeeName 在解码时丢了 —— 别名标注与非宿主侧的员工名会消失")
        assertEquals("dsh-coder-2", seat.name, "席位名是本群 @ token，不能因为档案名而被改写")

        // 缺省：老声明（与手机端建的席位）没有这两个键 ⇒ null，消费方回落派生名。
        val legacy = assertNotNull(
            Codec.decodeGroupInfo(
                Codec.groupInfoPayload(
                    meta(listOf(VirtualAgentMember(agentId = "solo", hostNodeId = "host-a", name = "solo"))),
                ),
            ),
        )
        val solo = assertNotNull(legacy.virtualAgents?.single())
        assertNull(solo.employeeId, "老声明不该凭空多出一个员工引用")
        assertNull(solo.employeeName)
    }

    /** 员工名超预算：发送侧自检拦下（员工名是展示串，与昵称同预算）。 */
    @Test
    fun anOversizedEmployeeNameIsRejectedOnTheSendingSide() {
        val oversized = meta(
            listOf(
                VirtualAgentMember(
                    agentId = "dsh-029bbbf3",
                    hostNodeId = "host-a",
                    name = "dsh-coder",
                    employeeId = "emp-7f3a",
                    employeeName = "x".repeat(Limits.NICK + 1),
                ),
            ),
        )
        assertFalse(
            CodecGroup.validateGroupMeta(oversized),
            "超长员工名必须在发送侧被拦下 —— 存进去只会让下一次广播变成注定被拒的毒帧",
        )
    }

    /**
     * **旧形状（含已退场的 `role` / `wsId` / team 键）照样解码。**
     *
     * `group` 帧没有字段白名单，旧键只是被忽略 —— 不该让旧设备广播的元数据整帧失效。
     * team 键（`entityType` / `teamMembers` / `teamId` / `teamName`）是本次退场的主角，
     * 这里一并钉住它们被忽略而不是拒收。
     */
    @Test
    fun anOldShapeDeclarationStillDecodesWithoutTheRemovedKeys() {
        val original = meta(
            listOf(VirtualAgentMember(agentId = "DSH", hostNodeId = "host-a", name = "dsh-teahouse-mobile")),
        )
        val payload = Codec.groupInfoPayload(original).toString()
        // 在编码产物上手工加回旧键（编码器已不再产出它们），模拟旧构建的帧。
        // virtualAgents 是 group 对象的最后一个键，数组之后紧跟两层收括号。
        val patched = payload.replace(
            """}]}}""",
            ""","role":"Senior Engineer","wsId":"ws-legacy",
               "entityType":"team","teamId":"tm-7","teamName":"研发队",
               "teamMembers":[{"agentId":"coder","name":"coder","role":"编码"}]}]}}""",
        )
        assertTrue(patched != payload, "前提：补丁必须真的插进去了")
        val decoded = assertNotNull(
            Codec.decodeGroupInfo(Codec.wireJson.parseToJsonElement(patched)),
            "旧形状的 info 帧必须能解回来",
        )
        val agent = decoded.virtualAgents?.single()
        assertNotNull(agent, "旧形状的声明不能被丢掉")
        assertNull(agent.defaultWsId, "旧键被忽略：不产出默认工作区")
    }

    /**
     * **同 rev 的补全例外要靠解码后的数据才生效。**
     *
     * 这条把「解码」与「合并判据」串起来钉：只修其中一处都不够 —— 解码丢了字段，
     * 例外就永远看到 `incomingHasAgents = false`。
     */
    @Test
    fun aDecodedSameRevisionFillsTheMissingAgents() {
        val incoming = meta(
            listOf(
                VirtualAgentMember(agentId = "DSH", hostNodeId = "host-a", name = "dsh-teahouse-mobile"),
            ),
        )
        val decoded = assertNotNull(Codec.decodeGroupInfo(Codec.groupInfoPayload(incoming)))
        // 手机本地：同一个 rev、但 virtualAgents 是空的（那个字段还不存在时落库的）。
        val local = meta(agents = null)
        val decision = GroupMerge.decide(local, decoded, "self")
        assertTrue(
            decision is GroupMergeDecision.Apply,
            "解码后应带上 agent 声明，从而触发同 rev 的补全；实得 " + decision,
        )
    }

    /** 没有声明时解码结果也该是 null（与「旧端不发」同义），不能变成空列表。 */
    @Test
    fun anAbsentFieldDecodesToNull() {
        val decoded = assertNotNull(Codec.decodeGroupInfo(Codec.groupInfoPayload(meta(null))))
        assertEquals(null, decoded.virtualAgents)
    }
}
