// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/**
 * Reserved internal `agentId` used over the authenticated `agent-invoke` P2P channel
 * (`op = "task"`, `groupId = null`) to query a trusted host's Role Studio catalog and
 * create roles remotely (zero new wire frame kinds or whitelist keys).
 */
public const val REMOTE_BOT_STUDIO_AGENT_ID: String = "__bot_studio__"

@Serializable
public data class RemoteBotStudioAgentModel(
    val id: String,
    val label: String,
)

@Serializable
public data class RemoteBotStudioAgentProvider(
    val key: String,
    val runner: String,
    val provider: String = "",
    val label: String,
    val models: List<RemoteBotStudioAgentModel> = emptyList(),
)

@Serializable
public data class RemoteBotStudioTemplate(
    val templateId: String,
    val name: String,
    val title: String = "",
    val description: String = "",
    val avatar: Int = 24,
    val category: String = "",
)

@Serializable
public data class RemoteBotStudioRole(
    val roleId: String,
    val displayName: String,
    val title: String = "",
    val description: String = "",
    val avatar: Int = 24,
    val runner: String = "",
    val provider: String = "",
    val model: String = "",
    val isolation: String = "worktree",
)

@Serializable
public data class RemoteBotStudioCatalog(
    val hostNodeId: String,
    val roles: List<RemoteBotStudioRole> = emptyList(),
    val agents: List<RemoteBotStudioAgentProvider> = emptyList(),
    val templates: List<RemoteBotStudioTemplate> = emptyList(),
)

@Serializable
public data class RemoteBotCreateRoleDraft(
    val displayName: String,
    val description: String = "",
    val roleId: String = "",
    val basePrompt: String = "",
    val modelKey: String = "",
    val isolation: String = "worktree",
    val avatar: Int = 24,
)

public data class RemoteBotStudioResult(
    val ok: Boolean,
    val status: String,
    val notice: String? = null,
    val error: String? = null,
    val createdRoleId: String? = null,
    val catalog: RemoteBotStudioCatalog? = null,
)

public data class RemoteBotStudioHostReply(
    val ok: Boolean,
    val status: String,
    val notice: String? = null,
    val error: String? = null,
    val card: JsonObject? = null,
)

/**
 * Pure JSON wire codec for remote Role Studio RPC payloads tunneled inside
 * `agent-invoke` (`prompt`) and `agent-invoke-result` (`card`).
 */
