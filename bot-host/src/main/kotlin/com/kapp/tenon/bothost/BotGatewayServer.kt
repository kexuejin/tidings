// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@Serializable
private data class HealthResponse(
    val ok: Boolean,
    val hostNodeId: String,
    val botCount: Int,
)

@Serializable
private data class ErrorResponse(
    val ok: Boolean = false,
    val error: String,
    val detail: String? = null,
)

@Serializable
private data class UpdatesResponse(
    val ok: Boolean = true,
    val updates: List<BotUpdateEnvelope>,
)

@Serializable
private data class SendAckResponse(
    val ok: Boolean = true,
    val messageId: String,
    val senderId: String? = null,
    val duplicate: Boolean = false,
)

@Serializable
private data class PublicCatalogResponse(
    val ok: Boolean = true,
    val hostNodeId: String,
    val bots: List<PublicBotDescriptor>,
)

@Serializable
private data class UiPagesCatalogResponse(
    val ok: Boolean = true,
    val plugins: List<RegisteredUiPluginPages>,
)

@Serializable
private data class AdminCreateBotRequest(
    val botId: String,
    val displayName: String = "",
    val privacyMode: BotPrivacyMode = BotPrivacyMode.MENTION_ONLY,
    val commands: List<BotCommandSpec> = emptyList(),
)

@Serializable
private data class AdminBotIdRequest(
    val botId: String,
)

@Serializable
private data class AdminCreatedBotResponse(
    val ok: Boolean = true,
    val botId: String,
    val senderId: String,
    val botToken: String,
)

@Serializable
private data class AdminRotatedTokenResponse(
    val ok: Boolean = true,
    val botId: String,
    val botToken: String,
)

@Serializable
private data class AdminRevokedBotResponse(
    val ok: Boolean = true,
    val botId: String,
    val revoked: Boolean,
)

@Serializable
private data class PluginSyncBotsRequest(
    val bots: List<ManifestBotSpec> = emptyList(),
    val webhookUrl: String? = null,
)

@Serializable
private data class PluginSyncBotsResponse(
    val ok: Boolean = true,
    val pluginId: String,
    val bots: List<PublicBotDescriptor>,
)

@Serializable
public data class PluginGroupSummary(
    val groupId: String,
    val name: String,
    val seatedBotIds: List<String> = emptyList(),
)

/**
 * Pure IM host callback allowing an authenticated plugin bundle to query local groups
 * and seat or create groups exclusively with bots owned by that plugin.
 */
public interface BotGroupBridge {
    public fun listGroupsForPlugin(hostNodeId: String, ownedBotIds: Set<String>): List<PluginGroupSummary>
    public fun seatBotsInGroup(groupId: String, botIds: List<String>, remove: Boolean = false): Int
    public fun createGroupWithBots(name: String, description: String, botIds: List<String>): PluginGroupSummary?
}

@Serializable
private data class PluginGroupsListResponse(
    val ok: Boolean = true,
    val groups: List<PluginGroupSummary>,
)

@Serializable
private data class PluginGroupSeatRequest(
    val groupId: String,
    val botIds: List<String> = emptyList(),
    val action: String = "add",
)

@Serializable
private data class PluginGroupSeatResponse(
    val ok: Boolean = true,
    val groupId: String,
    val count: Int,
)

@Serializable
private data class PluginGroupCreateRequest(
    val name: String,
    val description: String = "",
    val botIds: List<String> = emptyList(),
)

@Serializable
private data class PluginGroupCreateResponse(
    val ok: Boolean = true,
    val group: PluginGroupSummary,
)

@Serializable
private data class AutomationListResponse(
    val ok: Boolean = true,
    val rules: List<BotAutomationRule>,
)

@Serializable
private data class AutomationUpsertRequest(
    val id: String? = null,
    val name: String,
    val enabled: Boolean = true,
    val scheduleType: String = "interval",
    val intervalMinutes: Int = 60,
    val timeOfDay: String = "09:30",
    val cron: String = "0 9 * * 1-5",
    val targetBotId: String,
    val conversationId: String = "",
    val prompt: String,
)

@Serializable
private data class AutomationRuleResponse(
    val ok: Boolean = true,
    val rule: BotAutomationRule,
)

