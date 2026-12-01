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
public data class McpServerRegistration(
    val serverId: String,
    val profile: String,
    val url: String,
    val token: String = "",
    val managedByPluginId: String? = null,
)

@Serializable
public data class McpClientServerEntry(
    val transport: String = "streamable-http",
    val url: String,
    val profile: String? = null,
    val headers: Map<String, String> = emptyMap(),
)

@Serializable
public data class StandardMcpConfigFile(
    val mcpServers: Map<String, McpClientServerEntry>,
)

@Serializable
public data class RegisteredUiPluginPages(
    val pluginId: String,
    val pages: List<ManifestUiPageSpec>,
    val webUrl: String? = null,
    val baseUrl: String? = null,
) {
    /**
     * Resolves the loopback Web URL for a specific page (`page.webPath` relative to plugin HTTP root,
     * falling back to the plugin's top-level [webUrl]). Only accepts safe relative paths starting with `/`.
     */
    public fun resolveWebUrlForPage(pageId: String): String? {
        val page = pages.firstOrNull { it.id == pageId }
        val customPath = page?.webPath?.trim()?.takeIf { path ->
            path.startsWith("/") && !path.contains("..") && path.none { it.isWhitespace() }
        }
        val origin = baseUrl?.trim()?.trimEnd('/')
            ?: webUrl?.trim()?.let { raw ->
                val schemeIdx = raw.indexOf("://")
                if (schemeIdx > 0) {
                    val slashIdx = raw.indexOf('/', schemeIdx + 3)
                    if (slashIdx > 0) raw.substring(0, slashIdx) else raw
                } else {
                    null
                }
            }
        val resolved = when {
            customPath != null && origin != null -> "$origin$customPath"
            else -> webUrl?.trim()?.takeIf { it.isNotEmpty() }
        } ?: return null
        val inheritedToken = extractQueryParam(webUrl, "uiToken")
        return if (!inheritedToken.isNullOrBlank() && !resolved.contains("uiToken=")) {
            val sep = if (resolved.contains('?')) '&' else '?'
            "$resolved${sep}uiToken=$inheritedToken"
        } else {
            resolved
        }
    }

    private fun extractQueryParam(url: String?, key: String): String? {
        if (url.isNullOrBlank()) return null
        val qIdx = url.indexOf('?')
        if (qIdx < 0) return null
        val query = url.substring(qIdx + 1).substringBefore('#')
        for (pair in query.split('&')) {
            val eq = pair.indexOf('=')
            if (eq > 0 && pair.substring(0, eq) == key) {
                return pair.substring(eq + 1).takeIf { it.isNotEmpty() }
            }
        }
        return null
    }
}

/**
 * Manages registered MCP servers, plugin UI surface endpoints, explicit per-consumer
 * MCP bindings, and owner-only (0600) standard `mcpServers` JSON file injection.
 */
public class McpHostManager {
    private val lock = ReentrantReadWriteLock()
    private val json = Json { prettyPrint = true; encodeDefaults = true }

    private val serversById = LinkedHashMap<String, McpServerRegistration>()
    private val bindingsByConsumer = HashMap<String, MutableSet<String>>()
    private val uiSurfaceBaseUrlByPlugin = HashMap<String, String>()
    private val uiWebPathByPlugin = HashMap<String, String>()
    private val uiTokenByPlugin = HashMap<String, String>()
    private val uiPagesByPlugin = LinkedHashMap<String, List<ManifestUiPageSpec>>()

    public fun registerServer(registration: McpServerRegistration) = lock.write {
        val id = registration.serverId.trim()
        require(id.isNotEmpty()) { "serverId must not be blank" }
        require(registration.url.startsWith("http://") || registration.url.startsWith("https://")) {
            "MCP server URL must use http:// or https://"
        }
        serversById[id] = registration.copy(serverId = id)
    }

    public fun unregisterServer(serverId: String): Boolean = lock.write {
        val removed = serversById.remove(serverId.trim()) != null
        for (set in bindingsByConsumer.values) {
            set.remove(serverId.trim())
        }
        removed
    }

    public fun listServers(): List<McpServerRegistration> = lock.read { serversById.values.toList() }

    /**
     * Grants [consumerPluginId] access to the specified list of [serverIds].
     * Multiple servers sharing the same profile coexist cleanly by serverId namespace.
     */
    public fun bindConsumer(consumerPluginId: String, serverIds: Collection<String>) = lock.write {
        val consumer = consumerPluginId.trim()
        require(consumer.isNotEmpty()) { "consumerPluginId must not be blank" }
        val resolved = LinkedHashSet<String>()
        for (raw in serverIds) {
            val id = raw.trim()
            require(serversById.containsKey(id)) { "unknown MCP serverId '$id'" }
            resolved += id
        }
        bindingsByConsumer[consumer] = resolved
    }

