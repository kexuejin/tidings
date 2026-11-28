// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import java.io.File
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
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Full real-process supervisor test:
 * ManagedPluginSupervisor starts BOTH real Node.js plugins (`t3code-mcp` + `team-bot`)
 * directly from their manifest.json files, wires 0600 MCP config + tokens, and runs
 * `/bots` and a scratch (no-directory) DM end-to-end through Kotlin BotGatewayServer.
 */
class ManagedPluginSupervisorTest {

    @Test
    fun supervisorBootsRealT3codeMcpAndTeamBotAndCompletesScratchTurn() {
        val repoRoot = findRepoRoot()
        val t3McpDir = File(repoRoot, "plugins/t3code-mcp").toPath()
        val teamBotDir = File(repoRoot, "plugins/team-bot").toPath()
        val dataRoot = Files.createTempDirectory("tenon-supervisor-e2e-")

        // Deterministic fake `t3` CLI script so the test never depends on external network/LLM state.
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
              echo '{"threadId":"t3-sup-1","runId":"r-1","status":"completed","reply":"scratch-ok-from-supervised-stack"}'
              exit 0
            fi
            if [ "${'$'}1" = "thread" ] && [ "${'$'}2" = "show" ]; then
              echo '{"thread":{"threadId":"t3-sup-1","status":"completed","link":"https://app.t3.codes/threads/e/t3-sup-1","pendingRequestCount":0}}'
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
                    "chief": { "displayName": "Chief", "runner": "t3code", "isolation": "none" },
                    "coder": { "displayName": "Coder", "runner": "t3code", "isolation": "worktree" },
                    "reviewer": { "displayName": "Reviewer", "runner": "t3code", "isolation": "none" }
                }
            }""",
            Charsets.UTF_8,
        )

        val registry = BotRegistry(hostNodeId = "desk-sup")
        val grants = BotGrantPolicy(setOf("owner-phone"))
        val mcpHost = McpHostManager()
        val delivered = CopyOnWriteArrayList<BotDeliveredMessage>()
        val botsCmdLatch = CountDownLatch(1)
        val dmLatch = CountDownLatch(1)

        val sink = BotMessageSink { msg ->
            delivered += msg
            if (msg.conversationId == "group:ops") botsCmdLatch.countDown()
            if (msg.conversationId == "bot:desk-sup:coder") dmLatch.countDown()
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
            // 1. Boot real t3code-mcp directly from plugins/t3code-mcp/manifest.json.
            val t3Handle = supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = t3McpDir,
                    mcpServerId = "t3code",
                    extraEnv = mapOf("T3_BIN" to fakeT3.toAbsolutePath().toString()),
                ),
            )
            assertEquals(ManagedPluginState.RUNNING, t3Handle.state)
            assertEquals("t3code", t3Handle.mcpServerId)
            assertEquals(1, mcpHost.listServers().size)

            // 2. Boot real team-bot directly from plugins/team-bot/manifest.json bound to "t3code".
            val teamHandle = supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = teamBotDir,
                    boundMcpServerIds = listOf("t3code"),
                    extraEnv = mapOf("TEAM_BOT_ROLES_FILE" to rolesFile.toAbsolutePath().toString()),
                ),
            )
            assertEquals(ManagedPluginState.RUNNING, teamHandle.state)
            assertEquals(setOf("guide"), teamHandle.registeredBotIds.toSet())
            // Wait for team-bot startup POST /v1/plugin/bots/sync to dynamically register seeded roles.
            val syncDeadlineNanos = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (System.nanoTime() < syncDeadlineNanos && registry.getBot("coder") == null) {
                Thread.sleep(50)
            }
            assertEquals(
                setOf("guide", "chief", "coder", "reviewer"),
                registry.listPublicCatalog().filter { it.pluginId == "team-bot" }.map { it.botId }.toSet(),
            )

            // 3. Dispatch /bots command and verify live MCP health check reports t3code [online].
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "sup-evt-1",
                        type = "command",
                        botId = "chief",
                        conversationId = "group:ops",
                        messageId = "m-1",
                        senderId = "owner-phone",
                        command = "bots",
                        ts = 1_700_000_010_000L,
                    ),
                ),
            )
            assertTrue(botsCmdLatch.await(15, TimeUnit.SECONDS), "expected /bots reply; delivered=$delivered")
            val botsReply = delivered.first { it.conversationId == "group:ops" }
            assertTrue("[online]" in botsReply.text, "expected t3code runner [online], got: ${botsReply.text}")

            // 4. Dispatch 1:1 DM to @coder WITHOUT /use -> full 3-process scratch round-trip.
            assertIs<InboundDispatchResult.DeliveredWebhook>(
                bus.dispatchInbound(
                    BotInboundEvent(
                        eventId = "sup-evt-2",
                        type = "message",
                        botId = "coder",
                        conversationId = "bot:desk-sup:coder",
                        messageId = "m-2",
                        senderId = "owner-phone",
                        text = "Hello without binding a directory",
                        ts = 1_700_000_011_000L,
                    ),
                ),
            )
            assertTrue(dmLatch.await(15, TimeUnit.SECONDS), "expected scratch DM reply; delivered=$delivered")
            val dmReply = delivered.first { it.conversationId == "bot:desk-sup:coder" }
            assertEquals("bot:desk-sup:coder", dmReply.senderId)
            assertTrue(
                "scratch-ok-from-supervised-stack" in dmReply.text,
                "unexpected DM reply: ${dmReply.text}",
            )

            // 5. Verify A2UI plugin pages catalog, board/settings fetch, and live save_settings action.
            val http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()
            val pagesRes = http.send(
                HttpRequest.newBuilder().uri(URI.create("${gateway.baseUrl}/v1/ui/pages")).GET().build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, pagesRes.statusCode())
            assertTrue("board" in pagesRes.body() && "studio" in pagesRes.body(), "unexpected pages: ${pagesRes.body()}")

            val boardRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/surface?pluginId=team-bot&page=board"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, boardRes.statusCode())
            assertTrue("team-bot-board" in boardRes.body(), "unexpected board surface: ${boardRes.body()}")

            val studioRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/surface?pluginId=team-bot&page=studio"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, studioRes.statusCode())
            assertTrue("team-bot-studio" in studioRes.body(), "unexpected studio surface: ${studioRes.body()}")

            val saveRes = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/action?pluginId=team-bot"))
                    .header("Content-Type", "application/json")
                    .POST(
                        HttpRequest.BodyPublishers.ofString(
                            """{
                                "surfaceId":"team-bot-settings",
                                "actionId":"save_settings",
                                "dataModel":{"maxHops":"6","role_coder_model":"gpt-5-codex"}
                            }""",
                            Charsets.UTF_8,
                        ),
                    )
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, saveRes.statusCode())
            assertTrue("\"ok\":true" in saveRes.body(), "unexpected save response: ${saveRes.body()}")
            val persistedRoles = Files.readString(rolesFile, Charsets.UTF_8)
            assertTrue("gpt-5-codex" in persistedRoles && "\"maxHops\": 6" in persistedRoles)

            // 6. Clean shutdown stops all plugins and unregisters MCP servers.
            supervisor.stopAll()
            assertNull(supervisor.status("t3code-mcp"))
            assertNull(supervisor.status("team-bot"))
            assertTrue(mcpHost.listServers().isEmpty())
        } finally {
            supervisor.close()
            gateway.close()
            dataRoot.toFile().deleteRecursively()
        }
    }

    @Test
    fun supervisorWritesPidFileCleansUpOrphansAndProtectsPluginUiWithToken() {
        val repoRoot = findRepoRoot()
        val agentCliDir = File(repoRoot, "plugins/agent-cli-mcp").toPath()
        val dataRoot = Files.createTempDirectory("tenon-sup-hardening-")

        val registry = BotRegistry(hostNodeId = "desk-sec")
        val grants = BotGrantPolicy(setOf("owner-1"))
        val mcpHost = McpHostManager()
        val bus = BotDeliveryBus(registry, grants, BotMessageSink { })
        val gateway = BotGatewayServer(registry, bus, mcpHost).start()
        val supervisor = ManagedPluginSupervisor(registry, mcpHost, dataRoot, { gateway.baseUrl })
        val http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

        var orphan: Process? = null
        try {
            // 1. Seed a real orphaned child process + process.pid and verify cleanupOrphans() kills it.
            orphan = ProcessBuilder("sleep", "30").start()
            val orphanDir = dataRoot.resolve("stale-orphan")
            Files.createDirectories(orphanDir)
            val startMs = orphan.toHandle().info().startInstant().map { it.toEpochMilli() }.orElse(-1L)
            val pidBody = if (startMs >= 0L) "${orphan.pid()}\n$startMs\n" else "${orphan.pid()}\n"
            Files.writeString(orphanDir.resolve(ManagedPluginSupervisor.PID_FILE_NAME), pidBody, Charsets.UTF_8)

            val cleaned = supervisor.cleanupOrphans()
            assertEquals(1, cleaned, "expected 1 orphan process to be cleaned up")
            assertTrue(!orphan.isAlive, "orphan process must be terminated")
            assertTrue(!Files.exists(orphanDir.resolve(ManagedPluginSupervisor.PID_FILE_NAME)))

            // 2. Start agent-cli-mcp -> verify process.pid created, direct unauthenticated /ui/api/state is 401,
            //    and minted uiToken + gateway proxy both succeed.
            val handle = supervisor.startPlugin(PluginLaunchOptions(pluginDir = agentCliDir))
            val pidFile = dataRoot.resolve("agent-cli-mcp").resolve(ManagedPluginSupervisor.PID_FILE_NAME)
            assertTrue(Files.isRegularFile(pidFile), "running plugin must have process.pid")

            val uiToken = mcpHost.resolveUiToken("agent-cli-mcp")
            assertTrue(!uiToken.isNullOrBlank(), "supervisor must mint TENON_UI_TOKEN for UI plugins")

            val unauth = http.send(
                HttpRequest.newBuilder().uri(URI.create("http://127.0.0.1:${handle.port}/ui/api/state")).GET().build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(401, unauth.statusCode(), "direct unauthenticated /ui/api/state must be rejected")

            val authed = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("http://127.0.0.1:${handle.port}/ui/api/state"))
                    .header("X-Tenon-UI-Token", uiToken)
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, authed.statusCode(), "authenticated /ui/api/state must succeed")

            val viaGateway = http.send(
                HttpRequest.newBuilder()
                    .uri(URI.create("${gateway.baseUrl}/v1/ui/surface?pluginId=agent-cli-mcp&page=config"))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofString(Charsets.UTF_8),
            )
            assertEquals(200, viaGateway.statusCode(), "gateway /v1/ui/surface proxy must forward X-Tenon-UI-Token")

            // 3. Stopping plugin removes process.pid and unregisters uiToken.
            assertTrue(supervisor.stopPlugin("agent-cli-mcp"))
            assertTrue(!Files.exists(pidFile), "stopPlugin must remove process.pid")
            assertNull(mcpHost.resolveUiToken("agent-cli-mcp"))
        } finally {
            runCatching { orphan?.destroyForcibly() }
            supervisor.close()
            gateway.close()
            dataRoot.toFile().deleteRecursively()
        }
    }

    private fun findRepoRoot(): File {
        var cur = File(System.getProperty("user.dir")).absoluteFile
        while (cur.parentFile != null) {
            if (File(cur, "settings.gradle.kts").isFile && File(cur, "plugins/t3code-mcp").isDirectory) {
                return cur
            }
            cur = cur.parentFile
        }
        error("Could not locate repository root")
    }
}
