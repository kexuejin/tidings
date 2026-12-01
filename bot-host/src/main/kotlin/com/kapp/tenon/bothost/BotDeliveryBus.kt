// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.kapp.tenon.core.protocol.BotSenderId
import kotlinx.serialization.json.Json
import java.net.ConnectException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.MessageDigest
import java.time.Duration
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.locks.LockSupport
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

public fun interface BotMessageSink {
    public fun onBotMessage(message: BotDeliveredMessage)
}

public fun interface WebhookDispatcher {
    /**
     * Delivers [eventJson] to a loopback [webhookUrl]. Returns true if acknowledged (2xx).
     */
    public fun deliver(
        webhookUrl: String,
        botId: String,
        eventJson: String,
        webhookSecret: String?,
    ): Boolean
}

public class LoopbackHttpWebhookDispatcher(
    private val timeoutMs: Long = 5_000L,
    private val retryDelaysMs: List<Long> = listOf(300L, 900L),
) : WebhookDispatcher {
    private val client: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofMillis(timeoutMs))
        .build()

    override fun deliver(
        webhookUrl: String,
        botId: String,
        eventJson: String,
        webhookSecret: String?,
    ): Boolean {
        val builder = HttpRequest.newBuilder()
            .uri(URI.create(webhookUrl))
            .timeout(Duration.ofMillis(timeoutMs))
            .header("Content-Type", "application/json; charset=utf-8")
            .header("X-Tenon-Bot-Id", botId)
        if (!webhookSecret.isNullOrBlank()) {
            builder.header("X-Tenon-Webhook-Token", webhookSecret)
        }
        val req = builder
            .POST(HttpRequest.BodyPublishers.ofString(eventJson, Charsets.UTF_8))
            .build()

        var attempt = 0
        while (true) {
            try {
                val res = client.send(req, HttpResponse.BodyHandlers.discarding())
                return res.statusCode() in 200..299
            } catch (err: Exception) {
                if (!isConnectFailure(err) || attempt >= retryDelaysMs.size) {
                    throw err
                }
                val delayMs = retryDelaysMs[attempt++]
                LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(delayMs))
            }
        }
    }

    private fun isConnectFailure(err: Throwable): Boolean {
        var cur: Throwable? = err
        while (cur != null) {
            if (cur is ConnectException) return true
            cur = cur.cause
        }
        return false
    }
}

public sealed class InboundDispatchResult {
    public data class DeliveredWebhook(val eventId: String, val botId: String) : InboundDispatchResult()
    public data class EnqueuedLongPoll(val eventId: String, val botId: String, val offset: Long) : InboundDispatchResult()
    public data object IgnoredEcho : InboundDispatchResult()
    public data object IgnoredByPrivacy : InboundDispatchResult()
    public data class BotNotFound(val botId: String) : InboundDispatchResult()
    public data class DeniedByGrant(val reason: String) : InboundDispatchResult()
    public data class WebhookFailed(val botId: String, val reason: String) : InboundDispatchResult()
}

public sealed class OutboundSendResult {
    public data class Accepted(val message: BotDeliveredMessage) : OutboundSendResult()
    public data class Duplicate(val messageId: String) : OutboundSendResult()
    public data class Rejected(val httpStatus: Int, val errorCode: String, val detail: String) : OutboundSendResult()
}

/**
 * Core bidirectional IM Bot bus enforcing all 5 host invariants:
 * 1. Token ownership (no cross-bot / cross-plugin impersonation)
 * 2. Hard wire budgets (DM 4 KiB / Group 32 KiB / A2UI 24 KiB, reject without silent truncation)
 * 3. Echo guard (bot-authored senderId never triggers inbound plugin events)
 * 4. Host sovereignty grant enforcement (unauthorized senders receive explicit denial)
 * 5. Idempotent deduplication & monotonic surfaceUpdate rev guard
 */
