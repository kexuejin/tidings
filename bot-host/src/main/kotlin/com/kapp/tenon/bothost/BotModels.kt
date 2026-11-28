// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.Protocol
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * Pure IM Bot data models & wire validation shared across [BotRegistry], [BotDeliveryBus],
 * and [BotGatewayServer]. Contains zero domain-specific orchestration or model concepts.
 */
public object BotHostConstants {
    public const val SCHEMA_VERSION: Int = 1
    public const val A2UI_CATALOG_ID: String = "https://tenon.app/catalogs/relay-v0.9.json"
    public const val GROUP_CONVERSATION_PREFIX: String = "group:"

    /** Wire budgets sourced directly from :core single source of truth. */
    public const val DM_TEXT_MAX_BYTES: Int = Protocol.TEXT_TCP_LIMIT
    public const val GROUP_TEXT_MAX_BYTES: Int = Limits.GROUP_TEXT_TCP_LIMIT
    public const val CARD_MAX_BYTES: Int = Limits.CARD_BYTES
    public const val MAX_HTTP_BODY_BYTES: Int = 128 * 1024

    public fun isBotSender(senderId: String?): Boolean = BotSenderId.parse(senderId) != null

    public fun isGroupConversation(conversationId: String): Boolean =
        conversationId.startsWith(GROUP_CONVERSATION_PREFIX)

    public fun textBudgetFor(conversationId: String): Int =
        if (isGroupConversation(conversationId)) GROUP_TEXT_MAX_BYTES else DM_TEXT_MAX_BYTES
}

@Serializable
public enum class BotPrivacyMode {
    /** Default: only receives @mentions, slash commands, replies to this bot, and 1:1 DMs. */
    MENTION_ONLY,

    /** Receives all non-bot messages in conversations where this bot is a member. */
    ALL_MESSAGES,
}

@Serializable
public enum class BotDeliveryMode {
    /** Plugin polls GET /v1/bot/updates using its bot token (no inbound listener required). */
    LONG_POLL,

    /** Host pushes POST <webhookUrl> with short-timeout 202 ACK. */
    WEBHOOK,
}

@Serializable
public data class BotCommandSpec(
    val name: String,
    val description: String = "",
)

/**
 * Public bot directory entry safe to synchronize with paired mobile devices.
 * Never includes credentials or bearer tokens.
 */
@Serializable
public data class PublicBotDescriptor(
    val botId: String,
    val senderId: String,
    val hostNodeId: String,
    val displayName: String,
    val pluginId: String? = null,
    val privacyMode: BotPrivacyMode = BotPrivacyMode.MENTION_ONLY,
    val commands: List<BotCommandSpec> = emptyList(),
    val online: Boolean = true,
    val avatar: Int = -1,
    val avatarHash: String? = null,
)

@Serializable
public enum class BotInboundEventType {
    COMMAND,
    MESSAGE,
    CALLBACK,
}

/**
 * Inbound event delivered to a bot plugin (via webhook POST or GET /v1/bot/updates).
 * Wire-compatible with plugins/team-bot/src/orchestrator.ts (`type` serialized lowercase via DTO).
 */
@Serializable
public data class BotInboundEvent(
    val schemaVersion: Int = BotHostConstants.SCHEMA_VERSION,
    val eventId: String,
    val type: String,
    val botId: String,
    val conversationId: String,
    val messageId: String,
    val senderId: String,
    val command: String? = null,
    val args: List<String>? = null,
    val text: String? = null,
    val replyToMessageId: String? = null,
    val callbackId: String? = null,
    val callbackData: String? = null,
    val surfaceId: String? = null,
    val actionId: String? = null,
    val dataModel: JsonObject? = null,
    /** Authoritatively stamped by the host [BotDeliveryBus] from [BotGrantPolicy.isTrustedOwner]. */
    val senderIsOwner: Boolean = false,
    /** Authoritatively stamped by the host [BotDeliveryBus] from [BotRegistry.hostNodeId]. */
    val hostNodeId: String? = null,
    val ts: Long,
)

