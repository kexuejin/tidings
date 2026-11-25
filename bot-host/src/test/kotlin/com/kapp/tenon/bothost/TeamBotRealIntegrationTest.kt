// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Real cross-process end-to-end integration test:
 * Real Kotlin :bot-host (BotGatewayServer + BotRegistry + McpHostManager)
 *   <-> Real Node.js plugins/team-bot process
 *   <-> Loopback MCP Runner Server (implementing the 5 vendor-neutral runner_* tools).
 *
 * Proves that team-bot works against the real Kotlin pure Bot host with zero code changes,
 * supports scratch (no-directory) DM chat without /use, and completes multi-role handoffs.
 */
class TeamBotRealIntegrationTest {

    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

    @Test
    fun realTeamBotProcessConnectsToKotlinBotHostForScratchDmAndPipeline() {
        val repoRoot = findRepoRoot()
        val teamBotDir = File(repoRoot, "plugins/team-bot")
        assertTrue(File(teamBotDir, "src/main.ts").isFile, "plugins/team-bot/src/main.ts must exist")

        val nodeBin = resolveNodeBinary()
        val workDir = Files.createTempDirectory("tenon-bothost-e2e-")

        val openedSessionArgs = CopyOnWriteArrayList<JsonObject>()
        val mcpToken = "runner-secret-token"
        val mcpServer = startFakeRunnerMcpServer(mcpToken, openedSessionArgs)
        val mcpPort = mcpServer.address.port

        val teamBotPort = findFreeLoopbackPort()
        val teamBotWebhookUrl = "http://127.0.0.1:$teamBotPort/bot/event"

        val registry = BotRegistry(hostNodeId = "desktop-real")
        val creds = registry.registerPluginBots(
            pluginId = "team-bot",
            botSpecs = listOf(
                ManifestBotSpec(botId = "chief", displayName = "Chief"),
                ManifestBotSpec(botId = "coder", displayName = "Coder"),
                ManifestBotSpec(botId = "reviewer", displayName = "Reviewer"),
            ),
            deliveryMode = BotDeliveryMode.WEBHOOK,
            webhookUrl = teamBotWebhookUrl,
        )

        val grants = BotGrantPolicy(setOf("owner-phone"))
        val received = CopyOnWriteArrayList<BotDeliveredMessage>()
        val dmLatch = CountDownLatch(1)
        val pipeLatch = CountDownLatch(4) // chief ack + coder summary + reviewer verdict + chief close

        val sink = BotMessageSink { msg ->
            received += msg
            if (msg.conversationId == "bot:desktop-real:coder") {
                dmLatch.countDown()
            } else if (msg.conversationId == "group:dev") {
                pipeLatch.countDown()
            }
        }

        val mcpHost = McpHostManager()
        mcpHost.registerServer(
            McpServerRegistration(
                serverId = "t3code",
                profile = "runner",
                url = "http://127.0.0.1:$mcpPort/mcp",
                token = mcpToken,
            ),
        )
        mcpHost.bindConsumer("team-bot", listOf("t3code"))
        val injectedMcpFile = mcpHost.writeInjectedConfig("team-bot", workDir.resolve("mcp.json"))

        val bus = BotDeliveryBus(registry = registry, grantPolicy = grants, sink = sink)
        val gateway = BotGatewayServer(registry = registry, bus = bus, mcpHost = mcpHost).start()

        val rolesFile = workDir.resolve("roles.json")
        Files.writeString(
            rolesFile,
            """{
                "maxHops": 4,
                "pollIntervalMs": 20,
                "turnTimeoutMs": 10000,
                "coordinatorBotId": "chief",
                "roles": {
                    "chief": { "displayName": "Chief", "runner": "t3code", "isolation": "none" },
                    "coder": { "displayName": "Coder", "runner": "t3code", "isolation": "worktree" },
                    "reviewer": { "displayName": "Reviewer", "runner": "t3code", "isolation": "none" }
                }
            }""",
            Charsets.UTF_8,
        )

        val procBuilder = ProcessBuilder(nodeBin, "src/main.ts")
            .directory(teamBotDir)
            .redirectErrorStream(true)
        procBuilder.environment().apply {
            put("TEAM_BOT_HOST", "127.0.0.1")
            put("TEAM_BOT_PORT", teamBotPort.toString())
            put("TEAM_BOT_DB", workDir.resolve("team-bot.sqlite").toString())
            put("TEAM_BOT_ROLES_FILE", rolesFile.toString())
            put("TENON_MCP_CONFIG_FILE", injectedMcpFile.toString())
            put("TENON_CONTROL_URL", gateway.baseUrl)
            put("TENON_PLUGIN_TOKEN", creds.pluginToken)
        }
        val process = procBuilder.start()
        val procLogs = StringBuilder()
        val logThread = Thread {
            process.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                reader.lineSequence().forEach { line -> procLogs.appendLine(line) }
            }
        }.apply { isDaemon = true; start() }

