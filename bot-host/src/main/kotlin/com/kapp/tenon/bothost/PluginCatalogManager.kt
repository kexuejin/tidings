// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

/**
 * Optional preferred Agent Runner / Provider / Model selection.
 * Blank fields mean "inherit default" (plugin -> global default -> runner default).
 */
@Serializable
public data class AgentModelBinding(
    val runnerServerId: String = "",
    val provider: String = "",
    val model: String = "",
) {
    public fun normalized(): AgentModelBinding = AgentModelBinding(
        runnerServerId = runnerServerId.trim(),
        provider = provider.trim(),
        model = model.trim(),
    )

    public fun isDefault(): Boolean =
        runnerServerId.isBlank() && provider.isBlank() && model.isBlank()
}

@Serializable
private data class PersistedCatalogState(
    val schemaVersion: Int = 1,
    val enabledPlugins: Set<String> = emptySet(),
    val mcpServerAliases: Map<String, String> = emptyMap(),
    val consumerMcpBindings: Map<String, List<String>> = emptyMap(),
    val defaultAgent: AgentModelBinding = AgentModelBinding(),
    val pluginAgentBindings: Map<String, AgentModelBinding> = emptyMap(),
    val unpinnedNavPlugins: Set<String> = emptySet(),
)

public data class DiscoveredPluginEntry(
    val pluginId: String,
    val name: String,
    val version: String,
    val pluginDir: Path,
    val manifest: PluginManifestV2,
    val enabled: Boolean,
    val state: ManagedPluginState,
    val port: Int? = null,
    val mcpServerId: String? = null,
    val boundMcpServerIds: List<String> = emptyList(),
    val agentBinding: AgentModelBinding = AgentModelBinding(),
    val registeredBotIds: List<String> = emptyList(),
    val lastError: String? = null,
    val pinnedToNav: Boolean = true,
)

/**
 * Discovers local v2 plugin directories (`manifest.json`), persists enable/disable state
 * and per-consumer MCP authorization bindings (0600), and orchestrates topological startup
 * (MCP server plugins first, then consumer/bot plugins) via [ManagedPluginSupervisor].
 */
