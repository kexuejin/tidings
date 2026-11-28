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
import kotlinx.serialization.json.put

/**
 * Reserved internal `agentId` used over the authenticated `agent-invoke` P2P channel
 * (`op = "task"`, `groupId = null`) to proxy ANY installed plugin's declarative A2UI pages
 * (`list_pages` / `get_surface` / `submit_action`) with zero hardcoded plugin names or schemas.
 */
public const val REMOTE_PLUGIN_UI_AGENT_ID: String = "__plugin_ui__"

@Serializable
public data class RemotePluginPageItem(
    val id: String,
    val title: String,
    val placement: String = "plugin",
)

@Serializable
public data class RemotePluginUiEntry(
    val pluginId: String,
    val pages: List<RemotePluginPageItem> = emptyList(),
)

public data class RemotePluginUiPagesResult(
    val ok: Boolean,
    val status: String,
    val error: String? = null,
    val hostNodeId: String? = null,
    val plugins: List<RemotePluginUiEntry> = emptyList(),
)

public data class RemotePluginUiSurfaceResult(
    val ok: Boolean,
    val status: String,
    val notice: String? = null,
    val error: String? = null,
    val rawA2uiJson: String? = null,
)

public data class RemotePluginUiHostReply(
    val ok: Boolean,
    val status: String,
    val notice: String? = null,
    val error: String? = null,
    val card: JsonObject? = null,
)

/**
 * Pure Kotlin common JSON codec for the generic cross-device Plugin A2UI proxy tunneled
 * inside `agent-invoke` (`prompt`) and `agent-invoke-result` (`card`).
 */
public object RemotePluginUiCodec {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }

    public const val OP_LIST_PAGES: String = "list_pages"
    public const val OP_GET_SURFACE: String = "get_surface"
    public const val OP_SUBMIT_ACTION: String = "submit_action"

    public fun encodeListPagesRequest(): String = buildJsonObject {
        put("op", OP_LIST_PAGES)
    }.toString()

    public fun encodeGetSurfaceRequest(pluginId: String, pageId: String): String = buildJsonObject {
        put("op", OP_GET_SURFACE)
        put("pluginId", pluginId.trim())
        put("pageId", pageId.trim())
    }.toString()

    public fun encodeSubmitActionRequest(
        pluginId: String,
        surfaceId: String,
        actionId: String,
        dataModel: JsonObject,
    ): String = buildJsonObject {
        put("op", OP_SUBMIT_ACTION)
        put("pluginId", pluginId.trim())
        put("surfaceId", surfaceId.trim())
        put("actionId", actionId.trim())
        put("dataModel", dataModel)
    }.toString()

    public fun encodeListPagesCard(
        hostNodeId: String,
        plugins: List<RemotePluginUiEntry>,
    ): JsonObject = buildJsonObject {
        put("hostNodeId", hostNodeId)
        put(
            "plugins",
            buildJsonArray {
                for (plugin in plugins.take(24)) {
                    add(
                        buildJsonObject {
                            put("pluginId", plugin.pluginId)
                            put(
                                "pages",
                                buildJsonArray {
                                    for (page in plugin.pages.take(16)) {
                                        add(
                                            buildJsonObject {
                                                put("id", page.id)
                                                put("title", page.title.take(64))
                                                if (page.placement.isNotBlank()) put("placement", page.placement)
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
    }

    public fun parseListPagesCard(card: JsonObject?): Pair<String?, List<RemotePluginUiEntry>> {
        if (card == null) return null to emptyList()
        val hostNodeId = (card["hostNodeId"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        val plugins = (card["plugins"] as? JsonArray).orEmpty().mapNotNull { elem ->
            val o = elem as? JsonObject ?: return@mapNotNull null
            val pluginId = (o["pluginId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            if (pluginId.isEmpty()) return@mapNotNull null
            val pages = (o["pages"] as? JsonArray).orEmpty().mapNotNull { pElem ->
                val po = pElem as? JsonObject ?: return@mapNotNull null
                val id = (po["id"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                if (id.isEmpty()) return@mapNotNull null
                val title = (po["title"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { id }
                val placement = (po["placement"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { "plugin" }
                RemotePluginPageItem(id = id, title = title, placement = placement)
            }
            RemotePluginUiEntry(pluginId = pluginId, pages = pages)
        }
        return hostNodeId to plugins
    }

    public fun parseRequestObject(raw: String): JsonObject? =
        runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()

    public fun extractRawA2uiFromCard(card: JsonObject?): String? {
        if (card == null) return null
        val a2ui = card["a2ui"] as? JsonArray ?: return null
        return a2ui.toString()
    }
}
