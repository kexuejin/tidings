// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.domain.model.AgentArtifactKey
import com.kapp.tenon.domain.model.AgentArtifactUi
import com.kapp.tenon.domain.model.AgentApprovalUi
import com.kapp.tenon.domain.model.AgentEventUi
import com.kapp.tenon.domain.model.AgentQueueTaskUi
import com.kapp.tenon.domain.model.AgentRunKey
import com.kapp.tenon.domain.model.AgentRunUi
import com.kapp.tenon.domain.model.AgentSessionKey
import com.kapp.tenon.domain.model.AgentSessionUi
import com.kapp.tenon.domain.model.GrantUi
import com.kapp.tenon.domain.model.WorkspaceKey
import com.kapp.tenon.domain.model.WorkspaceUi

/**
 * PPE-1 §9 Agent 独立存储抽象：与普通聊天消息表严格隔离。
 *
 * ## 为什么不止 session / event
 *
 * §6.1/§6.2 的会话与事件从一开始就落盘了，§6.3–§6.7 的四类帧却只有内存态。其中
 * **审批的处置结果**是本端产生的、对端无从重算的状态：用户点完「允许」，`agent-ack` 发出去、
 * 面板改成 `approved` —— 一重启又回到「待审批」，而对端早已不再重发那条审批。四类的键与
 * 运行时那几个 map 的键一一对应，落盘与恢复才不会换一套口径。
 */
interface AgentStore {
    fun loadSessions(): Map<AgentSessionKey, AgentSessionUi>

    /**
     * 读回事件流：**每个会话只返回最近 [limitPerSession] 条**，不是全量。
     *
     * 契约定成这个形状而不是「全量」，是因为恢复路径与收帧路径必须是同一个口径：
     * 收帧侧 mergeAgentEvent 的 max 只留最近那批，恢复侧若返回全量，那份全量就再也不会
     * 被裁掉（裁剪只在 merge 时发生，恢复不经过 merge）—— 真机现场是 57,644 条事件常驻。
     *
     * 调用方的 `limitPerSession` 应当就是 RelayController.MAX_AGENT_EVENTS：两端同一个来源，
     * 不另起常量，否则改一处漏一处就会出现「收帧留 200、恢复留别的数」这种半截上限。
     *
     * 组内按 cursor 升序返回（与 mergeAgentEvent 的输出同形，UI 直接按这个顺序画）。
     * 窗口**必须包含每个会话的最新那条** —— 会话行的最后活动时刻靠它（见 RelayUiState）。
     */
    fun loadEvents(limitPerSession: Int): Map<AgentSessionKey, List<AgentEventUi>>

    /** 审批按 `approvalId` 索引（§6.5 把它定义成全局唯一的请求标识）。 */
    fun loadApprovals(): Map<String, AgentApprovalUi>

    /** 队列任务按 `taskId` 索引（§6.3）。 */
    fun loadTasks(): Map<String, AgentQueueTaskUi>

    /** 执行按 `(peerId, runId)` 索引 —— `runId` 由各节点自行分配，会跨节点重名。 */
    fun loadRuns(): Map<AgentRunKey, AgentRunUi>

    /** 产物按 `(peerId, artifactId)` 索引，理由同 [AgentRunKey]。 */
    fun loadArtifacts(): Map<AgentArtifactKey, AgentArtifactUi>

    /**
     * 工作区宣告按 `(peerId, agentKey, wsId)` 索引（PPE-1 增补 D3）。
     *
     * 键里带 agentKey 的理由同 [WorkspaceKey] 的 KDoc：`wsId` 只在同一 Agent 内唯一。
     */
    fun loadWorkspaces(): Map<WorkspaceKey, WorkspaceUi>

    /**
     * 授权结论按 `grantKeyOf` 索引（PPE-1 增补 D7）；空串后缀 = 整台设备那一档。
     *
     * 这里**只**装宿主真的发过帧的条目 —— 缺一格的含义是「沉默」，不是「拒绝」。
     */
    fun loadGrants(): Map<String, GrantUi>

    fun saveSession(session: AgentSessionUi)
    fun saveEvent(event: AgentEventUi)
    fun saveApproval(approval: AgentApprovalUi)
    fun saveTask(task: AgentQueueTaskUi)

    /** `dequeue` 与本地取消都要把它移走（§6.3）；持久层不删，重启后它又会冒出来。 */
    fun deleteTask(peerId: String, taskId: String)

    fun saveRun(run: AgentRunUi)
    fun saveArtifact(artifact: AgentArtifactUi)

    /** 落一条工作区宣告（增补 D3）。**零会话的工作区也必须落** —— 那是这帧存在的唯一理由。 */
    fun saveWorkspace(workspace: WorkspaceUi)

    /** 落一条授权结论（增补 D7）。`revoked` 也要落，否则重启后已授权会复活。 */
    fun saveGrant(grant: GrantUi)

