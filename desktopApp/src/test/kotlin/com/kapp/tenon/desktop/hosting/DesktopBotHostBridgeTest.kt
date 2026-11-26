// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.BotHostConstants
import com.kapp.tenon.bothost.BotOutboundRequest
import com.kapp.tenon.bothost.InboundDispatchResult
import com.kapp.tenon.bothost.OutboundSendResult
import com.kapp.tenon.bothost.SurfaceUpdateMeta
import com.kapp.tenon.domain.model.ChatRowKind
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.feature.chat.RowDecision
import com.kapp.tenon.feature.chat.latestRevCardMessageIds
import com.kapp.tenon.feature.chat.resolveRow
import com.kapp.tenon.ui.a2ui.A2uiDocumentParser
import com.kapp.tenon.ui.a2ui.A2uiParseResult
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull

class DesktopBotHostBridgeTest {

    @Test
    fun bridgeProjectsPlainAndInPlaceA2uiBotMessagesIntoComposeAppChatRows() {
        val dir = Files.createTempDirectory("tenon-desktop-bot-bridge-")
        val appended = CopyOnWriteArrayList<MessageUi>()
        var syntheticTime = 1_700_000_000_000L

        val bridge = DesktopBotHostBridge(
            hostNodeId = "desk-main",
            dataDirectory = dir,
            appendToConversation = appended::add,
            initialOwnerNodeIds = setOf("phone-owner"),
            clock = { syntheticTime++ },
        )

        try {
            val chief = bridge.registry.registerBot("chief", "Chief")

            // Host sovereignty denies unauthorized sender, allows trusted owner phone.
            assertIs<InboundDispatchResult.DeniedByGrant>(
                bridge.dispatchUserMessage(
                    botId = "chief",
                    conversationId = "group:dev",
                    senderNodeId = "stranger",
                    messageId = "u0",
                    text = "@chief hi",
                ),
            )
            assertIs<InboundDispatchResult.EnqueuedLongPoll>(
                bridge.dispatchUserMessage(
                    botId = "chief",
                    conversationId = "group:dev",
                    senderNodeId = "phone-owner",
                    messageId = "u1",
                    text = "@chief build feature",
                ),
            )

            val principal = assertNotNull(bridge.registry.authenticate(chief.botToken))
            val rev1A2ui = Json.parseToJsonElement(
                """[
                    {"createSurface":{"surfaceId":"pipe-42","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                    {"updateComponents":{"surfaceId":"pipe-42","components":[{"id":"root","component":"Text","text":"Coding..."}]}}
                ]""",
            ).jsonArray
            val rev2A2ui = Json.parseToJsonElement(
                """[
                    {"createSurface":{"surfaceId":"pipe-42","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                    {"updateComponents":{"surfaceId":"pipe-42","components":[{"id":"root","component":"Text","text":"Completed!"}]}}
                ]""",
            ).jsonArray

            assertIs<OutboundSendResult.Accepted>(
                bridge.bus.acceptOutbound(
                    principal,
                    BotOutboundRequest(
                        conversationId = "group:dev",
                        text = "Coding...",
                        a2ui = rev1A2ui,
                        surfaceUpdate = SurfaceUpdateMeta("pipe-42", 1L),
                        idempotencyKey = "k-1",
                    ),
                ),
            )
            assertIs<OutboundSendResult.Accepted>(
                bridge.bus.acceptOutbound(
                    principal,
                    BotOutboundRequest(
                        conversationId = "group:dev",
                        text = "Completed!",
                        a2ui = rev2A2ui,
                        surfaceUpdate = SurfaceUpdateMeta("pipe-42", 2L),
                        idempotencyKey = "k-2",
                    ),
                ),
            )

            assertEquals(2, appended.size)
            assertEquals("bot:desk-main:chief", appended[0].senderId)
            assertEquals("bot:desk-main:chief", appended[1].senderId)

            // Verify composeApp chat list folds rev 1 to Hidden and renders rev 2 via A2uiSurfaceRenderer.
            val visible = latestRevCardMessageIds(appended)
            assertEquals(RowDecision.Hidden, resolveRow(appended[0], visible, "unreadable"))
            val render = assertIs<RowDecision.Render>(resolveRow(appended[1], visible, "unreadable"))
            assertEquals(ChatRowKind.AgentCard, render.kind)
            assertNotNull(render.a2ui)
            val parsed = assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parse(render.a2ui!!))
            assertEquals("pipe-42", parsed.document.surfaceId)
        } finally {
            bridge.close()
            dir.toFile().deleteRecursively()
        }
    }
}
