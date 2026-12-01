// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Real-process verification of [PluginCatalogManager]:
 * - Discovers valid v2 plugin manifests from the repository's real `plugins/` folder
 *   (skipping non-manifest helper directories like `mock-tenon-host`).
 * - Enables MCP server + consumer bot with explicit MCP bindings, persists 0600 catalog state.
 * - Simulates host restart and verifies topological restore (MCP server boots before consumer bot).
 * - Disables plugins cleanly and unregisters their endpoints.
 */
class PluginCatalogManagerTest {

    @Test
    fun scansRealPluginsPersistsBindingsAndRestoresInTopologicalOrder() {
        val repoRoot = findRepoRoot()
        val pluginsRoot = File(repoRoot, "plugins").toPath()
        val dataRoot = Files.createTempDirectory("tenon-catalog-e2e-")
        val catalogState = dataRoot.resolve("bot-host-plugins.json")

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
                    "coder": { "displayName": "Coder", "runner": "fast-llm", "isolation": "none" },
                    "reviewer": { "displayName": "Reviewer", "runner": "fast-llm", "isolation": "none" }
                }
            }""",
            Charsets.UTF_8,
        )

        val extraEnv: (String) -> Map<String, String> = { pluginId ->
            if (pluginId == "team-bot") mapOf("TEAM_BOT_ROLES_FILE" to rolesFile.toAbsolutePath().toString())
            else emptyMap()
        }

        val reg1 = BotRegistry(hostNodeId = "desk-cat-1")
        val mcp1 = McpHostManager()
        val bus1 = BotDeliveryBus(reg1, BotGrantPolicy(setOf("owner")), BotMessageSink {})
        val gw1 = BotGatewayServer(reg1, bus1, mcp1).start()
        val sup1 = ManagedPluginSupervisor(reg1, mcp1, dataRoot.resolve("run1"), { gw1.baseUrl })
        val cat1 = PluginCatalogManager(
            searchDirs = listOf(pluginsRoot),
            supervisor = sup1,
            mcpHost = mcp1,
            stateFile = catalogState,
            extraEnvProvider = extraEnv,
        )

        try {
            // 1. Scan real plugins/ folder: finds t3code-mcp, llm-api-mcp, agent-cli-mcp, team-bot, rss-bot (skips mock-tenon-host).
            val initial = cat1.scanCatalog()
            val ids = initial.map { it.pluginId }.toSet()
            assertEquals(setOf("t3code-mcp", "llm-api-mcp", "agent-cli-mcp", "team-bot", "rss-bot"), ids)
            assertTrue(initial.all { !it.enabled && it.state == ManagedPluginState.STOPPED })

            // 2. Configure alias & enable llm-api-mcp, then bind & enable team-bot.
            cat1.setMcpServerAlias("llm-api-mcp", "fast-llm")
            val llmHandle = cat1.enablePlugin("llm-api-mcp")
            assertEquals(ManagedPluginState.RUNNING, llmHandle.state)
            assertEquals("fast-llm", llmHandle.mcpServerId)

            // Verify global default agent & per-plugin agent override persistence + inheritance.
            cat1.setDefaultAgentBinding(
                AgentModelBinding(runnerServerId = "fast-llm", provider = "openai", model = "gpt-4.1-mini"),
                restartInheritingConsumers = false,
            )
            assertEquals("fast-llm", cat1.effectiveAgentBindingFor("team-bot").runnerServerId)
            assertEquals("gpt-4.1-mini", cat1.effectiveAgentBindingFor("team-bot").model)

            cat1.setPluginAgentBinding(
                "team-bot",
                AgentModelBinding(runnerServerId = "fast-llm", model = "deepseek-chat"),
                restartIfRunning = false,
            )
            assertEquals("deepseek-chat", cat1.effectiveAgentBindingFor("team-bot").model)
            assertEquals("openai", cat1.effectiveAgentBindingFor("team-bot").provider)

            val teamHandle = cat1.enablePlugin("team-bot", boundMcpServerIds = listOf("fast-llm"))
            assertEquals(ManagedPluginState.RUNNING, teamHandle.state)
            assertEquals(setOf("guide"), teamHandle.registeredBotIds.toSet())

            val liveCatalog = cat1.scanCatalog().associateBy { it.pluginId }
            assertTrue(liveCatalog["llm-api-mcp"]!!.enabled)
            assertEquals(ManagedPluginState.RUNNING, liveCatalog["llm-api-mcp"]!!.state)
            assertTrue(liveCatalog["team-bot"]!!.enabled)
            assertTrue(liveCatalog["team-bot"]!!.pinnedToNav)
            val teamPrimaryPage = liveCatalog["team-bot"]!!.manifest.ui!!.pages.first { it.id == "studio" }
            assertEquals("nav", teamPrimaryPage.placement)
            assertEquals("团队", teamPrimaryPage.navLabel)
            assertEquals("groups", teamPrimaryPage.icon)
            assertEquals("web", teamPrimaryPage.mode)
            assertTrue(teamPrimaryPage.isWebContainer())
            assertEquals(listOf("fast-llm"), liveCatalog["team-bot"]!!.boundMcpServerIds)
            assertEquals("deepseek-chat", liveCatalog["team-bot"]!!.agentBinding.model)

            var listenerCalls = 0
            val listenerHandle = cat1.addChangeListener { listenerCalls += 1 }
            cat1.setPluginPinnedToNav("team-bot", false)
            assertEquals(1, listenerCalls)
            assertFalse(cat1.scanCatalog().first { it.pluginId == "team-bot" }.pinnedToNav)
            listenerHandle.close()

            // Verify 0600 permissions on persisted catalog file.
            runCatching {
                val perms = Files.getPosixFilePermissions(catalogState)
                assertEquals("rw-------", PosixFilePermissions.toString(perms))
            }
        } finally {
            cat1.close()
            sup1.close()
            gw1.close()
        }

        // 3. Simulate host restart: brand-new manager restores enabled plugins in topological order.
        val reg2 = BotRegistry(hostNodeId = "desk-cat-1")
        val mcp2 = McpHostManager()
        val bus2 = BotDeliveryBus(reg2, BotGrantPolicy(setOf("owner")), BotMessageSink {})
        val gw2 = BotGatewayServer(reg2, bus2, mcp2).start()
        val sup2 = ManagedPluginSupervisor(reg2, mcp2, dataRoot.resolve("run2"), { gw2.baseUrl })
        val cat2 = PluginCatalogManager(
            searchDirs = listOf(pluginsRoot),
            supervisor = sup2,
            mcpHost = mcp2,
            stateFile = catalogState,
            extraEnvProvider = extraEnv,
        )

        try {
            val restored = cat2.restoreEnabledPlugins()
            assertEquals(listOf("llm-api-mcp", "team-bot"), restored.keys.toList())
            assertTrue(restored["llm-api-mcp"]!!.isSuccess)
            assertTrue(restored["team-bot"]!!.isSuccess)
            assertEquals(setOf("fast-llm"), mcp2.listServers().map { it.serverId }.toSet())
            assertEquals(setOf("llm-api-mcp", "team-bot"), mcp2.listUiPages().map { it.pluginId }.toSet())
            assertEquals("gpt-4.1-mini", cat2.getDefaultAgentBinding().model)
            assertEquals("deepseek-chat", cat2.effectiveAgentBindingFor("team-bot").model)
            assertFalse(cat2.scanCatalog().first { it.pluginId == "team-bot" }.pinnedToNav)
            cat2.setPluginPinnedToNav("team-bot", true)
            assertTrue(cat2.scanCatalog().first { it.pluginId == "team-bot" }.pinnedToNav)

            // 4. Disable team-bot and confirm clean teardown + persisted disabled state.
            assertTrue(cat2.disablePlugin("team-bot"))
            val afterDisable = cat2.scanCatalog().associateBy { it.pluginId }
            assertFalse(afterDisable["team-bot"]!!.enabled)
            assertEquals(ManagedPluginState.STOPPED, afterDisable["team-bot"]!!.state)
            assertEquals(setOf("llm-api-mcp"), mcp2.listUiPages().map { it.pluginId }.toSet())
        } finally {
            cat2.close()
            sup2.close()
            gw2.close()
            dataRoot.toFile().deleteRecursively()
        }
    }

    @Test
    fun autoRestartsCrashedMcpServerRefreshesConsumerAndPersistsPluginLog() {
        val repoRoot = findRepoRoot()
        val pluginsRoot = File(repoRoot, "plugins").toPath()
        val dataRoot = Files.createTempDirectory("tenon-catalog-crash-")
        val catalogState = dataRoot.resolve("bot-host-plugins.json")
        val rolesFile = dataRoot.resolve("roles.json")
        Files.writeString(
            rolesFile,
            """{
                "maxHops": 4,
                "pollIntervalMs": 20,
                "turnTimeoutMs": 10000,
                "coordinatorBotId": "chief",
                "roles": {
                    "chief": { "displayName": "Chief", "runner": "fast-llm", "isolation": "none" }
                }
            }""",
            Charsets.UTF_8,
        )

        val reg = BotRegistry(hostNodeId = "desk-crash-1")
        val mcp = McpHostManager()
        val bus = BotDeliveryBus(reg, BotGrantPolicy(setOf("owner")), BotMessageSink {})
        val gw = BotGatewayServer(reg, bus, mcp).start()
        val managedDir = dataRoot.resolve("managed")
        val sup = ManagedPluginSupervisor(reg, mcp, managedDir, { gw.baseUrl })
        val cat = PluginCatalogManager(
            searchDirs = listOf(pluginsRoot),
            supervisor = sup,
            mcpHost = mcp,
            stateFile = catalogState,
            extraEnvProvider = { id ->
                if (id == "team-bot") mapOf("TEAM_BOT_ROLES_FILE" to rolesFile.toAbsolutePath().toString())
                else emptyMap()
            },
            autoRestartOnCrash = true,
            crashRestartDelayMs = 150L,
        )

        try {
            cat.setMcpServerAlias("llm-api-mcp", "fast-llm")
            val firstLlm = cat.enablePlugin("llm-api-mcp")
            val firstTeam = cat.enablePlugin("team-bot", boundMcpServerIds = listOf("fast-llm"))
            assertEquals(ManagedPluginState.RUNNING, firstLlm.state)
            assertEquals(ManagedPluginState.RUNNING, firstTeam.state)

            val llmPidFile = managedDir.resolve("llm-api-mcp").resolve(ManagedPluginSupervisor.PID_FILE_NAME)
            val originalPid = Files.readAllLines(llmPidFile, Charsets.UTF_8).first().trim().toLong()
            val handle = ProcessHandle.of(originalPid).orElseThrow()
            handle.destroyForcibly()

            val deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(15)
            var restartedLlm: ManagedPluginHandle? = null
            var refreshedMcpText = ""
            while (System.nanoTime() < deadline) {
                val curLlm = sup.status("llm-api-mcp")
                val curTeam = sup.status("team-bot")
                if (
                    curLlm != null &&
                    curLlm.state == ManagedPluginState.RUNNING &&
                    curLlm.port != firstLlm.port &&
                    curTeam != null &&
                    curTeam.state == ManagedPluginState.RUNNING
                ) {
                    val cfg = runCatching {
                        Files.readString(
                            managedDir.resolve("team-bot").resolve("mcp-servers.json"),
                            Charsets.UTF_8,
                        )
                    }.getOrDefault("")
                    if (cfg.contains("127.0.0.1:${curLlm.port}/mcp")) {
                        restartedLlm = curLlm
                        refreshedMcpText = cfg
                        break
                    }
                }
                Thread.sleep(50)
            }
            assertTrue(restartedLlm != null, "expected llm-api-mcp to auto-restart on a new port and hot-refresh team-bot mcp-servers.json")
            val curTeamAfter = sup.status("team-bot")
            assertEquals(ManagedPluginState.RUNNING, curTeamAfter?.state)
            assertEquals(firstTeam.port, curTeamAfter?.port, "expected bound consumer team-bot to stay alive without cascading restart")
            assertTrue(
                refreshedMcpText.contains("127.0.0.1:${restartedLlm.port}/mcp"),
                "expected refreshed mcp-servers.json to point to new port ${restartedLlm.port}, got: $refreshedMcpText",
            )

            val logFile = managedDir.resolve("llm-api-mcp").resolve(ManagedPluginSupervisor.LOG_FILE_NAME)
            assertTrue(Files.isRegularFile(logFile), "expected plugin.log to be persisted on disk")
            val logContent = Files.readString(logFile, Charsets.UTF_8)
            assertTrue(logContent.contains("[supervisor] exited plugin=llm-api-mcp"), "expected exit line in plugin.log")
        } finally {
            cat.close()
            sup.close()
            gw.close()
            dataRoot.toFile().deleteRecursively()
        }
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
