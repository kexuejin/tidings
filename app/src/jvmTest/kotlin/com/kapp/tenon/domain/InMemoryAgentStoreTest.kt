// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.AgentGrantAccess
import com.kapp.tenon.core.protocol.AgentGrantScopes
import com.kapp.tenon.core.protocol.AgentGrantStates
import com.kapp.tenon.domain.model.AgentApprovalUi
import com.kapp.tenon.domain.model.AgentArtifactKey
import com.kapp.tenon.domain.model.AgentArtifactUi
import com.kapp.tenon.domain.model.AgentEventUi
import com.kapp.tenon.domain.model.AgentQueueTaskUi
import com.kapp.tenon.domain.model.AgentRunKey
import com.kapp.tenon.domain.model.AgentRunUi
import com.kapp.tenon.domain.model.AgentSessionKey
import com.kapp.tenon.domain.model.AgentSessionUi
import com.kapp.tenon.domain.model.GrantRequestStatus
import com.kapp.tenon.domain.model.GrantUi
import com.kapp.tenon.domain.model.WorkspaceKey
import com.kapp.tenon.domain.model.WorkspaceUi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * [InMemoryAgentStore] 的 18 方法契约（bot 化后的生产默认实现）。
 *
 * 旧 `AgentStorePersistenceTest` 测的是「跨重启还在」——那是 agent 大脑表时代的语义；
 * bot 化后 agent 状态不跨重启持久化，身份/会话绑定从 `GroupMeta.virtualAgents` 协议事实重建。
 * 这里保留的是**与重启无关的语义**：读写保真、复合键隔离、事件窗口按 cursor 取最新、clear 全清。
 */
class InMemoryAgentStoreTest {

    private fun event(cursor: Long, peer: String = "peer-A", session: String = "s-1") = AgentEventUi(
        peerId = peer,
        sessionId = session,
        cursor = cursor,
        eventType = "message.delta",
        summary = "summary-$cursor",
        body = "body-$cursor",
        at = 1_000_000L + cursor,
    )

    @Test
    fun sessionRoundTripKeepsEveryField() {
        val store = InMemoryAgentStore()
        val full = AgentSessionUi(
            peerId = "peer-ws", sessionId = "s-ws-1", alias = "带工作区的会话", agentKind = "DSH",
            state = "busy", title = "teahouse-mobile", startedAt = 42L,
            agentId = "dsh-cli", wsId = "ws-e9b18063d183", wsTitle = "teahouse-mobile",
            wsPath = "/workspace/src/teahouse-mobile", updatedAt = 10L,
            // 两列同名不同义：写一个明显不同的值，串了就会两边都通过。
            hostUpdatedAt = 1_700_000_000_500L,
            hostOrigin = "subagent", hostBlank = false, announced = true,
        )
        store.saveSession(full)
        val back = store.loadSessions()[AgentSessionKey("peer-ws", "s-ws-1")]
        assertEquals(full, back, "in-memory 实现必须逐字段保真")
        assertEquals(full.hostUpdatedAt, back?.hostUpdatedAt)
        assertEquals(full.sortActivityAt, back?.sortActivityAt)
    }

    @Test
    fun eventWindowKeepsNewestCursorWindowPerSession() {
        val store = InMemoryAgentStore()
        repeat(500) { store.saveEvent(event((it + 1).toLong())) }
        repeat(500) { store.saveEvent(event((it + 1).toLong(), peer = "peer-B", session = "s-2")) }

        val loaded = store.loadEvents(RelayController.MAX_AGENT_EVENTS)
        assertEquals(2, loaded.size, "每个有事件的会话都要出现")
        for ((key, events) in loaded) {
            assertEquals(200, events.size, "会话 ${key.sessionId} 只留最近 200 条")
            assertEquals((301L..500L).toList(), events.map { it.cursor }, "窗口必须是最新那批且升序")
        }
        // 重复 cursor 不重复入账。
        store.saveEvent(event(500L))
        assertEquals(200, store.loadEvents(200).getValue(AgentSessionKey("peer-A", "s-1")).size)
    }

