// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * Real 4-process coexistence & hot-swap end-to-end test:
 * Kotlin BotGatewayServer + ManagedPluginSupervisor boots:
 *   1. plugins/t3code-mcp (serverId="t3code")
 *   2. plugins/llm-api-mcp (serverId="fast-llm", configured live via A2UI settings page)
 *   3. plugins/team-bot (bound to BOTH "t3code" and "fast-llm")
 *
 * Verifies:
 * - Independent A2UI settings pages for both llm-api-mcp (URL/API key/model) and team-bot (role routing).
 * - Multi-runner coexistence (@chief -> fast-llm, @coder -> t3code).
 * - Live hot-swap of @coder from t3code -> fast-llm via team-bot's A2UI settings page with zero restarts.
 */
class MultiRunnerCoexistenceTest {

    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

    @Test
    fun t3codeMcpAndLlmApiMcpCoexistUnderTeamBotWithLiveA2uiSettingsAndHotSwap() {
        val repoRoot = findRepoRoot()
        val t3McpDir = File(repoRoot, "plugins/t3code-mcp").toPath()
        val llmApiDir = File(repoRoot, "plugins/llm-api-mcp").toPath()
        val teamBotDir = File(repoRoot, "plugins/team-bot").toPath()
        val dataRoot = Files.createTempDirectory("tenon-multirunner-e2e-")

        // Local loopback OpenAI-compatible mock server for llm-api-mcp.
        val openAiCalls = CopyOnWriteArrayList<String>()
        val fakeOpenAi = startFakeOpenAiServer(openAiCalls)
        val openAiBaseUrl = "http://127.0.0.1:${fakeOpenAi.address.port}/v1"

        // Deterministic fake `t3` CLI script for t3code-mcp.
        val fakeT3 = dataRoot.resolve("fake-t3.sh")
        Files.writeString(
            fakeT3,
            """
            #!/bin/sh
            if [ "${'$'}1" = "thread" ] && [ "${'$'}2" = "list" ]; then
              echo '[]'
              exit 0
            fi
            if [ "${'$'}1" = "thread" ] && [ "${'$'}2" = "start" ]; then
              cat >/dev/null
              echo '{"threadId":"t3-co-1","runId":"r-1","status":"completed","reply":"from-t3code-runner"}'
              exit 0
            fi
            if [ "${'$'}1" = "thread" ] && [ "${'$'}2" = "show" ]; then
              echo '{"thread":{"threadId":"t3-co-1","status":"completed","pendingRequestCount":0}}'
              exit 0
            fi
            echo '{}'
            exit 0
            """.trimIndent() + "\n",
            Charsets.UTF_8,
        )
        Files.setPosixFilePermissions(fakeT3, PosixFilePermissions.fromString("rwxr-xr-x"))

        val rolesFile = dataRoot.resolve("roles.json")
        Files.writeString(
            rolesFile,
            """{
                "maxHops": 4,
                "pollIntervalMs": 20,
                "turnTimeoutMs": 10000,
                "coordinatorBotId": "chief",
                "roles": {
                    "chief": { "displayName": "Chief", "runner": "fast-llm", "isolation": "none" },
                    "coder": { "displayName": "Coder", "runner": "t3code", "isolation": "worktree" },
                    "reviewer": { "displayName": "Reviewer", "runner": "t3code", "isolation": "none" }
                }
            }""",
            Charsets.UTF_8,
        )

        val registry = BotRegistry(hostNodeId = "desk-co")
        val grants = BotGrantPolicy(setOf("owner-phone"))
        val mcpHost = McpHostManager()
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()

        val chiefLatch = CountDownLatch(1)
        val coderT3Latch = CountDownLatch(1)
        val coderSwappedLatch = CountDownLatch(1)

        val sink = BotMessageSink { msg ->
            delivered += msg
            when {
                msg.botId == "chief" -> chiefLatch.countDown()
                msg.botId == "coder" && "from-t3code-runner" in msg.text -> coderT3Latch.countDown()
                msg.botId == "coder" && "from-llm-api-runner" in msg.text -> coderSwappedLatch.countDown()
            }
        }

        val bus = BotDeliveryBus(registry = registry, grantPolicy = grants, sink = sink)
        val gateway = BotGatewayServer(registry = registry, bus = bus, mcpHost = mcpHost).start()
        val supervisor = ManagedPluginSupervisor(
            registry = registry,
            mcpHost = mcpHost,
            dataRootDir = dataRoot.resolve("plugins-data"),
            controlUrlProvider = { gateway.baseUrl },
        )

        try {
            // 1. Boot both Runner MCP servers + team-bot bound to both runners.
            supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = t3McpDir,
                    mcpServerId = "t3code",
                    extraEnv = mapOf("T3_BIN" to fakeT3.toAbsolutePath().toString()),
                ),
            )
            supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = llmApiDir,
                    mcpServerId = "fast-llm",
                ),
            )
            supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = teamBotDir,
                    boundMcpServerIds = listOf("t3code", "fast-llm"),
                    extraEnv = mapOf("TEAM_BOT_ROLES_FILE" to rolesFile.toAbsolutePath().toString()),
                ),
            )

            // 2. Verify /v1/ui/pages exposes independent A2UI pages for both llm-api-mcp and team-bot.
            val pagesRes = http.send(
                HttpRequest.newBuilder().uri(URI.create("${gateway.baseUrl}/v1/ui/pages")).GET().build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, pagesRes.statusCode())
            assertTrue("llm-api-mcp" in pagesRes.body() && "team-bot" in pagesRes.body())

            // 3. Configure llm-api-mcp's Base URL, API key, and Model live through its A2UI settings page.
            val saveLlm = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/action?pluginId=llm-api-mcp"))
                    .header("Content-Type", "application/json")
                    .POST(
                        HttpRequest.BodyPublishers.ofString(
                            """{
                                "surfaceId":"llm-api-settings",
                                "actionId":"save_settings",
                                "dataModel":{
                                    "provider":"custom",
                                    "baseUrl":"$openAiBaseUrl",
                                    "model":"qwen2.5:14b",
                                    "apiKeyInput":"sk-live-secret-4321"
                                }
                            }""",
                            Charsets.UTF_8,
                        ),
                    )
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, saveLlm.statusCode())
            assertTrue("\"ok\":true" in saveLlm.body(), "unexpected save response: ${saveLlm.body()}")
            assertTrue("sk-live-secret-4321" !in saveLlm.body(), "API key must stay masked in UI response")

            val testConn = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/action?pluginId=llm-api-mcp"))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString("""{"actionId":"test_connection"}""", Charsets.UTF_8))
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, testConn.statusCode())
            assertTrue("\"ok\":true" in testConn.body() && "models listed" in testConn.body(), "unexpected test_connection response: ${testConn.body()}")

            // 4. Coexistence: @chief uses fast-llm (llm-api-mcp), @coder uses t3code (t3code-mcp).
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "co-1",
                        type = "message",
                        botId = "chief",
                        conversationId = "bot:desk-co:chief",
                        messageId = "m1",
                        senderId = "owner-phone",
                        text = "Hi chief",
                        ts = 1_700_000_100_000L,
                    ),
                ),
            )
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "co-2",
                        type = "message",
                        botId = "coder",
                        conversationId = "bot:desk-co:coder",
                        messageId = "m2",
                        senderId = "owner-phone",
                        text = "Explain quick sort",
                        ts = 1_700_000_101_000L,
                    ),
                ),
            )
            assertTrue(chiefLatch.await(15, TimeUnit.SECONDS), "expected chief reply from llm-api-mcp; delivered=$delivered")
            assertTrue(coderT3Latch.await(15, TimeUnit.SECONDS), "expected coder reply from t3code-mcp; delivered=$delivered")
            assertTrue(openAiCalls.any { it == "qwen2.5:14b" })

            // 5. Live hot-swap: switch @coder's runner from t3code -> fast-llm via team-bot's A2UI settings page.
            val hotSwap = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/action?pluginId=team-bot"))
                    .header("Content-Type", "application/json")
                    .POST(
                        HttpRequest.BodyPublishers.ofString(
                            """{
                                "surfaceId":"team-bot-settings",
                                "actionId":"save_settings",
                                "dataModel":{"role_coder_runner":"fast-llm"}
                            }""",
                            Charsets.UTF_8,
                        ),
                    )
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, hotSwap.statusCode())

            // Next message to @coder immediately runs on llm-api-mcp with zero restarts.
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "co-3",
                        type = "message",
                        botId = "coder",
                        conversationId = "bot:desk-co:coder",
                        messageId = "m3",
                        senderId = "owner-phone",
                        text = "Now answer from llm-api",
                        ts = 1_700_000_102_000L,
                    ),
                ),
            )
            assertTrue(
                coderSwappedLatch.await(15, TimeUnit.SECONDS),
                "expected coder reply from fast-llm after hot-swap; delivered=$delivered",
            )
        } finally {
            supervisor.close()
            gateway.close()
            fakeOpenAi.stop(0)
            dataRoot.toFile().deleteRecursively()
        }
    }

    private fun startFakeOpenAiServer(seenModels: CopyOnWriteArrayList<String>): HttpServer {
        val server = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        server.createContext("/v1/models") { ex ->
            val body = """{"data":[{"id":"qwen2.5:14b"}]}""".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.createContext("/v1/chat/completions") { ex ->
            val raw = ex.requestBody.readBytes().toString(Charsets.UTF_8)
            val reqObj = json.parseToJsonElement(raw).jsonObject
            val model = reqObj["model"]?.jsonPrimitive?.content.orEmpty()
            seenModels += model
            val hasSchema = reqObj["response_format"] != null
            val content = if (hasSchema) {
                """{"action":"direct_reply","reply":"chief-from-llm-api-runner"}"""
            } else {
                "from-llm-api-runner ($model)"
            }
            val resp = """{"choices":[{"message":{"role":"assistant","content":${Json.encodeToString(kotlinx.serialization.serializer<String>(), content)}}}]}"""
            val bytes = resp.toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        return server
    }

    private fun findRepoRoot(): File {
        var cur = File(System.getProperty("user.dir")).absoluteFile
        while (cur.parentFile != null) {
            if (File(cur, "settings.gradle.kts").isFile && File(cur, "plugins/llm-api-mcp").isDirectory) {
                return cur
            }
            cur = cur.parentFile
        }
        error("Could not locate repository root")
    }
}
