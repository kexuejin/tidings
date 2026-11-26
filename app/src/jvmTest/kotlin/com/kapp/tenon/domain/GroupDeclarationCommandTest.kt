// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.VirtualAgentMember
import com.kapp.tenon.core.protocol.declarationFor
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel

/**
 * 编制唯一写路径（[applyDeclaration]）的判据。
 *
 * 团队编制命令（SetTeamRoster / AttachTeam / DetachTeam）随团队概念退场；
 * 这里保留的是**工作区/bot 席位**那条写路径的判据：
 * - **并发**：`baseRev` 不匹配 ⇒ [DeclarationResult.Conflict]，落盘与审计都不动；
 * - **agent 边界**：agent 发起必须带 `baseRev`；替别的宿主声明一律拒；
 * - **改名不改身份**：`UpdateSeat` 只换 `name`，`agentId` / 白名单 / 执行点不动；
 * - **拒绝不落盘**：任何 [DeclarationResult.Rejected] 之后 rev 与席位数都原样。
 */
class GroupDeclarationCommandTest {

    private val scope = CoroutineScope(Job())

    @AfterTest
    fun tearDown() {
        scope.cancel()
    }

    private val self = "abc12345-0000-4000-8000-000000000000"
    private val peer = "11111111-1111-4111-8111-111111111111"
    private val peer2 = "22222222-2222-4222-8222-222222222222"