        try {
            waitForHealthz("http://127.0.0.1:$teamBotPort/healthz", process, procLogs)

            // 1. 1:1 DM directly to @coder WITHOUT /use -> runs in scratch mode with no project bound.
            val dmDispatch = bus.dispatchInbound(
                BotInboundEvent(
                    eventId = "evt-dm-1",
                    type = "message",
                    botId = "coder",
                    conversationId = "bot:desktop-real:coder",
                    messageId = "u-dm-1",
                    senderId = "owner-phone",
                    text = "Explain Raft leader election",
                    ts = 1_700_000_001_000L,
                ),
            )
            assertIs<InboundDispatchResult.DeliveredWebhook>(dmDispatch)
            assertTrue(dmLatch.await(15, TimeUnit.SECONDS), "expected DM reply from real team-bot. logs:\n$procLogs")

            val dmMsg = received.first { it.conversationId == "bot:desktop-real:coder" }
            assertEquals("bot:desktop-real:coder", dmMsg.senderId)
            assertTrue(dmMsg.text.contains("coder-reply"), "unexpected DM reply: ${dmMsg.text}")
            assertNull(openedSessionArgs.first()["project"], "scratch DM must omit 'project'")

            // 2. Group workflow: /use /repo/demo -> @chief orchestrates coder -> reviewer -> close.
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "evt-grp-use",
                        type = "command",
                        botId = "chief",
                        conversationId = "group:dev",
                        messageId = "u-g-0",
                        senderId = "owner-phone",
                        command = "use",
                        args = listOf("/repo/demo"),
                        ts = 1_700_000_002_000L,
                    ),
                ),
            )
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "evt-grp-task",
                        type = "message",
                        botId = "chief",
                        conversationId = "group:dev",
                        messageId = "u-g-1",
                        senderId = "owner-phone",
                        text = "Add subtract function",
                        ts = 1_700_000_003_000L,
                    ),
                ),
            )
            assertTrue(
                pipeLatch.await(15, TimeUnit.SECONDS),
                "expected multi-role pipeline messages from real team-bot. received=$received logs:\n$procLogs",
            )

            val groupSpeakers = received.filter { it.conversationId == "group:dev" }.map { it.senderId }.toSet()
            assertTrue("bot:desktop-real:chief" in groupSpeakers)
            assertTrue("bot:desktop-real:coder" in groupSpeakers)
            assertTrue("bot:desktop-real:reviewer" in groupSpeakers)
        } finally {
            process.destroyForcibly()
            process.waitFor(5, TimeUnit.SECONDS)
            logThread.join(1_000)
            gateway.close()
            mcpServer.stop(0)
            workDir.toFile().deleteRecursively()
        }
    }

    private fun startFakeRunnerMcpServer(
        expectedToken: String,
        openedSessionArgs: CopyOnWriteArrayList<JsonObject>,
    ): HttpServer {
        val seq = AtomicInteger(0)
        val jobs = java.util.concurrent.ConcurrentHashMap<String, JsonObject>()
        val server = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
        server.createContext("/mcp") { ex ->
            val auth = ex.requestHeaders.getFirst("Authorization")
            if (auth != "Bearer $expectedToken") {
                val err = """{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"unauthorized"}}"""
                val b = err.toByteArray(Charsets.UTF_8)
                ex.sendResponseHeaders(401, b.size.toLong())
                ex.responseBody.use { it.write(b) }
                return@createContext
            }
            val raw = ex.requestBody.readBytes().toString(Charsets.UTF_8)
            val rpc = json.parseToJsonElement(raw).jsonObject
            val id = rpc["id"] ?: JsonPrimitive(1)
            val method = rpc["method"]?.jsonPrimitive?.content.orEmpty()
            val params = rpc["params"]?.jsonObject

            val structured: JsonObject = when (method) {
                "tools/call" -> {
                    val tool = params?.get("name")?.jsonPrimitive?.content.orEmpty()
                    val args = params?.get("arguments")?.jsonObject ?: buildJsonObject {}
                    when (tool) {
                        "runner_open_session" -> {
                            openedSessionArgs += args
                            val sid = "s-${seq.incrementAndGet()}"
                            buildJsonObject { put("sessionId", sid) }
                        }
                        "runner_start_turn" -> {
                            val jid = "j-${seq.incrementAndGet()}"
                            val prompt = args["prompt"]?.jsonPrimitive?.content.orEmpty()
                            val hasSchema = args["outputSchema"] != null
                            val snap = when {
                                hasSchema && "Available specialist roles:" in prompt -> buildJsonObject {
                                    put("status", "done")
                                    put("text", "Routing to pipeline")
                                    put(
                                        "structuredOutput",
                                        buildJsonObject {
                                            put("action", "pipeline")
                                            put("reply", "Accepted for pipeline")
                                            put("task_prompt", "Implement subtract()")
                                        },
                                    )
                                }
                                hasSchema -> buildJsonObject {
                                    put("status", "done")
                                    put("text", "Review passed")
                                    put(
                                        "structuredOutput",
                                        buildJsonObject {
                                            put("verdict", "PASS")
                                            put("summary", "All checks passed")
                                        },
                                    )
                                }
                                else -> buildJsonObject {
                                    put("status", "done")
                                    put("text", "coder-reply: done")
                                    put("branch", "feat-subtract")
                                }
                            }
                            jobs[jid] = snap
                            buildJsonObject {
                                put("jobId", jid)
                                put("status", "running")
                            }
                        }
                        "runner_poll_job" -> {
                            val jid = args["jobId"]?.jsonPrimitive?.content.orEmpty()
                            jobs[jid] ?: buildJsonObject { put("status", "failed"); put("error", "missing job") }
                        }
                        else -> buildJsonObject { put("ok", true) }
                    }
                }
                else -> buildJsonObject { put("ok", true) }
            }

            val response = buildJsonObject {
                put("jsonrpc", "2.0")
                put("id", id)
                put(
                    "result",
                    buildJsonObject {
                        put("structuredContent", structured)
                        put("isError", false)
                    },
                )
            }
            val bytes = response.toString().toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "application/json")
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        return server
    }

    private fun waitForHealthz(url: String, process: Process, logs: StringBuilder) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (System.nanoTime() < deadline) {
            if (!process.isAlive) {
                error("team-bot exited prematurely (code=${process.exitValue()}). logs:\n$logs")
            }
            val ok = runCatching {
                val res = http.send(
                    HttpRequest.newBuilder().uri(URI.create(url)).timeout(Duration.ofMillis(500)).GET().build(),
                    HttpResponse.BodyHandlers.discarding(),
                )
                res.statusCode() == 200
            }.getOrDefault(false)
            if (ok) return
            LockSupportWait.parkMillis(40)
        }
        error("timed out waiting for $url. logs:\n$logs")
    }

    private fun findFreeLoopbackPort(): Int =
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private fun findRepoRoot(): File {
        var cur = File(System.getProperty("user.dir")).absoluteFile
        while (cur.parentFile != null) {
            if (File(cur, "settings.gradle.kts").isFile && File(cur, "plugins/team-bot").isDirectory) {
                return cur
            }
            cur = cur.parentFile
        }
        error("Could not locate repository root containing plugins/team-bot")
    }

    private fun resolveNodeBinary(): String =
        System.getenv("NODE_BIN")?.takeIf { it.isNotBlank() } ?: "node"

    private object LockSupportWait {
        fun parkMillis(ms: Long) {
            java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(ms))
        }
    }
}
