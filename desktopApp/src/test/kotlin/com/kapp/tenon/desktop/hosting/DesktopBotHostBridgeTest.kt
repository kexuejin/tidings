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

    @Test
    fun remoteBotStudioEnforcesTrustedOwnerAndRoundTripsCatalogAndRoleCreation() {
        val dir = Files.createTempDirectory("tenon-remote-studio-")
        val seenTokens = java.util.concurrent.CopyOnWriteArrayList<String>()
        val createdRoles = java.util.concurrent.CopyOnWriteArrayList<String>()

        val fakeTeamBot = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        fakeTeamBot.createContext("/ui/api/state") { ex ->
            seenTokens += ex.requestHeaders.getFirst("X-Tenon-UI-Token").orEmpty()
            val rolesJson = createdRoles.joinToString(",") { id ->
                """{"roleId":"$id","displayName":"Role $id","title":"Builder","provider":"codex","model":"gpt-5.4","isolation":"worktree"}"""
            }
            val body = """{
                "roles": [$rolesJson],
                "agentCatalog": [
                    {"key":"agent-cli::codex","runner":"agent-cli","provider":"codex","label":"Codex","models":[{"id":"gpt-5.4","label":"GPT-5.4"}]}
                ],
                "roleTemplates": [
                    {"templateId":"coder","name":"研发工程师","title":"Coder","description":"Full-stack dev","avatar":24,"category":"dev"}
                ]
            }""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        fakeTeamBot.createContext("/ui/action") { ex ->
            seenTokens += ex.requestHeaders.getFirst("X-Tenon-UI-Token").orEmpty()
            val raw = ex.requestBody.readBytes().toString(Charsets.UTF_8)
            val createdId = if ("apply_role_template:coder" in raw) "coder" else "fe-dev"
            createdRoles += createdId
            val resp = """{"ok":true,"notice":"created @$createdId","createdRoleId":"$createdId"}""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, resp.size.toLong())
            ex.responseBody.use { it.write(resp) }
        }
        fakeTeamBot.start()

        val bridge = DesktopBotHostBridge(
            hostNodeId = "desk-studio",
            dataDirectory = dir,
            appendToConversation = {},
            initialOwnerNodeIds = setOf("desk-studio", "owner-phone"),
        ).start(restoreEnabled = false)

        try {
            bridge.mcpHost.registerUiEndpoint(
                pluginId = "team-bot",
                baseUrl = "http://127.0.0.1:${fakeTeamBot.address.port}",
                uiToken = "tui_bridge_secret",
            )

            // 1. Untrusted peer is strictly denied with zero upstream calls.
            val denied = bridge.handleRemoteBotStudioRequest(
                fromNodeId = "stranger-phone",
                requestJson = com.kapp.tenon.domain.model.RemoteBotStudioCodec.encodeCatalogRequest(),
            )
            assertEquals(false, denied.ok)
            assertEquals(com.kapp.tenon.core.protocol.CodecInvoke.InvokeResultStates.DENIED, denied.status)
            assertTrue(seenTokens.isEmpty())

            // 2. Trusted owner fetches catalog with X-Tenon-UI-Token forwarded.
            val catReply = bridge.handleRemoteBotStudioRequest(
                fromNodeId = "owner-phone",
                requestJson = com.kapp.tenon.domain.model.RemoteBotStudioCodec.encodeCatalogRequest(),
            )
            assertTrue(catReply.ok)
            val (cat, _) = com.kapp.tenon.domain.model.RemoteBotStudioCodec.parseResultCard(catReply.card)
            assertEquals("desk-studio", cat?.hostNodeId)
            assertEquals(1, cat?.agents?.size)
            assertEquals(1, cat?.templates?.size)
            assertTrue(seenTokens.all { it == "tui_bridge_secret" })

            // 3. Trusted owner creates a custom role.
            val createReply = bridge.handleRemoteBotStudioRequest(
                fromNodeId = "owner-phone",
                requestJson = com.kapp.tenon.domain.model.RemoteBotStudioCodec.encodeCreateRoleRequest(
                    com.kapp.tenon.domain.model.RemoteBotCreateRoleDraft(
                        displayName = "Frontend Dev",
                        description = "Builds UI",
                        roleId = "fe-dev",
                        modelKey = "agent-cli::codex::gpt-5.4",
                    ),
                ),
            )
            assertTrue(createReply.ok)
            val (afterCreate, createdId) = com.kapp.tenon.domain.model.RemoteBotStudioCodec.parseResultCard(createReply.card)
            assertEquals("fe-dev", createdId)
            assertEquals(listOf("fe-dev"), afterCreate?.roles?.map { it.roleId })

            // 4. Trusted owner applies a role template with model override.
            val tplReply = bridge.handleRemoteBotStudioRequest(
                fromNodeId = "owner-phone",
                requestJson = com.kapp.tenon.domain.model.RemoteBotStudioCodec.encodeApplyTemplateRequest(
                    templateId = "coder",
                    modelKey = "agent-cli::codex::gpt-5.4",
                ),
            )
            assertTrue(tplReply.ok)
            val (afterTpl, tplCreatedId) = com.kapp.tenon.domain.model.RemoteBotStudioCodec.parseResultCard(tplReply.card)
            assertEquals("coder", tplCreatedId)
            assertEquals(listOf("fe-dev", "coder"), afterTpl?.roles?.map { it.roleId })

            // 5. Revoking owner-phone immediately denies subsequent studio requests.
            bridge.grants.replaceTrustedOwnerNodes(setOf("desk-studio"))
            val afterRevoke = bridge.handleRemoteBotStudioRequest(
                fromNodeId = "owner-phone",
                requestJson = com.kapp.tenon.domain.model.RemoteBotStudioCodec.encodeCatalogRequest(),
            )
            assertEquals(false, afterRevoke.ok)
            assertEquals(com.kapp.tenon.core.protocol.CodecInvoke.InvokeResultStates.DENIED, afterRevoke.status)
        } finally {
            bridge.close()
            fakeTeamBot.stop(0)
            dir.toFile().deleteRecursively()
        }
    }
}
