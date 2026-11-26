// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * P0-2 的反向钉：结果帧必须先验 `from == lease.targetNode`，才能翻租约终态。
 *
 * `AgentInvokeLeaseTable.transition` 只从 RUNNING 迁终态且不可逆；先翻终态再验来源，
 * 等于让任何同 invokeId 的冒名/重放帧吃掉真承接节点的结果 —— 看板卡永不出。
 */
class SpoofedInvokeResultTest {

    private val targetNode = "node-b"
    private val fakeNode = "node-evil"

    @Test
    fun spoofedResultNeverFlipsTheLeaseAndCannotEatTheGenuineOne() = runBlocking {
        val (_, leases) = fixture(this)

        leases.handleOnAgentInvokeResult(resultEnvelope(fakeNode, "伪造成功"))

        assertEquals(
            InvokeLeaseStates.RUNNING,
            leases.leaseOf("inv-1").state,
            "冒名结果帧不得翻租约终态 —— 终态不可逆，翻了真结果就永远进不来",
        )

        // 冒名帧之后真承接节点的结果必须仍能落 DONE；若已被冒名帧翻成终态，这条会被幂等丢弃。
        leases.handleOnAgentInvokeResult(resultEnvelope(targetNode, "真的成功"))

        val lease = leases.leaseOf("inv-1")
        assertEquals(InvokeLeaseStates.DONE, lease.state)
        assertEquals("真的成功", lease.summary, "真结果的摘要不能被冒名帧的摘要顶掉")
    }

    @Test
    fun genuineResultFromTargetStillFlipsTheLease() = runBlocking {
        val (_, leases) = fixture(this)
        leases.handleOnAgentInvokeResult(resultEnvelope(targetNode, "真的成功"))
        assertEquals(InvokeLeaseStates.DONE, leases.leaseOf("inv-1").state)
    }

    private fun fixture(scope: CoroutineScope): Pair<FakeAgentHost, RelayControllerAgentInvokeLeases> {
        val host = FakeAgentHost(scope)
        val leases = RelayControllerAgentInvokeLeases(
            host = host,
            executorOf = { null },
            broadcastCard = { _, _, _ -> error("1:1 直派没有群卡落点") },
        )
        leases.leaseTable.register(
            invokeId = "inv-1", groupId = null, agentId = "gpu", agentName = "gpu",
            targetNode = targetNode, prompt = "p", wsId = null, deadlineMs = 5_000L,
        )
        return host to leases
    }

    private fun resultEnvelope(from: String, summary: String): Envelope = Envelope(
        v = 1,
        type = MsgTypes.AGENT_INVOKE_RESULT,
        id = newId(),
        from = from,
        ts = 1_000L,
        payload = buildJsonObject {
            put("invokeId", "inv-1")
            put("ok", true)
            put("status", InvokeLeaseStates.DONE)
            put("summary", summary)
        },
    )

    /** 租约表的现读视图是单一事实源 —— 冒名帧会在 mirrorLeases 之前 return，镜像读不到那次翻转。 */
    private fun RelayControllerAgentInvokeLeases.leaseOf(id: String): AgentInvokeLease =
        leaseTable.snapshot().firstOrNull { it.invokeId == id } ?: error("租约表里没有 $id")

    /** 只装这条路径真正用到的宿主面：状态镜像 + 协程作用域，其余一律失败即醒目。 */
    private class FakeAgentHost(override val scope: CoroutineScope) : AgentDomainHost {
        private val _state = MutableStateFlow(RelayUiState())
        override val state: StateFlow<RelayUiState> get() = _state
        override fun updateAgentState(transform: (RelayUiState) -> RelayUiState) {
            _state.value = transform(_state.value)
        }
        override val agentStore: AgentStore = InMemoryAgentStore()
        override val runtime: NodeRuntime? = null
        override val messageStore: MessageStore = InMemoryMessageStore()
        override val uiTexts: RelayUiTexts = NoUiTexts
        override val jobs: MutableList<Job> = mutableListOf()
        override val onLocalSessionPageRequest: ((String, String, Long, Long?) -> Boolean)? = null
        override var onQuestIntervention: ((String, String, String) -> Boolean)? = null
        override fun localMessageId(): String = error("unused")
        override fun syncWorkspaceGroups() = error("unused")
        override fun warn(message: BannerMessage) = error("unused")
        override fun showNotification(title: String, body: String, focusPeerId: String?) = error("unused")
        override fun onChannelResultObserved(
            envelope: Envelope, channelId: String, ok: Boolean, status: String,
            summary: String?, error: String?,
        ) = error("unused")
        override fun handleAppendMessage(message: com.kapp.tenon.domain.model.MessageUi, incoming: Boolean) = error("unused")
        override fun handleReplaceMessage(peerId: String, message: com.kapp.tenon.domain.model.MessageUi) = error("unused")
    }
}
