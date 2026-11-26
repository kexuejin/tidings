// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.bothost.BotDeliveredMessage
import com.kapp.tenon.bothost.BotDeliveryBus
import com.kapp.tenon.bothost.BotGatewayServer
import com.kapp.tenon.bothost.BotGrantPolicy
import com.kapp.tenon.bothost.BotInboundEvent
import com.kapp.tenon.bothost.BotMessageSink
import com.kapp.tenon.bothost.BotRegistry
import com.kapp.tenon.bothost.InboundDispatchResult
import com.kapp.tenon.bothost.ManagedPluginSupervisor
import com.kapp.tenon.bothost.McpHostManager
import com.kapp.tenon.bothost.PluginCatalogManager
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.nio.file.Path
import java.util.UUID

/**
 * Clean desktop-shell bridge connecting the pure `:bot-host` module directly to
 * [RelayController] without pulling in any legacy CLI driver or orchestration code.
 *
 * - Outbound: translates [BotDeliveredMessage] (plain text or A2UI v0.9 + surfaceUpdate)
 *   into [MessageUi] with canonical `bot:<hostNodeId>:<botId>` attribution and appends it
 *   into the conversation store.
 * - Inbound: routes human conversation messages/commands into [BotDeliveryBus] under host
 *   sovereignty grants and echo-guard protection.
 */
public class DesktopBotHostBridge(
    public val hostNodeId: String,
    dataDirectory: Path,
    private val appendToConversation: (MessageUi) -> Unit,
    initialOwnerNodeIds: Set<String> = setOf(hostNodeId),
    pluginSearchDirs: List<Path> = listOf(dataDirectory.resolve("plugins")),
    bindPort: Int = 0,
    private val clock: () -> Long = System::currentTimeMillis,
) : AutoCloseable {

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
        appendToConversation = { msg -> controller.appendMessage(msg, incoming = true) },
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

    private val sink = BotMessageSink { delivered ->
        appendToConversation(toMessageUi(delivered))
    }

    public val bus: BotDeliveryBus = BotDeliveryBus(
        registry = registry,
        grantPolicy = grants,
        sink = sink,
        clock = clock,
    )

    public val gateway: BotGatewayServer = BotGatewayServer(
        registry = registry,
        bus = bus,
        mcpHost = mcpHost,
        requestedPort = bindPort,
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

    public fun start(restoreEnabled: Boolean = true): DesktopBotHostBridge {
        gateway.start()
        if (restoreEnabled) {
            runCatching { catalog.restoreEnabledPlugins() }
        }
        return this
    }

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
        runCatching { supervisor.close() }
        runCatching { gateway.close() }
    }

    public companion object {
        /**
         * Pure projection from validated [BotDeliveredMessage] into [MessageUi].
         * When `a2ui` is present, packages `{ cardId, rev, a2ui }` into `MessageUi.card`
         * so composeApp's `latestRevCardMessageIds` + `A2uiSurfaceRenderer` handle both
         * native rendering and in-place rev folding automatically.
         */
        public fun toMessageUi(delivered: BotDeliveredMessage): MessageUi {
            val cardObj: JsonObject? = delivered.a2ui?.let { a2uiArray ->
                buildJsonObject {
                    val surface = delivered.surfaceUpdate
                    if (surface != null) {
                        put("cardId", surface.surfaceId)
                        put("rev", surface.rev)
                    }
                    put("a2ui", a2uiArray)
                }
            }
            return MessageUi(
                id = delivered.messageId,
                peerId = delivered.conversationId,
                mine = false,
                text = delivered.text,
                at = delivered.ts,
                senderId = delivered.senderId,
                replyTo = delivered.replyToMessageId,
                card = cardObj,
            )
        }
    }
}
