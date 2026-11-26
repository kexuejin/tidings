// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.RegisteredUiPluginPages
import com.kapp.tenon.ui.a2ui.A2uiActionEvent
import com.kapp.tenon.ui.a2ui.PluginA2uiPageClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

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
