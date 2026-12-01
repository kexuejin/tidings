// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Verifies:
 * 1. [BotMessageRouter] pure IM routing (1:1 DM, foreign-host guard, @mentions, slash command
 *    ownership, reply-to-bot attribution, group privacy, and echo guard).
 * 2. Non-agent touchstone: real Node.js `plugins/rss-bot` (zero LLM, zero MCP) running under
 *    Kotlin `:bot-host` with A2UI subscription settings page and A2UI v0.9 digest card output.
 */
class BotRouterAndNonAgentTouchstoneTest {

    @Test
    fun routerHandlesDmForeignHostMentionsCommandsRepliesPrivacyAndEcho() {
        val registry = BotRegistry(hostNodeId = "desk-r")
        registry.registerBot(
            rawBotId = "rss",
            displayName = "RSS",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
            commands = listOf(BotCommandSpec("latest", "Fetch latest")),
        )
        registry.registerBot(
            rawBotId = "chief",
            displayName = "Chief",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
            commands = listOf(BotCommandSpec("bots", "List bots")),
        )
        registry.registerBot(
            rawBotId = "logger",
            displayName = "Logger",
            privacyMode = BotPrivacyMode.ALL_MESSAGES,
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )

        val grants = BotGrantPolicy(setOf("owner-phone"))
        val bus = BotDeliveryBus(registry, grants, BotMessageSink {})
        val router = BotMessageRouter(registry, bus)

        // 1. Echo guard: bot-authored message produces zero dispatches.
        assertTrue(
            router.route(
                IncomingChatMessage(
                    conversationId = "group:dev",
                    messageId = "m0",
                    senderNodeId = "bot:desk-r:chief",
                    text = "@rss /latest",
                    groupBotIds = setOf("rss", "chief", "logger"),
                    ts = 100L,
                ),
            ).isEmpty(),
        )

        // 2. Foreign-host DM is ignored locally (belongs to another P2P host).
        assertTrue(
            router.route(
                IncomingChatMessage(
                    conversationId = "bot:other-machine:rss",
                    messageId = "m1",
                    senderNodeId = "owner-phone",
                    text = "/latest",
                    ts = 101L,
                ),
            ).isEmpty(),
        )

        // 3. 1:1 DM to local bot parses slash command cleanly with no @ needed.
        val dm = router.route(
            IncomingChatMessage(
                conversationId = "bot:desk-r:rss",
                messageId = "m2",
                senderNodeId = "owner-phone",
                text = "/latest",
                ts = 102L,
            ),
        )
        assertEquals(1, dm.size)
        assertEquals("rss", dm[0].botId)
        assertIs<InboundDispatchResult.EnqueuedLongPoll>(dm[0].result)
        val dmPolled = bus.pollUpdates(setOf("rss"), afterOffset = 0, timeoutMs = 0)
        assertEquals("command", dmPolled.single().event.type)
        assertEquals("latest", dmPolled.single().event.command)

        // 4. Group slash command routes to declaring owner (`latest` -> rss) + ALL_MESSAGES logger.
        val cmdRouted = router.route(
            IncomingChatMessage(
                conversationId = "group:dev",
                messageId = "m3",
                senderNodeId = "owner-phone",
                text = "/latest",
                groupBotIds = setOf("rss", "chief", "logger"),
                ts = 103L,
            ),
        )
        assertEquals(setOf("rss", "logger"), cmdRouted.map { it.botId }.toSet())

        // 5. Group reply to a bot's message routes back to that bot without explicit @.
        val replyRouted = router.route(
            IncomingChatMessage(
                conversationId = "group:dev",
                messageId = "m4",
                senderNodeId = "owner-phone",
                text = "thanks!",
                replyToMessageId = "prev-1",
                replyToSenderId = "bot:desk-r:chief",
                groupBotIds = setOf("rss", "chief"),
                ts = 104L,
            ),
        )
        assertEquals(listOf("chief"), replyRouted.map { it.botId })

        // 6. Group multi-@mention routes to both mentioned bots and strips leading mention.
        val multiRouted = router.route(
            IncomingChatMessage(
                conversationId = "group:dev",
                messageId = "m5",
                senderNodeId = "owner-phone",
                text = "@chief @rss status check",
                groupBotIds = setOf("rss", "chief"),
                ts = 105L,
            ),
        )
        assertEquals(setOf("chief", "rss"), multiRouted.map { it.botId }.toSet())
    }

