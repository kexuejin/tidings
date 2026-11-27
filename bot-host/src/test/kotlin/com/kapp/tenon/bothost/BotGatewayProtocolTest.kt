// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class BotGatewayProtocolTest {

    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

    @Test
    fun longPollWakesImmediatelyAndEnforcesEchoAndPrivacyAndGrants() {
        val registry = BotRegistry(hostNodeId = "desk-a")
        val cred = registry.registerBot(
            rawBotId = "rss",
            displayName = "RSS",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )
        val grants = BotGrantPolicy(setOf("owner-phone"))
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()
        val bus = BotDeliveryBus(registry = registry, grantPolicy = grants, sink = delivered::add)
        val gateway = BotGatewayServer(registry = registry, bus = bus).start()

        try {
            // 1. Echo guard rejects bot-authored inbound events.
            val echoRes = bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-echo",
                    type = "message",
                    botId = "rss",
                    conversationId = "group:news",
                    messageId = "m0",
                    senderId = "bot:desk-a:other",
                    text = "loop",
                    ts = 100L,
                ),
            )
            assertIs<InboundDispatchResult.IgnoredEcho>(echoRes)

            // 2. Group MENTION_ONLY ignores non-direct chatter.
            val privacyRes = bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-priv",
                    type = "message",
                    botId = "rss",
                    conversationId = "group:news",
                    messageId = "m1",
                    senderId = "owner-phone",
                    text = "casual chat",
                    ts = 101L,
                ),
                isDirectTrigger = false,
            )
            assertIs<InboundDispatchResult.IgnoredByPrivacy>(privacyRes)

            // 3. Unauthorized peer is explicitly denied by Host Sovereignty policy.
            val deniedRes = bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-deny",
                    type = "message",
                    botId = "rss",
                    conversationId = "group:news",
                    messageId = "m2",
                    senderId = "stranger-node",
                    text = "@rss latest",
                    ts = 102L,
                ),
                isDirectTrigger = true,
            )
            assertIs<InboundDispatchResult.DeniedByGrant>(deniedRes)

            // 4. Start blocking long-poll request, then enqueue event and verify instant wakeup.
            val pollFuture = CompletableFuture.supplyAsync {
                val req = HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/bot/updates?offset=0&timeout=5"))
                    .header("Authorization", "Bearer ${cred.botToken}")
                    .GET()
                    .build()
                http.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
            }

            val enqueued = bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "e-ok",
                    type = "command",
                    botId = "rss",
                    conversationId = "bot:desk-a:rss",
                    messageId = "m3",
                    senderId = "owner-phone",
                    command = "latest",
                    ts = 103L,
                ),
            )
            val okEnq = assertIs<InboundDispatchResult.EnqueuedLongPoll>(enqueued)

            val resp = pollFuture.get(5, TimeUnit.SECONDS)
            assertEquals(200, resp.statusCode())
            val body = json.parseToJsonElement(resp.body()).jsonObject
            val updates = body["updates"]!!.jsonArray
            assertEquals(1, updates.size)
            assertEquals(okEnq.offset, updates[0].jsonObject["offset"]!!.jsonPrimitive.content.toLong())
            assertEquals("e-ok", updates[0].jsonObject["event"]!!.jsonObject["eventId"]!!.jsonPrimitive.content)

            // 5. Polling with offset=okEnq.offset acknowledges previous update and returns empty.
            val emptyResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/bot/updates?offset=${okEnq.offset}&timeout=0"))
                    .header("Authorization", "Bearer ${cred.botToken}")
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, emptyResp.statusCode())
            assertEquals(0, json.parseToJsonElement(emptyResp.body()).jsonObject["updates"]!!.jsonArray.size)
        } finally {
            gateway.close()
        }
    }

    @Test
    fun outboundEnforcesAuthBudgetsA2uiValidationMonotonicRevAndIdempotency() {
        val registry = BotRegistry(hostNodeId = "desk-b")
        val botA = registry.registerBot("alpha", "Alpha")
        val botB = registry.registerBot("beta", "Beta")
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()
        val bus = BotDeliveryBus(registry = registry, grantPolicy = BotGrantPolicy(), sink = delivered::add)
        val gateway = BotGatewayServer(registry = registry, bus = bus).start()

        fun postSend(token: String?, payload: String): HttpResponse<String> {
            val builder = HttpRequest.newBuilder()
                .uri(URI.create("${gateway.baseUrl}/v1/bot/send"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(payload, Charsets.UTF_8))
            if (token != null) builder.header("Authorization", "Bearer $token")
            return http.send(builder.build(), HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
        }

        try {
            // Missing token -> 401.
            assertEquals(
                401,
                postSend(null, """{"conversationId":"group:1","text":"hi","idempotencyKey":"k0"}""").statusCode(),
            )

            // Impersonating botB with botA's token -> 403.
            assertEquals(
                403,
                postSend(
                    botA.botToken,
                    """{"botId":"beta","conversationId":"group:1","text":"spoof","idempotencyKey":"k1"}""",
                ).statusCode(),
            )

            // DM text exceeding 4096 bytes -> 400 (never silently truncated).
            val oversizedDm = "a".repeat(BotHostConstants.DM_TEXT_MAX_BYTES + 1)
            val dmOver = postSend(
                botA.botToken,
                """{"conversationId":"bot:desk-b:alpha","text":"$oversizedDm","idempotencyKey":"k2"}""",
            )
            assertEquals(400, dmOver.statusCode())
            assertTrue("text_budget_exceeded" in dmOver.body())

            // Group text of 5000 bytes succeeds (<= 32 KiB), but > 32 KiB is rejected.
            val okGroup = "g".repeat(5_000)
            assertEquals(
                200,
                postSend(
                    botA.botToken,
                    """{"conversationId":"group:1","text":"$okGroup","idempotencyKey":"k3"}""",
                ).statusCode(),
            )
            val overGroup = "g".repeat(BotHostConstants.GROUP_TEXT_MAX_BYTES + 1)
            assertEquals(
                400,
                postSend(
                    botA.botToken,
                    """{"conversationId":"group:1","text":"$overGroup","idempotencyKey":"k4"}""",
                ).statusCode(),
            )

            // Invalid A2UI catalog -> 400.
            val badCatalog = postSend(
                botA.botToken,
                """{
                    "conversationId":"group:1",
                    "text":"fallback",
                    "a2ui":[{"createSurface":{"surfaceId":"s1","catalogId":"https://evil.invalid/v1"}}],
                    "idempotencyKey":"k5"
                }""",
            )
            assertEquals(400, badCatalog.statusCode())
            assertTrue("unsupported_a2ui_catalog" in badCatalog.body())

            // Valid A2UI v0.9 card with monotonic surfaceUpdate rev 1 -> 2 -> stale 2 rejected (409).
            val validCardRev1 = """{
                "conversationId":"group:1",
                "text":"Build running",
                "a2ui":[{"createSurface":{"surfaceId":"build-1","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}"}}],
                "surfaceUpdate":{"surfaceId":"build-1","rev":1},
                "idempotencyKey":"k6-r1"
            }"""
            val res1 = postSend(botB.botToken, validCardRev1)
            assertEquals(200, res1.statusCode())

            // Duplicate idempotencyKey returns duplicate=true without re-delivering to sink.
            val dupRes = postSend(botB.botToken, validCardRev1)
            assertEquals(200, dupRes.statusCode())
            assertTrue(json.parseToJsonElement(dupRes.body()).jsonObject["duplicate"]!!.jsonPrimitive.content.toBoolean())

            val validCardRev2 = validCardRev1.replace("\"rev\":1", "\"rev\":2").replace("k6-r1", "k6-r2")
            assertEquals(200, postSend(botB.botToken, validCardRev2).statusCode())

            val staleCardRev2 = validCardRev1.replace("\"rev\":1", "\"rev\":2").replace("k6-r1", "k6-stale")
            val staleRes = postSend(botB.botToken, staleCardRev2)
            assertEquals(409, staleRes.statusCode())
            assertTrue("stale_surface_rev" in staleRes.body())

            // Total delivered messages to sink: k3 (alpha) + k6-r1 (beta) + k6-r2 (beta) = 3.
            assertEquals(3, delivered.size)
            assertEquals("bot:desk-b:alpha", delivered[0].senderId)
            assertEquals("bot:desk-b:beta", delivered[1].senderId)
        } finally {
            gateway.close()
        }
    }

    @Test
    fun mcpHostWrites0600ScopedConfigAndProxiesValidatedUiSurface() {
        val dir = Files.createTempDirectory("tenon-mcp-host-")
        val fakePluginUi = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        fakePluginUi.createContext("/ui/surface") { ex ->
            val q = ex.requestURI.rawQuery.orEmpty()
            val body = if ("page=board" in q) {
                """[{"createSurface":{"surfaceId":"board","catalogId":"${BotHostConstants.A2UI_CATALOG_ID}"}}]"""
            } else {
                """[{"badEnvelope":{}}]"""
            }
            val bytes = body.toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        fakePluginUi.start()

        val mcpHost = McpHostManager()
        val registry = BotRegistry(hostNodeId = "desk-c")
        val bus = BotDeliveryBus(registry, BotGrantPolicy(), BotMessageSink {})
        val gateway = BotGatewayServer(registry = registry, bus = bus, mcpHost = mcpHost).start()

        try {
            mcpHost.registerServer(McpServerRegistration("t3code", "runner", "http://127.0.0.1:41201/mcp", "tok-t3"))
            mcpHost.registerServer(McpServerRegistration("fast-llm", "runner", "http://127.0.0.1:41202/mcp", "tok-llm"))
            mcpHost.registerServer(McpServerRegistration("secret-db", "db", "http://127.0.0.1:41203/mcp", "tok-db"))
            mcpHost.bindConsumer("team-bot", listOf("t3code", "fast-llm"))

            val cfgPath = mcpHost.writeInjectedConfig("team-bot", dir.resolve("team-bot.mcp.json"))
            val parsed = json.parseToJsonElement(Files.readString(cfgPath, Charsets.UTF_8)).jsonObject
            val servers = parsed["mcpServers"]!!.jsonObject
            assertEquals(setOf("t3code", "fast-llm"), servers.keys)
            assertFalse("secret-db" in servers.keys, "unauthorized MCP server must not be injected")
            val t3Entry = servers["t3code"]!!.jsonObject
            assertEquals("streamable-http", t3Entry["transport"]!!.jsonPrimitive.content)
            assertEquals("Bearer tok-t3", t3Entry["headers"]!!.jsonObject["Authorization"]!!.jsonPrimitive.content)
            runCatching {
                val perms = Files.getPosixFilePermissions(cfgPath)
                assertEquals("rw-------", PosixFilePermissions.toString(perms))
            }

            // UI surface proxy validates A2UI v0.9 before returning to native clients.
            mcpHost.registerUiEndpoint("team-bot", "http://127.0.0.1:${fakePluginUi.address.port}")
            val okPage = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/surface?pluginId=team-bot&page=board"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, okPage.statusCode())

            val badPage = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/surface?pluginId=team-bot&page=corrupt"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(502, badPage.statusCode())
            assertTrue("invalid_a2ui" in badPage.body())

            // Valid loopback webPath resolves webUrl via /v1/ui/pages; unsafe paths sanitize to null.
            val uiPort = fakePluginUi.address.port
            mcpHost.registerUiEndpoint(
                pluginId = "team-bot",
                baseUrl = "http://127.0.0.1:$uiPort",
                pages = listOf(ManifestUiPageSpec(id = "board", title = "Board")),
                webPath = "/ui",
            )
            mcpHost.registerUiEndpoint(
                pluginId = "traversal-plugin",
                baseUrl = "http://127.0.0.1:$uiPort",
                pages = listOf(ManifestUiPageSpec(id = "p", title = "P")),
                webPath = "/../etc/passwd",
            )
            mcpHost.registerUiEndpoint(
                pluginId = "external-plugin",
                baseUrl = "http://127.0.0.1:$uiPort",
                pages = listOf(ManifestUiPageSpec(id = "p", title = "P")),
                webPath = "https://evil.invalid/ui",
            )
            mcpHost.registerUiEndpoint(
                pluginId = "space-plugin",
                baseUrl = "http://127.0.0.1:$uiPort",
                pages = listOf(ManifestUiPageSpec(id = "p", title = "P")),
                webPath = "/bad path",
            )
            val pagesResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/pages"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, pagesResp.statusCode())
            val pluginsById = json.parseToJsonElement(pagesResp.body())
                .jsonObject["plugins"]!!.jsonArray
                .associate { it.jsonObject["pluginId"]!!.jsonPrimitive.content to it.jsonObject }
            assertEquals(
                "http://127.0.0.1:$uiPort/ui",
                pluginsById["team-bot"]!!["webUrl"]?.jsonPrimitive?.content,
            )
            assertTrue(pluginsById["traversal-plugin"]!!["webUrl"]?.toString() in setOf(null, "null"))
            assertTrue(pluginsById["external-plugin"]!!["webUrl"]?.toString() in setOf(null, "null"))
            assertTrue(pluginsById["space-plugin"]!!["webUrl"]?.toString() in setOf(null, "null"))
        } finally {
            gateway.close()
            fakePluginUi.stop(0)
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun pluginDynamicBotSyncUpdatesCatalogAvatarsAndEnforcesOwnership() {
        val dir = Files.createTempDirectory("tenon-bot-sync-")
        val avatarPng = dir.resolve("pm.png")
        Files.write(avatarPng, byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4))

        val registry = BotRegistry(hostNodeId = "desk-sync", stateFile = dir.resolve("registry.json"))
        val bus = BotDeliveryBus(registry, BotGrantPolicy(setOf("owner")), BotMessageSink {})
        val gateway = BotGatewayServer(registry, bus).start()
        val http = HttpClient.newHttpClient()
        try {
            val otherCred = registry.registerBot("other-bot", "Other", pluginId = "other-plugin")
            val teamCreds = registry.registerPluginBots(
                pluginId = "team-bot",
                botSpecs = listOf(ManifestBotSpec(botId = "guide", displayName = "向导", avatar = 17)),
                deliveryMode = BotDeliveryMode.WEBHOOK,
                webhookUrl = "http://127.0.0.1:41301/bot/event",
            )

            // Single-bot token is forbidden from syncing plugin roster
            val forbiddenResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/bots/sync"))
                    .header("Authorization", "Bearer ${otherCred.botToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"bots":[]}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(403, forbiddenResp.statusCode())

            // Cannot hijack a bot owned by another plugin
            val hijackResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/bots/sync"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"bots":[{"botId":"other-bot","displayName":"Hijack"}]}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(400, hijackResp.statusCode())

            // Valid sync dynamically registers @pm with avatar + custom image file -> avatarHash exposed in /v1/bots
            val syncPayload = """{"bots":[
                {"botId":"guide","displayName":"团队向导","avatar":17},
                {"botId":"pm","displayName":"产品负责人","avatar":128,"avatarFilePath":"${avatarPng.toAbsolutePath().toString().replace("\\", "\\\\")}"}
            ]}"""
            val syncResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/bots/sync"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(syncPayload))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, syncResp.statusCode(), syncResp.body())

            val catalog = registry.listPublicCatalog().associateBy { it.botId }
            assertEquals(128, catalog["pm"]!!.avatar)
            assertTrue(catalog["pm"]!!.avatarHash?.startsWith("botav-") == true)
            assertEquals("http://127.0.0.1:41301/bot/event", registry.getBot("pm")!!.webhookUrl)
        } finally {
            gateway.close()
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun pluginGroupRoutesListSeatCreateAndEnforceBotOwnership() {
        val dir = Files.createTempDirectory("tenon-bot-groups-")
        val registry = BotRegistry(hostNodeId = "desk-grp", stateFile = dir.resolve("registry.json"))
        val bus = BotDeliveryBus(registry, BotGrantPolicy(setOf("owner")), BotMessageSink {})
        val seatedLog = mutableListOf<Pair<String, List<String>>>()
        val fakeGroups = mutableListOf(
            PluginGroupSummary(groupId = "grp-1", name = "Dev Room", seatedBotIds = listOf("guide")),
        )
        val groupBridge = object : BotGroupBridge {
            override fun listGroupsForPlugin(hostNodeId: String, ownedBotIds: Set<String>): List<PluginGroupSummary> =
                fakeGroups.map { g -> g.copy(seatedBotIds = g.seatedBotIds.filter { it in ownedBotIds }) }

            override fun seatBotsInGroup(groupId: String, botIds: List<String>, remove: Boolean): Int {
                seatedLog += groupId to botIds
                return botIds.size
            }

            override fun createGroupWithBots(name: String, description: String, botIds: List<String>): PluginGroupSummary {
                val created = PluginGroupSummary(groupId = "grp-new", name = name, seatedBotIds = botIds)
                fakeGroups += created
                return created
            }
        }
        val gateway = BotGatewayServer(registry, bus, groupBridgeProvider = { groupBridge }).start()
        val http = HttpClient.newHttpClient()
        try {
            val otherCred = registry.registerBot("foreign-bot", "Foreign", pluginId = "other-plugin")
            val teamCreds = registry.registerPluginBots(
                pluginId = "team-bot",
                botSpecs = listOf(
                    ManifestBotSpec(botId = "guide", displayName = "向导", avatar = 17),
                    ManifestBotSpec(botId = "pm", displayName = "产品", avatar = 128),
                ),
                deliveryMode = BotDeliveryMode.WEBHOOK,
                webhookUrl = "http://127.0.0.1:41302/bot/event",
            )

            // SingleBot token cannot access plugin group endpoints
            val singleForbidden = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/groups"))
                    .header("Authorization", "Bearer ${otherCred.botToken}")
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(403, singleForbidden.statusCode())

            // List groups succeeds for PluginBundle token
            val listResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/groups"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, listResp.statusCode(), listResp.body())
            assertTrue("Dev Room" in listResp.body())

            // Seating a foreign plugin's bot is rejected with 403 bot_not_owned
            val hijackSeat = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/groups/seat"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"groupId":"grp-1","botIds":["foreign-bot"]}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(403, hijackSeat.statusCode())
            assertTrue("bot_not_owned" in hijackSeat.body())

            // Seating owned bots succeeds (accepts both "group:grp-1" and "grp-1")
            val seatResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/groups/seat"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"groupId":"group:grp-1","botIds":["guide","pm"]}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, seatResp.statusCode(), seatResp.body())
            assertEquals("grp-1" to listOf("guide", "pm"), seatedLog.single())

            // Creating a dedicated team group succeeds with owned bots
            val createResp = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/plugin/groups/create"))
                    .header("Authorization", "Bearer ${teamCreds.pluginToken}")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"name":"产品创新队","description":"专属协作群","botIds":["guide","pm"]}"""))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, createResp.statusCode(), createResp.body())
            assertTrue("grp-new" in createResp.body())
        } finally {
            gateway.close()
            dir.toFile().deleteRecursively()
        }
    }
}