    @Test
    fun emptyStoreReturnsEmptyForEveryLoaderAndDoesNotCrash() {
        val store = InMemoryAgentStore()
        assertTrue(store.loadSessions().isEmpty())
        assertTrue(store.loadEvents(RelayController.MAX_AGENT_EVENTS).isEmpty())
        assertTrue(store.loadApprovals().isEmpty())
        assertTrue(store.loadTasks().isEmpty())
        assertTrue(store.loadRuns().isEmpty())
        assertTrue(store.loadArtifacts().isEmpty())
        assertTrue(store.loadWorkspaces().isEmpty())
        assertTrue(store.loadGrants().isEmpty())
    }

    @Test
    fun approvalTaskRunArtifactRoundTripKeepsCompoundKeysIsolated() {
        val store = InMemoryAgentStore()
        store.saveApproval(
            AgentApprovalUi(
                approvalId = "ap-1", sessionId = "s-1", peerId = "peer-A",
                tool = "shell.exec", summary = "run build", expiresAt = 1_800_000_000_000L,
                choices = "allow,deny", status = "approved",
            ),
        )
        store.saveTask(
            AgentQueueTaskUi(
                taskId = "t-1", sessionId = "s-1", peerId = "peer-A",
                op = "enqueue", prompt = "补上撤回窗口", queuedAt = 1_700_000_000_000L,
            ),
        )
        store.saveRun(
            AgentRunUi(runId = "r-1", sessionId = "s-1", peerId = "peer-A", state = "running", at = 100L, updatedAt = 200L),
        )
        // 两个 peer 用同一个 runId / artifactId —— 复合键必须隔离。
        store.saveRun(AgentRunUi(runId = "r-1", sessionId = "s-1", peerId = "peer-B", state = "done"))
        store.saveArtifact(
            AgentArtifactUi(
                artifactId = "a-1", sessionId = "s-1", peerId = "peer-A", fileId = "f-1",
                name = "patch.diff", bytes = 2048, mime = "text/x-diff",
                sha256 = "b6c4a0e1", summary = "改动摘要", at = 300L,
            ),
        )

        val approval = store.loadApprovals()["ap-1"]
        assertEquals("approved", approval?.status, "处置结果如实保留")
        assertEquals("shell.exec", approval?.tool)
        assertEquals("补上撤回窗口", store.loadTasks()["t-1"]?.prompt)
        assertEquals("running", store.loadRuns()[AgentRunKey("peer-A", "r-1")]?.state)
        assertEquals("done", store.loadRuns()[AgentRunKey("peer-B", "r-1")]?.state)
        val artifact = store.loadArtifacts()[AgentArtifactKey("peer-A", "a-1")]
        assertEquals("b6c4a0e1", artifact?.sha256)
        assertEquals("改动摘要", artifact?.summary)
    }

    @Test
    fun deleteTaskOnlyMatchesSamePeer() {
        val store = InMemoryAgentStore()
        store.saveTask(AgentQueueTaskUi(taskId = "t-2", peerId = "peer-A", op = "enqueue"))
        store.saveTask(AgentQueueTaskUi(taskId = "t-3", peerId = "peer-B", op = "enqueue"))
        store.deleteTask(peerId = "peer-A", taskId = "t-2")
        store.deleteTask(peerId = "peer-A", taskId = "t-3")
        assertNull(store.loadTasks()["t-2"], "撤掉的任务不该再出现")
        assertTrue("t-3" in store.loadTasks(), "peer-B 的同名任务不该被 peer-A 的删除误伤")
    }