    fun clear()
}

class InMemoryAgentStore : AgentStore {
    /**
     * bot 化后这份 store 从「只在单测里造」变成三端生产的默认实例：控制器在多线程
     * `CoroutineScope` 上从收帧 / 卡片动作 / 审批回执等多条路径并发写，而普通
     * `mutableMapOf` 一边遍历一边改会 `ConcurrentModificationException`（本仓真机崩过）。
     * 用 commonMain 既有的 [StateLock] 把每次读改写包成原子临界区，语义与旧实现逐条不变。
     */
    private val lock: StateLock = createStateLock()
    private val sessions = mutableMapOf<AgentSessionKey, AgentSessionUi>()
    private val events = mutableMapOf<AgentSessionKey, MutableList<AgentEventUi>>()
    private val approvals = mutableMapOf<String, AgentApprovalUi>()
    private val tasks = mutableMapOf<String, AgentQueueTaskUi>()
    private val runs = mutableMapOf<AgentRunKey, AgentRunUi>()
    private val artifacts = mutableMapOf<AgentArtifactKey, AgentArtifactUi>()
    private val workspaces = mutableMapOf<WorkspaceKey, WorkspaceUi>()
    private val grants = mutableMapOf<String, GrantUi>()

    override fun loadSessions(): Map<AgentSessionKey, AgentSessionUi> = lock.withLock { sessions.toMap() }

    /**
     * 与旧 SQL 实现同语义：每个会话只给最近 [limitPerSession] 条（按 cursor 取尾部）。
     *
     * saveEvent 不会裁剪，而恢复路径读到的东西会直接进 UI 状态；窗口必须包含每个会话的
     * 最新那条（会话行的最后活动时刻、卡片主位那条活跃会话都靠它）。
     */
    override fun loadEvents(limitPerSession: Int): Map<AgentSessionKey, List<AgentEventUi>> = lock.withLock {
        val limit = limitPerSession.coerceAtLeast(0)
        events.mapValues { (_, list) -> list.sortedBy { it.cursor }.takeLast(limit) }
            .filterValues { it.isNotEmpty() }
    }

    override fun loadApprovals(): Map<String, AgentApprovalUi> = lock.withLock { approvals.toMap() }
    override fun loadTasks(): Map<String, AgentQueueTaskUi> = lock.withLock { tasks.toMap() }
    override fun loadRuns(): Map<AgentRunKey, AgentRunUi> = lock.withLock { runs.toMap() }
    override fun loadArtifacts(): Map<AgentArtifactKey, AgentArtifactUi> = lock.withLock { artifacts.toMap() }
    override fun loadWorkspaces(): Map<WorkspaceKey, WorkspaceUi> = lock.withLock { workspaces.toMap() }
    override fun loadGrants(): Map<String, GrantUi> = lock.withLock { grants.toMap() }

    override fun saveSession(session: AgentSessionUi) = lock.withLock {
        sessions[AgentSessionKey(session.peerId, session.sessionId)] = session
    }

    override fun saveEvent(event: AgentEventUi) = lock.withLock {
        val key = AgentSessionKey(event.peerId, event.sessionId)
        val list = events.getOrPut(key) { mutableListOf() }
        if (list.none { it.cursor == event.cursor }) {
            list.add(event)
            list.sortBy { it.cursor }
        }
    }

    override fun saveApproval(approval: AgentApprovalUi) = lock.withLock {
        approvals[approval.approvalId] = approval
    }

    override fun saveTask(task: AgentQueueTaskUi) = lock.withLock {
        tasks[task.taskId] = task
    }

    override fun deleteTask(peerId: String, taskId: String) = lock.withLock {
        // 必须带 peerId 对上才删 —— 两个 peer 的 taskId 可能撞名。
        if (tasks[taskId]?.peerId == peerId) tasks.remove(taskId)
    }

    override fun saveRun(run: AgentRunUi) = lock.withLock {
        runs[AgentRunKey(run.peerId, run.runId)] = run
    }

    override fun saveArtifact(artifact: AgentArtifactUi) = lock.withLock {
        artifacts[AgentArtifactKey(artifact.peerId, artifact.artifactId)] = artifact
    }

    override fun saveWorkspace(workspace: WorkspaceUi) = lock.withLock {
        workspaces[WorkspaceKey(workspace.peerId, workspace.agentKey, workspace.wsId)] = workspace
    }

    override fun saveGrant(grant: GrantUi) = lock.withLock {
        grants[grantKeyOf(grant.peerId, grant.agentKey, grant.wsId)] = grant
    }

    override fun clear() = lock.withLock {
        sessions.clear()
        events.clear()
        approvals.clear()
        tasks.clear()
        runs.clear()
        artifacts.clear()
        // clear() 的语义是「这个设备的 agent 数据全清」，工作区与授权两张同样归零。
        workspaces.clear()
        grants.clear()
    }
}
