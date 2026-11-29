// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.A2uiCardValidator
import com.kapp.tenon.bothost.BotAutomationScheduler
import com.kapp.tenon.bothost.BotDeliveredMessage
import com.kapp.tenon.bothost.BotDeliveryBus
import com.kapp.tenon.bothost.BotGatewayServer
import com.kapp.tenon.bothost.BotGrantPolicy
import com.kapp.tenon.bothost.BotGroupBridge
import com.kapp.tenon.bothost.BotInboundEvent
import com.kapp.tenon.bothost.BotMessageRouter
import com.kapp.tenon.bothost.BotMessageSink
import com.kapp.tenon.bothost.BotRegistry
import com.kapp.tenon.bothost.BotValidationResult
import com.kapp.tenon.bothost.InboundDispatchResult
import com.kapp.tenon.bothost.IncomingChatMessage
import com.kapp.tenon.bothost.ManagedPluginSupervisor
import com.kapp.tenon.bothost.McpHostManager
import com.kapp.tenon.bothost.PluginCatalogManager
import com.kapp.tenon.bothost.PluginGroupSummary
import com.kapp.tenon.bothost.RoutedBotDispatch
import com.kapp.tenon.core.protocol.CodecInvoke
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.domain.model.RemotePluginPageItem
import com.kapp.tenon.domain.model.RemotePluginUiCodec
import com.kapp.tenon.domain.model.RemotePluginUiEntry
import com.kapp.tenon.domain.model.RemotePluginUiHostReply
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.UUID

/**
 * Clean desktop-shell bridge connecting the pure `:bot-host` module directly to
 * [RelayController] without pulling in any legacy CLI driver or orchestration code.
 *
 * - Outbound: translates [BotDeliveredMessage] (plain text or A2UI v0.9 + surfaceUpdate)
 *   into [RelayController.publishBotMessage] for local in-place rev persistence AND real
 *   IM group/direct wire broadcast to mobile & peers.
 * - Inbound: routes human conversation messages/commands and A2UI card callbacks through
 *   [BotMessageRouter] and [BotDeliveryBus] under host sovereignty grants and echo guard.
 */
