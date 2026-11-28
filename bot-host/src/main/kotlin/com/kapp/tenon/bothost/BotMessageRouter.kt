// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.kapp.tenon.core.protocol.BotSenderId
import java.util.UUID

/**
 * Raw human conversation message handed to [BotMessageRouter] for pure IM routing.
 */
public data class IncomingChatMessage(
    val conversationId: String,
    val messageId: String,
    val senderNodeId: String,
    val text: String,
    val replyToMessageId: String? = null,
    /** If this message replies to an earlier message, the senderId of that earlier message. */
    val replyToSenderId: String? = null,
    /** Registered bots that are members of this group conversation (ignored for 1:1 bot DMs). */
    val groupBotIds: Set<String> = emptySet(),
    /** Structured wire mentions (e.g. `bot:<hostNodeId>:<botId>`) sent by the client. */
    val mentions: List<String> = emptyList(),
    /**
     * Map of `botId -> set of hostNodeIds` seated in this group across all hosts.
     * Used to reject ambiguous bare `@botId` text mentions when multiple hosts own the same `botId`.
     */
    val groupBotHostsByBotId: Map<String, Set<String>> = emptyMap(),
    val ts: Long,
)

public data class RoutedBotDispatch(
    val botId: String,
    val result: InboundDispatchResult,
)

/**
 * Pure IM conversation router translating human messages into [BotInboundEvent] dispatches:
 *
 * 1. Echo guard: any message authored by `bot:*` produces zero dispatches.
 * 2. 1:1 Bot DM (`bot:<hostNodeId>:<botId>`): routes directly to `<botId>` with no `@` needed;
 *    leading `/cmd args...` parses into `type = "command"`, otherwise `type = "message"`.
 * 3. Group conversation (`group:*`):
 *    - Explicit `@botId` mentions route directly to each mentioned bot (stripping the leading mention).
 *    - Leading `/cmd` routes to mentioned bot, replied-to bot, or command owner among [IncomingChatMessage.groupBotIds].
 *    - Replying to a `bot:<hostNodeId>:<botId>` message routes directly to that bot.
 *    - Non-targeted group chatter is delivered only to member bots with [BotPrivacyMode.ALL_MESSAGES].
 */
