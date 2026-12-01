// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import com.kapp.tenon.core.protocol.BotSenderId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

@Serializable
public data class RegisteredBot(
    val botId: String,
    val displayName: String,
    val pluginId: String? = null,
    val privacyMode: BotPrivacyMode = BotPrivacyMode.MENTION_ONLY,
    val deliveryMode: BotDeliveryMode = BotDeliveryMode.LONG_POLL,
    val webhookUrl: String? = null,
    val commands: List<BotCommandSpec> = emptyList(),
    val enabled: Boolean = true,
    val createdAt: Long,
    val avatar: Int = -1,
    val avatarFilePath: String? = null,
)

@Serializable
private data class StoredBotEntry(
    val bot: RegisteredBot,
    val tokenHash: String,
)

@Serializable
private data class StoredPluginScope(
    val pluginId: String,
    val tokenHash: String,
)

@Serializable
private data class RegistrySnapshot(
    val schemaVersion: Int = 1,
    val bots: List<StoredBotEntry> = emptyList(),
    val pluginScopes: List<StoredPluginScope> = emptyList(),
)

public data class MintedBotCredential(
    val bot: RegisteredBot,
    val senderId: String,
    val botToken: String,
)

public data class MintedPluginCredentials(
    val pluginId: String,
    val pluginToken: String,
    val bots: List<MintedBotCredential>,
)

public sealed class TokenAuthPrincipal {
    /** A per-bot token strictly pinned to a single [botId]. */
    public data class SingleBot(val botId: String, val pluginId: String?) : TokenAuthPrincipal()

    /** A plugin-scoped token allowed to act only for bots registered under [pluginId]. */
    public data class PluginBundle(val pluginId: String, val allowedBotIds: Set<String>) : TokenAuthPrincipal()
}

/**
 * Local BotFather-style registry managing bot identities and per-bot bearer tokens.
 *
 * Supports both manual registration (standalone scripts using long-poll) and declarative
 * plugin registration (managed plugins exposing 1..N bots). Only salted SHA-256 token digests
 * are persisted on disk with 0600 permissions so raw secrets never rest in plain snapshots.
 */
