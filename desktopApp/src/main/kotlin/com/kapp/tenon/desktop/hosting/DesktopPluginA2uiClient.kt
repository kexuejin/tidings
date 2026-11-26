// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.McpServerRegistration
import com.kapp.tenon.bothost.RegisteredUiPluginPages
import com.kapp.tenon.ui.a2ui.A2uiActionEvent
import com.kapp.tenon.ui.a2ui.PluginA2uiPageClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

public data class DiscoveredRunnerModel(
    val id: String,
    val label: String,
    val provider: String = "",
    val model: String = "",
)

public data class DiscoveredRunnerInfo(
    val serverId: String,
    val healthy: Boolean,
    val detail: String,
    val backend: String,
    val models: List<DiscoveredRunnerModel>,
)

/**
 * Desktop loopback HTTP client backing [com.kapp.tenon.ui.a2ui.PluginA2uiPageHost]
 * against the local `:bot-host` gateway (`/v1/ui/pages`, `/v1/ui/surface`, `/v1/ui/action`).
 */
public class DesktopPluginA2uiClient(
    private val gatewayBaseUrlProvider: () -> String?,
) : PluginA2uiPageClient {

    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(3))
        .build()

    public suspend fun listRegisteredPages(): List<RegisteredUiPluginPages> = withContext(Dispatchers.IO) {
        val base = gatewayBaseUrlProvider()?.trimEnd('/') ?: return@withContext emptyList()
        runCatching {
            val req = HttpRequest.newBuilder()
                .uri(URI.create("$base/v1/ui/pages"))
                .timeout(Duration.ofSeconds(5))
                .GET()
                .build()
            val res = http.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
            if (res.statusCode() !in 200..299) return@runCatching emptyList()
            val pluginsElement = json.parseToJsonElement(res.body()).jsonObject["plugins"]
                ?: return@runCatching emptyList()
            json.decodeFromJsonElement(ListSerializer(RegisteredUiPluginPages.serializer()), pluginsElement)
        }.getOrDefault(emptyList())
    }

    override suspend fun fetchPageRaw(pluginId: String, pageId: String): Result<String> = withContext(Dispatchers.IO) {
        val base = gatewayBaseUrlProvider()?.trimEnd('/')
            ?: return@withContext Result.failure(IllegalStateException("bot-host gateway is not running"))
        runCatching {
            val pId = URLEncoder.encode(pluginId, Charsets.UTF_8)
            val pg = URLEncoder.encode(pageId, Charsets.UTF_8)
            val req = HttpRequest.newBuilder()
                .uri(URI.create("$base/v1/ui/surface?pluginId=$pId&page=$pg"))
                .timeout(Duration.ofSeconds(5))
                .GET()
                .build()
            val res = http.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
            if (res.statusCode() !in 200..299) {
                error("HTTP ${res.statusCode()}: ${res.body()}")
            }
            res.body()
        }
    }

    /**
     * Queries a running `runner`-profile MCP server's `runner_list_targets` tool over loopback
     * to discover live health and selectable models for Settings dropdowns.
     */
    public suspend fun listRunnerTargets(server: McpServerRegistration): DiscoveredRunnerInfo =
        withContext(Dispatchers.IO) {
            runCatching {
                val rpcBody = buildJsonObject {
                    put("jsonrpc", "2.0")
                    put("id", 1)
                    put("method", "tools/call")
                    put(
                        "params",
                        buildJsonObject {
                            put("name", "runner_list_targets")
                            put("arguments", buildJsonObject {})
                        },
                    )
                }.toString()
                val builder = HttpRequest.newBuilder()
                    .uri(URI.create(server.url))
                    .timeout(Duration.ofSeconds(4))
                    .header("Content-Type", "application/json; charset=utf-8")
                    .POST(HttpRequest.BodyPublishers.ofString(rpcBody, Charsets.UTF_8))
                if (server.token.isNotBlank()) {
                    builder.header("Authorization", "Bearer ${server.token}")
                }
                val res = http.send(builder.build(), HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
                if (res.statusCode() !in 200..299) {
                    return@runCatching DiscoveredRunnerInfo(
                        serverId = server.serverId,
                        healthy = false,
                        detail = "HTTP ${res.statusCode()}",
                        backend = server.profile,
                        models = emptyList(),
                    )
                }
                val root = json.parseToJsonElement(res.body()).jsonObject
                val resultObj = root["result"]?.jsonObject
                val structured = resultObj?.get("structuredContent")?.jsonObject
                    ?: resultObj?.get("content")?.jsonArray?.firstOrNull()?.jsonObject
                        ?.get("text")?.jsonPrimitive?.contentOrNull
                        ?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }
                if (structured == null) {
                    return@runCatching DiscoveredRunnerInfo(
                        serverId = server.serverId,
                        healthy = true,
                        detail = "",
                        backend = server.profile,
                        models = emptyList(),
                    )
                }
                val healthy = structured["healthy"]?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: true
                val detail = structured["detail"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val backend = structured["backend"]?.jsonPrimitive?.contentOrNull ?: server.profile
                val targets = structured["targets"]?.jsonArray.orEmpty().mapNotNull { elem ->
                    val obj = elem.jsonObject
                    val id = obj["id"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val label = obj["label"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val provider = obj["provider"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val model = obj["model"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (id.isEmpty() && model.isEmpty()) null
                    else DiscoveredRunnerModel(
                        id = id.ifEmpty { model },
                        label = label.ifEmpty { model.ifEmpty { id } },
                        provider = provider,
                        model = model,
                    )
                }
                DiscoveredRunnerInfo(
                    serverId = server.serverId,
                    healthy = healthy,
                    detail = detail,
                    backend = backend,
                    models = targets,
                )
            }.getOrElse { err ->
                DiscoveredRunnerInfo(
                    serverId = server.serverId,
                    healthy = false,
                    detail = err.message ?: err::class.simpleName.orEmpty(),
                    backend = server.profile,
                    models = emptyList(),
                )
            }
        }

    override suspend fun submitActionRaw(pluginId: String, event: A2uiActionEvent): Result<String> =
        withContext(Dispatchers.IO) {
            val base = gatewayBaseUrlProvider()?.trimEnd('/')
                ?: return@withContext Result.failure(IllegalStateException("bot-host gateway is not running"))
            runCatching {
                val pId = URLEncoder.encode(pluginId, Charsets.UTF_8)
                val body = buildJsonObject {
                    put("surfaceId", event.surfaceId)
                    put("actionId", event.actionId)
                    put("dataModel", event.dataModel)
                }.toString()
                val req = HttpRequest.newBuilder()
                    .uri(URI.create("$base/v1/ui/action?pluginId=$pId"))
                    .timeout(Duration.ofSeconds(8))
                    .header("Content-Type", "application/json; charset=utf-8")
                    .POST(HttpRequest.BodyPublishers.ofString(body, Charsets.UTF_8))
                    .build()
                val res = http.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
                if (res.statusCode() !in 200..299) {
                    error("HTTP ${res.statusCode()}: ${res.body()}")
                }
                res.body()
            }
        }
}