public object RemoteBotStudioCodec {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }

    public const val OP_CATALOG: String = "catalog"
    public const val OP_CREATE_ROLE: String = "create_role"
    public const val OP_APPLY_TEMPLATE: String = "apply_template"

    public fun encodeCatalogRequest(): String = buildJsonObject {
        put("op", OP_CATALOG)
    }.toString()

    public fun encodeCreateRoleRequest(draft: RemoteBotCreateRoleDraft): String = buildJsonObject {
        put("op", OP_CREATE_ROLE)
        put("displayName", draft.displayName.trim())
        if (draft.description.isNotBlank()) put("description", draft.description.trim())
        if (draft.roleId.isNotBlank()) put("roleId", draft.roleId.trim())
        if (draft.basePrompt.isNotBlank()) put("basePrompt", draft.basePrompt.trim())
        if (draft.modelKey.isNotBlank()) put("modelKey", draft.modelKey.trim())
        if (draft.isolation.isNotBlank()) put("isolation", draft.isolation.trim())
        put("avatar", draft.avatar)
    }.toString()

    public fun encodeApplyTemplateRequest(templateId: String, modelKey: String? = null): String = buildJsonObject {
        put("op", OP_APPLY_TEMPLATE)
        put("templateId", templateId.trim())
        if (!modelKey.isNullOrBlank()) put("modelKey", modelKey.trim())
    }.toString()

    public fun encodeResultCard(
        catalog: RemoteBotStudioCatalog,
        createdRoleId: String? = null,
    ): JsonObject = buildJsonObject {
        put("hostNodeId", catalog.hostNodeId)
        if (!createdRoleId.isNullOrBlank()) put("createdRoleId", createdRoleId)
        put(
            "roles",
            buildJsonArray {
                for (r in catalog.roles.take(24)) {
                    add(
                        buildJsonObject {
                            put("roleId", r.roleId)
                            put("displayName", r.displayName.take(48))
                            if (r.title.isNotBlank()) put("title", r.title.take(48))
                            if (r.description.isNotBlank()) put("description", r.description.take(120))
                            put("avatar", r.avatar)
                            if (r.runner.isNotBlank()) put("runner", r.runner)
                            if (r.provider.isNotBlank()) put("provider", r.provider)
                            if (r.model.isNotBlank()) put("model", r.model.take(80))
                            if (r.isolation.isNotBlank()) put("isolation", r.isolation)
                        },
                    )
                }
            },
        )
        put(
            "agents",
            buildJsonArray {
                for (a in catalog.agents.take(12)) {
                    add(
                        buildJsonObject {
                            put("key", a.key)
                            put("runner", a.runner)
                            if (a.provider.isNotBlank()) put("provider", a.provider)
                            put("label", a.label.take(48))
                            put(
                                "models",
                                buildJsonArray {
                                    for (m in a.models.take(20)) {
                                        add(
                                            buildJsonObject {
                                                put("id", m.id.take(80))
                                                put("label", m.label.take(64))
                                            },
                                        )
                                    }
                                },
                            )
                        },
                    )
                }
            },
        )
        put(
            "templates",
            buildJsonArray {
                for (t in catalog.templates.take(20)) {
                    add(
                        buildJsonObject {
                            put("templateId", t.templateId)
                            put("name", t.name.take(48))
                            if (t.title.isNotBlank()) put("title", t.title.take(48))
                            if (t.description.isNotBlank()) put("description", t.description.take(120))
                            put("avatar", t.avatar)
                            if (t.category.isNotBlank()) put("category", t.category.take(32))
                        },
                    )
                }
            },
        )
    }

    public fun parseResultCard(card: JsonObject?): Pair<RemoteBotStudioCatalog?, String?> {
        if (card == null) return null to null
        val hostNodeId = (card["hostNodeId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        if (hostNodeId.isEmpty()) return null to null
        val createdRoleId = (card["createdRoleId"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        val roles = (card["roles"] as? JsonArray).orEmpty().mapNotNull { elem ->
            val o = elem as? JsonObject ?: return@mapNotNull null
            val roleId = (o["roleId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            if (roleId.isEmpty()) return@mapNotNull null
            RemoteBotStudioRole(
                roleId = roleId,
                displayName = (o["displayName"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { roleId },
                title = (o["title"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                description = (o["description"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                avatar = (o["avatar"] as? JsonPrimitive)?.intOrNull ?: 24,
                runner = (o["runner"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                provider = (o["provider"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                model = (o["model"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                isolation = (o["isolation"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { "worktree" },
            )
        }
        val agents = (card["agents"] as? JsonArray).orEmpty().mapNotNull { elem ->
            val o = elem as? JsonObject ?: return@mapNotNull null
            val key = (o["key"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            val runner = (o["runner"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            if (key.isEmpty() || runner.isEmpty()) return@mapNotNull null
            val models = (o["models"] as? JsonArray).orEmpty().mapNotNull { mElem ->
                val mo = mElem as? JsonObject ?: return@mapNotNull null
                val id = (mo["id"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                if (id.isEmpty()) return@mapNotNull null
                val label = (mo["label"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { id }
                RemoteBotStudioAgentModel(id = id, label = label)
            }
            RemoteBotStudioAgentProvider(
                key = key,
                runner = runner,
                provider = (o["provider"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                label = (o["label"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { key },
                models = models,
            )
        }
        val templates = (card["templates"] as? JsonArray).orEmpty().mapNotNull { elem ->
            val o = elem as? JsonObject ?: return@mapNotNull null
            val tplId = (o["templateId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            if (tplId.isEmpty()) return@mapNotNull null
            RemoteBotStudioTemplate(
                templateId = tplId,
                name = (o["name"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { tplId },
                title = (o["title"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                description = (o["description"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
                avatar = (o["avatar"] as? JsonPrimitive)?.intOrNull ?: 24,
                category = (o["category"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
            )
        }
        return RemoteBotStudioCatalog(
            hostNodeId = hostNodeId,
            roles = roles,
            agents = agents,
            templates = templates,
        ) to createdRoleId
    }

    public fun parseRequestObject(raw: String): JsonObject? =
        runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()
}