public class BotDeliveryBus(
    private val registry: BotRegistry,
    private val grantPolicy: BotGrantPolicy,
    private val sink: BotMessageSink,
    private val webhookDispatcher: WebhookDispatcher = LoopbackHttpWebhookDispatcher(),
    private val maxQueueSizePerBot: Int = 512,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }
    private val offsetSeq = AtomicLong(0L)

    private val queueLock = ReentrantLock()
    private val queueCondition = queueLock.newCondition()
    private val queuesByBot = HashMap<String, ArrayDeque<BotUpdateEnvelope>>()

    private val outboundLock = ReentrantLock()
    private val seenIdempotencyMessageIds = LinkedHashMap<String, String>()
    private val surfaceRevs = HashMap<Pair<String, String>, Long>()

    /**
     * Dispatches an inbound human event toward a registered bot.
     */
    public fun dispatchInbound(
        event: BotInboundEvent,
        isDirectTrigger: Boolean = true,
    ): InboundDispatchResult {
        // Invariant 3: strict echo guard against recursive bot loops.
        if (BotHostConstants.isBotSender(event.senderId)) {
            return InboundDispatchResult.IgnoredEcho
        }

        val bot = registry.getBot(event.botId)?.takeIf { it.enabled }
            ?: return InboundDispatchResult.BotNotFound(event.botId)

        // Group privacy mode: non-DM messages require direct @mention / command / reply unless ALL_MESSAGES.
        if (
            BotHostConstants.isGroupConversation(event.conversationId) &&
            bot.privacyMode == BotPrivacyMode.MENTION_ONLY &&
            !isDirectTrigger
        ) {
            return InboundDispatchResult.IgnoredByPrivacy
        }

        // Invariant 4: host sovereignty grant check.
        val grant = grantPolicy.evaluate(bot.botId, event.conversationId, event.senderId)
        if (grant is GrantDecision.Denied) {
            return InboundDispatchResult.DeniedByGrant(grant.reason)
        }

        val normalizedEvent = event.copy(
            botId = bot.botId,
            senderIsOwner = grantPolicy.isTrustedOwner(event.senderId),
            hostNodeId = registry.hostNodeId,
        )
        return when (bot.deliveryMode) {
            BotDeliveryMode.LONG_POLL -> {
                val offset = offsetSeq.incrementAndGet()
                val envelope = BotUpdateEnvelope(offset = offset, event = normalizedEvent)
                queueLock.withLock {
                    val deque = queuesByBot.getOrPut(bot.botId) { ArrayDeque() }
                    while (deque.size >= maxQueueSizePerBot) {
                        deque.removeFirst()
                    }
                    deque.addLast(envelope)
                    queueCondition.signalAll()
                }
                InboundDispatchResult.EnqueuedLongPoll(
                    eventId = normalizedEvent.eventId,
                    botId = bot.botId,
                    offset = offset,
                )
            }
            BotDeliveryMode.WEBHOOK -> {
                val url = bot.webhookUrl
                    ?: return InboundDispatchResult.WebhookFailed(bot.botId, "missing webhookUrl")
                val payload = json.encodeToString(BotInboundEvent.serializer(), normalizedEvent)
                val webhookSecret = registry.resolveWebhookSecret(bot.botId)
                val ok = runCatching { webhookDispatcher.deliver(url, bot.botId, payload, webhookSecret) }
                    .getOrElse { err ->
                        return InboundDispatchResult.WebhookFailed(
                            bot.botId,
                            err.message ?: err.javaClass.simpleName,
                        )
                    }
                if (ok) {
                    InboundDispatchResult.DeliveredWebhook(normalizedEvent.eventId, bot.botId)
                } else {
                    InboundDispatchResult.WebhookFailed(bot.botId, "webhook endpoint returned non-2xx")
                }
            }
        }
    }

    /**
     * Long-polls queued updates for [botIds] with offset strictly greater than [afterOffset].
     * Acknowledges and prunes entries at or below [afterOffset] for those bots.
     */
    public fun pollUpdates(
        botIds: Set<String>,
        afterOffset: Long = 0L,
        timeoutMs: Long = 0L,
        limit: Int = 50,
    ): List<BotUpdateEnvelope> {
        val safeLimit = limit.coerceIn(1, 200)
        val deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.coerceAtLeast(0L))
        queueLock.withLock {
            // Acknowledge consumed offsets <= afterOffset.
            if (afterOffset > 0L) {
                for (botId in botIds) {
                    val deque = queuesByBot[botId] ?: continue
                    while (deque.isNotEmpty() && deque.first().offset <= afterOffset) {
                        deque.removeFirst()
                    }
                }
            }
            while (true) {
                val collected = collectPendingLocked(botIds, afterOffset, safeLimit)
                if (collected.isNotEmpty()) return collected
                val remainingNanos = deadlineNanos - System.nanoTime()
                if (remainingNanos <= 0L) return emptyList()
                queueCondition.awaitNanos(remainingNanos)
            }
        }
    }

    /**
     * Validates and delivers an outbound message submitted by an authenticated bot principal.
     */
    public fun acceptOutbound(
        principal: TokenAuthPrincipal,
        request: BotOutboundRequest,
    ): OutboundSendResult {
        val botId = registry.authorizeSpeaker(principal, request.botId)
            ?: return OutboundSendResult.Rejected(
                httpStatus = 403,
                errorCode = "forbidden_bot_impersonation",
                detail = "Token is not authorized to send as bot '${request.botId ?: ""}'",
            )

        val conversationId = request.conversationId.trim()
        val idempotencyKey = request.idempotencyKey.trim()
        if (conversationId.isEmpty() || request.text.isBlank() || idempotencyKey.isEmpty()) {
            return OutboundSendResult.Rejected(
                httpStatus = 400,
                errorCode = "missing_required_fields",
                detail = "conversationId, non-blank text, and idempotencyKey are required",
            )
        }

        // Invariant 2: hard text budget check (DM 4 KiB / Group 32 KiB).
        val textBytes = request.text.toByteArray(Charsets.UTF_8).size
        val textBudget = BotHostConstants.textBudgetFor(conversationId)
        if (textBytes > textBudget) {
            return OutboundSendResult.Rejected(
                httpStatus = 400,
                errorCode = "text_budget_exceeded",
                detail = "text is $textBytes UTF-8 bytes, exceeding $textBudget-byte limit for '$conversationId'",
            )
        }

        // Validate declarative A2UI v0.9 card payload if present.
        if (request.a2ui != null) {
            val validation = A2uiCardValidator.validate(request.a2ui)
            if (validation is BotValidationResult.Invalid) {
                return OutboundSendResult.Rejected(
                    httpStatus = validation.httpStatus,
                    errorCode = validation.code,
                    detail = validation.message,
                )
            }
        }

        val surfaceUpdate = request.surfaceUpdate
        if (surfaceUpdate != null) {
            if (surfaceUpdate.surfaceId.isBlank() || surfaceUpdate.rev <= 0L) {
                return OutboundSendResult.Rejected(
                    httpStatus = 400,
                    errorCode = "invalid_surface_update",
                    detail = "surfaceUpdate requires non-blank surfaceId and positive rev",
                )
            }
        }

        val idemComposite = "$botId|$conversationId|$idempotencyKey"
        val delivered = outboundLock.withLock {
            val existing = seenIdempotencyMessageIds[idemComposite]
            if (existing != null) {
                return OutboundSendResult.Duplicate(existing)
            }
            if (surfaceUpdate != null) {
                val revKey = conversationId to surfaceUpdate.surfaceId.trim()
                val lastRev = surfaceRevs[revKey] ?: 0L
                if (surfaceUpdate.rev <= lastRev) {
                    return OutboundSendResult.Rejected(
                        httpStatus = 409,
                        errorCode = "stale_surface_rev",
                        detail = "surface '${surfaceUpdate.surfaceId}' rev ${surfaceUpdate.rev} <= last applied rev $lastRev",
                    )
                }
                surfaceRevs[revKey] = surfaceUpdate.rev
            }
            val messageId = deriveMessageId(idemComposite)
            seenIdempotencyMessageIds[idemComposite] = messageId
            BotDeliveredMessage(
                messageId = messageId,
                botId = botId,
                senderId = BotSenderId.of(registry.hostNodeId, botId),
                conversationId = conversationId,
                replyToMessageId = request.replyToMessageId?.trim()?.takeIf { it.isNotEmpty() },
                text = request.text,
                a2ui = request.a2ui,
                surfaceUpdate = surfaceUpdate,
                inlineControls = request.inlineControls,
                idempotencyKey = idempotencyKey,
                ts = clock(),
            )
        }

        sink.onBotMessage(delivered)
        return OutboundSendResult.Accepted(delivered)
    }

    private fun collectPendingLocked(
        botIds: Set<String>,
        afterOffset: Long,
        limit: Int,
    ): List<BotUpdateEnvelope> {
        val merged = ArrayList<BotUpdateEnvelope>()
        for (botId in botIds) {
            val deque = queuesByBot[botId] ?: continue
            for (env in deque) {
                if (env.offset > afterOffset) {
                    merged += env
                }
            }
        }
        if (merged.isEmpty()) return emptyList()
        merged.sortBy { it.offset }
        return if (merged.size > limit) merged.subList(0, limit) else merged
    }

    private fun deriveMessageId(seed: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(seed.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }.take(24)
        return "bot-msg-$hex"
    }
}