    private fun controller(): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = MemorySettingsStore(self),
        scope = scope,
        version = "relay-test",
        agentStore = InMemoryAgentStore(),
    )

    private class MemorySettingsStore(private val nodeId: String) : SettingsStore {
        private var current: RelaySettings? = RelaySettings(
            nodeId = nodeId,
            nick = "我的手机",
            udpPort = 0,
            tcpPort = 0,
        )

        override fun load(): RelaySettings? = current

        override fun save(settings: RelaySettings) {
            current = settings
        }
    }

    private fun seed(controller: RelayController): GroupMeta {
        val meta = GroupMeta(
            groupId = "g1",
            name = "项目研发群",
            members = listOf(self, peer, peer2),
            rev = 4,
            updatedBy = peer,
            updatedTs = 1_000L,
            ownerId = peer,
            adminIds = emptyList(),
            virtualAgents = listOf(
                declarationFor("dsh", self, "dsh-ws-a", "ws-a", previous = null),
                declarationFor("codex", self, "codex-ws-b", "ws-b", previous = null),
                VirtualAgentMember(agentId = "codex", hostNodeId = peer, name = "codex-peer", defaultWsId = "ws-peer"),
                VirtualAgentMember(agentId = "opencode", hostNodeId = peer2, name = "opencode-peer2", defaultWsId = "ws-peer2"),
            ),
        )
        controller.handlePersist(controller.state.value.settings.copy(groups = listOf(meta)))
        return meta
    }

    private fun groupOf(controller: RelayController): GroupMeta =
        controller.state.value.settings.groups.first { it.groupId == "g1" }

    private fun humanRename(
        name: String = "dsh-coder",
        baseRev: Int? = null,
    ) = GroupDeclarationCommand.UpdateSeat(
        groupId = "g1",
        agentId = "dsh",
        name = name,
        baseRev = baseRev,
        actor = DeclarationActor.Human(self),
    )

    @Test
    fun aRenameAdvancesRevOnceAndAuditsExactlyOneLine() {
        val controller = controller().also { seed(it) }
        val applied = controller.applyDeclaration(humanRename())
        assertTrue(applied is DeclarationResult.Applied, "命令应当被接受，实际 $applied")
        assertEquals(5, groupOf(controller).rev)
        assertEquals(
            "dsh-coder",
            groupOf(controller).virtualAgents.orEmpty().first { it.defaultWsId == "ws-a" }.name,
        )
        assertEquals(1, controller.declarationAuditLog.recent().size)
        assertEquals("update", controller.declarationAuditLog.recent().single().command)
    }

    @Test
    fun staleBaseRevIsRejectedWithoutTouchingTheGroup() {
        val controller = controller().also { seed(it) }
        val before = groupOf(controller)

        val result = controller.applyDeclaration(humanRename(baseRev = before.rev - 1))

        assertTrue(result is DeclarationResult.Conflict, "基线过期必须报冲突，实际 $result")
        assertEquals(before.rev - 1, (result as DeclarationResult.Conflict).baseRev)
        assertEquals(before.rev, result.actualRev)
        assertEquals(before, groupOf(controller), "冲突时一个字段都不许改")
        assertTrue(controller.declarationAuditLog.recent().isEmpty(), "没落盘就不许有审计行")
    }

    @Test
    fun matchingBaseRevIsAcceptedAndAdvancesExactlyOnce() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(humanRename(baseRev = 4))
        assertTrue(result is DeclarationResult.Applied)
        assertEquals(5, result.rev)
        // 同一基线再提交一次 = 已过期，不得二次推进。
        val again = controller.applyDeclaration(humanRename(baseRev = 4))
        assertTrue(again is DeclarationResult.Conflict)
        assertEquals(5, groupOf(controller).rev)
    }

    // ------------------------------------------------------------ agent 边界

    private fun agentCommand(
        actorAgentId: String = "dsh",
        hostNodeId: String = self,
        baseRev: Int? = null,
    ) = GroupDeclarationCommand.UpdateSeat(
        groupId = "g1",
        agentId = "dsh",
        name = "dsh-agent-renamed",
        baseRev = baseRev,
        actor = DeclarationActor.Agent(hostNodeId = hostNodeId, agentId = actorAgentId),
        origin = DeclarationOrigin.AGENT_TOOL,
    )

    @Test
    fun agentWithoutBaseRevIsRejected() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(agentCommand())
        assertEquals(
            DeclarationResult.Rejected(DeclarationRejection.BASE_REV_REQUIRED),
            result,
            "智能体看不到界面版本，不带基线的写入等于静默覆盖",
        )
        assertEquals(4, groupOf(controller).rev)
    }

    @Test
    fun agentDeclaringAnotherHostIsRejected() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(agentCommand(hostNodeId = peer, baseRev = 4))
        assertEquals(DeclarationResult.Rejected(DeclarationRejection.NOT_MEMBER), result)
        assertEquals(4, groupOf(controller).rev)
    }

    @Test
    fun agentWithNoSeatInTheGroupIsRejected() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(agentCommand(actorAgentId = "gemini", baseRev = 4))
        assertEquals(DeclarationResult.Rejected(DeclarationRejection.NOT_MEMBER), result)
        assertEquals(4, groupOf(controller).rev)
    }

    @Test
    fun agentWithBaselineAndItsOwnSeatIsAccepted() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(agentCommand(baseRev = 4))
        assertTrue(result is DeclarationResult.Applied, "自己的席位 + 正确基线 ⇒ 放行，实际 $result")
        val audit = controller.declarationAuditLog.recent().single()
        assertEquals("dsh", audit.actorAgentId, "审计要记清是哪个 agent 改的")
        assertEquals(DeclarationOrigin.AGENT_TOOL, audit.origin)
        assertEquals(5, audit.rev)
    }

    // ------------------------------------------------------------ 编辑与入驻

    @Test
    fun renamingASeatKeepsItsIdentityAndWorkspaceProjection() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(humanRename())
        assertTrue(result is DeclarationResult.Applied, "改名应当被接受，实际 $result")
        val seat = groupOf(controller).virtualAgents.orEmpty().first { it.defaultWsId == "ws-a" }
        assertEquals("dsh-coder", seat.name)
        assertEquals("dsh", seat.agentId, "改名不许改身份键")
        assertEquals("ws-a", seat.defaultWsId, "改名不许动项目目录投影")
        assertEquals(
            controller.state.value.settings.groups.single { it.groupId == "g1" }
                .virtualAgents.orEmpty().first { it.agentId == "codex" && it.hostNodeId == peer }.name,
            "codex-peer",
            "别人的声明不许被顺手改掉",
        )
    }

    @Test
    fun renamingToATakenTokenIsRejected() {
        val controller = controller().also { seed(it) }
        val before = groupOf(controller)
        val result = controller.applyDeclaration(
            GroupDeclarationCommand.UpdateSeat(
                groupId = "g1",
                agentId = "dsh",
                name = "codex-peer",
                actor = DeclarationActor.Human(self),
            ),
        )
        assertEquals(DeclarationRejection.NAME_INVALID, (result as DeclarationResult.Rejected).reason)
        assertEquals(before, groupOf(controller))
    }

    @Test
    fun updatingAMissingSeatJoinsIt() {
        val controller = controller().also { seed(it) }
        val result = controller.applyDeclaration(
            GroupDeclarationCommand.UpdateSeat(
                groupId = "g1",
                agentId = "gemini",
                name = "gemini-qa",
                agentKind = "gemini",
                duty = "测试",
                actor = DeclarationActor.Human(self),
            ),
        )
        assertTrue(result is DeclarationResult.Applied, "席位不存在 ⇒ 按入驻处理，实际 $result")
        val seat = groupOf(controller).virtualAgents.orEmpty()
            .first { it.agentId == "gemini" && it.hostNodeId == self }
        assertEquals("gemini-qa", seat.name)
    }

    @Test
    fun leavingSeatKeepsForeignDeclarationsUntouched() {
        val controller = controller().also { seed(it) }
        val foreignBefore = groupOf(controller).virtualAgents.orEmpty().filter { it.hostNodeId != self }

        val result = controller.applyDeclaration(
            GroupDeclarationCommand.LeaveSeat(
                groupId = "g1",
                agentId = "codex",
                actor = DeclarationActor.Human(self),
            ),
        )
        assertTrue(result is DeclarationResult.Applied)
        val after = groupOf(controller)
        assertTrue(
            after.virtualAgents.orEmpty().none { it.hostNodeId == self && it.agentId == "codex" },
            "本机那条席位要被摘掉",
        )
        assertEquals(foreignBefore, after.virtualAgents.orEmpty().filter { it.hostNodeId != self })
        assertEquals(1, controller.declarationAuditLog.recent().size)
        assertTrue(controller.declarationAuditLog.recent().single().actorAgentId == null,
            "人类发起的命令在审计里没有 agentId")
    }

    @Test
    fun joinIsIdempotentOnTheSeatNameButNotOnTheRev() {
        val controller = controller().also { seed(it) }
        val join = GroupDeclarationCommand.JoinSeat(
            groupId = "g1",
            agentId = "gemini",
            agentKind = "gemini",
            duty = "测试",
            actor = DeclarationActor.Human(self),
        )
        assertTrue(controller.applyDeclaration(join) is DeclarationResult.Applied)
        val first = groupOf(controller).virtualAgents.orEmpty().first { it.agentId == "gemini" }
        assertTrue(controller.applyDeclaration(join) is DeclarationResult.Applied)
        val seats = groupOf(controller).virtualAgents.orEmpty().filter { it.agentId == "gemini" }
        assertEquals(1, seats.size, "重复入驻不许长出第二条席位")
        assertEquals(first.name, seats.single().name, "重复入驻不许换名（@ token 不漂）")
        assertEquals(6, groupOf(controller).rev, "两次命令 = 两次 rev+1（幂等靠 rev，不靠去重窗口）")
    }

    @Test
    fun unknownGroupAndNonMemberAreRejected() {
        val controller = controller().also { seed(it) }
        val unknown = controller.applyDeclaration(
            GroupDeclarationCommand.UpdateSeat(
                groupId = "g-none",
                agentId = "dsh",
                name = "dsh-coder",
                actor = DeclarationActor.Human(self),
            ),
        )
        assertEquals(DeclarationRejection.GROUP_UNKNOWN, (unknown as DeclarationResult.Rejected).reason)

        val outsider = controller.applyDeclaration(
            GroupDeclarationCommand.UpdateSeat(
                groupId = "g1",
                agentId = "dsh",
                name = "dsh-coder",
                actor = DeclarationActor.Human("99999999-9999-4999-8999-999999999999"),
            ),
        )
        assertEquals(DeclarationRejection.NOT_MEMBER, (outsider as DeclarationResult.Rejected).reason)
        assertEquals(4, groupOf(controller).rev)
    }
}
