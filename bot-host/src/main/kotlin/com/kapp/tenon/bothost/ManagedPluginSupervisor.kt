// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import java.time.Duration
import java.time.Instant
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.LockSupport

public enum class ManagedPluginState {
    STARTING,
    RUNNING,
    STOPPED,
    FAILED,
}

public data class PluginLaunchOptions(
    val pluginDir: Path,
    /** Optional alias for registering an MCP server (defaults to manifest.pluginId). */
    val mcpServerId: String? = null,
    /** Explicit MCP server IDs authorized for this consumer plugin. */
    val boundMcpServerIds: List<String> = emptyList(),
    /** Optional non-secret environment overrides (e.g., custom roles file or binary override). */
    val extraEnv: Map<String, String> = emptyMap(),
    val startupTimeoutMs: Long = 10_000L,
)

public data class ManagedPluginHandle(
    val pluginId: String,
    val manifest: PluginManifestV2,
    val port: Int,
    val state: ManagedPluginState,
    val mcpServerId: String? = null,
    val registeredBotIds: List<String> = emptyList(),
    val recentLogs: List<String> = emptyList(),
)

@Serializable
private data class InjectedBotTokensFile(
    val pluginId: String,
    val pluginToken: String,
    val botTokens: Map<String, String>,
)

/**
 * Generic process supervisor for out-of-process Tenon plugins (MCP servers, Bot plugins, or hybrid).
 *
 * Responsibilities:
 * - Reads declarative [PluginManifestV2] (`manifest.json`) without any hardcoded plugin names.
 * - Allocates loopback ports, mints scoped bearer tokens, writes 0600 `TENON_MCP_CONFIG_FILE`
 *   and `TENON_BOT_TOKENS_FILE`, launches child processes, verifies `/healthz`, and wires
 *   endpoints into [BotRegistry] and [McpHostManager].
 */
