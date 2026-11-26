// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

@Serializable
private data class PersistedCatalogState(
    val schemaVersion: Int = 1,
    val enabledPlugins: Set<String> = emptySet(),
    val mcpServerAliases: Map<String, String> = emptyMap(),
    val consumerMcpBindings: Map<String, List<String>> = emptyMap(),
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
    val registeredBotIds: List<String> = emptyList(),
    val lastError: String? = null,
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
) {
    private val lock = ReentrantReadWriteLock()
    private val json = Json { prettyPrint = true; encodeDefaults = true; ignoreUnknownKeys = true }

    private val enabledPlugins = LinkedHashSet<String>()
    private val mcpServerAliases = LinkedHashMap<String, String>()
    private val consumerMcpBindings = LinkedHashMap<String, List<String>>()
    private val lastErrorByPlugin = HashMap<String, String>()

    init {
        loadStateIfPresent()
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
                    registeredBotIds = live?.registeredBotIds.orEmpty(),
                    lastError = lastErrorByPlugin[manifest.pluginId],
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

        val (alias, effectiveBindings) = lock.write {
            if (boundMcpServerIds != null) {
                consumerMcpBindings[cleanId] = boundMcpServerIds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            }
            enabledPlugins += cleanId
            lastErrorByPlugin.remove(cleanId)
            persistStateLocked()
            val serverAlias = mcpServerAliases[cleanId]
            val activeServers = mcpHost.listServers().map { it.serverId }.toSet()
            val bindings = consumerMcpBindings[cleanId].orEmpty().filter { it in activeServers }
            serverAlias to bindings
        }

        supervisor.status(cleanId)?.let { existing ->
            if (existing.state == ManagedPluginState.RUNNING) return existing
            supervisor.stopPlugin(cleanId)
        }

        return try {
            val mergedEnv = LinkedHashMap<String, String>()
            mergedEnv.putAll(extraEnvProvider(cleanId))
            mergedEnv.putAll(extraEnv)
            supervisor.startPlugin(
                PluginLaunchOptions(
                    pluginDir = discovered.first,
                    mcpServerId = alias,
                    boundMcpServerIds = effectiveBindings,
                    extraEnv = mergedEnv,
                ),
            )
        } catch (err: Throwable) {
            lock.write {
                lastErrorByPlugin[cleanId] = err.message ?: err.javaClass.simpleName
            }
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
    }

    private fun persistStateLocked() {
        val path = stateFile ?: return
        val parent = path.parent
        if (parent != null) Files.createDirectories(parent)
        val snap = PersistedCatalogState(
            enabledPlugins = enabledPlugins.toSet(),
            mcpServerAliases = mcpServerAliases.toMap(),
            consumerMcpBindings = consumerMcpBindings.toMap(),
        )
        val encoded = json.encodeToString(PersistedCatalogState.serializer(), snap)
        val tmp = path.resolveSibling("${path.fileName}.tmp")
        Files.writeString(tmp, encoded, Charsets.UTF_8)
        runCatching { Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-------")) }
        Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        runCatching { Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------")) }
    }
}