@Serializable
private data class AutomationIdRequest(
    val id: String,
)

@Serializable
private data class AutomationToggleRequest(
    val id: String,
    val enabled: Boolean,
)

@Serializable
private data class AutomationRunResponse(
    val ok: Boolean,
    val ruleId: String,
    val detail: String,
)

@Serializable
private data class AutomationDeleteResponse(
    val ok: Boolean = true,
    val id: String,
    val deleted: Boolean,
)

/**
 * Local loopback HTTP Bot Gateway (pure IM Bot base + A2UI surface proxy).
 *
 * Routes:
 * - GET  /healthz
 * - GET  /v1/bots
 * - GET  /v1/bot/updates?offset=<seq>&timeout=<sec>&limit=<n>
 * - POST /v1/bot/send
 * - POST /v1/plugin/bots/sync
 * - GET  /v1/plugin/groups
 * - POST /v1/plugin/groups/seat
 * - POST /v1/plugin/groups/create
 * - GET  /v1/ui/surface?pluginId=<id>&page=<pageId>
 * - GET  /v1/automations
 * - POST /v1/automations
 * - POST /v1/automations/run
 * - POST /v1/automations/toggle
 * - POST /v1/automations/delete
 */
public class BotGatewayServer(
    private val registry: BotRegistry,
    private val bus: BotDeliveryBus,
    private val mcpHost: McpHostManager = McpHostManager(),
    private val bindHost: String = "127.0.0.1",
    private val requestedPort: Int = 0,
    private val maxLongPollSeconds: Long = 30L,
    /** Optional admin bearer token enabling local BotFather routes (/v1/admin/bots*). Disabled when blank. */
    private val adminToken: String? = null,
    private val groupBridgeProvider: () -> BotGroupBridge? = { null },
    private val scheduler: BotAutomationScheduler? = null,
) : AutoCloseable {

    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }
    private val uiProxyClient: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(3))
        .build()

    private var server: HttpServer? = null
    private var executor: ExecutorService? = null

    public val port: Int
        get() = server?.address?.port ?: error("BotGatewayServer is not started")

    public val baseUrl: String
        get() = "http://$bindHost:$port"

    public fun start(): BotGatewayServer {
        check(server == null) { "BotGatewayServer already started" }
        val addr = InetSocketAddress(InetAddress.getByName(bindHost), requestedPort)
        require(addr.address.isLoopbackAddress) {
            "BotGatewayServer refuses to bind non-loopback address '$bindHost'"
        }
        val pool = Executors.newCachedThreadPool { r ->
            Thread(r, "tenon-bot-gateway").apply { isDaemon = true }
        }
        val http = HttpServer.create(addr, 0)
        http.executor = pool
        http.createContext("/healthz") { ex -> handleSafely(ex, ::handleHealth) }
        http.createContext("/v1/bots") { ex -> handleSafely(ex, ::handlePublicBots) }
        http.createContext("/v1/bot/updates") { ex -> handleSafely(ex, ::handleUpdates) }
        http.createContext("/v1/bot/send") { ex -> handleSafely(ex, ::handleSend) }
        http.createContext("/v1/plugin/bots/sync") { ex -> handleSafely(ex, ::handlePluginSyncBots) }
        http.createContext("/v1/plugin/groups") { ex -> handleSafely(ex, ::handlePluginGroupsList) }
        http.createContext("/v1/plugin/groups/seat") { ex -> handleSafely(ex, ::handlePluginGroupsSeat) }
        http.createContext("/v1/plugin/groups/create") { ex -> handleSafely(ex, ::handlePluginGroupsCreate) }
        http.createContext("/v1/ui/pages") { ex -> handleSafely(ex, ::handleUiPagesCatalog) }
        http.createContext("/v1/ui/surface") { ex -> handleSafely(ex, ::handleUiSurfaceProxy) }
        http.createContext("/v1/ui/action") { ex -> handleSafely(ex, ::handleUiActionProxy) }
        http.createContext("/v1/admin/bots") { ex -> handleSafely(ex, ::handleAdminCreateBot) }
        http.createContext("/v1/admin/bots/rotate") { ex -> handleSafely(ex, ::handleAdminRotateBot) }
        http.createContext("/v1/admin/bots/revoke") { ex -> handleSafely(ex, ::handleAdminRevokeBot) }
        http.createContext("/v1/automations") { ex -> handleSafely(ex, ::handleAutomations) }
        http.createContext("/v1/automations/run") { ex -> handleSafely(ex, ::handleAutomationRun) }
        http.createContext("/v1/automations/toggle") { ex -> handleSafely(ex, ::handleAutomationToggle) }
        http.createContext("/v1/automations/delete") { ex -> handleSafely(ex, ::handleAutomationDelete) }
        http.start()
        this.executor = pool
        this.server = http
        return this
    }

    override fun close() {
        server?.stop(0)
        server = null
        executor?.shutdownNow()
        executor = null
    }

    private fun handleSafely(exchange: HttpExchange, handler: (HttpExchange) -> Unit) {
        try {
            handler(exchange)
        } catch (err: Exception) {
            writeJson(
                exchange,
                500,
                json.encodeToString(
                    ErrorResponse.serializer(),
                    ErrorResponse(error = "internal_error", detail = err.message),
                ),
            )
        } finally {
            exchange.close()
        }
    }

    private fun handleHealth(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val payload = HealthResponse(
            ok = true,
            hostNodeId = registry.hostNodeId,
            botCount = registry.listPublicCatalog().size,
        )
        writeJson(exchange, 200, json.encodeToString(HealthResponse.serializer(), payload))
    }

    private fun handlePublicBots(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val payload = PublicCatalogResponse(
            hostNodeId = registry.hostNodeId,
            bots = registry.listPublicCatalog(),
        )
        writeJson(exchange, 200, json.encodeToString(PublicCatalogResponse.serializer(), payload))
    }

    private fun handleUpdates(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        val query = parseQuery(exchange.requestURI.rawQuery)
        val afterOffset = query["offset"]?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
        val timeoutSec = query["timeout"]?.toLongOrNull()?.coerceIn(0L, maxLongPollSeconds) ?: 0L
        val limit = query["limit"]?.toIntOrNull()?.coerceIn(1, 200) ?: 50

        val botIds = when (principal) {
            is TokenAuthPrincipal.SingleBot -> setOf(principal.botId)
            is TokenAuthPrincipal.PluginBundle -> principal.allowedBotIds
        }
        val updates = bus.pollUpdates(
            botIds = botIds,
            afterOffset = afterOffset,
            timeoutMs = timeoutSec * 1_000L,
            limit = limit,
        )
        writeJson(exchange, 200, json.encodeToString(UpdatesResponse.serializer(), UpdatesResponse(updates = updates)))
    }

    private fun handleSend(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
        if (raw == null) {
            writeError(exchange, 413, "payload_too_large", "Body exceeds ${BotHostConstants.MAX_HTTP_BODY_BYTES} bytes")
            return
        }
        val request = runCatching { json.decodeFromString(BotOutboundRequest.serializer(), raw) }.getOrNull()
        if (request == null) {
            writeError(exchange, 400, "invalid_json", "Request body is not a valid BotOutboundRequest")
            return
        }

        when (val result = bus.acceptOutbound(principal, request)) {
            is OutboundSendResult.Accepted -> {
                val ack = SendAckResponse(
                    messageId = result.message.messageId,
                    senderId = result.message.senderId,
                    duplicate = false,
                )
                writeJson(exchange, 200, json.encodeToString(SendAckResponse.serializer(), ack))
            }
            is OutboundSendResult.Duplicate -> {
                val ack = SendAckResponse(
                    messageId = result.messageId,
                    duplicate = true,
                )
                writeJson(exchange, 200, json.encodeToString(SendAckResponse.serializer(), ack))
            }
            is OutboundSendResult.Rejected -> {
                writeError(exchange, result.httpStatus, result.errorCode, result.detail)
            }
        }
    }

    private fun handleUiPagesCatalog(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val payload = UiPagesCatalogResponse(plugins = mcpHost.listUiPages())
        writeJson(exchange, 200, json.encodeToString(UiPagesCatalogResponse.serializer(), payload))
    }

    private fun handleUiSurfaceProxy(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val query = parseQuery(exchange.requestURI.rawQuery)
        val pluginId = query["pluginId"]?.trim().orEmpty()
        val page = query["page"]?.trim().orEmpty()
        if (pluginId.isEmpty() || page.isEmpty()) {
            writeError(exchange, 400, "missing_query_params", "Both pluginId and page query parameters are required")
            return
        }
        val base = mcpHost.resolveUiEndpoint(pluginId)
        if (base == null) {
            writeError(exchange, 404, "ui_endpoint_not_found", "No UI surface endpoint registered for '$pluginId'")
            return
        }
        val encodedPage = URLEncoder.encode(page, Charsets.UTF_8)
        val target = "$base/ui/surface?page=$encodedPage"
        val uiToken = mcpHost.resolveUiToken(pluginId)
        val reqBuilder = HttpRequest.newBuilder()
            .uri(URI.create(target))
            .timeout(Duration.ofSeconds(5))
            .GET()
        if (!uiToken.isNullOrBlank()) {
            reqBuilder.header("X-Tenon-UI-Token", uiToken)
        }
        val req = reqBuilder.build()
        val upstream = runCatching {
            uiProxyClient.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
        }.getOrElse { err ->
            writeError(exchange, 502, "ui_upstream_unreachable", err.message)
            return
        }
        if (upstream.statusCode() !in 200..299) {
            writeError(exchange, 502, "ui_upstream_error", "Upstream returned HTTP ${upstream.statusCode()}")
            return
        }
        forwardValidatedUiPayload(exchange, upstream.body())
    }

    private fun handleUiActionProxy(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val query = parseQuery(exchange.requestURI.rawQuery)
        val pluginId = query["pluginId"]?.trim().orEmpty()
        if (pluginId.isEmpty()) {
            writeError(exchange, 400, "missing_query_params", "pluginId query parameter is required")
            return
        }
        val base = mcpHost.resolveUiEndpoint(pluginId)
        if (base == null) {
            writeError(exchange, 404, "ui_endpoint_not_found", "No UI surface endpoint registered for '$pluginId'")
            return
        }
        val rawBody = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
        if (rawBody == null) {
            writeError(exchange, 413, "payload_too_large", "Body exceeds ${BotHostConstants.MAX_HTTP_BODY_BYTES} bytes")
            return
        }
        val parsedBody = runCatching { json.parseToJsonElement(rawBody) }.getOrNull() as? JsonObject
        if (parsedBody == null) {
            writeError(exchange, 400, "invalid_json", "Action body must be a JSON object")
            return
        }
        val uiToken = mcpHost.resolveUiToken(pluginId)
        val reqBuilder = HttpRequest.newBuilder()
            .uri(URI.create("$base/ui/action"))
            .timeout(Duration.ofSeconds(5))
            .header("Content-Type", "application/json; charset=utf-8")
            .POST(HttpRequest.BodyPublishers.ofString(rawBody, Charsets.UTF_8))
        if (!uiToken.isNullOrBlank()) {
            reqBuilder.header("X-Tenon-UI-Token", uiToken)
        }
        val req = reqBuilder.build()
        val upstream = runCatching {
            uiProxyClient.send(req, HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
        }.getOrElse { err ->
            writeError(exchange, 502, "ui_upstream_unreachable", err.message)
            return
        }
        if (upstream.statusCode() !in 200..299) {
            writeError(exchange, 502, "ui_upstream_error", "Upstream returned HTTP ${upstream.statusCode()}")
            return
        }
        forwardValidatedUiPayload(exchange, upstream.body())
    }

    private fun forwardValidatedUiPayload(exchange: HttpExchange, rawBody: String) {
        val parsed = runCatching { json.parseToJsonElement(rawBody) }.getOrNull()
        if (parsed == null) {
            writeError(exchange, 502, "invalid_ui_surface", "Upstream response is not valid JSON")
            return
        }
        val surfaceArray: JsonArray? = when (parsed) {
            is JsonArray -> parsed
            is JsonObject -> parsed["a2ui"] as? JsonArray
            else -> null
        }
        if (surfaceArray != null) {
            val check = A2uiCardValidator.validate(surfaceArray)
            if (check is BotValidationResult.Invalid) {
                writeError(exchange, 502, check.code, check.message)
                return
            }
        } else if (parsed !is JsonObject) {
            writeError(exchange, 502, "invalid_ui_surface", "Upstream response must be an A2UI JSON array or object")
            return
        }
        writeJson(exchange, 200, json.encodeToString(JsonElement.serializer(), parsed))
    }

    private fun handleAdminCreateBot(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        if (!authorizeAdmin(exchange)) return
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AdminCreateBotRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val minted = runCatching {
            registry.registerBot(
                rawBotId = req.botId,
                displayName = req.displayName,
                privacyMode = req.privacyMode,
                deliveryMode = BotDeliveryMode.LONG_POLL,
                commands = req.commands,
            )
        }.getOrElse { err ->
            writeError(exchange, 400, "invalid_bot_registration", err.message)
            return
        }
        val resp = AdminCreatedBotResponse(
            botId = minted.bot.botId,
            senderId = minted.senderId,
            botToken = minted.botToken,
        )
        writeJson(exchange, 200, json.encodeToString(AdminCreatedBotResponse.serializer(), resp))
    }

    private fun handleAdminRotateBot(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        if (!authorizeAdmin(exchange)) return
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AdminBotIdRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val fresh = runCatching { registry.rotateBotToken(req.botId) }.getOrElse { err ->
            writeError(exchange, 404, "bot_not_found", err.message)
            return
        }
        val resp = AdminRotatedTokenResponse(botId = req.botId.trim(), botToken = fresh)
        writeJson(exchange, 200, json.encodeToString(AdminRotatedTokenResponse.serializer(), resp))
    }

    private fun handleAdminRevokeBot(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        if (!authorizeAdmin(exchange)) return
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AdminBotIdRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val revoked = registry.revokeBot(req.botId)
        val resp = AdminRevokedBotResponse(botId = req.botId.trim(), revoked = revoked)
        writeJson(exchange, 200, json.encodeToString(AdminRevokedBotResponse.serializer(), resp))
    }

    private fun handlePluginSyncBots(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        if (principal !is TokenAuthPrincipal.PluginBundle) {
            writeError(exchange, 403, "forbidden", "Only plugin-scoped tokens may synchronize plugin bots")
            return
        }
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(PluginSyncBotsRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        runCatching {
            registry.syncPluginBots(
                pluginId = principal.pluginId,
                botSpecs = req.bots,
                webhookUrl = req.webhookUrl,
            )
        }.onFailure { err ->
            writeError(exchange, 400, "invalid_bot_sync", err.message)
            return
        }
        val owned = registry.listPublicCatalog().filter { it.pluginId == principal.pluginId }
        val resp = PluginSyncBotsResponse(
            pluginId = principal.pluginId,
            bots = owned,
        )
        writeJson(exchange, 200, json.encodeToString(PluginSyncBotsResponse.serializer(), resp))
    }

    private fun handlePluginGroupsList(exchange: HttpExchange) {
        if (exchange.requestMethod != "GET") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        if (principal !is TokenAuthPrincipal.PluginBundle) {
            writeError(exchange, 403, "forbidden", "Only plugin-scoped tokens may list groups")
            return
        }
        val bridge = groupBridgeProvider()
        val ownedIds = registry.listPublicCatalog()
            .filter { it.pluginId == principal.pluginId }
            .map { it.botId.lowercase() }
            .toSet()
        val groups = bridge?.listGroupsForPlugin(registry.hostNodeId, ownedIds).orEmpty()
        writeJson(exchange, 200, json.encodeToString(PluginGroupsListResponse.serializer(), PluginGroupsListResponse(groups = groups)))
    }

    private fun handlePluginGroupsSeat(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        if (principal !is TokenAuthPrincipal.PluginBundle) {
            writeError(exchange, 403, "forbidden", "Only plugin-scoped tokens may seat plugin bots in groups")
            return
        }
        val bridge = groupBridgeProvider()
        if (bridge == null) {
            writeError(exchange, 503, "group_bridge_unavailable", "Host group bridge is not attached")
            return
        }
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(PluginGroupSeatRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val cleanGroupId = req.groupId.trim().removePrefix("group:")
        if (cleanGroupId.isEmpty()) {
            writeError(exchange, 400, "invalid_group_id", "groupId is required")
            return
        }
        val ownedIds = registry.listPublicCatalog()
            .filter { it.pluginId == principal.pluginId }
            .map { it.botId.lowercase() }
            .toSet()
        val requestedIds = req.botIds.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.distinct()
        if (requestedIds.isEmpty()) {
            writeError(exchange, 400, "missing_bot_ids", "At least one botId is required")
            return
        }
        val unowned = requestedIds.filter { it !in ownedIds }
        if (unowned.isNotEmpty()) {
            writeError(exchange, 403, "bot_not_owned", "Bots not owned by plugin '${principal.pluginId}': ${unowned.joinToString()}")
            return
        }
        val remove = req.action.equals("remove", ignoreCase = true)
        val count = bridge.seatBotsInGroup(cleanGroupId, requestedIds, remove = remove)
        writeJson(
            exchange,
            200,
            json.encodeToString(
                PluginGroupSeatResponse.serializer(),
                PluginGroupSeatResponse(groupId = cleanGroupId, count = count),
            ),
        )
    }

    private fun handlePluginGroupsCreate(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val principal = authenticateExchange(exchange)
        if (principal == null) {
            writeError(exchange, 401, "unauthorized", "Missing or invalid Bearer token")
            return
        }
        if (principal !is TokenAuthPrincipal.PluginBundle) {
            writeError(exchange, 403, "forbidden", "Only plugin-scoped tokens may create team groups")
            return
        }
        val bridge = groupBridgeProvider()
        if (bridge == null) {
            writeError(exchange, 503, "group_bridge_unavailable", "Host group bridge is not attached")
            return
        }
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(PluginGroupCreateRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val name = req.name.trim()
        if (name.isEmpty()) {
            writeError(exchange, 400, "invalid_group_name", "name is required")
            return
        }
        val ownedIds = registry.listPublicCatalog()
            .filter { it.pluginId == principal.pluginId }
            .map { it.botId.lowercase() }
            .toSet()
        val requestedIds = req.botIds.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.distinct()
        if (requestedIds.isEmpty()) {
            writeError(exchange, 400, "missing_bot_ids", "At least one botId is required")
            return
        }
        val unowned = requestedIds.filter { it !in ownedIds }
        if (unowned.isNotEmpty()) {
            writeError(exchange, 403, "bot_not_owned", "Bots not owned by plugin '${principal.pluginId}': ${unowned.joinToString()}")
            return
        }
        val created = bridge.createGroupWithBots(name, req.description.trim(), requestedIds)
        if (created == null) {
            writeError(exchange, 400, "group_create_failed", "Host refused group creation")
            return
        }
        writeJson(
            exchange,
            200,
            json.encodeToString(PluginGroupCreateResponse.serializer(), PluginGroupCreateResponse(group = created)),
        )
    }

    private fun handleAutomations(exchange: HttpExchange) {
        val sched = scheduler
        if (sched == null) {
            writeError(exchange, 503, "scheduler_unavailable", "Automation scheduler is not attached")
            return
        }
        when (exchange.requestMethod) {
            "GET" -> {
                writeJson(
                    exchange,
                    200,
                    json.encodeToString(AutomationListResponse.serializer(), AutomationListResponse(rules = sched.listRules())),
                )
            }
            "POST" -> {
                val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
                    ?: return writeError(exchange, 413, "payload_too_large")
                val req = runCatching { json.decodeFromString(AutomationUpsertRequest.serializer(), raw) }.getOrNull()
                    ?: return writeError(exchange, 400, "invalid_json")
                val saved = runCatching {
                    sched.upsertRule(
                        BotAutomationDraft(
                            id = req.id,
                            name = req.name,
                            enabled = req.enabled,
                            scheduleType = req.scheduleType,
                            intervalMinutes = req.intervalMinutes,
                            timeOfDay = req.timeOfDay,
                            cron = req.cron,
                            targetBotId = req.targetBotId,
                            conversationId = req.conversationId,
                            prompt = req.prompt,
                        ),
                    )
                }.getOrElse { err ->
                    writeError(exchange, 400, "invalid_automation_rule", err.message)
                    return
                }
                writeJson(
                    exchange,
                    200,
                    json.encodeToString(AutomationRuleResponse.serializer(), AutomationRuleResponse(rule = saved)),
                )
            }
            else -> writeError(exchange, 405, "method_not_allowed")
        }
    }

    private fun handleAutomationRun(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val sched = scheduler ?: return writeError(exchange, 503, "scheduler_unavailable")
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AutomationIdRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val outcome = sched.runNow(req.id.trim(), trigger = "api")
        val status = if (outcome.ok) 200 else if (outcome.detail == "rule_not_found") 404 else 409
        writeJson(
            exchange,
            status,
            json.encodeToString(
                AutomationRunResponse.serializer(),
                AutomationRunResponse(ok = outcome.ok, ruleId = outcome.ruleId, detail = outcome.detail),
            ),
        )
    }

    private fun handleAutomationToggle(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val sched = scheduler ?: return writeError(exchange, 503, "scheduler_unavailable")
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AutomationToggleRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val updated = sched.setEnabled(req.id.trim(), req.enabled)
            ?: return writeError(exchange, 404, "rule_not_found")
        writeJson(
            exchange,
            200,
            json.encodeToString(AutomationRuleResponse.serializer(), AutomationRuleResponse(rule = updated)),
        )
    }

    private fun handleAutomationDelete(exchange: HttpExchange) {
        if (exchange.requestMethod != "POST") {
            writeError(exchange, 405, "method_not_allowed")
            return
        }
        val sched = scheduler ?: return writeError(exchange, 503, "scheduler_unavailable")
        val raw = readBoundedBody(exchange, BotHostConstants.MAX_HTTP_BODY_BYTES)
            ?: return writeError(exchange, 413, "payload_too_large")
        val req = runCatching { json.decodeFromString(AutomationIdRequest.serializer(), raw) }.getOrNull()
            ?: return writeError(exchange, 400, "invalid_json")
        val id = req.id.trim()
        val deleted = sched.deleteRule(id)
        writeJson(
            exchange,
            if (deleted) 200 else 404,
            json.encodeToString(AutomationDeleteResponse.serializer(), AutomationDeleteResponse(ok = deleted, id = id, deleted = deleted)),
        )
    }

    private fun authorizeAdmin(exchange: HttpExchange): Boolean {
        val expected = adminToken?.trim()?.takeIf { it.isNotEmpty() }
        if (expected == null) {
            writeError(exchange, 403, "admin_routes_disabled", "Admin token is not configured on this gateway")
            return false
        }
        val header = exchange.requestHeaders.getFirst("Authorization")?.trim().orEmpty()
        if (header != "Bearer $expected") {
            writeError(exchange, 401, "unauthorized", "Missing or invalid admin Bearer token")
            return false
        }
        return true
    }

    private fun authenticateExchange(exchange: HttpExchange): TokenAuthPrincipal? {
        val header = exchange.requestHeaders.getFirst("Authorization")?.trim() ?: return null
        if (!header.startsWith("Bearer ", ignoreCase = true)) return null
        val token = header.substring(7).trim()
        return registry.authenticate(token)
    }

    private fun readBoundedBody(exchange: HttpExchange, maxBytes: Int): String? {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        val input = exchange.requestBody
        var total = 0
        while (true) {
            val read = input.read(buf)
            if (read < 0) break
            total += read
            if (total > maxBytes) return null
            out.write(buf, 0, read)
        }
        return out.toString(Charsets.UTF_8)
    }

    private fun parseQuery(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrBlank()) return emptyMap()
        val result = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val key = if (idx >= 0) pair.substring(0, idx) else pair
            val value = if (idx >= 0) pair.substring(idx + 1) else ""
            result[URLDecoder.decode(key, Charsets.UTF_8)] = URLDecoder.decode(value, Charsets.UTF_8)
        }
        return result
    }

    private fun writeError(exchange: HttpExchange, status: Int, code: String, detail: String? = null) {
        writeJson(
            exchange,
            status,
            json.encodeToString(ErrorResponse.serializer(), ErrorResponse(error = code, detail = detail)),
        )
    }

    private fun writeJson(exchange: HttpExchange, status: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        exchange.responseHeaders.set("Content-Type", "application/json; charset=utf-8")
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }
}