public class DesktopBotHostBridge private constructor(
    public val hostNodeId: String,
    dataDirectory: Path,
    private val outboundSink: BotMessageSink,
    initialOwnerNodeIds: Set<String> = setOf(hostNodeId),
    pluginSearchDirs: List<Path> = listOf(dataDirectory.resolve("plugins")),
    bindPort: Int = 0,
    private val clock: () -> Long = System::currentTimeMillis,
) : AutoCloseable {

    public constructor(
        hostNodeId: String,
        dataDirectory: Path,
        appendToConversation: (MessageUi) -> Unit,
        initialOwnerNodeIds: Set<String> = setOf(hostNodeId),
        pluginSearchDirs: List<Path> = listOf(dataDirectory.resolve("plugins")),
        bindPort: Int = 0,
        clock: () -> Long = System::currentTimeMillis,
    ) : this(
        hostNodeId = hostNodeId,
        dataDirectory = dataDirectory,
        outboundSink = BotMessageSink { delivered -> appendToConversation(toMessageUi(delivered)) },
        initialOwnerNodeIds = initialOwnerNodeIds,
        pluginSearchDirs = pluginSearchDirs,
        bindPort = bindPort,
        clock = clock,
    )

    public constructor(
        controller: RelayController,
        hostNodeId: String,
        dataDirectory: Path,
        initialOwnerNodeIds: Set<String> = setOf(hostNodeId),
        pluginSearchDirs: List<Path> = listOf(dataDirectory.resolve("plugins")),
        bindPort: Int = 0,
    ) : this(
        hostNodeId = hostNodeId,
        dataDirectory = dataDirectory,
        outboundSink = BotMessageSink { delivered ->
            val cardObj = toCardJsonObject(delivered)
            val surface = delivered.surfaceUpdate
            controller.publishBotMessage(
                conversationId = delivered.conversationId,
                messageId = delivered.messageId,
                senderId = delivered.senderId,
                text = delivered.text,
                ts = delivered.ts,
                replyTo = delivered.replyToMessageId,
                card = cardObj,
                cardId = surface?.surfaceId,
                cardRev = surface?.rev?.toInt(),
            )
        },
        initialOwnerNodeIds = initialOwnerNodeIds,
        pluginSearchDirs = pluginSearchDirs,
        bindPort = bindPort,
    )

    public val registry: BotRegistry = BotRegistry(
        hostNodeId = hostNodeId,
        stateFile = dataDirectory.resolve("bot-host-registry.json"),
        clock = clock,
    )
    public val grants: BotGrantPolicy = BotGrantPolicy(initialOwnerNodeIds = initialOwnerNodeIds)
    public val mcpHost: McpHostManager = McpHostManager()

    public val bus: BotDeliveryBus = BotDeliveryBus(
        registry = registry,
        grantPolicy = grants,
        sink = outboundSink,
        clock = clock,
    )

    public val router: BotMessageRouter = BotMessageRouter(
        registry = registry,
        bus = bus,
    )

    public val scheduler: BotAutomationScheduler = BotAutomationScheduler(
        registry = registry,
        bus = bus,
        stateFile = dataDirectory.resolve("bot-host-automations.json"),
        clock = clock,
    )

    public val gateway: BotGatewayServer = BotGatewayServer(
        registry = registry,
        bus = bus,
        mcpHost = mcpHost,
        requestedPort = bindPort,
        scheduler = scheduler,
        groupBridgeProvider = {
            attachedController?.let { controller ->
                object : BotGroupBridge {
                    override fun listGroupsForPlugin(hostNodeId: String, ownedBotIds: Set<String>): List<PluginGroupSummary> =
                        controller.state.value.settings.groups.map { group ->
                            val seated = group.virtualAgents.orEmpty()
                                .filter { it.hostNodeId == hostNodeId && it.agentId.lowercase() in ownedBotIds }
                                .map { it.agentId.lowercase() }
                                .distinct()
                            PluginGroupSummary(
                                groupId = group.groupId,
                                name = group.name,
                                seatedBotIds = seated,
                            )
                        }

                    override fun seatBotsInGroup(groupId: String, botIds: List<String>, remove: Boolean): Int {
                        var applied = 0
                        for (botId in botIds) {
                            val ok = if (remove) {
                                controller.removeGroupBot(groupId, botId)
                            } else {
                                val displayName = registry.getBot(botId)?.displayName
                                    ?.trim()
                                    ?.takeIf { it.isNotBlank() }
                                    ?: botId
                                controller.addGroupBot(groupId, botId, displayName)
                            }
                            if (ok) applied += 1
                        }
                        return applied
                    }

                    override fun createGroupWithBots(
                        name: String,
                        description: String,
                        botIds: List<String>,
                    ): PluginGroupSummary? {
                        val memberIds = botIds.map { "bot:$hostNodeId:$it" }
                        val createdId = controller.createGroup(name, memberIds, description) ?: return null
                        return PluginGroupSummary(
                            groupId = createdId,
                            name = name,
                            seatedBotIds = botIds,
                        )
                    }
                }
            }
        },
    )

    public val supervisor: ManagedPluginSupervisor = ManagedPluginSupervisor(
        registry = registry,
        mcpHost = mcpHost,
        dataRootDir = dataDirectory.resolve("managed-plugins"),
        controlUrlProvider = { gateway.baseUrl },
    )

    public val catalog: PluginCatalogManager = PluginCatalogManager(
        searchDirs = pluginSearchDirs,
        supervisor = supervisor,
        mcpHost = mcpHost,
        stateFile = dataDirectory.resolve("bot-host-plugins.json"),
    )

    @Volatile
    private var attachedController: RelayController? = null

    private val registryListenerHandle: AutoCloseable = registry.addChangeListener {
        attachedController?.let { syncRegisteredBotsTo(it) }
    }

    public fun start(restoreEnabled: Boolean = true): DesktopBotHostBridge {
        gateway.start()
        runCatching { supervisor.cleanupOrphans() }
        if (restoreEnabled) {
            runCatching { catalog.restoreEnabledPlugins() }
        }
        scheduler.start()
        attachedController?.let { syncRegisteredBotsTo(it) }
        return this
    }

    /** Wires [RelayController] inbound chat messages & A2UI card actions into this bridge. */
    public fun attachToController(controller: RelayController) {
        attachedController = controller
        controller.onBotInboundMessage = { convId, senderNodeId, messageId, text, replyToId, replyToSenderId, groupBotIds, mentions, groupBotHostsByBotId ->
            // 返回 true = 本机 bot 真的消费了这条消息，领域层据此跳过通用 Agent
            // 授权提示（owner 设备 @chief 曾同时收到「无权限驱动」的假提示）。
            routeChatMessage(
                conversationId = convId,
                messageId = messageId,
                senderNodeId = senderNodeId,
                text = text,
                replyToMessageId = replyToId,
                replyToSenderId = replyToSenderId,
                groupBotIds = groupBotIds,
                mentions = mentions,
                groupBotHostsByBotId = groupBotHostsByBotId,
            ).isNotEmpty()
        }
        controller.onBotCardAction = { botId, convId, actorNodeId, messageId, surfaceId, actionId, dataModel ->
            dispatchCallback(
                botId = botId,
                conversationId = convId,
                senderNodeId = actorNodeId,
                messageId = messageId,
                surfaceId = surfaceId,
                actionId = actionId,
                dataModel = dataModel,
            )
        }
        controller.onRemotePluginUiRequest = { fromNodeId, requestJson ->
            handleRemotePluginUiRequest(fromNodeId, requestJson)
        }
        syncRegisteredBotsTo(controller)
    }

    /** 将本机已注册 Bot 公开目录（含斜杠命令与专属头像）推给 [RelayController]，供选择器、气泡与命令补全实时展示。 */
    public fun syncRegisteredBotsTo(controller: RelayController) {
        val botAvatarBytes = LinkedHashMap<String, ByteArray>()
        val list = registry.listPublicCatalog().map { desc ->
            val avatarHash = desc.avatarHash
            if (avatarHash != null) {
                val filePath = registry.getBot(desc.botId)?.avatarFilePath
                if (!filePath.isNullOrBlank()) {
                    runCatching {
                        val path = Path.of(filePath)
                        if (Files.isRegularFile(path) && Files.size(path) in 1L..(512L * 1024L)) {
                            botAvatarBytes[avatarHash] = Files.readAllBytes(path)
                        }
                    }
                }
            }
            com.kapp.tenon.domain.model.RegisteredBotUi(
                botId = desc.botId,
                senderId = desc.senderId,
                hostNodeId = desc.hostNodeId,
                displayName = desc.displayName,
                pluginId = desc.pluginId,
                online = desc.online,
                commands = desc.commands.map { cmd ->
                    com.kapp.tenon.domain.model.BotCommandUi(
                        name = cmd.name,
                        description = cmd.description,
                    )
                },
                avatar = desc.avatar,
                avatarHash = avatarHash,
            )
        }
        controller.updateRegisteredBots(list, botAvatarBytes)
    }

    public fun detachFromController(controller: RelayController) {
        if (attachedController === controller) {
            attachedController = null
        }
        controller.onBotInboundMessage = null
        controller.onBotCardAction = null
        controller.onRemotePluginUiRequest = null
    }

    private val pluginUiHttp: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(3))
        .build()
    private val pluginUiJson: Json = Json { ignoreUnknownKeys = true }

    /**
     * Plugin-agnostic cross-device A2UI page proxy over authenticated `agent-invoke`.
     *
     * - Enforces strict Host Sovereignty: only trusted owner devices (`grants.isTrustedOwner`)
     *   may list, fetch, or submit actions to installed plugin UI pages on this host.
     * - Contains zero hardcoded plugin IDs or domain schemas: dynamically discovers whatever
     *   plugins are currently registered in [McpHostManager.listUiPages] and proxies their
     *   standard `/ui/surface` and `/ui/action` endpoints with `X-Tenon-UI-Token`.
     */
    public fun handleRemotePluginUiRequest(
        fromNodeId: String,
        requestJson: String,
    ): RemotePluginUiHostReply {
        if (!grants.isTrustedOwner(fromNodeId)) {
            return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.DENIED,
                error = "Only trusted owner devices can access host plugin pages",
            )
        }
        val req = RemotePluginUiCodec.parseRequestObject(requestJson)
            ?: return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = "Invalid remote plugin UI JSON request",
            )
        val op = (req["op"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        return when (op) {
            RemotePluginUiCodec.OP_LIST_PAGES -> {
                val entries = mcpHost.listUiPages()
                    .filter { it.pages.isNotEmpty() }
                    .map { reg ->
                        RemotePluginUiEntry(
                            pluginId = reg.pluginId,
                            pages = reg.pages.map { p ->
                                RemotePluginPageItem(
                                    id = p.id,
                                    title = p.title.ifBlank { p.id },
                                    placement = p.placement,
                                )
                            },
                        )
                    }
                RemotePluginUiHostReply(
                    ok = true,
                    status = CodecInvoke.InvokeResultStates.DONE,
                    card = RemotePluginUiCodec.encodeListPagesCard(hostNodeId, entries),
                )
            }

            RemotePluginUiCodec.OP_GET_SURFACE -> {
                val pluginId = (req["pluginId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val pageId = (req["pageId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                if (pluginId.isEmpty() || pageId.isEmpty()) {
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = "pluginId and pageId are required",
                    )
                }
                val baseUrl = mcpHost.resolveUiEndpoint(pluginId)
                    ?: return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.NO_PLUGIN,
                        error = "Plugin '$pluginId' does not expose UI pages on this host",
                    )
                val uiToken = mcpHost.resolveUiToken(pluginId)
                val encodedPage = URLEncoder.encode(pageId, Charsets.UTF_8)
                val builder = HttpRequest.newBuilder()
                    .uri(URI.create("$baseUrl/ui/surface?page=$encodedPage"))
                    .timeout(Duration.ofSeconds(6))
                    .GET()
                if (!uiToken.isNullOrBlank()) builder.header("X-Tenon-UI-Token", uiToken)
                val res = runCatching {
                    pluginUiHttp.send(builder.build(), HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
                }.getOrElse { err ->
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = err.message ?: "Plugin UI endpoint unreachable",
                    )
                }
                if (res.statusCode() !in 200..299) {
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = "Plugin UI returned HTTP ${res.statusCode()}",
                    )
                }
                validateAndWrapA2uiResponse(res.body())
            }

            RemotePluginUiCodec.OP_SUBMIT_ACTION -> {
                val pluginId = (req["pluginId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val surfaceId = (req["surfaceId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val actionId = (req["actionId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val dataModel = req["dataModel"] as? JsonObject ?: buildJsonObject {}
                if (pluginId.isEmpty() || actionId.isEmpty()) {
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = "pluginId and actionId are required",
                    )
                }
                val baseUrl = mcpHost.resolveUiEndpoint(pluginId)
                    ?: return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.NO_PLUGIN,
                        error = "Plugin '$pluginId' does not expose UI pages on this host",
                    )
                val uiToken = mcpHost.resolveUiToken(pluginId)
                val body = buildJsonObject {
                    if (surfaceId.isNotEmpty()) put("surfaceId", surfaceId)
                    put("actionId", actionId)
                    put("dataModel", dataModel)
                }.toString()
                val builder = HttpRequest.newBuilder()
                    .uri(URI.create("$baseUrl/ui/action"))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json; charset=utf-8")
                    .POST(HttpRequest.BodyPublishers.ofString(body, Charsets.UTF_8))
                if (!uiToken.isNullOrBlank()) builder.header("X-Tenon-UI-Token", uiToken)
                val res = runCatching {
                    pluginUiHttp.send(builder.build(), HttpResponse.BodyHandlers.ofString(Charsets.UTF_8))
                }.getOrElse { err ->
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = err.message ?: "Plugin UI action unreachable",
                    )
                }
                if (res.statusCode() !in 200..299) {
                    return RemotePluginUiHostReply(
                        ok = false,
                        status = CodecInvoke.InvokeResultStates.ERROR,
                        error = "Plugin UI action returned HTTP ${res.statusCode()}",
                    )
                }
                validateAndWrapA2uiResponse(res.body())
            }

            else -> RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = "Unsupported remote plugin UI op: $op",
            )
        }
    }

    private fun validateAndWrapA2uiResponse(rawBody: String): RemotePluginUiHostReply {
        val parsed = runCatching { pluginUiJson.parseToJsonElement(rawBody) }.getOrNull()
            ?: return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = "Plugin UI returned invalid JSON",
            )
        val okField = (parsed as? JsonObject)?.get("ok")?.let { (it as? JsonPrimitive)?.booleanOrNull }
        val notice = (parsed as? JsonObject)?.get("notice")?.let { (it as? JsonPrimitive)?.contentOrNull }
        val a2uiArray: JsonArray? = when (parsed) {
            is JsonArray -> parsed
            is JsonObject -> parsed["a2ui"] as? JsonArray
            else -> null
        }
        if (okField == false) {
            return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = notice ?: "Plugin rejected UI action",
            )
        }
        if (a2uiArray == null) {
            return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = "Plugin UI response did not contain an A2UI surface",
            )
        }
        val check = A2uiCardValidator.validate(a2uiArray)
        if (check is BotValidationResult.Invalid) {
            return RemotePluginUiHostReply(
                ok = false,
                status = CodecInvoke.InvokeResultStates.ERROR,
                error = check.message,
            )
        }
        return RemotePluginUiHostReply(
            ok = true,
            status = CodecInvoke.InvokeResultStates.DONE,
            notice = notice,
            card = buildJsonObject { put("a2ui", a2uiArray) },
        )
    }

    public fun routeChatMessage(
        conversationId: String,
        messageId: String,
        senderNodeId: String,
        text: String,
        replyToMessageId: String? = null,
        replyToSenderId: String? = null,
        groupBotIds: Set<String> = emptySet(),
        mentions: List<String> = emptyList(),
        groupBotHostsByBotId: Map<String, Set<String>> = emptyMap(),
    ): List<RoutedBotDispatch> = router.route(
        IncomingChatMessage(
            conversationId = conversationId,
            messageId = messageId,
            senderNodeId = senderNodeId,
            text = text,
            replyToMessageId = replyToMessageId,
            replyToSenderId = replyToSenderId,
            groupBotIds = groupBotIds,
            mentions = mentions,
            groupBotHostsByBotId = groupBotHostsByBotId,
            ts = clock(),
        ),
    )

    public fun dispatchCallback(
        botId: String,
        conversationId: String,
        senderNodeId: String,
        messageId: String,
        surfaceId: String,
        actionId: String,
        dataModel: JsonObject = JsonObject(emptyMap()),
    ): InboundDispatchResult = bus.dispatchInbound(
        event = BotInboundEvent(
            eventId = "evt-${UUID.randomUUID()}",
            type = "callback",
            botId = botId,
            conversationId = conversationId,
            messageId = messageId,
            senderId = senderNodeId,
            surfaceId = surfaceId,
            actionId = actionId,
            dataModel = dataModel,
            ts = clock(),
        ),
        isDirectTrigger = true,
    )

    public fun dispatchUserMessage(
        botId: String,
        conversationId: String,
        senderNodeId: String,
        messageId: String,
        text: String,
        replyToMessageId: String? = null,
        isDirectTrigger: Boolean = true,
    ): InboundDispatchResult = bus.dispatchInbound(
        event = BotInboundEvent(
            eventId = "evt-${UUID.randomUUID()}",
            type = "message",
            botId = botId,
            conversationId = conversationId,
            messageId = messageId,
            senderId = senderNodeId,
            text = text,
            replyToMessageId = replyToMessageId,
            ts = clock(),
        ),
        isDirectTrigger = isDirectTrigger,
    )

    public fun dispatchUserCommand(
        botId: String,
        conversationId: String,
        senderNodeId: String,
        messageId: String,
        command: String,
        args: List<String> = emptyList(),
    ): InboundDispatchResult = bus.dispatchInbound(
        event = BotInboundEvent(
            eventId = "evt-${UUID.randomUUID()}",
            type = "command",
            botId = botId,
            conversationId = conversationId,
            messageId = messageId,
            senderId = senderNodeId,
            command = command,
            args = args,
            ts = clock(),
        ),
        isDirectTrigger = true,
    )

    override fun close() {
        runCatching { scheduler.close() }
        runCatching { catalog.close() }
        runCatching { supervisor.close() }
        runCatching { gateway.close() }
    }

    public companion object {
        public fun toCardJsonObject(delivered: BotDeliveredMessage): JsonObject? =
            delivered.a2ui?.let { a2uiArray ->
                buildJsonObject {
                    val surface = delivered.surfaceUpdate
                    if (surface != null) {
                        put("cardId", surface.surfaceId)
                        put("rev", surface.rev)
                    }
                    put("a2ui", a2uiArray)
                }
            }

        /**
         * Pure projection from validated [BotDeliveredMessage] into [MessageUi].
         * When `a2ui` is present, packages `{ cardId, rev, a2ui }` into `MessageUi.card`
         * so composeApp's `latestRevCardMessageIds` + `A2uiSurfaceRenderer` handle both
         * native rendering and in-place rev folding automatically.
         */
        public fun toMessageUi(delivered: BotDeliveredMessage): MessageUi = MessageUi(
            id = delivered.messageId,
            peerId = delivered.conversationId,
            mine = false,
            text = delivered.text,
            at = delivered.ts,
            senderId = delivered.senderId,
            replyTo = delivered.replyToMessageId,
            card = toCardJsonObject(delivered),
        )
    }
}