public class PluginCatalogManager(
    private val searchDirs: List<Path>,
    private val supervisor: ManagedPluginSupervisor,
    private val mcpHost: McpHostManager,
    private val stateFile: Path? = null,
    private val extraEnvProvider: (String) -> Map<String, String> = { emptyMap() },
    private val autoRestartOnCrash: Boolean = true,
    private val crashRestartDelayMs: Long = 1_000L,
    private val maxCrashRestartsPerWindow: Int = 5,
    private val crashWindowMs: Long = 60_000L,
) : AutoCloseable {
    private val lock = ReentrantReadWriteLock()
    private val json = Json { prettyPrint = true; encodeDefaults = true; ignoreUnknownKeys = true }

    private val enabledPlugins = LinkedHashSet<String>()
    private val mcpServerAliases = LinkedHashMap<String, String>()
    private val consumerMcpBindings = LinkedHashMap<String, List<String>>()
    private var defaultAgent: AgentModelBinding = AgentModelBinding()
    private val pluginAgentBindings = LinkedHashMap<String, AgentModelBinding>()
    private val unpinnedNavPlugins = LinkedHashSet<String>()
    private val lastErrorByPlugin = HashMap<String, String>()
    private val changeListeners = CopyOnWriteArrayList<() -> Unit>()
    private val crashTimestampsByPlugin = HashMap<String, ArrayDeque<Long>>()
    private val recoveryScheduler: ScheduledExecutorService? = if (autoRestartOnCrash) {
        Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "tenon-plugin-recovery").apply { isDaemon = true }
        }
    } else {
        null
    }
    @Volatile
    private var closed: Boolean = false
    private val unexpectedExitHandle: AutoCloseable?

    init {
        loadStateIfPresent()
        unexpectedExitHandle = if (autoRestartOnCrash) {
            supervisor.addUnexpectedExitListener { pluginId, exitCode ->
                scheduleCrashRecovery(pluginId, exitCode)
            }
        } else {
            null
        }
    }

    override fun close() {
        closed = true
        runCatching { unexpectedExitHandle?.close() }
        recoveryScheduler?.shutdownNow()
    }

    public fun addChangeListener(listener: () -> Unit): AutoCloseable {
        changeListeners.add(listener)
        return AutoCloseable { changeListeners.remove(listener) }
    }

    private fun notifyChanged() {
        for (listener in changeListeners) {
            runCatching { listener() }
        }
    }

    /**
     * Controls whether a plugin declaring `placement == "nav"` pages is shown in the desktop sidebar.
     * Defaults to true (pinned) unless explicitly unpinned by the user.
     */
    public fun setPluginPinnedToNav(pluginId: String, pinned: Boolean) {
        val cleanId = pluginId.trim()
        require(cleanId.isNotEmpty()) { "pluginId must not be blank" }
        lock.write {
            if (pinned) {
                unpinnedNavPlugins.remove(cleanId)
            } else {
                unpinnedNavPlugins.add(cleanId)
            }
            persistStateLocked()
        }
        notifyChanged()
    }

    /**
     * Scans all configured plugin roots for subdirectories containing a valid v2 `manifest.json`.
     * First matching directory wins if duplicate pluginIds appear across search paths.
     */
    public fun scanCatalog(): List<DiscoveredPluginEntry> {
        val discovered = discoverManifests()
        return lock.read {
            discovered.values.map { (dir, manifest) ->
                val live = supervisor.status(manifest.pluginId)
                val defaultAlias = mcpServerAliases[manifest.pluginId]
                    ?: if (manifest.mcp?.server != null) manifest.pluginId else null
                DiscoveredPluginEntry(
                    pluginId = manifest.pluginId,
                    name = manifest.name,
                    version = manifest.version,
                    pluginDir = dir,
                    manifest = manifest,
                    enabled = manifest.pluginId in enabledPlugins,
                    state = live?.state ?: ManagedPluginState.STOPPED,
                    port = live?.port,
                    mcpServerId = live?.mcpServerId ?: defaultAlias,
                    boundMcpServerIds = consumerMcpBindings[manifest.pluginId].orEmpty(),
                    agentBinding = pluginAgentBindings[manifest.pluginId] ?: AgentModelBinding(),
                    registeredBotIds = live?.registeredBotIds.orEmpty(),
                    lastError = lastErrorByPlugin[manifest.pluginId],
                    pinnedToNav = manifest.pluginId !in unpinnedNavPlugins,
                )
            }.sortedWith(compareByDescending<DiscoveredPluginEntry> { it.manifest.mcp?.server != null }.thenBy { it.pluginId })
        }
    }

    /**
     * Configures an optional `serverId` alias for an MCP server plugin (e.g. `t3code-mcp` -> `t3code`).
     */
    public fun setMcpServerAlias(pluginId: String, serverId: String) = lock.write {
        val cleanPlugin = pluginId.trim()
        val cleanAlias = serverId.trim()
        require(cleanPlugin.isNotEmpty() && cleanAlias.isNotEmpty()) { "pluginId and serverId must not be blank" }
        mcpServerAliases[cleanPlugin] = cleanAlias
        persistStateLocked()
    }

    /**
     * Persists which MCP server IDs a consumer plugin is authorized to access.
     * If the consumer plugin is currently running and [restartIfRunning] is true, it is
     * restarted so its 0600 `TENON_MCP_CONFIG_FILE` is regenerated immediately.
     */
    public fun setConsumerMcpBindings(
        consumerPluginId: String,
        serverIds: List<String>,
        restartIfRunning: Boolean = true,
    ) {
        val cleanId = consumerPluginId.trim()
        require(cleanId.isNotEmpty()) { "consumerPluginId must not be blank" }
        val normalized = serverIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val shouldRestart = lock.write {
            consumerMcpBindings[cleanId] = normalized
            persistStateLocked()
            restartIfRunning && supervisor.status(cleanId)?.state == ManagedPluginState.RUNNING
        }
        if (shouldRestart) {
            supervisor.stopPlugin(cleanId)
            enablePlugin(cleanId)
        }
    }

    /** Returns the global default Agent Runner & Model profile used by plugins without explicit overrides. */
    public fun getDefaultAgentBinding(): AgentModelBinding = lock.read { defaultAgent }

    /**
     * Updates the global default Agent Runner / Provider / Model profile and persists it (0600).
     * Running consumer plugins that inherit from the global default are restarted when [restartInheritingConsumers] is true.
     */
    public fun setDefaultAgentBinding(
        binding: AgentModelBinding,
        restartInheritingConsumers: Boolean = true,
    ) {
        val clean = binding.normalized()
        val toRestart = lock.write {
            defaultAgent = clean
            persistStateLocked()
            if (!restartInheritingConsumers) {
                emptyList()
            } else {
                discoverManifests().values
                    .filter { (_, m) -> m.mcp?.consumes?.isNotEmpty() == true }
                    .map { (_, m) -> m.pluginId }
                    .filter { id ->
                        supervisor.status(id)?.state == ManagedPluginState.RUNNING &&
                            (pluginAgentBindings[id] == null || pluginAgentBindings[id]!!.isDefault())
                    }
            }
        }
        for (id in toRestart) {
            supervisor.stopPlugin(id)
            runCatching { enablePlugin(id) }
        }
    }

    /**
     * Sets an optional per-plugin Agent Runner / Provider / Model override.
     * Passing an all-blank [AgentModelBinding] clears the override so the plugin inherits the global default.
     */
    public fun setPluginAgentBinding(
        pluginId: String,
        binding: AgentModelBinding,
        restartIfRunning: Boolean = true,
    ) {
        val cleanId = pluginId.trim()
        require(cleanId.isNotEmpty()) { "pluginId must not be blank" }
        val clean = binding.normalized()
        val shouldRestart = lock.write {
            if (clean.isDefault()) {
                pluginAgentBindings.remove(cleanId)
            } else {
                pluginAgentBindings[cleanId] = clean
            }
            if (clean.runnerServerId.isNotEmpty()) {
                val existing = consumerMcpBindings[cleanId].orEmpty()
                if (clean.runnerServerId !in existing) {
                    consumerMcpBindings[cleanId] = (existing + clean.runnerServerId).distinct()
                }
            }
            persistStateLocked()
            restartIfRunning && supervisor.status(cleanId)?.state == ManagedPluginState.RUNNING
        }
        if (shouldRestart) {
            supervisor.stopPlugin(cleanId)
            enablePlugin(cleanId)
        }
    }

    /** Resolves the effective Agent binding for [pluginId] (per-plugin override -> global default). */
    public fun effectiveAgentBindingFor(pluginId: String): AgentModelBinding = lock.read {
        val override = pluginAgentBindings[pluginId.trim()] ?: AgentModelBinding()
        AgentModelBinding(
            runnerServerId = override.runnerServerId.ifBlank { defaultAgent.runnerServerId },
            provider = override.provider.ifBlank { defaultAgent.provider },
            model = override.model.ifBlank { defaultAgent.model },
        )
    }

    /**
     * Enables and starts a discovered plugin by [pluginId], persisting its enabled state.
     */
    public fun enablePlugin(
        pluginId: String,
        boundMcpServerIds: List<String>? = null,
        extraEnv: Map<String, String> = emptyMap(),
    ): ManagedPluginHandle {
        val cleanId = pluginId.trim()
        val discovered = discoverManifests()[cleanId]
            ?: error("plugin '$cleanId' not found in search directories: $searchDirs")

        val (alias, effectiveBindings, effectiveAgent) = lock.write {
            if (boundMcpServerIds != null) {
                consumerMcpBindings[cleanId] = boundMcpServerIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            }
            enabledPlugins += cleanId
            lastErrorByPlugin.remove(cleanId)
            persistStateLocked()
            val serverAlias = mcpServerAliases[cleanId]
            val activeServers = mcpHost.listServers().map { it.serverId }.toSet()
            val override = pluginAgentBindings[cleanId] ?: AgentModelBinding()
            val resolvedAgent = AgentModelBinding(
                runnerServerId = override.runnerServerId.ifBlank { defaultAgent.runnerServerId },
                provider = override.provider.ifBlank { defaultAgent.provider },
                model = override.model.ifBlank { defaultAgent.model },
            )
            val rawBindings = LinkedHashSet(consumerMcpBindings[cleanId].orEmpty())
            if (resolvedAgent.runnerServerId.isNotEmpty() && resolvedAgent.runnerServerId in activeServers &&
                discovered.second.mcp?.consumes?.isNotEmpty() == true
            ) {
                rawBindings += resolvedAgent.runnerServerId
            }
            val bindings = rawBindings.filter { it in activeServers }
            Triple(serverAlias, bindings, resolvedAgent)
        }

        supervisor.status(cleanId)?.let { existing ->
            if (existing.state == ManagedPluginState.RUNNING) return existing
            supervisor.stopPlugin(cleanId)
        }

        return try {
            val mergedEnv = LinkedHashMap<String, String>()
            if (discovered.second.mcp?.consumes?.isNotEmpty() == true) {
                if (effectiveAgent.runnerServerId.isNotEmpty()) {
                    mergedEnv["TENON_DEFAULT_RUNNER"] = effectiveAgent.runnerServerId
                }
                if (effectiveAgent.provider.isNotEmpty()) {
                    mergedEnv["TENON_DEFAULT_PROVIDER"] = effectiveAgent.provider
                }
                if (effectiveAgent.model.isNotEmpty()) {
                    mergedEnv["TENON_DEFAULT_MODEL"] = effectiveAgent.model
                }
            }
            mergedEnv.putAll(extraEnvProvider(cleanId))
            mergedEnv.putAll(extraEnv)
            val handle = supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = discovered.first,
                    mcpServerId = alias,
                    boundMcpServerIds = effectiveBindings,
                    extraEnv = mergedEnv,
                ),
            )
            notifyChanged()
            handle
        } catch (err: Throwable) {
            lock.write {
                lastErrorByPlugin[cleanId] = err.message ?: err.javaClass.simpleName
            }
            notifyChanged()
            throw err
        }
    }

    /**
     * Stops a running plugin and persists it as disabled so it will not auto-start on next launch.
     */
    public fun disablePlugin(pluginId: String): Boolean {
        val cleanId = pluginId.trim()
        val stopped = supervisor.stopPlugin(cleanId)
        lock.write {
            enabledPlugins.remove(cleanId)
            lastErrorByPlugin.remove(cleanId)
            persistStateLocked()
        }
        notifyChanged()
        return stopped
    }

    /**
     * Restores all previously enabled plugins in safe topological order:
     * 1. MCP server plugins start first so their endpoints are registered in [McpHostManager].
     * 2. Consumer / Bot plugins start second with fresh 0600 `mcp-servers.json` bindings.
     * Failures are isolated per plugin so one broken plugin never blocks others.
     */
    public fun restoreEnabledPlugins(): Map<String, Result<ManagedPluginHandle>> {
        val discovered = discoverManifests()
        val targets = lock.read {
            enabledPlugins.mapNotNull { id -> discovered[id]?.let { id to it.second } }
        }
        val ordered = targets.sortedWith(
            compareByDescending<Pair<String, PluginManifestV2>> { it.second.mcp?.server != null }
                .thenBy { it.first },
        )
        val outcomes = LinkedHashMap<String, Result<ManagedPluginHandle>>()
        for ((id, _) in ordered) {
            outcomes[id] = runCatching { enablePlugin(id) }
        }
        return outcomes
    }

    private fun scheduleCrashRecovery(pluginId: String, exitCode: Int) {
        if (closed || !autoRestartOnCrash) return
        val scheduler = recoveryScheduler ?: return
        val now = System.currentTimeMillis()
        val allowed = lock.write {
            if (pluginId !in enabledPlugins) return@write false
            val history = crashTimestampsByPlugin.getOrPut(pluginId) { ArrayDeque() }
            while (history.isNotEmpty() && now - history.first() > crashWindowMs) {
                history.removeFirst()
            }
            if (history.size >= maxCrashRestartsPerWindow) {
                lastErrorByPlugin[pluginId] =
                    "plugin exited unexpectedly (code=$exitCode); auto-restart paused after $maxCrashRestartsPerWindow crashes"
                return@write false
            }
            history.addLast(now)
            lastErrorByPlugin[pluginId] = "plugin exited unexpectedly (code=$exitCode); restarting"
            true
        }
        notifyChanged()
        if (!allowed) return
        runCatching {
            scheduler.schedule(
                { recoverCrashedPlugin(pluginId) },
                crashRestartDelayMs.coerceAtLeast(50L),
                TimeUnit.MILLISECONDS,
            )
        }
    }

    private fun recoverCrashedPlugin(pluginId: String) {
        if (closed) return
        val stillEnabled = lock.read { pluginId in enabledPlugins }
        if (!stillEnabled) return
        if (supervisor.status(pluginId)?.state == ManagedPluginState.RUNNING) return

        val restarted = runCatching { enablePlugin(pluginId) }.getOrNull() ?: return
        val serverId = restarted.mcpServerId ?: return

        // Hot-reload each running consumer's 0600 mcp-servers.json in place instead of
        // force-restarting consumers, preserving in-flight tasks (e.g., team-bot tickets).
        val consumersToRefresh = lock.read {
            val activeServers = mcpHost.listServers().map { it.serverId }.toSet()
            enabledPlugins.mapNotNull { consumerId ->
                if (consumerId == pluginId) return@mapNotNull null
                if (supervisor.status(consumerId)?.state != ManagedPluginState.RUNNING) return@mapNotNull null
                val explicitBindings = consumerMcpBindings[consumerId].orEmpty()
                val agentRunner = effectiveAgentBindingFor(consumerId).runnerServerId
                if (serverId !in explicitBindings && agentRunner != serverId) return@mapNotNull null
                val effective = LinkedHashSet(explicitBindings)
                if (agentRunner.isNotEmpty() && agentRunner in activeServers) {
                    effective += agentRunner
                }
                consumerId to effective.filter { it in activeServers }
            }
        }
        for ((consumerId, bindings) in consumersToRefresh) {
            if (closed) return
            runCatching {
                supervisor.refreshInjectedMcpConfig(consumerId, bindings)
            }
        }
    }

    private fun discoverManifests(): LinkedHashMap<String, Pair<Path, PluginManifestV2>> {
        val out = LinkedHashMap<String, Pair<Path, PluginManifestV2>>()
        for (root in searchDirs) {
            if (!Files.isDirectory(root)) continue
            Files.list(root).use { stream ->
                val children = stream.filter { Files.isDirectory(it) }.sorted().toList()
                for (child in children) {
                    val manifestPath = child.resolve("manifest.json")
                    if (!Files.isRegularFile(manifestPath)) continue
                    val manifest = runCatching { supervisor.loadManifest(child) }.getOrNull() ?: continue
                    val id = manifest.pluginId.trim()
                    if (id.isNotEmpty() && !out.containsKey(id)) {
                        out[id] = child to manifest
                    }
                }
            }
        }
        return out
    }

    private fun loadStateIfPresent() {
        val path = stateFile ?: return
        if (!Files.exists(path)) return
        val raw = runCatching { Files.readString(path, Charsets.UTF_8) }.getOrNull() ?: return
        val snap = runCatching { json.decodeFromString(PersistedCatalogState.serializer(), raw) }.getOrNull() ?: return
        enabledPlugins.addAll(snap.enabledPlugins)
        mcpServerAliases.putAll(snap.mcpServerAliases)
        consumerMcpBindings.putAll(snap.consumerMcpBindings)
        defaultAgent = snap.defaultAgent.normalized()
        pluginAgentBindings.putAll(snap.pluginAgentBindings.mapValues { it.value.normalized() })
        unpinnedNavPlugins.addAll(snap.unpinnedNavPlugins)
    }

    private fun persistStateLocked() {
        val path = stateFile ?: return
        val parent = path.parent
        if (parent != null) Files.createDirectories(parent)
        val snap = PersistedCatalogState(
            enabledPlugins = enabledPlugins.toSet(),
            mcpServerAliases = mcpServerAliases.toMap(),
            consumerMcpBindings = consumerMcpBindings.toMap(),
            defaultAgent = defaultAgent,
            pluginAgentBindings = pluginAgentBindings.toMap(),
            unpinnedNavPlugins = unpinnedNavPlugins.toSet(),
        )
        val encoded = json.encodeToString(PersistedCatalogState.serializer(), snap)
        val tmp = path.resolveSibling("${path.fileName}.tmp.${ProcessHandle.current().pid()}.${System.nanoTime()}")
        Files.writeString(tmp, encoded, Charsets.UTF_8)
        runCatching { Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-------")) }
        Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        runCatching { Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------")) }
    }
}