public class BotMessageRouter(
    private val registry: BotRegistry,
    private val bus: BotDeliveryBus,
    private val eventIdGenerator: () -> String = { "evt-${UUID.randomUUID()}" },
) {
    private val mentionRegex = Regex("""(?<![A-Za-z0-9_-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31})""")

    public fun route(message: IncomingChatMessage): List<RoutedBotDispatch> {
        if (BotHostConstants.isBotSender(message.senderNodeId)) {
            return emptyList()
        }
        val trimmed = message.text.trim()
        if (trimmed.isEmpty()) return emptyList()

        // Case 1: 1:1 direct conversation with a bot on this host (`bot:<hostNodeId>:<botId>`).
        val dmTarget = BotSenderId.parse(message.conversationId)
        if (dmTarget != null) {
            val (targetHost, targetBotId) = dmTarget
            if (targetHost != null && targetHost != registry.hostNodeId) {
                // Belongs to another physical host in the P2P mesh; never intercept locally.
                return emptyList()
            }
            val event = buildEvent(
                botId = targetBotId,
                message = message,
                cleanedText = trimmed,
            )
            return listOf(RoutedBotDispatch(targetBotId, bus.dispatchInbound(event, isDirectTrigger = true)))
        }

        // Case 2: Group conversation routing.
        if (!BotHostConstants.isGroupConversation(message.conversationId)) {
            return emptyList()
        }

        val memberBots = message.groupBotIds
            .mapNotNull { registry.getBot(it) }
            .filter { it.enabled }
            .associateBy { it.botId }
        if (memberBots.isEmpty()) return emptyList()

        val structuredBotMentions = message.mentions.mapNotNull { BotSenderId.parse(it) }
        val mentionedIds = if (structuredBotMentions.isNotEmpty()) {
            // Structured bot mentions carry explicit host addressing (`bot:<hostNodeId>:<botId>`).
            // Never fall back to bare text matching when structured bot mentions exist, so a mention
            // targeting another host's bot never wakes a same-named bot on this host.
            structuredBotMentions
                .filter { (h, id) -> (h == null || h == registry.hostNodeId) && id in memberBots }
                .map { it.second }
                .distinct()
        } else {
            extractMentionedMemberIds(trimmed, memberBots)
                .filter { botId -> !isMultiHostAmbiguous(botId, message.groupBotHostsByBotId) }
        }
        val repliedBotId = BotSenderId.parse(message.replyToSenderId)
            ?.takeIf { (h, id) -> (h == null || h == registry.hostNodeId) && id in memberBots }
            ?.second

        val parsedCommand = parseSlashCommand(trimmed)

        val directTargets = LinkedHashSet<String>()
        directTargets.addAll(mentionedIds)
        if (directTargets.isEmpty() && structuredBotMentions.isEmpty() && repliedBotId != null) {
            directTargets += repliedBotId
        }
        if (directTargets.isEmpty() && structuredBotMentions.isEmpty() && parsedCommand != null) {
            // Find group member bots that explicitly declare this slash command (skip multi-host ambiguous bots).
            val cmdOwners = memberBots.values
                .filter { bot ->
                    !isMultiHostAmbiguous(bot.botId, message.groupBotHostsByBotId) &&
                        bot.commands.any { it.name.equals(parsedCommand.first, ignoreCase = true) }
                }
                .map { it.botId }
            if (cmdOwners.isNotEmpty()) {
                directTargets.addAll(cmdOwners)
            } else if (memberBots.size == 1) {
                val sole = memberBots.keys.first()
                if (!isMultiHostAmbiguous(sole, message.groupBotHostsByBotId)) {
                    directTargets += sole
                }
            }
        }

        val dispatches = ArrayList<RoutedBotDispatch>()
        for (botId in directTargets) {
            val stripped = stripLeadingMention(trimmed, botId, memberBots[botId]?.displayName)
            val event = buildEvent(
                botId = botId,
                message = message,
                cleanedText = stripped.ifBlank { trimmed },
            )
            dispatches += RoutedBotDispatch(botId, bus.dispatchInbound(event, isDirectTrigger = true))
        }

        // Non-targeted group messages only reach member bots configured with ALL_MESSAGES.
        for (bot in memberBots.values) {
            if (bot.botId in directTargets) continue
            if (bot.privacyMode == BotPrivacyMode.ALL_MESSAGES) {
                val event = buildEvent(
                    botId = bot.botId,
                    message = message,
                    cleanedText = trimmed,
                )
                dispatches += RoutedBotDispatch(bot.botId, bus.dispatchInbound(event, isDirectTrigger = false))
            }
        }
        return dispatches
    }

    private fun isMultiHostAmbiguous(
        botId: String,
        groupBotHostsByBotId: Map<String, Set<String>>,
    ): Boolean {
        val hosts = groupBotHostsByBotId[botId] ?: return false
        return hosts.size > 1
    }

    private fun buildEvent(
        botId: String,
        message: IncomingChatMessage,
        cleanedText: String,
    ): BotInboundEvent {
        val slash = parseSlashCommand(cleanedText)
        return if (slash != null) {
            BotInboundEvent(
                eventId = eventIdGenerator(),
                type = "command",
                botId = botId,
                conversationId = message.conversationId,
                messageId = message.messageId,
                senderId = message.senderNodeId,
                command = slash.first,
                args = slash.second,
                text = cleanedText,
                replyToMessageId = message.replyToMessageId,
                ts = message.ts,
            )
        } else {
            BotInboundEvent(
                eventId = eventIdGenerator(),
                type = "message",
                botId = botId,
                conversationId = message.conversationId,
                messageId = message.messageId,
                senderId = message.senderNodeId,
                text = cleanedText,
                replyToMessageId = message.replyToMessageId,
                ts = message.ts,
            )
        }
    }

    private fun extractMentionedMemberIds(text: String, memberBots: Map<String, RegisteredBot>): List<String> {
        val out = LinkedHashSet<String>()
        for (m in mentionRegex.findAll(text)) {
            val normalized = BotSenderId.senderSlug(m.groupValues[1])
            if (normalized in memberBots) {
                out += normalized
            }
        }
        // Also match localized / display-name mentions (e.g. `@统筹路由`) longest-first so users
        // tapping a bot's Chinese display name in chat route to the exact same botId.
        val byName = memberBots.values
            .mapNotNull { bot ->
                val name = bot.displayName.trim()
                if (name.isEmpty()) null else name to bot.botId
            }
            .sortedByDescending { it.first.length }
        for ((name, botId) in byName) {
            if (botId in out) continue
            val pat = Regex(
                """(?:^|[\s,，。!！?？(（\[【])@${Regex.escape(name)}(?:$|[\s:：,，。!！?？)）\]】])""",
                RegexOption.IGNORE_CASE,
            )
            if (pat.containsMatchIn(text)) {
                out += botId
            }
        }
        return out.toList()
    }

    private fun stripLeadingMention(text: String, botId: String, displayName: String? = null): String {
        val candidates = listOfNotNull(
            displayName?.trim()?.takeIf { it.isNotEmpty() },
            botId.trim().takeIf { it.isNotEmpty() },
        ).distinct().sortedByDescending { it.length }
        for (token in candidates) {
            val pattern = Regex("""^@${Regex.escape(token)}(?:[:：]|\s+|$)""", RegexOption.IGNORE_CASE)
            if (pattern.containsMatchIn(text)) {
                return text.replaceFirst(pattern, "").trim()
            }
        }
        return text.trim()
    }

    private fun parseSlashCommand(text: String): Pair<String, List<String>>? {
        if (!text.startsWith("/")) return null
        val tokens = text.drop(1).trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (tokens.isEmpty()) return null
        val rawCmd = tokens.first()
        // Support Telegram-style `/cmd@botId` suffix by stripping `@...` for the command name.
        val cmdName = rawCmd.substringBefore('@').lowercase()
        if (cmdName.isEmpty()) return null
        return cmdName to tokens.drop(1)
    }
}
