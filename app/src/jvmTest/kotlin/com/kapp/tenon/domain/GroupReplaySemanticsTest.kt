// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.ConvId
import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.DecodeResult
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.Timings
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.transport.DatagramTransport
import com.kapp.tenon.core.transport.PeerRegistry
import com.kapp.tenon.core.transport.ReceivedDatagram
import com.kapp.tenon.domain.model.DeliveryState
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.testsupport.GuardSourceScan
import com.kapp.tenon.testutil.awaitUntil
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * P0-4 的反向钉：重发一条群消息时，@、卡片、执行状态与入队时刻必须随重放帧一起走。
 *
 * 主判据走**真线**：真 `NodeRuntime` + 捕获型传输，断言重放帧解码后的 payload 里有 mentions。
 * 只断言「构造请求里有 mentions」会把判据落在半路上——core 的 `groupTextVariants`
 * 才是把字段写进线上的地方。
 */
class GroupReplaySemanticsTest {

    private val self = "11111111-0000-4000-8000-000000000001"
    private val member = "22222222-0000-4000-8000-000000000002"
    private val groupId = "g-replay"

    @Test
    fun aRetriedGroupMessageCarriesMentionsOnTheWire() = runBlocking {
        val controller = controller(this)
        val transport = CapturingTransport()
        lateinit var registry: PeerRegistry
        controller.runtime = NodeRuntime(
            messengerTransportFactory = { peerRegistry ->
                registry = peerRegistry
                transport
            },
            profile = profile(self),
            udpPort = 0,
            timings = Timings(ackRetrySchedule = listOf(1L)),
            enableTcp = false,
        )
        registry.touch(
            nodeId = member,
            ip = "127.0.0.1",
            udpPort = 9999,
            profile = profile(member),
        )

        controller.appendMessage(retryableGroupMessage())
        controller.retryMessage(retryableGroupMessage())

        awaitUntil("重放帧交到传输面") { transport.sent.isNotEmpty() }
        val decoded = Codec.decodeTcp(transport.sent.first()) as? DecodeResult.Ok
            ?: error("重放帧解码失败：${transport.sent.first()}")
        val payload = decoded.env.payload as? JsonObject ?: error("重放帧载荷不是对象")
        assertEquals("m-g1", decoded.env.id, "重放必须沿用原 id，不能变成一条新消息")
        assertEquals(
            listOf("bob"),
            (payload["mentions"] as? JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content },
            "带 @ 的群消息重发后必须仍然点名，否则被点名者收不到提醒",
        )
        assertEquals("m-g1", (payload["replyTo"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "m-g1")
    }

    /**
     * 源码守卫：mentions 是线判据；card / agentState / createdAt 在 plain 变体里不出现
     * （扩展键只在 attributed 变体），但构造请求漏传它们一样是语义丢失。
     * 守卫只看活代码 —— 注释里正当提到这些名字不该判绿。
     */
    @Test
    fun retryMappingCarriesEveryReplayField() {
        val source = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayControllerMessagesComponent.kt"),
        )
        val construction = source.substringAfter("OutgoingReplay(", "").substringBefore(")", "")
        assertTrue(construction.isNotBlank(), "找不到 handleRetryMessage 里的 OutgoingReplay 构造")
        for (field in listOf("mentions =", "card =", "agentState =", "createdAt =")) {
            assertTrue(
                field in construction,
                "重放请求缺 $field：core 的 OutgoingReplay 有这个字段，UI 侧不传就是静默丢语义",
            )
        }
    }

    private fun retryableGroupMessage() = MessageUi(
        id = "m-g1",
        peerId = ConvId.group(groupId),
        mine = true,
        text = "@bob 评审",
        at = 123L,
        delivery = DeliveryState.Failed,
        mentions = listOf("bob"),
        senderId = self,
        card = buildJsonObject { put("cardId", "card-g1"); put("rev", 1) },
        agentState = "completed",
    )

    private fun profile(nodeId: String) = Profile.mobile(
        nodeId = nodeId, nick = "n", host = "127.0.0.1", ver = "relay-test",
    )

    private fun controller(scope: CoroutineScope): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = object : SettingsStore {
            override fun load(): RelaySettings? = RelaySettings(
                nodeId = self,
                udpPort = 0,
                tcpPort = 0,
                persistMessages = false,
                persistMessagesDecided = true,
                groups = listOf(
                    GroupMeta(
                        groupId = groupId, name = "重放群", members = listOf(self, member), rev = 1,
                        updatedBy = self, updatedTs = 1L,
                    ),
                ),
            )
            override fun save(settings: RelaySettings) = Unit
        },
        scope = scope,
        version = "relay-test",
        messageStore = InMemoryMessageStore(),
    )

    /** 只捕帧、不回 ACK：重放路径拿 QUEUED 也算成功，判据是帧里到底带没带字段。 */
    private class CapturingTransport : DatagramTransport {
        override val incoming: SharedFlow<ReceivedDatagram> = MutableSharedFlow()
        override val boundPort: Int = 0
        val sent = java.util.Collections.synchronizedList(mutableListOf<String>())

        override suspend fun start() = Unit
        override fun stop() = Unit
        override suspend fun restart() = Unit
        override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
            sent.add(bytes.decodeToString())
            return true
        }
    }
}