    @Test
    fun nonAgentTouchstoneRssBotRunsZeroMcpAndEmitsValidatedA2uiDigestCard() {
        val repoRoot = findRepoRoot()
        val rssBotDir = File(repoRoot, "plugins/rss-bot").toPath()
        val dataRoot = Files.createTempDirectory("tenon-rss-touchstone-")

        val fakeFeed = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        fakeFeed.createContext("/feed.xml") { ex ->
            val xml = """<?xml version="1.0"?><rss version="2.0"><channel>
                <item><title>Pure Bot Base Verified</title><link>https://tenon.app/rss-1</link></item>
            </channel></rss>""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/rss+xml")
            ex.sendResponseHeaders(200, xml.size.toLong())
            ex.responseBody.use { it.write(xml) }
        }
        fakeFeed.start()
        val feedUrl = "http://127.0.0.1:${fakeFeed.address.port}/feed.xml"

        val registry = BotRegistry(hostNodeId = "desk-rss")
        val grants = BotGrantPolicy(setOf("owner-phone"))
        val mcpHost = McpHostManager()
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()
        val digestLatch = CountDownLatch(1)

        val sink = BotMessageSink { msg ->
            delivered += msg
            if (msg.a2ui != null) digestLatch.countDown()
        }
        val bus = BotDeliveryBus(registry, grants, sink)
        val router = BotMessageRouter(registry, bus)
        val gateway = BotGatewayServer(registry, bus, mcpHost).start()
        val supervisor = ManagedPluginSupervisor(registry, mcpHost, dataRoot, { gateway.baseUrl })
        val http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

        try {
            val handle = supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = rssBotDir,
                    extraEnv = mapOf("RSS_BOT_ALLOW_PRIVATE_URLS" to "1"),
                ),
            )
            assertEquals(ManagedPluginState.RUNNING, handle.state)
            assertEquals(listOf("rss"), handle.registeredBotIds)
            assertTrue(mcpHost.listServers().isEmpty(), "rss-bot requires zero MCP servers")

            // 1. Add feed through rss-bot's independent A2UI settings page.
            val addRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/action?pluginId=rss-bot"))
                    .header("Content-Type", "application/json")
                    .POST(
                        HttpRequest.BodyPublishers.ofString(
                            """{"surfaceId":"rss-settings-page","actionId":"add_feed","dataModel":{"newFeedUrl":"$feedUrl","newFeedName":"Tenon"}}""",
                            Charsets.UTF_8,
                        ),
                    )
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, addRes.statusCode())
            assertTrue("Tenon" in addRes.body() && "\"ok\":true" in addRes.body())

            // 2. Send `/latest` in a group via BotMessageRouter -> rss-bot emits validated A2UI digest card.
            val routed = router.route(
                IncomingChatMessage(
                    conversationId = "group:reading",
                    messageId = "u-rss-1",
                    senderNodeId = "owner-phone",
                    text = "/latest",
                    groupBotIds = setOf("rss"),
                    ts = 1_700_000_200_000L,
                ),
            )
            assertEquals(1, routed.size)
            assertIs<InboundDispatchResult.DeliveredWebhook>(routed[0].result)
            assertTrue(digestLatch.await(15, TimeUnit.SECONDS), "expected A2UI digest card; delivered=$delivered")

            val cardMsg = delivered.first { it.a2ui != null }
            assertEquals("bot:desk-rss:rss", cardMsg.senderId)
            assertTrue("Pure Bot Base Verified" in cardMsg.text)
            assertNotNull(cardMsg.a2ui)
            assertEquals(1L, cardMsg.surfaceUpdate?.rev)
        } finally {
            supervisor.close()
            gateway.close()
            fakeFeed.stop(0)
            dataRoot.toFile().deleteRecursively()
        }
    }

    @Test
    fun localizedDisplayNameMentionRoutesAndStripsCleanly() {
        val registry = BotRegistry(hostNodeId = "desk-cn")
        registry.registerBot(
            rawBotId = "chief",
            displayName = "统筹路由",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )
        registry.registerBot(
            rawBotId = "coder",
            displayName = "开发实现",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )
        val grants = BotGrantPolicy(initialOwnerNodeIds = setOf("owner-1"))
        val bus = BotDeliveryBus(registry, grants, BotMessageSink { })
        val router = BotMessageRouter(registry, bus)

        val routed = router.route(
            IncomingChatMessage(
                conversationId = "group:delivery",
                messageId = "m-cn-2",
                senderNodeId = "owner-1",
                text = "@开发实现 请修一下登录按钮",
                groupBotIds = setOf("chief", "coder"),
                ts = 1_700_000_000_100L,
            ),
        )
        assertEquals(listOf("coder"), routed.map { it.botId })
        val updates = bus.pollUpdates(setOf("coder"), afterOffset = 0L, timeoutMs = 0L)
        assertEquals(1, updates.size)
        assertEquals("请修一下登录按钮", updates[0].event.text)
    }

    @Test
    fun structuredMentionsRouteExactHostAndBareAmbiguousMentionRefusesDualHostCollision() {
        val registry = BotRegistry(hostNodeId = "mac-a")
        registry.registerBot(
            rawBotId = "dev",
            displayName = "开发助手",
            privacyMode = BotPrivacyMode.MENTION_ONLY,
            deliveryMode = BotDeliveryMode.LONG_POLL,
        )
        val grants = BotGrantPolicy(initialOwnerNodeIds = setOf("owner-phone"))
        val bus = BotDeliveryBus(registry, grants, BotMessageSink { })
        val router = BotMessageRouter(registry, bus)
        val multiHosts = mapOf("dev" to setOf("mac-a", "mac-b"))

        // 1. Structured mention targeting mac-b must NOT wake mac-a's same-named bot.
        val otherHostRouted = router.route(
            IncomingChatMessage(
                conversationId = "group:eng",
                messageId = "m-other",
                senderNodeId = "owner-phone",
                text = "@dev check status",
                groupBotIds = setOf("dev"),
                mentions = listOf("bot:mac-b:dev"),
                groupBotHostsByBotId = multiHosts,
                ts = 200L,
            ),
        )
        assertTrue(otherHostRouted.isEmpty(), "mac-a must stay silent when structured mention targets mac-b")

        // 2. Structured mention targeting mac-a routes cleanly to mac-a's dev.
        val exactHostRouted = router.route(
            IncomingChatMessage(
                conversationId = "group:eng",
                messageId = "m-exact",
                senderNodeId = "owner-phone",
                text = "@dev check status",
                groupBotIds = setOf("dev"),
                mentions = listOf("bot:mac-a:dev"),
                groupBotHostsByBotId = multiHosts,
                ts = 201L,
            ),
        )
        assertEquals(listOf("dev"), exactHostRouted.map { it.botId })

        // 3. Bare @dev with no structured mentions in a multi-host colliding group refuses to run.
        val ambiguousBare = router.route(
            IncomingChatMessage(
                conversationId = "group:eng",
                messageId = "m-ambig",
                senderNodeId = "owner-phone",
                text = "@dev check status",
                groupBotIds = setOf("dev"),
                mentions = emptyList(),
                groupBotHostsByBotId = multiHosts,
                ts = 202L,
            ),
        )
        assertTrue(ambiguousBare.isEmpty(), "ambiguous bare @dev across multiple hosts must not collide")

        // 4. Bare @dev when only one host owns dev in the group still works normally.
        val uniqueBare = router.route(
            IncomingChatMessage(
                conversationId = "group:eng",
                messageId = "m-uniq",
                senderNodeId = "owner-phone",
                text = "@dev check status",
                groupBotIds = setOf("dev"),
                mentions = emptyList(),
                groupBotHostsByBotId = mapOf("dev" to setOf("mac-a")),
                ts = 203L,
            ),
        )
        assertEquals(listOf("dev"), uniqueBare.map { it.botId })
    }

    private fun findRepoRoot(): File {
        var cur = File(".").canonicalFile
        while (cur.parentFile != null) {
            if (File(cur, "settings.gradle.kts").isFile && File(cur, "plugins/rss-bot").isDirectory) {
                return cur
            }
            cur = cur.parentFile
        }
        error("Could not locate repository root")
    }
}
