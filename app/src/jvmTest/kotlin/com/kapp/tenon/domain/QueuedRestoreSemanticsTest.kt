// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.transport.InMemoryQueueStore
import com.kapp.tenon.core.transport.QueueStore
import com.kapp.tenon.core.transport.QueuedMessage
import com.kapp.tenon.domain.model.DeliveryState
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.testutil.awaitUntil
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking

/**
 * P0-3 的反向钉：1:1 排队行重启后如果还在 core 队列里，必须恢复成 Queued；
 * 不在队列里的孤儿 Sending 仍要如实折 Failed。
 *
 * 走**真实恢复流水线**（落盘 → 新控制器 → handleRestoreMessages → handleRestoreQueuedFrom），
 * 不直接调 toRestored：缺陷正在于这两步之间的语义落差。
 */
class QueuedRestoreSemanticsTest {

    private val self = "11111111-0000-4000-8000-000000000000"
    private val peer = "11111111-1111-4111-8111-111111111111"

    @Test
    fun aOneToOneQueuedRowStillInTheCoreQueueIsRestoredAsQueued() = runBlocking {
        val store = InMemoryMessageStore()
        val first = controller(this, store)
        first.appendMessage(queuedRow("m-queued", DeliveryState.Queued))
        awaitUntil("排队行落盘") { store.load()[peer]?.any { it.id == "m-queued" } == true }

        val second = controller(this, store)
        second.messagesCtl.handleRestoreMessages().join()
        assertEquals(DeliveryState.Failed, second.row("m-queued").delivery, "前置事实：toRestored 先把 Queued 折 Failed")

        second.messagesCtl.handleRestoreQueuedFrom(runtimeQueuedWith("m-queued"))

        assertEquals(
            DeliveryState.Queued,
            second.row("m-queued").delivery,
            "core 队列里还有这条 ⇒ 必须贴回 Queued，不能停在 Failed 让用户以为发失败",
        )
    }

    @Test
    fun aSendingRowStillInTheCoreQueueIsAlsoRestoredAsQueued() = runBlocking {
        val store = InMemoryMessageStore()
        val first = controller(this, store)
        first.appendMessage(queuedRow("m-sending", DeliveryState.Sending))
        awaitUntil("乐观行落盘") { store.load()[peer]?.any { it.id == "m-sending" } == true }

        val second = controller(this, store)
        second.messagesCtl.handleRestoreMessages().join()
        assertEquals(DeliveryState.Failed, second.row("m-sending").delivery)

        second.messagesCtl.handleRestoreQueuedFrom(runtimeQueuedWith("m-sending"))

        assertEquals(DeliveryState.Queued, second.row("m-sending").delivery, "队列还在 ⇒ Sending 也按 Queued 语义恢复")
    }

    @Test
    fun anOrphanSendingRowIsStillFailed() = runBlocking {
        val store = InMemoryMessageStore()
        val first = controller(this, store)
        first.appendMessage(queuedRow("m-orphan", DeliveryState.Sending))
        awaitUntil("乐观行落盘") { store.load()[peer]?.any { it.id == "m-orphan" } == true }

        val second = controller(this, store)
        second.messagesCtl.handleRestoreMessages().join()

        // 队列里是另一条 id：这条孤儿 Sending 不能因为「恢复排队」被复活。
        second.messagesCtl.handleRestoreQueuedFrom(runtimeQueuedWith("some-other-id"))

        assertEquals(
            DeliveryState.Failed,
            second.row("m-orphan").delivery,
            "不在 core 队列里的 Sending 必须保持 Failed（进程都换了，那次发送已结束）",
        )
    }

    private fun queuedRow(id: String, state: DeliveryState) = MessageUi(
        id = id,
        peerId = peer,
        mine = true,
        text = "排队消息",
        at = 1L,
        delivery = state,
    )

    private fun RelayController.row(id: String): MessageUi =
        messagesWith(state.value.toChatSlice(), peer).firstOrNull { it.id == id } ?: error("会话里没有 $id")

    /** 只把「哪些 id 还在 core 队列里」钉死；队列项本身只是 msgId 凭据。 */
    private fun runtimeQueuedWith(msgId: String): NodeRuntime {
        val queueStore = object : QueueStore by InMemoryQueueStore() {
            override fun pendingAll(): List<QueuedMessage> =
                listOf(QueuedMessage(msgId = msgId, peerId = peer, envelopeJson = "{}", created = 1L))
        }
        return NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = self, nick = "n", host = "127.0.0.1", ver = "relay-test"),
            udpPort = 0,
            queueStore = queueStore,
        )
    }

    private fun controller(scope: CoroutineScope, store: MessageStore): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = object : SettingsStore {
            override fun load(): RelaySettings? = RelaySettings(
                nodeId = self, udpPort = 0, tcpPort = 0,
                persistMessages = true, persistMessagesDecided = true,
            )
            override fun save(settings: RelaySettings) = Unit
        },
        scope = scope,
        version = "relay-test",
        messageStore = store,
    )
}
