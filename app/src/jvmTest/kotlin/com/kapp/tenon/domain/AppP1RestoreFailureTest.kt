// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.Protocol
import com.kapp.tenon.domain.model.AgentSessionKey
import com.kapp.tenon.domain.model.AgentSessionUi
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.platform.DataDirectoryProvider
import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.testutil.awaitUntil
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

/**
 * 批4 P1-2：「读不到当空」三处。
 *
 * 共同形态：`runCatching{}.getOrNull().orEmpty()` / `?: return` 把**读失败**伪装成
 * 「本来就没有数据」。界面于是画出「还没聊过」「没有台账」的空态，游标/标志还提前
 * 推进，连重试的机会都不留 —— 本仓 §3 最贵的一类缺陷。
 *
 * 判据用注入的读失败（不是真的磁盘故障）：失败必须是**可见错误态**，标志不能 premature，
 * 恢复批次解码失败后待拉集合必须重新挂起（下次还拉）。
 */
class AppP1RestoreFailureTest {

    private val scope = CoroutineScope(Job())
    private val peer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    // 批4 P1-2③ 的用例会真的写 recovery-pending.json（这就是判据）。默认 InMemoryAppPlatform
    // 固定在 /tmp/relay-preview，若不隔离，后面构造的控制器会把这条待拉记录读成"上次的真相"，
    // 让与本批无关的恢复用例变红。用专属目录，判据仍然走真实写盘。
    private val dataDir = "/tmp/relay-app-p1-restore-test"

    private fun controller(
        agentStore: AgentStore = InMemoryAgentStore(),
        messageStore: MessageStore = InMemoryMessageStore(),
    ): RelayController = RelayController(
        platform = InMemoryAppPlatform(
            dataDirectory = object : DataDirectoryProvider {
                override fun dataDirectory(): String = dataDir
                override fun cacheDirectory(): String = dataDir + "/cache"
            },
        ),
        store = InMemorySettingsStore(
            RelaySettings.firstRun().copy(
                udpPort = 0,
                tcpPort = 0,
                persistMessages = true,
                persistMessagesDecided = true,
            ),
        ),
        messageStore = messageStore,
        agentStore = agentStore,
        scope = scope,
        version = "relay-test",
    )

    private class FailingAgentStore(
        private val delegate: AgentStore = InMemoryAgentStore(),
    ) : AgentStore by delegate {
        override fun loadSessions(): Map<AgentSessionKey, AgentSessionUi> =
            throw IllegalStateException("injected ledger read failure")
    }

    private class ToggleMessageStore(
        private val delegate: InMemoryMessageStore = InMemoryMessageStore(),
    ) : MessageStore by delegate {
        @Volatile
        var fail: Boolean = true

        override fun loadRecent(limitPerConversation: Int): Map<String, List<MessageUi>> {
            if (fail) throw IllegalStateException("injected message read failure")
            return delegate.loadRecent(limitPerConversation)
        }
    }

    // ① agent 台账恢复：8 个 load* 全 orEmpty，读失败后 silently return。
    @Test
    fun agentLedgerReadFailureShowsErrorNotEmptyLedger() = runBlocking {
        val c = controller(agentStore = FailingAgentStore())
        val logs = CopyOnWriteArrayList<String>()
        c.diagnosticLogSink = { tag, msg -> logs += "$tag:$msg" }

        c.agentCtl.handleRestoreAgentData() // 内部 launch，等可见事件而不是 sleep
        awaitUntil("agent 台账读失败必须浮出可见错误", 3_000L) { c.state.value.banner != null }

        assertNotNull(c.state.value.banner, "读失败不能静默当空表（界面会显示空台账）")
        assertTrue(
            logs.any { it.startsWith("RELAY-RESTORE:") && it.contains("fail", ignoreCase = true) },
            "诊断面要说清是哪一类恢复读失败：$logs",
        )
    }

    // ② 消息恢复：先置 messagesRestored=true 再读，失败 ?: return ⇒ 永远画「还没聊过」。
    @Test
    fun messageReadFailureKeepsRestoreFlagUnsetAndIsRetryable() = runBlocking {
        val store = ToggleMessageStore()
        val c = controller(messageStore = store)
        val logs = CopyOnWriteArrayList<String>()
        c.diagnosticLogSink = { tag, msg -> logs += "$tag:$msg" }

        c.messagesCtl.handleRestoreMessages().join()

        assertFalse(
            c.messagesRestored,
            "读失败时不能提前把 messagesRestored 置位——那样 UI 停在空态且再也不重试",
        )
        assertNotNull(c.state.value.banner, "读失败必须是可见错误，而不是「还没聊过」")
        assertTrue(
            logs.any { it.startsWith("RELAY-RESTORE:") && it.contains("fail", ignoreCase = true) },
            "诊断面要留下读失败痕迹：$logs",
        )

        // 同一控制器上重试：故障撤掉后标志才允许置位（这才是「可重试」的可观测含义）。
        store.fail = false
        c.messagesCtl.handleRestoreMessages().join()
        assertTrue(c.messagesRestored, "读成功后才置位 restored")
    }

    // ③ 恢复批次解码失败：整批丢、ACK 已清待拉集合 ⇒ 下次不拉。
    @Test
    fun recoveryDecodeFailureShowsErrorAndKeepsPeerPending() = runBlocking {
        val c = controller()
        c.pendingRecoveryPeers.value = emptySet()
        val logs = CopyOnWriteArrayList<String>()
        c.diagnosticLogSink = { tag, msg -> logs += "$tag:$msg" }

        val malformed = Envelope(
            v = Protocol.VERSION,
            type = MsgTypes.RECOVERY_DATA,
            id = "recovery-bad-1",
            from = peer,
            ts = 1L,
            payload = buildJsonObject {
                put("messages", JsonArray(listOf(JsonPrimitive("not-a-message"))))
            },
        )
        c.messagesCtl.handleOnRecoveryData(malformed)

        assertNotNull(c.state.value.banner, "解码失败必须可见，不能静默丢整批")
        assertTrue(
            peer in c.pendingRecoveryPeers.value,
            "解码失败必须把对端重新挂回待拉集合——否则 ACK 已清、数据又没到，下次永远不拉",
        )
        assertTrue(
            logs.any { it.startsWith("RELAY-RECOVERY:") && it.contains("fail", ignoreCase = true) },
            "诊断面要留下解码失败痕迹：$logs",
        )
    }

    @AfterTest
    fun close() = scope.cancel()
}
