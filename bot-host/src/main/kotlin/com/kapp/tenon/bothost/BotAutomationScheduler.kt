// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.kapp.tenon.core.protocol.BotSenderId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

@Serializable
public data class BotAutomationRule(
    val id: String,
    val name: String,
    val enabled: Boolean = true,
    /** `"interval"` | `"daily"` | `"weekdays"` | `"cron"` */
    val scheduleType: String = "interval",
    val intervalMinutes: Int = 60,
    val timeOfDay: String = "09:30",
    val cron: String = "0 9 * * 1-5",
    /** Any registered botId in [BotRegistry] (works across team-bot, rss-bot, or external bots). */
    val targetBotId: String,
    /** Target IM group (`group:<id>`) or blank / `bot:<host>:<botId>` for 1:1 bot DM. */
    val conversationId: String = "",
    /** Prompt or slash command dispatched to [targetBotId] when triggered. */
    val prompt: String,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val lastRunAt: Long? = null,
    val nextRunAt: Long? = null,
    /** `"idle"` | `"running"` | `"ok"` | `"error"` */
    val lastStatus: String = "idle",
    val lastSummary: String = "",
    val runCount: Int = 0,
)

public data class BotAutomationDraft(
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

public data class BotAutomationRunOutcome(
    val ok: Boolean,
    val ruleId: String,
    val detail: String,
)

@Serializable
private data class BotAutomationStoreFile(
    val schemaVersion: Int = 1,
    val rules: List<BotAutomationRule> = emptyList(),
)

/**
 * Pure 5-field Cron & interval schedule calculator (local timezone, zero external dependencies).
 */
public object BotCronSchedule {
    public fun parseTimeOfDay(raw: String): Pair<Int, Int>? {
        val m = Regex("""^(\d{1,2}):(\d{2})$""").matchEntire(raw.trim()) ?: return null
        val hour = m.groupValues[1].toIntOrNull() ?: return null
        val minute = m.groupValues[2].toIntOrNull() ?: return null
        if (hour !in 0..23 || minute !in 0..59) return null
        return hour to minute
    }

    public fun validateCron(cron: String): String? {
        val fields = cron.trim().split(Regex("""\s+"""))
        if (fields.size != 5) return "invalid_cron_fields"
        if (parseField(fields[0], 0, 59) == null) return "invalid_cron_minute"
        if (parseField(fields[1], 0, 23) == null) return "invalid_cron_hour"
        if (parseField(fields[2], 1, 31) == null) return "invalid_cron_dom"
        if (parseField(fields[3], 1, 12) == null) return "invalid_cron_month"
        if (parseField(fields[4], 0, 7) == null) return "invalid_cron_dow"
        return null
    }

    public fun computeNextRunAt(
        enabled: Boolean,
        scheduleType: String,
        intervalMinutes: Int,
        timeOfDay: String,
        cron: String,
        fromMillis: Long,
        zone: ZoneId = ZoneId.systemDefault(),
    ): Long? {
        if (!enabled) return null
        return when (scheduleType.trim().lowercase()) {
            "interval" -> {
                val mins = intervalMinutes.coerceIn(5, 10_080)
                fromMillis + mins * 60_000L
            }
            "daily", "weekdays" -> {
                val (hour, minute) = parseTimeOfDay(timeOfDay) ?: (9 to 30)
                val base = Instant.ofEpochMilli(fromMillis).atZone(zone)
                var candidate = base.withHour(hour).withMinute(minute).withSecond(0).withNano(0)
                if (!candidate.toInstant().toEpochMilli().let { it > fromMillis }) {
                    candidate = candidate.plusDays(1)
                }
                if (scheduleType.equals("weekdays", ignoreCase = true)) {
                    var guard = 0
                    while (candidate.dayOfWeek.value !in 1..5 && guard < 10) {
                        candidate = candidate.plusDays(1)
                        guard += 1
                    }
                }
                candidate.toInstant().toEpochMilli()
            }
            "cron" -> {
                val fields = cron.trim().split(Regex("""\s+"""))
                if (fields.size != 5) return null
                val mins = parseField(fields[0], 0, 59) ?: return null
                val hours = parseField(fields[1], 0, 23) ?: return null
                val doms = parseField(fields[2], 1, 31) ?: return null
                val months = parseField(fields[3], 1, 12) ?: return null
                val rawDows = parseField(fields[4], 0, 7) ?: return null
                val dows = rawDows.map { if (it == 7) 0 else it }.toSet()

                var cursor: ZonedDateTime = Instant.ofEpochMilli(fromMillis + 60_000L)
                    .atZone(zone)
                    .withSecond(0)
                    .withNano(0)
                val limit = 35 * 24 * 60
                repeat(limit) {
                    val cronDow = cursor.dayOfWeek.value % 7 // Sun=0, Mon=1..Sat=6
                    if (
                        cursor.monthValue in months &&
                        cursor.dayOfMonth in doms &&
                        cronDow in dows &&
                        cursor.hour in hours &&
                        cursor.minute in mins
                    ) {
                        return cursor.toInstant().toEpochMilli()
                    }
                    cursor = cursor.plusMinutes(1)
                }
                null
            }
            else -> fromMillis + intervalMinutes.coerceIn(5, 10_080) * 60_000L
        }
    }

    private fun parseField(expr: String, min: Int, max: Int): Set<Int>? {
        val out = LinkedHashSet<Int>()
        val parts = expr.trim().split(',')
        if (parts.isEmpty()) return null
        for (raw in parts) {
            val part = raw.trim()
            if (part.isEmpty()) return null
            val slashIdx = part.indexOf('/')
            val rangePart = if (slashIdx >= 0) part.substring(0, slashIdx) else part
            val step = if (slashIdx >= 0) part.substring(slashIdx + 1).toIntOrNull() else 1
            if (step == null || step <= 0) return null

            val (start, end) = when {
                rangePart == "*" -> min to max
                '-' in rangePart -> {
                    val dash = rangePart.indexOf('-')
                    val a = rangePart.substring(0, dash).toIntOrNull() ?: return null
                    val b = rangePart.substring(dash + 1).toIntOrNull() ?: return null
                    if (a < min || b > max || a > b) return null
                    a to b
                }
                else -> {
                    val n = rangePart.toIntOrNull() ?: return null
                    if (n !in min..max) return null
                    n to if (slashIdx >= 0) max else n
                }
            }
            var v = start
            while (v <= end) {
                out += v
                v += step
            }
        }
        return out.ifEmpty { null }
    }
}

/**
 * Platform-level scheduled trigger service for `:bot-host`.
 *
 * Dispatches scheduled messages/commands to ANY registered bot via [BotDeliveryBus]
 * (works uniformly for `team-bot`, `rss-bot`, and custom external bots) with atomic
 * `0600` persistence and anti-reentrancy protection.
 */
public class BotAutomationScheduler(
    private val registry: BotRegistry,
    private val bus: BotDeliveryBus,
    private val stateFile: Path? = null,
    private val clock: () -> Long = System::currentTimeMillis,
    private val zoneProvider: () -> ZoneId = { ZoneId.systemDefault() },
) : AutoCloseable {

    private val lock = ReentrantReadWriteLock()
    private val json = Json { prettyPrint = true; encodeDefaults = true; ignoreUnknownKeys = true }
    private val rules = ArrayList<BotAutomationRule>()
    private val runningIds = ConcurrentHashMap.newKeySet<String>()
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private var ticker: ScheduledExecutorService? = null

    init {
        loadFromDisk()
    }

    public fun addChangeListener(listener: () -> Unit): AutoCloseable {
        listeners += listener
        return AutoCloseable { listeners.remove(listener) }
    }

    public fun start(pollIntervalSeconds: Long = 15L): BotAutomationScheduler {
        if (ticker != null) return this
        val exec = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "tenon-bot-scheduler").apply { isDaemon = true }
        }
        val period = pollIntervalSeconds.coerceAtLeast(2L)
        exec.scheduleAtFixedRate(
            { runCatching { tickDueRules() } },
            period,
            period,
            TimeUnit.SECONDS,
        )
        ticker = exec
        return this
    }

    override fun close() {
        ticker?.shutdownNow()
        ticker = null
    }

    public fun listRules(): List<BotAutomationRule> = lock.read {
        rules.map { rule ->
            if (rule.id in runningIds) rule.copy(lastStatus = "running") else rule
        }
    }

    public fun getRule(id: String): BotAutomationRule? = lock.read {
        rules.firstOrNull { it.id == id }
    }

    public fun isRunning(id: String): Boolean = id in runningIds

    public fun upsertRule(draft: BotAutomationDraft): BotAutomationRule {
        val cleanName = draft.name.trim()
        require(cleanName.isNotEmpty()) { "name_required" }
        val cleanPrompt = draft.prompt.trim()
        require(cleanPrompt.isNotEmpty()) { "prompt_required" }
        val cleanBot = BotSenderId.senderSlug(draft.targetBotId)
        require(cleanBot.isNotEmpty()) { "target_bot_required" }

        val schedType = draft.scheduleType.trim().lowercase().takeIf {
            it in setOf("interval", "daily", "weekdays", "cron")
        } ?: "interval"
        val intervalMins = draft.intervalMinutes.coerceIn(5, 10_080)
        val time = draft.timeOfDay.trim().ifEmpty { "09:30" }
        if (schedType == "daily" || schedType == "weekdays") {
            require(BotCronSchedule.parseTimeOfDay(time) != null) { "invalid_time_of_day" }
        }
        val cronExpr = draft.cron.trim().ifEmpty { "0 9 * * 1-5" }
        if (schedType == "cron") {
            val err = BotCronSchedule.validateCron(cronExpr)
            require(err == null) { err ?: "invalid_cron" }
        }

        val now = clock()
        val zone = zoneProvider()
        val next = BotCronSchedule.computeNextRunAt(
            enabled = draft.enabled,
            scheduleType = schedType,
            intervalMinutes = intervalMins,
            timeOfDay = time,
            cron = cronExpr,
            fromMillis = now,
            zone = zone,
        )
        val saved = lock.write {
            val idx = draft.id?.trim()?.takeIf { it.isNotEmpty() }?.let { id ->
                rules.indexOfFirst { it.id == id }
            } ?: -1
            val existing = if (idx >= 0) rules[idx] else null
            val item = BotAutomationRule(
                id = existing?.id ?: "auto-${UUID.randomUUID().toString().take(8)}",
                name = cleanName,
                enabled = draft.enabled,
                scheduleType = schedType,
                intervalMinutes = intervalMins,
                timeOfDay = time,
                cron = cronExpr,
                targetBotId = cleanBot,
                conversationId = draft.conversationId.trim(),
                prompt = cleanPrompt,
                createdAt = existing?.createdAt ?: now,
                updatedAt = now,
                lastRunAt = existing?.lastRunAt,
                nextRunAt = next,
                lastStatus = existing?.lastStatus ?: "idle",
                lastSummary = existing?.lastSummary.orEmpty(),
                runCount = existing?.runCount ?: 0,
            )
            if (idx >= 0) rules[idx] = item else rules.add(0, item)
            persistLocked()
            item
        }
        notifyChanged()
        return saved
    }

    public fun setEnabled(id: String, enabled: Boolean): BotAutomationRule? {
        val now = clock()
        val zone = zoneProvider()
        val updated = lock.write {
            val idx = rules.indexOfFirst { it.id == id }
            if (idx < 0) return@write null
            val cur = rules[idx]
            val next = BotCronSchedule.computeNextRunAt(
                enabled = enabled,
                scheduleType = cur.scheduleType,
                intervalMinutes = cur.intervalMinutes,
                timeOfDay = cur.timeOfDay,
                cron = cur.cron,
                fromMillis = now,
                zone = zone,
            )
            val item = cur.copy(enabled = enabled, nextRunAt = next, updatedAt = now)
            rules[idx] = item
            persistLocked()
            item
        }
        if (updated != null) notifyChanged()
        return updated
    }

    public fun deleteRule(id: String): Boolean {
        val removed = lock.write {
            val ok = rules.removeIf { it.id == id }
            if (ok) persistLocked()
            ok
        }
        if (removed) notifyChanged()
        return removed
    }

    public fun tickDueRules(): Int {
        val now = clock()
        val dueIds = lock.read {
            rules.filter { it.enabled && it.id !in runningIds && it.nextRunAt != null && it.nextRunAt <= now }
                .map { it.id }
        }
        var fired = 0
        for (id in dueIds) {
            val outcome = runNow(id, trigger = "schedule")
            if (outcome.ok) fired += 1
        }
        return fired
    }

    public fun runNow(id: String, trigger: String = "manual"): BotAutomationRunOutcome {
        val rule = getRule(id) ?: return BotAutomationRunOutcome(false, id, "rule_not_found")
        if (!runningIds.add(id)) {
            return BotAutomationRunOutcome(false, id, "already_running")
        }
        val now = clock()
        val zone = zoneProvider()
        markStarted(id, now, zone)
        return try {
            val bot = registry.getBot(rule.targetBotId)
            if (bot == null || !bot.enabled) {
                val msg = "target_bot_unavailable:${rule.targetBotId}"
                markFinished(id, ok = false, summary = msg, now = clock(), zone = zone)
                return BotAutomationRunOutcome(false, id, msg)
            }
            val convId = resolveConversationId(rule.conversationId, bot.botId)
            val cleanPrompt = rule.prompt.trim()
            val slash = parseSlash(cleanPrompt)
            val eventId = "auto-${rule.id}-$now"
            val event = BotInboundEvent(
                eventId = eventId,
                type = if (slash != null) "command" else "message",
                botId = bot.botId,
                conversationId = convId,
                messageId = eventId,
                senderId = registry.hostNodeId,
                command = slash?.first,
                args = slash?.second,
                text = cleanPrompt,
                ts = now,
            )
            when (val res = bus.dispatchInbound(event, isDirectTrigger = true)) {
                is InboundDispatchResult.DeliveredWebhook,
                is InboundDispatchResult.EnqueuedLongPoll,
                -> {
                    // webhook 2xx / 入队只证明「事件已接单」，不是任务成功：TeamBot 先回
                    // 202 再异步执行，终态可能失败（真机曾出现面板 ok、群里 fetch failed）。
                    // 面板记为 dispatched，不伪造成功；runCount 照记投递次数。
                    val summary = "${bot.displayName} ($trigger) · 已投递，等待任务回报"
                    markDispatched(id, summary, now = clock(), zone = zone)
                    BotAutomationRunOutcome(true, id, summary)
                }
                is InboundDispatchResult.WebhookFailed -> {
                    markFinished(id, ok = false, summary = res.reason, now = clock(), zone = zone)
                    BotAutomationRunOutcome(false, id, res.reason)
                }
                is InboundDispatchResult.BotNotFound -> {
                    val msg = "bot_not_found:${res.botId}"
                    markFinished(id, ok = false, summary = msg, now = clock(), zone = zone)
                    BotAutomationRunOutcome(false, id, msg)
                }
                is InboundDispatchResult.DeniedByGrant -> {
                    val msg = "denied_by_grant:${res.reason}"
                    markFinished(id, ok = false, summary = msg, now = clock(), zone = zone)
                    BotAutomationRunOutcome(false, id, msg)
                }
                InboundDispatchResult.IgnoredByPrivacy -> {
                    markFinished(id, ok = false, summary = "ignored_by_privacy", now = clock(), zone = zone)
                    BotAutomationRunOutcome(false, id, "ignored_by_privacy")
                }
                InboundDispatchResult.IgnoredEcho -> {
                    markFinished(id, ok = false, summary = "ignored_echo", now = clock(), zone = zone)
                    BotAutomationRunOutcome(false, id, "ignored_echo")
                }
            }
        } catch (err: Exception) {
            val msg = err.message ?: err::class.simpleName.orEmpty()
            markFinished(id, ok = false, summary = msg, now = clock(), zone = zone)
            BotAutomationRunOutcome(false, id, msg)
        } finally {
            runningIds.remove(id)
        }
    }

    private fun resolveConversationId(raw: String, botId: String): String {
        val clean = raw.trim()
        if (clean.isEmpty()) return BotSenderId.of(registry.hostNodeId, botId)
        return if (':' in clean) clean else "${BotHostConstants.GROUP_CONVERSATION_PREFIX}$clean"
    }

    private fun parseSlash(text: String): Pair<String, List<String>>? {
        if (!text.startsWith("/")) return null
        val tokens = text.drop(1).trim().split(Regex("""\s+""")).filter { it.isNotEmpty() }
        if (tokens.isEmpty()) return null
        val cmd = tokens.first().substringBefore('@').lowercase()
        if (cmd.isEmpty()) return null
        return cmd to tokens.drop(1)
    }

    private fun markStarted(id: String, now: Long, zone: ZoneId) {
        lock.write {
            val idx = rules.indexOfFirst { it.id == id }
            if (idx < 0) return@write
            val cur = rules[idx]
            val next = BotCronSchedule.computeNextRunAt(
                enabled = cur.enabled,
                scheduleType = cur.scheduleType,
                intervalMinutes = cur.intervalMinutes,
                timeOfDay = cur.timeOfDay,
                cron = cur.cron,
                fromMillis = now,
                zone = zone,
            )
            rules[idx] = cur.copy(
                lastRunAt = now,
                lastStatus = "running",
                nextRunAt = next,
                updatedAt = now,
            )
            persistLocked()
        }
        notifyChanged()
    }

    /**
     * 任务已投递但终态未知。面板显示「已投递，等待任务回报」而不是成功 ——
     * 插件先回 202 再异步执行，2xx 只证明接单（真机：面板 ok、群里 fetch failed）。
     */
    private fun markDispatched(id: String, summary: String, now: Long, zone: ZoneId) {
        updateRunStatus(id, "dispatched", summary, now, zone)
    }

    private fun markFinished(id: String, ok: Boolean, summary: String, now: Long, zone: ZoneId) {
        updateRunStatus(id, if (ok) "ok" else "error", summary, now, zone)
    }

    private fun updateRunStatus(
        id: String,
        status: String,
        summary: String,
        now: Long,
        zone: ZoneId,
    ) {
        lock.write {
            val idx = rules.indexOfFirst { it.id == id }
            if (idx < 0) return@write
            val cur = rules[idx]
            val next = BotCronSchedule.computeNextRunAt(
                enabled = cur.enabled,
                scheduleType = cur.scheduleType,
                intervalMinutes = cur.intervalMinutes,
                timeOfDay = cur.timeOfDay,
                cron = cur.cron,
                fromMillis = now,
                zone = zone,
            )
            rules[idx] = cur.copy(
                lastStatus = status,
                lastSummary = summary.take(240),
                runCount = cur.runCount + 1,
                nextRunAt = next,
                updatedAt = now,
            )
            persistLocked()
        }
        notifyChanged()
    }

    private fun notifyChanged() {
        for (l in listeners) {
            runCatching { l() }
        }
    }

    private fun loadFromDisk() {
        val file = stateFile ?: return
        if (!Files.isRegularFile(file)) return
        runCatching {
            val parsed = json.decodeFromString(BotAutomationStoreFile.serializer(), Files.readString(file, Charsets.UTF_8))
            val now = clock()
            val zone = zoneProvider()
            lock.write {
                rules.clear()
                for (r in parsed.rules) {
                    val normalized = r.copy(
                        lastStatus = if (r.lastStatus == "running") "idle" else r.lastStatus,
                        nextRunAt = if (r.enabled) {
                            r.nextRunAt ?: BotCronSchedule.computeNextRunAt(
                                enabled = true,
                                scheduleType = r.scheduleType,
                                intervalMinutes = r.intervalMinutes,
                                timeOfDay = r.timeOfDay,
                                cron = r.cron,
                                fromMillis = now,
                                zone = zone,
                            )
                        } else {
                            null
                        },
                    )
                    rules += normalized
                }
            }
        }
    }

    private fun persistLocked() {
        val file = stateFile ?: return
        val parent = file.parent
        if (parent != null) Files.createDirectories(parent)
        val encoded = json.encodeToString(BotAutomationStoreFile.serializer(), BotAutomationStoreFile(rules = rules.toList()))
        val tmp = file.resolveSibling("${file.fileName}.tmp")
        Files.writeString(tmp, encoded, Charsets.UTF_8)
        applyOwnerOnly(tmp)
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        applyOwnerOnly(file)
    }

    private fun applyOwnerOnly(path: Path) {
        runCatching {
            Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------"))
        }
    }
}
