// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.BotHostConstants
import com.kapp.tenon.bothost.BotOutboundRequest
import com.kapp.tenon.bothost.InboundDispatchResult
import com.kapp.tenon.bothost.ManifestUiPageSpec
import com.kapp.tenon.bothost.OutboundSendResult
import com.kapp.tenon.bothost.SurfaceUpdateMeta
import com.kapp.tenon.domain.model.ChatRowKind
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.feature.chat.RowDecision
import com.kapp.tenon.feature.chat.latestRevCardMessageIds
import com.kapp.tenon.feature.chat.resolveRow
import com.kapp.tenon.ui.a2ui.A2uiActionEvent
import com.kapp.tenon.ui.a2ui.A2uiDocumentParser
import com.kapp.tenon.ui.a2ui.A2uiParseResult
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.put
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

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

    @Test
    fun desktopPluginA2uiClientListsFetchesAndSubmitsActionsThroughLocalGateway() = runTest {
        val dir = Files.createTempDirectory("tenon-desktop-a2ui-client-")
        val fakePlugin = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        fakePlugin.createContext("/ui/surface") { ex ->
            val body = """[
                {"createSurface":{"surfaceId":"cfg-1","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                {"updateComponents":{"surfaceId":"cfg-1","components":[{"id":"root","component":"Text","text":"Initial"}]}}
            ]""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        fakePlugin.createContext("/ui/action") { ex ->
            val body = """{
                "ok": true,
                "notice": "Saved",
                "a2ui": [
                    {"createSurface":{"surfaceId":"cfg-1","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}","rootId":"root"}},
                    {"updateComponents":{"surfaceId":"cfg-1","components":[{"id":"root","component":"Text","text":"Updated"}]}}
                ]
            }""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        fakePlugin.start()

        val bridge = DesktopBotHostBridge(
            hostNodeId = "desk-ui",
            dataDirectory = dir,
            appendToConversation = {},
        ).start()

        try {
            bridge.mcpHost.registerUiEndpoint(
                pluginId = "llm-api-mcp",
                baseUrl = "http://127.0.0.1:${fakePlugin.address.port}",
                pages = listOf(ManifestUiPageSpec(id = "settings", title = "LLM API Settings")),
            )

            val client = DesktopPluginA2uiClient { bridge.gateway.baseUrl }
            val pages = client.listRegisteredPages()
            assertEquals(1, pages.size)
            assertEquals("llm-api-mcp", pages[0].pluginId)
            assertEquals("settings", pages[0].pages[0].id)

            val fetched = client.fetchPageRaw("llm-api-mcp", "settings").getOrThrow()
            assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(fetched))

            val updated = client.submitActionRaw(
                pluginId = "llm-api-mcp",
                event = A2uiActionEvent(
                    surfaceId = "cfg-1",
                    actionId = "save_settings",
                    dataModel = buildJsonObject { put("model", "qwen2.5:14b") },
                ),
            ).getOrThrow()
            assertTrue("Updated" in updated)
            assertIs<A2uiParseResult.Valid>(A2uiDocumentParser.parseRaw(updated))
        } finally {
            bridge.close()
            fakePlugin.stop(0)
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun bridgeCatalogDiscoversPluginsInsideConfiguredSearchDirs() {
        val dir = Files.createTempDirectory("tenon-desktop-catalog-scan-")
        val pluginDir = dir.resolve("plugins").resolve("demo-bot")
        Files.createDirectories(pluginDir)
        Files.writeString(
            pluginDir.resolve("manifest.json"),
            """{
                "pluginId": "demo-bot",
                "name": "Demo Bot",
                "version": "1.0.0",
                "entrypoint": "node src/main.ts",
                "bots": [{ "botId": "demo", "displayName": "Demo" }]
            }""",
            Charsets.UTF_8,
        )
        val bridge = DesktopBotHostBridge(
            hostNodeId = "desk-scan",
            dataDirectory = dir,
            appendToConversation = {},
            pluginSearchDirs = listOf(dir.resolve("plugins")),
        )
        try {
            val found = bridge.catalog.scanCatalog()
            assertEquals(1, found.size)
            assertEquals("demo-bot", found[0].pluginId)
            assertEquals("Demo Bot", found[0].name)
        } finally {
            bridge.close()
            dir.toFile().deleteRecursively()
        }
    }
}