@Serializable
public data class BotUpdateEnvelope(
    val offset: Long,
    val event: BotInboundEvent,
)

@Serializable
public data class SurfaceUpdateMeta(
    val surfaceId: String,
    val rev: Long,
)

@Serializable
public data class InlineControl(
    val kind: String = "button",
    val label: String,
    val callbackData: String,
)

/**
 * Outbound payload submitted by a bot plugin via POST /v1/bot/send.
 */
@Serializable
public data class BotOutboundRequest(
    val schemaVersion: Int = BotHostConstants.SCHEMA_VERSION,
    val botId: String? = null,
    val conversationId: String,
    val replyToMessageId: String? = null,
    val text: String,
    val a2ui: JsonArray? = null,
    val surfaceUpdate: SurfaceUpdateMeta? = null,
    val inlineControls: List<InlineControl>? = null,
    val idempotencyKey: String,
)

/**
 * Validated, attributed message handed off to the host IM persistence & broadcast sink.
 */
@Serializable
public data class BotDeliveredMessage(
    val messageId: String,
    val botId: String,
    val senderId: String,
    val conversationId: String,
    val replyToMessageId: String? = null,
    val text: String,
    val a2ui: JsonArray? = null,
    val surfaceUpdate: SurfaceUpdateMeta? = null,
    val inlineControls: List<InlineControl>? = null,
    val idempotencyKey: String,
    val ts: Long,
)

public sealed class BotValidationResult {
    public data object Valid : BotValidationResult()
    public data class Invalid(val code: String, val message: String, val httpStatus: Int = 400) : BotValidationResult()
}

/**
 * Validates A2UI v0.9 declarative message surfaces against catalog, structure, and 24 KiB budget.
 */
public object A2uiCardValidator {
    private val VALID_ENVELOPE_KEYS = setOf("createSurface", "updateComponents", "updateDataModel", "deleteSurface")

    public fun validate(a2ui: JsonArray): BotValidationResult {
        if (a2ui.isEmpty()) {
            return BotValidationResult.Invalid("invalid_a2ui", "a2ui array must not be empty")
        }
        val encodedBytes = a2ui.toString().toByteArray(Charsets.UTF_8).size
        if (encodedBytes > BotHostConstants.CARD_MAX_BYTES) {
            return BotValidationResult.Invalid(
                code = "card_budget_exceeded",
                message = "a2ui payload is $encodedBytes bytes, exceeding ${BotHostConstants.CARD_MAX_BYTES}-byte limit",
                httpStatus = 400,
            )
        }
        var hasValidEnvelope = false
        for ((idx, elem) in a2ui.withIndex()) {
            val obj = runCatching { elem.jsonObject }.getOrNull()
                ?: return BotValidationResult.Invalid("invalid_a2ui", "a2ui[$idx] must be a JSON object")
            val matchedKey = VALID_ENVELOPE_KEYS.firstOrNull { obj.containsKey(it) }
                ?: return BotValidationResult.Invalid(
                    "invalid_a2ui",
                    "a2ui[$idx] must contain one of ${VALID_ENVELOPE_KEYS.joinToString()}",
                )
            hasValidEnvelope = true
            if (matchedKey == "createSurface") {
                val create = obj["createSurface"] as? JsonObject
                    ?: return BotValidationResult.Invalid("invalid_a2ui", "a2ui[$idx].createSurface must be an object")
                val catalog = (create["catalogId"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                if (catalog != null && catalog != BotHostConstants.A2UI_CATALOG_ID) {
                    return BotValidationResult.Invalid(
                        "unsupported_a2ui_catalog",
                        "Unsupported catalogId '$catalog'; expected '${BotHostConstants.A2UI_CATALOG_ID}'",
                    )
                }
            }
        }
        if (!hasValidEnvelope) {
            return BotValidationResult.Invalid("invalid_a2ui", "a2ui array contains no valid v0.9 message")
        }
        return BotValidationResult.Valid
    }
}