public class ManagedPluginSupervisor(
    private val registry: BotRegistry,
    private val mcpHost: McpHostManager,
    private val dataRootDir: Path,
    private val controlUrlProvider: () -> String,
    private val entrypointResolver: (List<String>) -> List<String> = { it },
    private val healthCheckIntervalMs: Long = DEFAULT_HEALTH_CHECK_INTERVAL_MS,
    private val healthCheckFailureThreshold: Int = DEFAULT_HEALTH_CHECK_FAILURE_THRESHOLD,
) : AutoCloseable {

    private val json = Json { prettyPrint = true; encodeDefaults = true; ignoreUnknownKeys = true }
    private val random = SecureRandom()
    private val http: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(2))
        .build()

    private class RunningPlugin(
        val pluginId: String,
        val manifest: PluginManifestV2,
        val port: Int,
        val process: Process,
        val pidFile: Path,
        val logFile: Path,
        val mcpServerId: String?,
        val registeredBotIds: List<String>,
        val logRing: ArrayDeque<String>,
        val logThread: Thread,
        @Volatile var state: ManagedPluginState,
        @Volatile var intentionalStop: Boolean = false,
        @Volatile var consecutiveHealthFailures: Int = 0,
    )

    private val running = ConcurrentHashMap<String, RunningPlugin>()
    private val unexpectedExitListeners = CopyOnWriteArrayList<(String, Int) -> Unit>()
    private val healthScheduler: ScheduledExecutorService? =
        if (healthCheckIntervalMs > 0L && healthCheckFailureThreshold > 0) {
            Executors.newSingleThreadScheduledExecutor { runnable ->
                Thread(runnable, "tenon-plugin-healthz").apply { isDaemon = true }
            }.also { scheduler ->
                scheduler.scheduleWithFixedDelay(
                    { probeRunningPlugins() },
                    healthCheckIntervalMs,
                    healthCheckIntervalMs,
                    TimeUnit.MILLISECONDS,
                )
            }
        } else {
            null
        }

    public fun addUnexpectedExitListener(listener: (pluginId: String, exitCode: Int) -> Unit): AutoCloseable {
        unexpectedExitListeners += listener
        return AutoCloseable { unexpectedExitListeners.remove(listener) }
    }

    /**
     * Scans `dataRootDir/<pluginId>/process.pid` from previous crashes or ungraceful exits,
     * verifies start timestamps against live OS processes to avoid killing reused PIDs,
     * terminates surviving process trees, and removes stale PID files.
     */
    public fun cleanupOrphans(): Int {
        if (!Files.isDirectory(dataRootDir)) return 0
        val activePids = running.values
            .filter { it.process.isAlive }
            .mapNotNull { runCatching { it.process.pid() }.getOrNull() }
            .toSet()
        var cleaned = 0
        val children = runCatching {
            Files.list(dataRootDir).use { it.toList() }
        }.getOrDefault(emptyList())
        for (dir in children) {
            if (!Files.isDirectory(dir)) continue
            val pidFile = dir.resolve(PID_FILE_NAME)
            if (!Files.isRegularFile(pidFile)) continue
            val parsed = parsePidFile(pidFile)
            if (parsed == null) {
                runCatching { Files.deleteIfExists(pidFile) }
                continue
            }
            val (pid, expectedStartMs) = parsed
            if (pid in activePids) continue
            val handleOpt = runCatching { ProcessHandle.of(pid) }.getOrNull()
            val handle = if (handleOpt != null && handleOpt.isPresent) handleOpt.get() else null
            if (handle != null && handle.isAlive) {
                val actualStartMs = handle.info().startInstant().map { it.toEpochMilli() }.orElse(-1L)
                val startMatches = expectedStartMs == null ||
                    actualStartMs < 0L ||
                    kotlin.math.abs(actualStartMs - expectedStartMs) <= PID_START_TOLERANCE_MS
                if (startMatches) {
                    terminateProcessTree(handle, null)
                    cleaned++
                }
            }
            runCatching { Files.deleteIfExists(pidFile) }
        }
        return cleaned
    }

    public fun loadManifest(pluginDir: Path): PluginManifestV2 {
        val manifestFile = pluginDir.resolve("manifest.json")
        require(Files.isRegularFile(manifestFile)) {
            "manifest.json not found in '${pluginDir.toAbsolutePath()}'"
        }
        return json.decodeFromString(PluginManifestV2.serializer(), Files.readString(manifestFile, Charsets.UTF_8))
    }

    public fun startPlugin(options: PluginLaunchOptions): ManagedPluginHandle {
        val manifest = loadManifest(options.pluginDir)
        val pluginId = manifest.pluginId.trim()
        require(pluginId.isNotEmpty()) { "manifest.pluginId must not be blank" }
        check(!running.containsKey(pluginId)) { "plugin '$pluginId' is already running" }

        val argv = splitEntrypoint(manifest.entrypoint)
        require(argv.isNotEmpty()) { "manifest.entrypoint must not be blank" }

        val port = allocateLoopbackPort()
        val pluginDataDir = dataRootDir.resolve(pluginId)
        Files.createDirectories(pluginDataDir)

        val env = LinkedHashMap<String, String>()
        env["TENON_PLUGIN_ID"] = pluginId
        env["TENON_PLUGIN_HOST"] = "127.0.0.1"
        env["TENON_PLUGIN_PORT"] = port.toString()
        env["TENON_DATA_DIR"] = pluginDataDir.toAbsolutePath().toString()
        env["TENON_CONTROL_URL"] = controlUrlProvider()

        val mcpServerSpec = manifest.mcp?.server
        var registeredServerId: String? = null
        var mintedMcpToken: String? = null
        if (mcpServerSpec != null) {
            val serverId = options.mcpServerId?.trim()?.takeIf { it.isNotEmpty() } ?: pluginId
            val token = mintSecret("tmcp")
            env["TENON_MCP_PORT"] = port.toString()
            env["TENON_MCP_TOKEN"] = token
            registeredServerId = serverId
            mintedMcpToken = token
        }

        val registeredBotIds = ArrayList<String>()
        if (manifest.bots.isNotEmpty()) {
            val webhookUrl = "http://127.0.0.1:$port/bot/event"
            val webhookSecret = mintSecret("twh")
            val creds = registry.registerPluginBots(
                pluginId = pluginId,
                botSpecs = manifest.bots,
                deliveryMode = BotDeliveryMode.WEBHOOK,
                webhookUrl = webhookUrl,
                webhookSecret = webhookSecret,
            )
            registeredBotIds += creds.bots.map { it.bot.botId }
            val tokensFile = pluginDataDir.resolve("bot-tokens.json")
            writeOwnerOnlyFile(
                tokensFile,
                json.encodeToString(
                    InjectedBotTokensFile.serializer(),
                    InjectedBotTokensFile(
                        pluginId = pluginId,
                        pluginToken = creds.pluginToken,
                        botTokens = creds.bots.associate { it.bot.botId to it.botToken },
                    ),
                ),
            )
            env["TENON_BOT_PORT"] = port.toString()
            env["TENON_PLUGIN_TOKEN"] = creds.pluginToken
            env["TENON_BOT_TOKENS_FILE"] = tokensFile.toAbsolutePath().toString()
            env["TENON_WEBHOOK_SECRET"] = webhookSecret
        }

        if (options.boundMcpServerIds.isNotEmpty()) {
            mcpHost.bindConsumer(pluginId, options.boundMcpServerIds)
            val mcpConfigFile = mcpHost.writeInjectedConfig(pluginId, pluginDataDir.resolve("mcp-servers.json"))
            env["TENON_MCP_CONFIG_FILE"] = mcpConfigFile.toAbsolutePath().toString()
        }

        if (manifest.ui != null) {
            val uiToken = mintSecret("tui")
            env["TENON_UI_TOKEN"] = uiToken
            mcpHost.registerUiEndpoint(
                pluginId = pluginId,
                baseUrl = "http://127.0.0.1:$port",
                pages = manifest.ui.pages,
                webPath = manifest.ui.effectiveWebPath(),
                uiToken = uiToken,
            )
        }

        // Apply caller overrides last (cannot override pluginId, loopback host, or minted UI/webhook tokens).
        for ((k, v) in options.extraEnv) {
            if (k != "TENON_PLUGIN_ID" && k != "TENON_PLUGIN_HOST" && k != "TENON_UI_TOKEN" && k != "TENON_WEBHOOK_SECRET") {
                env[k] = v
            }
        }

        val resolvedArgv = entrypointResolver(argv)
        val pb = ProcessBuilder()
            .directory(options.pluginDir.toFile())
            .redirectErrorStream(true)
        val childEnv = pb.environment()
        val firstBinName = resolvedArgv.firstOrNull()?.let { Path.of(it).fileName?.toString()?.lowercase() }.orEmpty()
        if (firstBinName == "node" || firstBinName == "node.exe") {
            val existingNodeOpts = (env["NODE_OPTIONS"] ?: childEnv["NODE_OPTIONS"])?.trim().orEmpty()
            if (!existingNodeOpts.contains("--max-old-space-size")) {
                env["NODE_OPTIONS"] = if (existingNodeOpts.isEmpty()) {
                    DEFAULT_NODE_MAX_OLD_SPACE_FLAG
                } else {
                    "$existingNodeOpts $DEFAULT_NODE_MAX_OLD_SPACE_FLAG"
                }
            }
        }
        val effectivePath = augmentChildPath(env["PATH"] ?: childEnv["PATH"])
        if (effectivePath.isNotEmpty()) {
            childEnv["PATH"] = effectivePath
        }
        childEnv.putAll(env)
        val finalArgv = if (resolvedArgv.isNotEmpty()) {
            listOf(resolveExecutableOnPath(resolvedArgv.first(), childEnv["PATH"].orEmpty())) + resolvedArgv.drop(1)
        } else {
            resolvedArgv
        }
        pb.command(finalArgv)

        val process = pb.start()
        val pidFile = pluginDataDir.resolve(PID_FILE_NAME)
        writePidFile(pidFile, process.toHandle())
        val logFile = pluginDataDir.resolve(LOG_FILE_NAME)
        rotateLogFileIfOversized(logFile)
        appendLogLine(logFile, "[${Instant.now()}] [supervisor] started plugin=$pluginId pid=${runCatching { process.pid() }.getOrDefault(-1L)} port=$port")
        val logRing = ArrayDeque<String>(64)
        lateinit var entry: RunningPlugin
        val logThread = Thread({
            runCatching {
                process.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                    reader.lineSequence().forEach { line ->
                        synchronized(logRing) {
                            if (logRing.size >= 64) logRing.removeFirst()
                            logRing.addLast(line)
                        }
                        appendLogLine(logFile, line)
                    }
                }
            }
            val exited = runCatching { process.waitFor(2, TimeUnit.SECONDS) }.getOrDefault(false)
            val exitCode = if (exited || !process.isAlive) runCatching { process.exitValue() }.getOrDefault(-1) else -1
            appendLogLine(
                logFile,
                "[${Instant.now()}] [supervisor] exited plugin=$pluginId code=$exitCode intentional=${entry.intentionalStop}",
            )
            if (!entry.intentionalStop && running[pluginId] === entry && entry.state == ManagedPluginState.RUNNING) {
                entry.state = ManagedPluginState.FAILED
                for (listener in unexpectedExitListeners) {
                    runCatching { listener(pluginId, exitCode) }
                }
            }
        }, "tenon-plugin-log-$pluginId").apply {
            isDaemon = true
        }

        entry = RunningPlugin(
            pluginId = pluginId,
            manifest = manifest,
            port = port,
            process = process,
            pidFile = pidFile,
            logFile = logFile,
            mcpServerId = registeredServerId,
            registeredBotIds = registeredBotIds,
            logRing = logRing,
            logThread = logThread,
            state = ManagedPluginState.STARTING,
        )
        running[pluginId] = entry
        logThread.start()

        val healthy = waitForHealthz("http://127.0.0.1:$port/healthz", process, options.startupTimeoutMs)
        if (!healthy) {
            entry.state = ManagedPluginState.FAILED
            val logs = synchronized(logRing) { logRing.toList() }
            stopPlugin(pluginId)
            error(
                "plugin '$pluginId' failed health check on port $port " +
                    "(alive=${process.isAlive}): ${logs.takeLast(12).joinToString(" | ")}",
            )
        }

        if (mcpServerSpec != null && registeredServerId != null && mintedMcpToken != null) {
            val normalizedPath = if (mcpServerSpec.path.startsWith("/")) mcpServerSpec.path else "/${mcpServerSpec.path}"
            mcpHost.registerServer(
                McpServerRegistration(
                    serverId = registeredServerId,
                    profile = mcpServerSpec.profile,
                    url = "http://127.0.0.1:$port$normalizedPath",
                    token = mintedMcpToken,
                    managedByPluginId = pluginId,
                ),
            )
        }

        entry.state = ManagedPluginState.RUNNING
        return snapshotOf(entry)
    }

    public fun stopPlugin(pluginId: String): Boolean {
        val entry = running.remove(pluginId.trim()) ?: return false
        entry.intentionalStop = true
        if (entry.mcpServerId != null) {
            mcpHost.unregisterServer(entry.mcpServerId)
        }
        if (entry.manifest.ui != null) {
            mcpHost.unregisterUiEndpoint(entry.pluginId)
        }
        terminateProcessTree(entry.process.toHandle(), entry.process)
        runCatching { Files.deleteIfExists(entry.pidFile) }
        entry.logThread.join(500)
        entry.state = ManagedPluginState.STOPPED
        return true
    }

    public fun status(pluginId: String): ManagedPluginHandle? {
        val entry = running[pluginId.trim()] ?: return null
        return snapshotOf(entry)
    }

    public fun listManaged(): List<ManagedPluginHandle> = running.values.map(::snapshotOf)

    public fun refreshInjectedMcpConfig(pluginId: String, boundMcpServerIds: List<String>? = null): Boolean {
        val cleanId = pluginId.trim()
        val entry = running[cleanId] ?: return false
        if (entry.state != ManagedPluginState.RUNNING || !entry.process.isAlive) return false
        if (boundMcpServerIds != null) {
            mcpHost.bindConsumer(cleanId, boundMcpServerIds)
        }
        val targetFile = dataRootDir.resolve(cleanId).resolve("mcp-servers.json")
        mcpHost.writeInjectedConfig(cleanId, targetFile)
        return true
    }

    public fun stopAll() {
        for (id in running.keys.toList()) {
            stopPlugin(id)
        }
    }

    override fun close() {
        healthScheduler?.shutdownNow()
        stopAll()
    }

    private fun probeRunningPlugins() {
        for (entry in running.values) {
            if (entry.intentionalStop || entry.state != ManagedPluginState.RUNNING || !entry.process.isAlive) {
                continue
            }
            val url = "http://127.0.0.1:${entry.port}/healthz"
            val healthy = runCatching {
                val res = http.send(
                    HttpRequest.newBuilder()
                        .uri(URI.create(url))
                        .timeout(Duration.ofMillis(HEALTH_CHECK_TIMEOUT_MS))
                        .GET()
                        .build(),
                    HttpResponse.BodyHandlers.discarding(),
                )
                res.statusCode() in 200..299
            }.getOrDefault(false)

            if (healthy) {
                entry.consecutiveHealthFailures = 0
            } else {
                val failures = entry.consecutiveHealthFailures + 1
                entry.consecutiveHealthFailures = failures
                if (failures >= healthCheckFailureThreshold && !entry.intentionalStop && entry.process.isAlive) {
                    val notice = "[${Instant.now()}] [supervisor] healthz failed $failures consecutive times; terminating hung plugin '${entry.pluginId}'"
                    appendLogLine(entry.logFile, notice)
                    synchronized(entry.logRing) {
                        if (entry.logRing.size >= 80) entry.logRing.removeFirst()
                        entry.logRing.addLast(notice)
                    }
                    terminateProcessTree(entry.process.toHandle(), entry.process)
                }
            }
        }
    }

    private fun snapshotOf(entry: RunningPlugin): ManagedPluginHandle {
        val liveState = when {
            entry.state == ManagedPluginState.RUNNING && !entry.process.isAlive -> ManagedPluginState.FAILED
            else -> entry.state
        }
        val logs = synchronized(entry.logRing) { entry.logRing.toList() }
        return ManagedPluginHandle(
            pluginId = entry.pluginId,
            manifest = entry.manifest,
            port = entry.port,
            state = liveState,
            mcpServerId = entry.mcpServerId,
            registeredBotIds = entry.registeredBotIds,
            recentLogs = logs,
        )
    }

    private fun waitForHealthz(url: String, process: Process, timeoutMs: Long): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.coerceAtLeast(500L))
        while (System.nanoTime() < deadline) {
            if (!process.isAlive) return false
            val ok = runCatching {
                val res = http.send(
                    HttpRequest.newBuilder().uri(URI.create(url)).timeout(Duration.ofMillis(500)).GET().build(),
                    HttpResponse.BodyHandlers.discarding(),
                )
                res.statusCode() == 200
            }.getOrDefault(false)
            if (ok) return true
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(40))
        }
        return false
    }

    private fun allocateLoopbackPort(): Int =
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private fun splitEntrypoint(entrypoint: String): List<String> =
        entrypoint.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }

    private fun augmentChildPath(existingPath: String?): String {
        val sep = java.io.File.pathSeparator
        val current = existingPath.orEmpty().split(sep).map { it.trim() }.filter { it.isNotEmpty() }
        val home = System.getProperty("user.home").orEmpty()
        val candidates = buildList {
            if (home.isNotEmpty()) {
                add("$home/.local/bin")
                add("$home/.volta/bin")
                add("$home/.asdf/shims")
                val nvmRoot = Path.of(home, ".nvm", "versions", "node")
                if (Files.isDirectory(nvmRoot)) {
                    runCatching {
                        Files.list(nvmRoot).use { stream ->
                            stream.filter { Files.isDirectory(it) }
                                .sorted(Comparator.reverseOrder())
                                .findFirst()
                                .ifPresent { add(it.resolve("bin").toString()) }
                        }
                    }
                }
            }
            add("/opt/homebrew/bin")
            add("/opt/homebrew/sbin")
            add("/usr/local/bin")
        }.filter { Files.isDirectory(Path.of(it)) }
        val merged = LinkedHashSet<String>()
        merged.addAll(current)
        merged.addAll(candidates)
        return merged.joinToString(sep)
    }

    private fun resolveExecutableOnPath(command: String, pathEnv: String): String {
        if (command.contains('/') || command.contains('\\')) return command
        val sep = java.io.File.pathSeparator
        for (dir in pathEnv.split(sep)) {
            if (dir.isBlank()) continue
            val candidate = Path.of(dir.trim(), command)
            if (Files.isRegularFile(candidate) && Files.isExecutable(candidate)) {
                return candidate.toAbsolutePath().toString()
            }
        }
        return command
    }

    private fun mintSecret(prefix: String): String {
        val bytes = ByteArray(24)
        random.nextBytes(bytes)
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        return "${prefix}_$encoded"
    }

    private fun writeOwnerOnlyFile(target: Path, content: String) {
        val tmp = target.resolveSibling("${target.fileName}.tmp.${ProcessHandle.current().pid()}.${System.nanoTime()}")
        Files.writeString(tmp, content, Charsets.UTF_8)
        runCatching { Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-------")) }
        Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        runCatching { Files.setPosixFilePermissions(target, PosixFilePermissions.fromString("rw-------")) }
    }

    private fun writePidFile(target: Path, handle: ProcessHandle) {
        val startMs = handle.info().startInstant().map { it.toEpochMilli() }.orElse(-1L)
        val body = if (startMs >= 0L) "${handle.pid()}\n$startMs\n" else "${handle.pid()}\n"
        runCatching { writeOwnerOnlyFile(target, body) }
    }

    private fun parsePidFile(pidFile: Path): Pair<Long, Long?>? {
        val lines = runCatching { Files.readAllLines(pidFile, Charsets.UTF_8) }.getOrNull() ?: return null
        val pid = lines.firstOrNull()?.trim()?.toLongOrNull() ?: return null
        if (pid <= 1L) return null
        val startMs = lines.getOrNull(1)?.trim()?.toLongOrNull()
        return pid to startMs
    }

    private fun terminateProcessTree(root: ProcessHandle, process: Process?) {
        val descendants = runCatching { root.descendants().toList() }.getOrDefault(emptyList())
        for (child in descendants.asReversed()) {
            runCatching { child.destroy() }
        }
        if (process != null) {
            runCatching { process.destroy() }
        } else {
            runCatching { root.destroy() }
        }
        val exited = if (process != null) {
            runCatching { process.waitFor(3, TimeUnit.SECONDS) }.getOrDefault(false)
        } else {
            waitForHandleExit(root, 1_500L)
        }
        if (!exited) {
            for (child in descendants.asReversed()) {
                if (child.isAlive) runCatching { child.destroyForcibly() }
            }
            if (process != null) {
                runCatching { process.destroyForcibly() }
                runCatching { process.waitFor(3, TimeUnit.SECONDS) }
            } else {
                runCatching { root.destroyForcibly() }
                waitForHandleExit(root, 1_500L)
            }
        } else {
            for (child in descendants.asReversed()) {
                if (child.isAlive) runCatching { child.destroyForcibly() }
            }
        }
    }

    private fun waitForHandleExit(handle: ProcessHandle, timeoutMs: Long): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (handle.isAlive && System.nanoTime() < deadline) {
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(30))
        }
        return !handle.isAlive
    }

    private fun rotateLogFileIfOversized(logFile: Path) {
        runCatching {
            if (Files.isRegularFile(logFile) && Files.size(logFile) >= MAX_LOG_FILE_BYTES) {
                val backup = logFile.resolveSibling("${logFile.fileName}.1")
                Files.move(logFile, backup, StandardCopyOption.REPLACE_EXISTING)
            }
        }
    }

    private fun appendLogLine(logFile: Path, line: String) {
        runCatching {
            Files.writeString(
                logFile,
                "$line\n",
                Charsets.UTF_8,
                StandardOpenOption.CREATE,
                StandardOpenOption.WRITE,
                StandardOpenOption.APPEND,
            )
        }
    }

    public companion object {
        public const val PID_FILE_NAME: String = "process.pid"
        public const val LOG_FILE_NAME: String = "plugin.log"
        private const val MAX_LOG_FILE_BYTES: Long = 2L * 1024L * 1024L
        private const val DEFAULT_HEALTH_CHECK_INTERVAL_MS: Long = 15_000L
        private const val DEFAULT_HEALTH_CHECK_FAILURE_THRESHOLD: Int = 3
        private const val HEALTH_CHECK_TIMEOUT_MS: Long = 2_000L
        private const val DEFAULT_NODE_MAX_OLD_SPACE_FLAG: String = "--max-old-space-size=512"
        private const val PID_START_TOLERANCE_MS: Long = 2_000L
    }
}
