// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * End-to-end verification of the Telegram-BotFather manual registration flow:
 * 1. Admin routes fail-closed (403) when adminToken is not configured, and 401 on wrong token.
 * 2. POST /v1/admin/bots mints a standalone long-poll bot token.
 * 3. External standalone script `plugins/examples/long-poll-echo-bot.ts` (zero plugin folder,
 *    zero inbound listening port) connects via GET /v1/bot/updates and replies via POST /v1/bot/send.
 * 4. POST /v1/admin/bots/rotate immediately invalidates the old token (401 -> script exits cleanly)
 *    and POST /v1/admin/bots/revoke removes the bot.
 */
class BotFatherLongPollE2eTest {

    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

    @Test
    fun adminRoutesFailClosedWhenDisabledAndDriveStandaloneLongPollScript() {
        val repoRoot = findRepoRoot()
        val scriptFile = File(repoRoot, "plugins/examples/long-poll-echo-bot.ts")
        assertTrue(scriptFile.isFile, "long-poll-echo-bot.ts must exist")

        // 1. Gateway with no adminToken refuses /v1/admin/bots with 403.
        val closedReg = BotRegistry("desk-closed")
        val closedGw = BotGatewayServer(closedReg, BotDeliveryBus(closedReg, BotGrantPolicy(), BotMessageSink {})).start()
        try {
            val res = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${closedGw.baseUrl}/v1/admin/bots"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"botId":"echo"}""", Charsets.UTF_8))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(403, res.statusCode())
        } finally {
            closedGw.close()
        }

        // 2. Gateway with adminToken mints bot, runs real external long-poll script, rotates & revokes.
        val adminSecret = "adm-secret-999"
        val registry = BotRegistry("desk-bf")
        val grants = BotGrantPolicy(setOf("owner-phone"))
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()
        val twoRepliesLatch = CountDownLatch(2)
        val bus = BotDeliveryBus(registry, grants, BotMessageSink { msg ->
            delivered += msg
            twoRepliesLatch.countDown()
        })
        val router = BotMessageRouter(registry, bus)
        val gateway = BotGatewayServer(registry, bus, adminToken = adminSecret).start()

        var proc: Process? = null
        try {
            // Wrong admin token -> 401.
            val badAuth = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/admin/bots"))
                    .header("Authorization", "Bearer wrong")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"botId":"echo"}""", Charsets.UTF_8))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(401, badAuth.statusCode())

            // Valid BotFather create -> mints botToken.
            val createRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/admin/bots"))
                    .header("Authorization", "Bearer $adminSecret")
                    .header("Content-Type", "application/json")
                    .POST(
                        HttpRequest.BodyPublishers.ofString(
                            """{"botId":"echo","displayName":"Echo","commands":[{"name":"ping","description":"Ping"}]}""",
                            Charsets.UTF_8,
                        ),
                    )
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, createRes.statusCode())
            val createdJson = json.parseToJsonElement(createRes.body()).jsonObject
            val botToken = createdJson["botToken"]!!.jsonPrimitive.content
            assertEquals("bot:desk-bf:echo", createdJson["senderId"]!!.jsonPrimitive.content)

            // Launch standalone external long-poll script.
            val pb = ProcessBuilder("node", scriptFile.absolutePath)
                .directory(repoRoot)
                .redirectErrorStream(true)
            pb.environment().apply {
                put("TENON_CONTROL_URL", gateway.baseUrl)
                put("TENON_BOT_TOKEN", botToken)
            }
            proc = pb.start()

            // Send 1:1 DM `/ping` + group `@echo hello long poll`.
            router.route(
                IncomingChatMessage(
                    conversationId = "bot:desk-bf:echo",
                    messageId = "u1",
                    senderNodeId = "owner-phone",
                    text = "/ping",
                    ts = 1_700_000_300_000L,
                ),
            )
            router.route(
                IncomingChatMessage(
                    conversationId = "group:demo",
                    messageId = "u2",
                    senderNodeId = "owner-phone",
                    text = "@echo hello long poll",
                    groupBotIds = setOf("echo"),
                    ts = 1_700_000_301_000L,
                ),
            )

            assertTrue(twoRepliesLatch.await(15, TimeUnit.SECONDS), "expected 2 long-poll replies; delivered=$delivered")
            val texts = delivered.map { it.text }.toSet()
            assertTrue("pong:/ping" in texts, "missing DM command reply: $texts")
            assertTrue("echo:hello long poll" in texts, "missing group mention reply: $texts")

            // Rotate token -> old token fails with 401 and external script exits cleanly with code 2.
            val rotateRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/admin/bots/rotate"))
                    .header("Authorization", "Bearer $adminSecret")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"botId":"echo"}""", Charsets.UTF_8))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, rotateRes.statusCode())
            assertTrue(proc.waitFor(10, TimeUnit.SECONDS), "external script should exit on 401 after token rotation")
            assertEquals(2, proc.exitValue())

            // Revoke bot -> removed from registry.
            val revokeRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/admin/bots/revoke"))
                    .header("Authorization", "Bearer $adminSecret")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"botId":"echo"}""", Charsets.UTF_8))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, revokeRes.statusCode())
            assertTrue(registry.getBot("echo") == null)
        } finally {
            proc?.destroyForcibly()
            gateway.close()
        }
    }

    private fun findRepoRoot(): File {
        var cur = File(System.getProperty("user.dir")).absoluteFile
        while (cur.parentFile != null) {
            if (File(cur, "settings.gradle.kts").isFile && File(cur, "plugins/examples").isDirectory) {
                return cur
            }
            cur = cur.parentFile
        }
        error("Could not locate repository root")
    }
}
