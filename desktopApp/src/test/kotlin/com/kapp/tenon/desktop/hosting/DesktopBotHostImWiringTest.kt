// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.BotHostConstants
import com.kapp.tenon.bothost.BotOutboundRequest
import com.kapp.tenon.bothost.OutboundSendResult
import com.kapp.tenon.bothost.SurfaceUpdateMeta
import com.kapp.tenon.core.protocol.CodecInvoke
import com.kapp.tenon.core.protocol.ConvId
import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.core.protocol.MsgKinds
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.Protocol
import com.kapp.tenon.domain.InMemoryMessageStore
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.createSettingsStore
import com.kapp.tenon.domain.model.DeliveryState
import com.kapp.tenon.platform.DataDirectoryProvider
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.put
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class DesktopBotHostImWiringTest {

    private lateinit var scope: CoroutineScope
    private lateinit var tempDir: File
    private lateinit var controller: RelayController
    private lateinit var bridge: DesktopBotHostBridge
    private var syntheticTime: Long = 1_700_000_000_000L

    @BeforeTest
    fun setUp() {
        syntheticTime = 1_700_000_000_000L
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        tempDir = Files.createTempDirectory("tenon-bot-im-wiring-").toFile()
        val platform = InMemoryAppPlatform(
            dataDirectory = object : DataDirectoryProvider {
                override fun dataDirectory(): String = File(tempDir, "im").absolutePath
                override fun cacheDirectory(): String = File(tempDir, "im/cache").absolutePath
            },
        )
        controller = RelayController(
            platform = platform,
            store = createSettingsStore(platform),
            scope = scope,
            messageStore = InMemoryMessageStore(),
        )
        val selfNodeId = controller.state.value.selfNodeId
        bridge = DesktopBotHostBridge(
            controller = controller,
            hostNodeId = selfNodeId,
            dataDirectory = File(tempDir, "bot-host").toPath(),
            initialOwnerNodeIds = setOf(selfNodeId, "phone-owner"),
        )
        bridge.attachToController(controller)
    }

    @AfterTest
    fun tearDown() {
        bridge.detachFromController(controller)
        bridge.close()
        scope.cancel()
        tempDir.deleteRecursively()
    }

    @Test
    fun addAndRemoveGroupBotUpdatesVirtualAgentsWithoutLegacyWorkspaceRows() {
        val groupId = assertNotNull(controller.createGroup("Dev Team", listOf("phone-owner")))
        val initialRev = controller.state.value.settings.groups.first { it.groupId == groupId }.rev

        assertTrue(controller.addGroupBot(groupId, "chief", "chief"))
        val afterAdd = controller.state.value.settings.groups.first { it.groupId == groupId }
        assertEquals(initialRev + 1, afterAdd.rev)
        val seat = afterAdd.virtualAgents.orEmpty().single()
        assertEquals("chief", seat.agentId)
        assertEquals("chief", seat.name)
        assertEquals(controller.state.value.selfNodeId, seat.hostNodeId)

        assertTrue(controller.removeGroupBot(groupId, "chief"))
        val afterRemove = controller.state.value.settings.groups.first { it.groupId == groupId }
        assertEquals(initialRev + 2, afterRemove.rev)
        assertTrue(afterRemove.virtualAgents.isNullOrEmpty())
    }

    @Test
    fun createGroupWithSelectedBotsSeatsThemAtomicallyWithoutRequiringHumanPeers() {
        val chief = bridge.registry.registerBot("chief", "Chief")
        val coder = bridge.registry.registerBot("coder", "Coder")
        bridge.syncRegisteredBotsTo(controller)

        assertEquals(2, controller.state.value.registeredBots.size)

        val gid = assertNotNull(
            controller.createGroup("Solo Bot Team", listOf(chief.senderId, coder.senderId)),
        )
        val group = controller.state.value.settings.groups.first { it.groupId == gid }
        assertEquals(listOf(controller.state.value.selfNodeId), group.members)
        assertEquals(setOf("chief", "coder"), group.virtualAgents.orEmpty().map { it.agentId }.toSet())
    }

    @Test
    fun inboundGroupMentionAndOutboundInPlaceA2uiCardFoldingAndEchoGuardWorkEndToEnd() {
        val selfId = controller.state.value.selfNodeId
        val groupId = assertNotNull(controller.createGroup("Bot Room", listOf("phone-owner", "stranger")))
        val convId = ConvId.group(groupId)
        val chief = bridge.registry.registerBot("chief", "Chief")
        assertTrue(controller.addGroupBot(groupId, "chief", "chief"))

        // 1. Authorized owner phone sends group text mentioning @chief -> routed into BotDeliveryBus.
        deliverInboundGroupText(
            from = "phone-owner",
            groupId = groupId,
            msgId = "m-phone-1",
            text = "@chief build feature",
            senderId = "phone-owner",
        )
        val updates = bridge.bus.pollUpdates(setOf("chief"), afterOffset = 0, limit = 10, timeoutMs = 0)
        assertEquals(1, updates.size)
        assertEquals("message", updates[0].event.type)
        assertEquals("build feature", updates[0].event.text)
        assertEquals("phone-owner", updates[0].event.senderId)

        // 2. Unauthorized stranger sends group text mentioning @chief -> denied by host sovereignty.
        deliverInboundGroupText(
            from = "stranger",
            groupId = groupId,
            msgId = "m-stranger-1",
            text = "@chief delete everything",
            senderId = "stranger",
        )
        val afterStranger = bridge.bus.pollUpdates(setOf("chief"), afterOffset = updates[0].offset, limit = 10, timeoutMs = 0)
        assertTrue(afterStranger.isEmpty(), "Unauthorized stranger must not trigger bot")

        // 3. Echo guard: bot-authored message containing @chief never re-triggers inbound routing.
        deliverInboundGroupText(
            from = "phone-owner",
            groupId = groupId,
            msgId = "m-echo-1",
            text = "@chief looping text",
            senderId = "bot:$selfId:chief",
        )
        val afterEcho = bridge.bus.pollUpdates(setOf("chief"), afterOffset = updates[0].offset, limit = 10, timeoutMs = 0)
        assertTrue(afterEcho.isEmpty(), "Bot-authored message must be blocked by echo guard")

        // 4. Outbound A2UI rev 1 -> rev 2 replaces in place; stale rev 1 replay is ignored.
        val principal = assertNotNull(bridge.registry.authenticate(chief.botToken))
        val rev1A2ui = Json.parseToJsonElement(
            """[
                {"createSurface":{"surfaceId":"task-7","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                {"updateComponents":{"surfaceId":"task-7","components":[{"id":"root","component":"Text","text":"Working..."}]}}
            ]""",
        ).jsonArray
        val rev2A2ui = Json.parseToJsonElement(
            """[
                {"createSurface":{"surfaceId":"task-7","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                {"updateComponents":{"surfaceId":"task-7","components":[{"id":"root","component":"Text","text":"Done!"}]}}
            ]""",
        ).jsonArray

        assertIs<OutboundSendResult.Accepted>(
            bridge.bus.acceptOutbound(
                principal,
                BotOutboundRequest(
                    conversationId = convId,
                    text = "Working...",
                    a2ui = rev1A2ui,
                    surfaceUpdate = SurfaceUpdateMeta("task-7", 1L),
                    idempotencyKey = "k-rev-1",
                ),
            ),
        )
        val cardMsgsAfterRev1 = controller.state.value.messages[convId].orEmpty().filter { it.renderCard != null }
        assertEquals(1, cardMsgsAfterRev1.size)
        assertEquals("Working...", cardMsgsAfterRev1[0].text)
        assertEquals("bot:$selfId:chief", cardMsgsAfterRev1[0].senderId)
        assertEquals("1", (cardMsgsAfterRev1[0].renderCard?.get("rev") as? JsonPrimitive)?.content)

        assertIs<OutboundSendResult.Accepted>(
            bridge.bus.acceptOutbound(
                principal,
                BotOutboundRequest(
                    conversationId = convId,
                    text = "Done!",
                    a2ui = rev2A2ui,
                    surfaceUpdate = SurfaceUpdateMeta("task-7", 2L),
                    idempotencyKey = "k-rev-2",
                ),
            ),
        )
        val cardMsgsAfterRev2 = controller.state.value.messages[convId].orEmpty().filter { it.renderCard != null }
        assertEquals(1, cardMsgsAfterRev2.size, "rev 2 must replace rev 1 in place")
        assertEquals("Done!", cardMsgsAfterRev2[0].text)
        assertEquals("2", (cardMsgsAfterRev2[0].renderCard?.get("rev") as? JsonPrimitive)?.content)

        // Direct stale rev 1 publish must be rejected by monotonic BoardCardRev guard.
        val staleAccepted = controller.publishBotMessage(
            conversationId = convId,
            messageId = "stale-rev-1",
            senderId = "bot:$selfId:chief",
            text = "Stale rollback",
            ts = syntheticTime++,
            card = cardMsgsAfterRev1[0].renderCard,
            cardId = "task-7",
            cardRev = 1,
        )
        assertFalse(staleAccepted, "Stale rev 1 must be rejected")
        assertEquals(
            "Done!",
            controller.state.value.messages[convId].orEmpty().first { it.renderCard != null }.text,
        )
    }

    @Test
    fun localBotDmAndA2uiCardCallbacksRouteIntoBotDeliveryBus() {
        val selfId = controller.state.value.selfNodeId
        val rss = bridge.registry.registerBot("rss", "RSS Digest")
        val dmConvId = "bot:$selfId:rss"

        // Local 1:1 Bot DM persists as Sent locally and routes /digest as a command without network error.
        controller.send(dmConvId, "/digest")
        val dmMessages = controller.state.value.messages[dmConvId].orEmpty()
        assertEquals(1, dmMessages.size)
        assertEquals(DeliveryState.Sent, dmMessages[0].delivery)

        val cmdUpdates = bridge.bus.pollUpdates(setOf("rss"), afterOffset = 0, limit = 10, timeoutMs = 0)
        assertEquals(1, cmdUpdates.size)
        assertEquals("command", cmdUpdates[0].event.type)
        assertEquals("digest", cmdUpdates[0].event.command)

        // Local A2UI card callback triggers type="callback" with full dataModel.
        controller.handleA2uiCardAction(
            conversationId = dmConvId,
            messageId = "msg-card-1",
            senderId = rss.senderId,
            surfaceId = "digest-card-1",
            actionId = "mark_read",
            dataModel = buildJsonObject { put("feedId", "hn") },
        )
        val cbUpdates = bridge.bus.pollUpdates(setOf("rss"), afterOffset = cmdUpdates[0].offset, limit = 10, timeoutMs = 0)
        assertEquals(1, cbUpdates.size)
        assertEquals("callback", cbUpdates[0].event.type)
        assertEquals("digest-card-1", cbUpdates[0].event.surfaceId)
        assertEquals("mark_read", cbUpdates[0].event.actionId)
        assertEquals(JsonPrimitive("hn"), cbUpdates[0].event.dataModel?.get("feedId"))

        // Remote phone op=action invoke on an A2UI card also routes to BotDeliveryBus under anti-spoofing.
        val groupId = assertNotNull(controller.createGroup("News Group", listOf("phone-owner")))
        val groupConvId = ConvId.group(groupId)
        val principal = assertNotNull(bridge.registry.authenticate(rss.botToken))
        val a2ui = Json.parseToJsonElement(
            """[
                {"createSurface":{"surfaceId":"news-card-9","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                {"updateComponents":{"surfaceId":"news-card-9","components":[{"id":"root","component":"Text","text":"Daily News"}]}}
            ]""",
        ).jsonArray
        assertIs<OutboundSendResult.Accepted>(
            bridge.bus.acceptOutbound(
                principal,
                BotOutboundRequest(
                    conversationId = groupConvId,
                    text = "Daily News",
                    a2ui = a2ui,
                    surfaceUpdate = SurfaceUpdateMeta("news-card-9", 1L),
                    idempotencyKey = "k-news-1",
                ),
            ),
        )
        val invokeEnvelope = Envelope(
            v = Protocol.VERSION,
            type = MsgTypes.AGENT_INVOKE,
            id = "inv-env-1",
            from = "phone-owner",
            ts = syntheticTime++,
            payload = buildJsonObject {
                put("invokeId", "inv-1")
                put("op", CodecInvoke.InvokeOps.ACTION)
                put("agentId", "rss")
                put("requestedBy", "phone-owner")
                put("deadlineMs", 30_000L)
                put("actionId", "refresh_feed")
                put("cardId", "news-card-9")
                put("cardRev", 1)
                put("decidedBy", "phone-owner")
                put("groupId", groupId)
            },
        )
        deliverInboundEnvelope(invokeEnvelope)
        val remoteCbUpdates = bridge.bus.pollUpdates(setOf("rss"), afterOffset = cbUpdates[0].offset, limit = 10, timeoutMs = 0)
        assertEquals(1, remoteCbUpdates.size)
        assertEquals("callback", remoteCbUpdates[0].event.type)
        assertEquals("news-card-9", remoteCbUpdates[0].event.surfaceId)
        assertEquals("refresh_feed", remoteCbUpdates[0].event.actionId)
        assertEquals("phone-owner", remoteCbUpdates[0].event.senderId)
    }

    @Test
    fun addGroupMembersWithBotsAndHumansSeatsBotsAtomically() {
        val chief = bridge.registry.registerBot("chief", "Chief")
        val coder = bridge.registry.registerBot("coder", "Coder")
        bridge.syncRegisteredBotsTo(controller)

        val gid = assertNotNull(controller.createGroup("Mixed Team", listOf("phone-owner")))
        controller.addGroupMembers(gid, listOf("teammate-2", chief.senderId, coder.senderId))

        val updated = controller.state.value.settings.groups.first { it.groupId == gid }
        assertTrue("teammate-2" in updated.members)
        assertFalse(chief.senderId in updated.members)
        assertEquals(setOf("chief", "coder"), updated.virtualAgents.orEmpty().map { it.agentId }.toSet())
    }

    @Test
    fun remoteMobileBotDmRoutesViaInvokeAndInboundDirectBotTextFilesUnderBotConv() {
        val selfId = controller.state.value.selfNodeId
        bridge.registry.registerBot("chief", "Chief")
        bridge.syncRegisteredBotsTo(controller)

        // 1. Mobile sends 1:1 Bot DM via op=task (groupId=null) -> Desktop routes into BotDeliveryBus under bot:<self>:chief.
        val dmInvoke = Envelope(
            v = Protocol.VERSION,
            type = MsgTypes.AGENT_INVOKE,
            id = "dm-inv-env-1",
            from = "phone-owner",
            ts = syntheticTime++,
            payload = buildJsonObject {
                put("invokeId", "dm-inv-1")
                put("op", CodecInvoke.InvokeOps.TASK)
                put("agentId", "chief")
                put("requestedBy", "phone-owner")
                put("deadlineMs", 30_000L)
                put("prompt", "/bots")
            },
        )
        deliverInboundEnvelope(dmInvoke)
        val dmUpdates = bridge.bus.pollUpdates(setOf("chief"), afterOffset = 0, limit = 10, timeoutMs = 0)
        assertEquals(1, dmUpdates.size)
        assertEquals("command", dmUpdates[0].event.type)
        assertEquals("bots", dmUpdates[0].event.command)
        assertEquals("phone-owner", dmUpdates[0].event.senderId)
        assertEquals("bot:$selfId:chief", dmUpdates[0].event.conversationId)

        // 2. Receiving a direct text signed by remote host's bot files into bot:<host>:<botId>, not plain host DM.
        val remoteHost = "desktop-host-x"
        val remoteBotConv = "bot:$remoteHost:chief"
        deliverInboundEnvelope(
            Envelope(
                v = Protocol.VERSION,
                type = MsgTypes.MSG,
                id = "bot-reply-1",
                from = remoteHost,
                ts = syntheticTime++,
                payload = buildJsonObject {
                    put("kind", MsgKinds.TEXT)
                    put("text", "t3code [online]")
                    put("senderId", remoteBotConv)
                },
            ),
        )
        val receivedBotMsgs = controller.state.value.messages[remoteBotConv].orEmpty()
        assertEquals(1, receivedBotMsgs.size)
        assertEquals("t3code [online]", receivedBotMsgs[0].text)
        assertEquals(remoteBotConv, receivedBotMsgs[0].senderId)
        assertTrue(controller.state.value.messages[remoteHost].isNullOrEmpty())

        // 3. Anti-spoofing: a peer cannot file a direct message into another host's bot conversation.
        val spoofedBotConv = "bot:other-host:chief"
        deliverInboundEnvelope(
            Envelope(
                v = Protocol.VERSION,
                type = MsgTypes.MSG,
                id = "bot-spoof-1",
                from = remoteHost,
                ts = syntheticTime++,
                payload = buildJsonObject {
                    put("kind", MsgKinds.TEXT)
                    put("text", "spoof")
                    put("senderId", spoofedBotConv)
                },
            ),
        )
        assertTrue(controller.state.value.messages[spoofedBotConv].isNullOrEmpty())
        assertEquals(1, controller.state.value.messages[remoteHost].orEmpty().size)
    }

    private fun deliverInboundGroupText(
        from: String,
        groupId: String,
        msgId: String,
        text: String,
        senderId: String,
    ) {
        val env = Envelope(
            v = Protocol.VERSION,
            type = MsgTypes.MSG,
            id = msgId,
            from = from,
            ts = syntheticTime++,
            payload = buildJsonObject {
                put("kind", MsgKinds.GROUP_TEXT)
                put("groupId", groupId)
                put("groupRev", 1)
                put("text", text)
                put("senderId", senderId)
            },
        )
        deliverInboundEnvelope(env)
    }

    private fun deliverInboundEnvelope(envelope: Envelope) {
        val method = RelayController::class.java.declaredMethods.first {
            (it.name == "onInbound" || it.name.startsWith("onInbound$")) &&
                it.parameterCount == 1 &&
                it.parameterTypes[0] == Envelope::class.java
        }
        method.isAccessible = true
        method.invoke(controller, envelope)
    }
}