public class BotRegistry(
    public val hostNodeId: String,
    private val stateFile: Path? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val lock = ReentrantReadWriteLock()
    private val random = SecureRandom()
    private val json = Json { prettyPrint = true; ignoreUnknownKeys = true }

    private val botsById = LinkedHashMap<String, RegisteredBot>()
    private val botTokenHashById = HashMap<String, String>()
    private val botIdByTokenHash = HashMap<String, String>()
    private val pluginTokenHashById = HashMap<String, String>()
    private val pluginIdByTokenHash = HashMap<String, String>()
    private val webhookSecretByBotId = HashMap<String, String>()
    private val webhookSecretByPluginId = HashMap<String, String>()
    private val changeListeners = CopyOnWriteArrayList<() -> Unit>()

    init {
        // Validate hostNodeId budget upfront via core BotSenderId contract.
        BotSenderId.of(hostNodeId, "probe")
        loadFromDiskIfPresent()
    }

    public fun addChangeListener(listener: () -> Unit): AutoCloseable {
        changeListeners.add(listener)
        return AutoCloseable { changeListeners.remove(listener) }
    }

    private fun notifyChanged() {
        for (listener in changeListeners) {
            runCatching { listener() }
        }
    }

    /**
     * Registers a standalone or plugin-owned bot and mints its unique bearer token.
     */
    public fun registerBot(
        rawBotId: String,
        displayName: String,
        pluginId: String? = null,
        privacyMode: BotPrivacyMode = BotPrivacyMode.MENTION_ONLY,
        deliveryMode: BotDeliveryMode = BotDeliveryMode.LONG_POLL,
        webhookUrl: String? = null,
        commands: List<BotCommandSpec> = emptyList(),
    ): MintedBotCredential = lock.write {
        val botId = normalizeBotId(rawBotId)
        require(!botsById.containsKey(botId)) { "botId '$botId' is already registered" }
        validateDelivery(deliveryMode, webhookUrl)
        val senderId = BotSenderId.of(hostNodeId, botId)
        val entry = RegisteredBot(
            botId = botId,
            displayName = displayName.trim().ifEmpty { botId },
            pluginId = pluginId?.trim()?.takeIf { it.isNotEmpty() },
            privacyMode = privacyMode,
            deliveryMode = deliveryMode,
            webhookUrl = webhookUrl?.trim()?.takeIf { it.isNotEmpty() },
            commands = commands,
            enabled = true,
            createdAt = clock(),
            avatar = -1,
            avatarFilePath = null,
        )
        val token = mintToken("tbot")
        val hash = sha256Hex(token)
        botsById[botId] = entry
        botTokenHashById[botId] = hash
        botIdByTokenHash[hash] = botId
        persistToDiskLocked()
        notifyChanged()
        MintedBotCredential(bot = entry, senderId = senderId, botToken = token)
    }

    /**
     * Registers all bots declared by a managed plugin and mints both per-bot tokens and
     * a plugin-scoped bundle token restricted strictly to that plugin's own bot IDs.
     */
    public fun registerPluginBots(
        pluginId: String,
        botSpecs: List<ManifestBotSpec>,
        deliveryMode: BotDeliveryMode = BotDeliveryMode.WEBHOOK,
        webhookUrl: String? = null,
        webhookSecret: String? = null,
    ): MintedPluginCredentials = lock.write {
        val cleanPluginId = pluginId.trim()
        require(cleanPluginId.isNotEmpty()) { "pluginId must not be blank" }
        validateDelivery(deliveryMode, webhookUrl)
        val cleanSecret = webhookSecret?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanSecret != null) {
            webhookSecretByPluginId[cleanPluginId] = cleanSecret
        } else {
            webhookSecretByPluginId.remove(cleanPluginId)
        }

        val normalizedIds = botSpecs.map { normalizeBotId(it.botId) }
        require(normalizedIds.size == normalizedIds.toSet().size) {
            "duplicate botId in plugin '$cleanPluginId' manifest"
        }
        for (id in normalizedIds) {
            val existing = botsById[id]
            require(existing == null || existing.pluginId == cleanPluginId) {
                "botId '$id' is already owned by another plugin or manual registration"
            }
        }

        // Remove any previous plugin token before issuing a fresh one.
        pluginTokenHashById.remove(cleanPluginId)?.let { pluginIdByTokenHash.remove(it) }
        val pluginToken = mintToken("tplug")
        val pluginHash = sha256Hex(pluginToken)
        pluginTokenHashById[cleanPluginId] = pluginHash
        pluginIdByTokenHash[pluginHash] = cleanPluginId

        val mintedBots = ArrayList<MintedBotCredential>(botSpecs.size)
        for (spec in botSpecs) {
            val botId = normalizeBotId(spec.botId)
            botTokenHashById.remove(botId)?.let { botIdByTokenHash.remove(it) }
            val senderId = BotSenderId.of(hostNodeId, botId)
            val entry = RegisteredBot(
                botId = botId,
                displayName = spec.displayName.trim().ifEmpty { botId },
                pluginId = cleanPluginId,
                privacyMode = spec.privacyMode,
                deliveryMode = deliveryMode,
                webhookUrl = webhookUrl?.trim()?.takeIf { it.isNotEmpty() },
                commands = spec.commands,
                enabled = true,
                createdAt = botsById[botId]?.createdAt ?: clock(),
                avatar = normalizeAvatarIndex(spec.avatar),
                avatarFilePath = spec.avatarFilePath?.trim()?.takeIf { it.isNotEmpty() },
            )
            val botToken = mintToken("tbot")
            val botHash = sha256Hex(botToken)
            botsById[botId] = entry
            botTokenHashById[botId] = botHash
            botIdByTokenHash[botHash] = botId
            if (cleanSecret != null) {
                webhookSecretByBotId[botId] = cleanSecret
            } else {
                webhookSecretByBotId.remove(botId)
            }
            mintedBots += MintedBotCredential(bot = entry, senderId = senderId, botToken = botToken)
        }
        persistToDiskLocked()
        notifyChanged()
        MintedPluginCredentials(pluginId = cleanPluginId, pluginToken = pluginToken, bots = mintedBots)
    }

    /**
     * Dynamically synchronizes the full set of bots owned by a running [pluginId] without
     * rotating its plugin bundle token. Strictly isolated to [pluginId]: refuses to overwrite
     * bots owned by other plugins or manual BotFather registrations.
     */
    public fun syncPluginBots(
        pluginId: String,
        botSpecs: List<ManifestBotSpec>,
        webhookUrl: String? = null,
    ): List<RegisteredBot> {
        val updated = lock.write {
            val cleanPluginId = pluginId.trim()
            require(cleanPluginId.isNotEmpty()) { "pluginId must not be blank" }
            val inheritedWebhook = webhookUrl?.trim()?.takeIf { it.isNotEmpty() }
                ?: botsById.values.firstOrNull { it.pluginId == cleanPluginId && !it.webhookUrl.isNullOrBlank() }?.webhookUrl
            val deliveryMode = if (inheritedWebhook != null) BotDeliveryMode.WEBHOOK else BotDeliveryMode.LONG_POLL
            validateDelivery(deliveryMode, inheritedWebhook)

            val normalizedIds = botSpecs.map { normalizeBotId(it.botId) }
            require(normalizedIds.size == normalizedIds.toSet().size) {
                "duplicate botId in plugin '$cleanPluginId' sync request"
            }
            for (id in normalizedIds) {
                val existing = botsById[id]
                require(existing == null || existing.pluginId == cleanPluginId) {
                    "botId '$id' is already owned by another plugin or manual registration"
                }
            }

            val desiredSet = normalizedIds.toSet()
            val toRemove = botsById.values
                .filter { it.pluginId == cleanPluginId && it.botId !in desiredSet }
                .map { it.botId }
            for (oldId in toRemove) {
                botsById.remove(oldId)
                botTokenHashById.remove(oldId)?.let { botIdByTokenHash.remove(it) }
                webhookSecretByBotId.remove(oldId)
            }

            val inheritedSecret = webhookSecretByPluginId[cleanPluginId]
            val result = ArrayList<RegisteredBot>(botSpecs.size)
            for (spec in botSpecs) {
                val botId = normalizeBotId(spec.botId)
                val existing = botsById[botId]
                val entry = RegisteredBot(
                    botId = botId,
                    displayName = spec.displayName.trim().ifEmpty { botId },
                    pluginId = cleanPluginId,
                    privacyMode = spec.privacyMode,
                    deliveryMode = deliveryMode,
                    webhookUrl = inheritedWebhook,
                    commands = spec.commands,
                    enabled = true,
                    createdAt = existing?.createdAt ?: clock(),
                    avatar = normalizeAvatarIndex(spec.avatar),
                    avatarFilePath = spec.avatarFilePath?.trim()?.takeIf { it.isNotEmpty() },
                )
                botsById[botId] = entry
                if (inheritedSecret != null) {
                    webhookSecretByBotId[botId] = inheritedSecret
                }
                if (!botTokenHashById.containsKey(botId)) {
                    val botToken = mintToken("tbot")
                    val botHash = sha256Hex(botToken)
                    botTokenHashById[botId] = botHash
                    botIdByTokenHash[botHash] = botId
                }
                result += entry
            }
            persistToDiskLocked()
            result
        }
        notifyChanged()
        return updated
    }

    /**
     * Rotates the bearer token of a single bot, immediately invalidating its previous token.
     */
    public fun rotateBotToken(botId: String): String = lock.write {
        val clean = normalizeBotId(botId)
        require(botsById.containsKey(clean)) { "unknown botId '$clean'" }
        botTokenHashById.remove(clean)?.let { botIdByTokenHash.remove(it) }
        val fresh = mintToken("tbot")
        val hash = sha256Hex(fresh)
        botTokenHashById[clean] = hash
        botIdByTokenHash[hash] = clean
        persistToDiskLocked()
        fresh
    }

    /**
     * Revokes and removes a registered bot and its bearer token.
     */
    public fun revokeBot(botId: String): Boolean {
        val removed = lock.write {
            val clean = normalizeBotId(botId)
            val ok = botsById.remove(clean) != null
            botTokenHashById.remove(clean)?.let { botIdByTokenHash.remove(it) }
            webhookSecretByBotId.remove(clean)
            if (ok) persistToDiskLocked()
            ok
        }
        if (removed) notifyChanged()
        return removed
    }

    public fun getBot(botId: String): RegisteredBot? = lock.read {
        botsById[normalizeBotIdOrNull(botId) ?: return null]
    }

    public fun resolveWebhookSecret(botId: String): String? = lock.read {
        val clean = normalizeBotIdOrNull(botId) ?: return null
        webhookSecretByBotId[clean]
            ?: botsById[clean]?.pluginId?.let { webhookSecretByPluginId[it] }
    }

    public fun listPublicCatalog(): List<PublicBotDescriptor> = lock.read {
        botsById.values.filter { it.enabled }.map { bot ->
            PublicBotDescriptor(
                botId = bot.botId,
                senderId = BotSenderId.of(hostNodeId, bot.botId),
                hostNodeId = hostNodeId,
                displayName = bot.displayName,
                pluginId = bot.pluginId,
                privacyMode = bot.privacyMode,
                commands = bot.commands,
                online = bot.enabled,
                avatar = normalizeAvatarIndex(bot.avatar),
                avatarHash = computeBotAvatarHash(bot.avatarFilePath),
            )
        }
    }

    public fun listBots(): List<RegisteredBot> = lock.read { botsById.values.toList() }

    /**
     * Authenticates a raw Bearer token and returns its strictly scoped [TokenAuthPrincipal].
     */
    public fun authenticate(rawToken: String?): TokenAuthPrincipal? = lock.read {
        val token = rawToken?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val hash = sha256Hex(token)
        val singleBotId = botIdByTokenHash[hash]
        if (singleBotId != null) {
            val bot = botsById[singleBotId]?.takeIf { it.enabled } ?: return null
            return TokenAuthPrincipal.SingleBot(botId = bot.botId, pluginId = bot.pluginId)
        }
        val pluginId = pluginIdByTokenHash[hash]
        if (pluginId != null) {
            val owned = botsById.values
                .filter { it.enabled && it.pluginId == pluginId }
                .map { it.botId }
                .toSet()
            return TokenAuthPrincipal.PluginBundle(pluginId = pluginId, allowedBotIds = owned)
        }
        null
    }

    /**
     * Resolves the effective botId for an outbound request while enforcing token ownership.
     * Returns null if the principal is not authorized to speak as the requested botId.
     */
    public fun authorizeSpeaker(principal: TokenAuthPrincipal, requestedBotId: String?): String? {
        val requested = requestedBotId?.trim()?.takeIf { it.isNotEmpty() }?.let { normalizeBotIdOrNull(it) }
        return when (principal) {
            is TokenAuthPrincipal.SingleBot -> {
                if (requested == null || requested == principal.botId) principal.botId else null
            }
            is TokenAuthPrincipal.PluginBundle -> {
                when {
                    requested != null && requested in principal.allowedBotIds -> requested
                    requested == null && principal.allowedBotIds.size == 1 -> principal.allowedBotIds.first()
                    else -> null
                }
            }
        }
    }

    private fun normalizeAvatarIndex(raw: Int): Int =
        if (raw in 0..199) raw else -1

    private fun computeBotAvatarHash(filePath: String?): String? {
        val trimmed = filePath?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return runCatching {
            val path = Path.of(trimmed)
            if (!Files.isRegularFile(path)) return null
            val size = Files.size(path)
            if (size <= 0L || size > 512L * 1024L) return null
            val bytes = Files.readAllBytes(path)
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            "botav-" + digest.take(12).joinToString("") { "%02x".format(it) }
        }.getOrNull()
    }

    private fun normalizeBotId(raw: String): String {
        val slug = BotSenderId.senderSlug(raw)
        require(slug.isNotEmpty()) { "botId '$raw' normalizes to empty slug" }
        require(slug.length <= BotSenderId.MAX_AGENT_ID) {
            "botId '$slug' exceeds ${BotSenderId.MAX_AGENT_ID}-char protocol budget"
        }
        return slug
    }

    private fun normalizeBotIdOrNull(raw: String): String? =
        runCatching { normalizeBotId(raw) }.getOrNull()

    private fun validateDelivery(mode: BotDeliveryMode, webhookUrl: String?) {
        if (mode == BotDeliveryMode.WEBHOOK) {
            val url = webhookUrl?.trim().orEmpty()
            require(url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:") || url.startsWith("http://[::1]:")) {
                "webhookUrl must target loopback (127.0.0.1 / localhost / [::1]): '$url'"
            }
        }
    }

    private fun mintToken(prefix: String): String {
        val bytes = ByteArray(24)
        random.nextBytes(bytes)
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        return "${prefix}_$encoded"
    }

    private fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun loadFromDiskIfPresent() {
        val path = stateFile ?: return
        if (!Files.exists(path)) return
        val raw = Files.readString(path, Charsets.UTF_8)
        val snap = json.decodeFromString(RegistrySnapshot.serializer(), raw)
        for (entry in snap.bots) {
            botsById[entry.bot.botId] = entry.bot
            botTokenHashById[entry.bot.botId] = entry.tokenHash
            botIdByTokenHash[entry.tokenHash] = entry.bot.botId
        }
        for (scope in snap.pluginScopes) {
            pluginTokenHashById[scope.pluginId] = scope.tokenHash
            pluginIdByTokenHash[scope.tokenHash] = scope.pluginId
        }
    }

    private fun persistToDiskLocked() {
        val path = stateFile ?: return
        val parent = path.parent
        if (parent != null) Files.createDirectories(parent)
        val snapshot = RegistrySnapshot(
            bots = botsById.values.mapNotNull { bot ->
                val hash = botTokenHashById[bot.botId] ?: return@mapNotNull null
                StoredBotEntry(bot = bot, tokenHash = hash)
            },
            pluginScopes = pluginTokenHashById.map { (pluginId, hash) ->
                StoredPluginScope(pluginId = pluginId, tokenHash = hash)
            },
        )
        val encoded = json.encodeToString(RegistrySnapshot.serializer(), snapshot)
        val tmp = path.resolveSibling("${path.fileName}.tmp")
        Files.writeString(tmp, encoded, Charsets.UTF_8)
        applyOwnerOnlyPermissions(tmp)
        Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        applyOwnerOnlyPermissions(path)
    }

    private fun applyOwnerOnlyPermissions(path: Path) {
        runCatching {
            Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------"))
        }
    }
}