    public fun buildConfigForConsumer(consumerPluginId: String): StandardMcpConfigFile = lock.read {
        val ids = bindingsByConsumer[consumerPluginId.trim()].orEmpty()
        val map = LinkedHashMap<String, McpClientServerEntry>()
        for (id in ids) {
            val reg = serversById[id] ?: continue
            val headers = if (reg.token.isNotBlank()) {
                mapOf("Authorization" to "Bearer ${reg.token}")
            } else {
                emptyMap()
            }
            map[id] = McpClientServerEntry(
                transport = "streamable-http",
                url = reg.url,
                profile = reg.profile,
                headers = headers,
            )
        }
        StandardMcpConfigFile(mcpServers = map)
    }

    /**
     * Writes an owner-readable-only (0600) `TENON_MCP_CONFIG_FILE` containing only the
     * MCP servers explicitly authorized for [consumerPluginId].
     */
    public fun writeInjectedConfig(consumerPluginId: String, targetFile: Path): Path {
        val config = buildConfigForConsumer(consumerPluginId)
        val parent = targetFile.parent
        if (parent != null) Files.createDirectories(parent)
        val encoded = json.encodeToString(StandardMcpConfigFile.serializer(), config)
        val tmp = targetFile.resolveSibling("${targetFile.fileName}.tmp.${ProcessHandle.current().pid()}.${System.nanoTime()}")
        Files.writeString(tmp, encoded, Charsets.UTF_8)
        applyOwnerOnlyPermissions(tmp)
        Files.move(tmp, targetFile, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        applyOwnerOnlyPermissions(targetFile)
        return targetFile
    }

    /**
     * Registers a plugin's loopback A2UI page endpoint (for GET /v1/ui/surface & POST /v1/ui/action).
     */
    public fun registerUiEndpoint(
        pluginId: String,
        baseUrl: String,
        pages: List<ManifestUiPageSpec> = emptyList(),
        webPath: String? = null,
        uiToken: String? = null,
    ) = lock.write {
        val cleanId = pluginId.trim()
        val cleanUrl = baseUrl.trim().trimEnd('/')
        require(cleanId.isNotEmpty()) { "pluginId must not be blank" }
        require(
            cleanUrl.startsWith("http://127.0.0.1:") ||
                cleanUrl.startsWith("http://localhost:") ||
                cleanUrl.startsWith("http://[::1]:"),
        ) { "UI surface endpoint must be loopback: '$cleanUrl'" }
        uiSurfaceBaseUrlByPlugin[cleanId] = cleanUrl
        uiPagesByPlugin[cleanId] = pages
        val cleanWebPath = webPath?.trim()?.takeIf { path ->
            path.startsWith("/") && !path.contains("..") && path.none { it.isWhitespace() }
        }
        if (cleanWebPath != null) {
            uiWebPathByPlugin[cleanId] = cleanWebPath
        } else {
            uiWebPathByPlugin.remove(cleanId)
        }
        val cleanToken = uiToken?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanToken != null) {
            uiTokenByPlugin[cleanId] = cleanToken
        } else {
            uiTokenByPlugin.remove(cleanId)
        }
    }

    public fun unregisterUiEndpoint(pluginId: String) = lock.write {
        val cleanId = pluginId.trim()
        uiSurfaceBaseUrlByPlugin.remove(cleanId)
        uiPagesByPlugin.remove(cleanId)
        uiWebPathByPlugin.remove(cleanId)
        uiTokenByPlugin.remove(cleanId)
    }

    public fun resolveUiEndpoint(pluginId: String): String? = lock.read {
        uiSurfaceBaseUrlByPlugin[pluginId.trim()]
    }

    public fun resolveUiToken(pluginId: String): String? = lock.read {
        uiTokenByPlugin[pluginId.trim()]
    }

    public fun listUiPages(): List<RegisteredUiPluginPages> = lock.read {
        uiPagesByPlugin.map { (pluginId, pages) ->
            val base = uiSurfaceBaseUrlByPlugin[pluginId]
            val token = uiTokenByPlugin[pluginId]
            val resolvedWebUrl = uiWebPathByPlugin[pluginId]?.let { path ->
                base?.let { origin ->
                    val raw = "$origin$path"
                    if (!token.isNullOrBlank()) {
                        val sep = if (raw.contains('?')) '&' else '?'
                        "$raw${sep}uiToken=$token"
                    } else {
                        raw
                    }
                }
            }
            RegisteredUiPluginPages(
                pluginId = pluginId,
                pages = pages,
                webUrl = resolvedWebUrl,
                baseUrl = base,
            )
        }
    }

    private fun applyOwnerOnlyPermissions(path: Path) {
        runCatching {
            Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------"))
        }
    }
}