    @Test
    fun workspaceAndGrantRoundTripKeepsNullVersusEmptyDistinction() {
        val store = InMemoryAgentStore()
        val ws = WorkspaceUi(
            peerId = "peer-ws", agentKey = "codex", agentId = "codex-1", wsId = "ws-project-1",
            wsTitle = "示例仓库", wsPath = "/workspace/example", agentKind = "CLI",
            online = null, sessionCount = 3, hostOrder = 2, at = 1_700_000_000_000L,
        )
        val wsGrant = GrantUi(
            peerId = "peer-ws", agentKey = "codex", scope = AgentGrantScopes.WORKSPACE,
            state = AgentGrantStates.APPROVED, at = 1_700_000_000_100L,
            wsId = "ws-project-1", access = AgentGrantAccess.RO,
        )
        val deviceGrant = GrantUi(
            peerId = "peer-all", agentKey = null, scope = AgentGrantScopes.ALL,
            state = AgentGrantStates.APPROVED, at = 1_700_000_000_200L,
            wsId = null, access = AgentGrantAccess.RW,
        )
        store.saveWorkspace(ws)
        store.saveGrant(wsGrant)
        store.saveGrant(deviceGrant)

        assertEquals(ws, store.loadWorkspaces()[WorkspaceKey("peer-ws", "codex", "ws-project-1")])
        val grants = store.loadGrants()
        val loadedWs = grants[grantKeyOf("peer-ws", "codex", "ws-project-1")]
        assertEquals("ws-project-1", loadedWs?.wsId)
        assertEquals(AgentGrantAccess.RO, loadedWs?.access)
        val loadedDevice = grants[grantKeyOf("peer-all", null, null)]
        assertNull(loadedDevice?.agentKey, "设备级的 null agentKey 不该被空串顶掉")
        assertNull(loadedDevice?.wsId)

        // 三级回退寻址仍然成立（读的是内存态，不依赖落库）。
        val uiState = RelayUiState(agentGrants = grants)
        assertEquals(AgentGrantAccess.RO, uiState.grantFor("peer-ws", "codex", "ws-project-1")?.access)
        assertEquals(GrantRequestStatus.GRANTED, grantStatusOf("peer-ws", "codex", "ws-project-1", uiState.toAgentSlice()))
        assertEquals(AgentGrantAccess.RW, uiState.grantFor("peer-all", "any-agent", "any-ws")?.access)
    }

    @Test
    fun clearEmptiesEveryBucket() {
        val store = InMemoryAgentStore()
        store.saveSession(AgentSessionUi(peerId = "p", sessionId = "s", updatedAt = 1))
        store.saveEvent(event(1L))
        store.saveApproval(AgentApprovalUi(approvalId = "a", sessionId = "s", peerId = "p"))
        store.saveTask(AgentQueueTaskUi(taskId = "t", peerId = "p", op = "enqueue"))
        store.saveRun(AgentRunUi(runId = "r", sessionId = "s", peerId = "p", state = "running"))
        store.saveArtifact(AgentArtifactUi(artifactId = "f", sessionId = "s", peerId = "p", name = "n"))
        store.saveWorkspace(
            WorkspaceUi(
                peerId = "p", agentKey = null, wsId = "ws", wsTitle = null,
                wsPath = null, agentKind = null, online = null, sessionCount = null, at = 1,
            ),
        )
        store.saveGrant(
            GrantUi(peerId = "p", agentKey = null, scope = AgentGrantScopes.ALL, state = AgentGrantStates.APPROVED, at = 1),
        )

        store.clear()
        assertTrue(store.loadSessions().isEmpty())
        assertTrue(store.loadEvents(200).isEmpty())
        assertTrue(store.loadApprovals().isEmpty())
        assertTrue(store.loadTasks().isEmpty())
        assertTrue(store.loadRuns().isEmpty())
        assertTrue(store.loadArtifacts().isEmpty())
        assertTrue(store.loadWorkspaces().isEmpty())
        assertTrue(store.loadGrants().isEmpty())
    }

    /**
     * 从旧持久化测试搬过来的纯函数判据：收尾帧（只带 state）不得把已存 wsPath 抹空。
     * 它测的是合并逻辑，与 store 是否落盘无关，因此原样保留。
     */
    @Test
    fun aStateOnlyFrameKeepsTheStoredWorkspacePath() {
        val prev = AgentSessionUi(
            peerId = "p", sessionId = "s", wsId = "ws-1", wsTitle = "t",
            wsPath = "/abs/path", updatedAt = 1,
        )
        val closing = kotlinx.serialization.json.Json.parseToJsonElement(
            """{"sessionId":"s","state":"done"}""",
        ) as kotlinx.serialization.json.JsonObject
        val merged = agentSessionFrom(closing, "p", 2, prev)
        assertEquals("/abs/path", merged?.wsPath, "收尾帧把已存的 wsPath 抹空了")
        assertEquals("ws-1", merged?.wsId)
        assertEquals("done", merged?.state)

        val bare = kotlinx.serialization.json.Json.parseToJsonElement(
            """{"sessionId":"s","wsPath":"/other"}""",
        ) as kotlinx.serialization.json.JsonObject
        val afterBare = agentSessionFrom(bare, "p", 3, prev)
        assertEquals("/abs/path", afterBare?.wsPath, "裸 wsPath 帧不该覆盖已存的归组")
        assertNull(agentSessionFrom(bare, "p", 4, null)?.wsPath, "没有 wsId/wsTitle 时路径不入库")
    }
}
