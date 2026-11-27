// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.a2ui

import com.kapp.tenon.core.protocol.Limits
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject

public const val A2UI_V09_CATALOG_ID: String = "https://tenon.app/catalogs/relay-v0.9.json"

public enum class A2uiTone {
    DEFAULT,
    PRIMARY,
    MUTED,
    SUCCESS,
    WARNING,
    DANGER,
}

public enum class A2uiTextStyle {
    HEADLINE,
    TITLE,
    BODY,
    CAPTION,
}

public data class A2uiTabItem(
    val id: String,
    val label: String,
    val childId: String,
)

public data class A2uiSelectOption(
    val value: String,
    val label: String,
    val group: String? = null,
)

/**
 * Controlled A2UI v0.9 component catalog shared by Desktop, Android, and iOS.
 * Zero arbitrary HTML/JS injection: plugins declare only semantic tones and structured nodes.
 */
public sealed class A2uiNode {
    public abstract val id: String

    public data class Column(override val id: String, val children: List<String>) : A2uiNode()
    public data class Row(
        override val id: String,
        val children: List<String>,
        val align: String? = null,
    ) : A2uiNode()
    public data class Grid(
        override val id: String,
        val columns: Int = 2,
        val children: List<String>,
    ) : A2uiNode()
    public data class Card(
        override val id: String,
        val title: String?,
        val children: List<String>,
        val tone: A2uiTone = A2uiTone.DEFAULT,
        val badge: JsonElement? = null,
        val badgeTone: A2uiTone = A2uiTone.MUTED,
        val avatar: Int? = null,
        val avatarImage: JsonElement? = null,
        val actionId: String? = null,
        val compact: Boolean = false,
        val maxWidth: String? = null,
    ) : A2uiNode()
    public data class ListContainer(override val id: String, val children: List<String>) : A2uiNode()
    public data class Tabs(override val id: String, val tabs: List<A2uiTabItem>) : A2uiNode()
    public data class Collapsible(
        override val id: String,
        val title: JsonElement,
        val children: List<String>,
        val defaultExpanded: Boolean = false,
    ) : A2uiNode()
    public data class Divider(override val id: String) : A2uiNode()

    public data class Text(
        override val id: String,
        val text: JsonElement,
        val style: A2uiTextStyle = A2uiTextStyle.BODY,
        val tone: A2uiTone = A2uiTone.DEFAULT,
    ) : A2uiNode()

    public data class Markdown(
        override val id: String,
        val text: JsonElement,
    ) : A2uiNode()

    public data class Callout(
        override val id: String,
        val text: JsonElement,
        val title: JsonElement? = null,
        val tone: A2uiTone = A2uiTone.DEFAULT,
    ) : A2uiNode()

    public data class Badge(
        override val id: String,
        val label: JsonElement,
        val tone: A2uiTone = A2uiTone.PRIMARY,
    ) : A2uiNode()

    public data class Progress(
        override val id: String,
        val value: JsonElement?,
        val label: JsonElement? = null,
    ) : A2uiNode()

    public data class KeyValue(
        override val id: String,
        val label: JsonElement,
        val value: JsonElement,
    ) : A2uiNode()

    public data class CodeBlock(
        override val id: String,
        val code: JsonElement,
        val language: String? = null,
    ) : A2uiNode()

    public data class FileRef(
        override val id: String,
        val path: JsonElement,
        val line: Int? = null,
    ) : A2uiNode()

    public data class Link(
        override val id: String,
        val label: JsonElement,
        val url: JsonElement,
        val subtitle: JsonElement? = null,
    ) : A2uiNode()

    public data class Image(
        override val id: String,
        val src: JsonElement,
        val alt: JsonElement? = null,
        val caption: JsonElement? = null,
    ) : A2uiNode()

    public data class Button(
        override val id: String,
        val label: JsonElement,
        val actionId: String,
        val tone: A2uiTone = A2uiTone.PRIMARY,
        val disabled: JsonElement? = null,
    ) : A2uiNode()

    public data class Switch(
        override val id: String,
        val label: JsonElement,
        val bindingPath: String,
        val defaultChecked: Boolean = false,
    ) : A2uiNode()

    public data class Select(
        override val id: String,
        val label: JsonElement,
        val bindingPath: String,
        val options: List<A2uiSelectOption>,
        val defaultValue: String = "",
        val filterByPath: String? = null,
    ) : A2uiNode() {
        /** Filters [options] by [filterValue] when [filterByPath] is declared; ungrouped options always stay visible. */
        public fun filteredOptions(filterValue: String): List<A2uiSelectOption> {
            val clean = filterValue.trim()
            if (filterByPath.isNullOrBlank() || clean.isEmpty()) return options
            return options.filter { it.group.isNullOrBlank() || it.group == clean }
        }
    }

    public data class TextInput(
        override val id: String,
        val label: JsonElement,
        val bindingPath: String,
        val placeholder: String = "",
        val defaultValue: String = "",
        val multiline: Boolean = false,
        val minLines: Int = 1,
    ) : A2uiNode()

    public data class ConfirmAction(
        override val id: String,
        val label: JsonElement,
        val confirmPrompt: JsonElement,
        val actionId: String,
        val tone: A2uiTone = A2uiTone.DANGER,
        val disabled: JsonElement? = null,
    ) : A2uiNode()

    public data class AvatarPicker(
        override val id: String,
        val label: JsonElement,
        val bindingPath: String,
        val defaultAvatar: Int = 0,
        val imageBindingPath: String? = null,
        val defaultImagePath: String = "",
        val previewName: JsonElement? = null,
        val nameBindingPath: String? = null,
        val namePlaceholder: String = "",
        val nameDefaultValue: String = "",
    ) : A2uiNode()

    public data class Unknown(
        override val id: String,
        val rawType: String,
    ) : A2uiNode()
}

public data class A2uiSurfaceDocument(
    val surfaceId: String,
    val catalogId: String,
    val rootId: String,
    val components: Map<String, A2uiNode>,
    val dataModel: Map<String, JsonElement>,
)

public data class A2uiActionEvent(
    val surfaceId: String,
    val actionId: String,
    val dataModel: JsonObject,
)

public sealed class A2uiParseResult {
    public data class Valid(val document: A2uiSurfaceDocument) : A2uiParseResult()
    public data class Invalid(val reasonCode: String, val detail: String) : A2uiParseResult()
}

/**
 * Pure Kotlin common parser & validator for A2UI v0.9 JSON adjacency-list surfaces.
 * Rejects oversized payloads (> 24 KiB), unsupported catalogs, duplicate IDs, dangling
 * child references, and cyclic graphs so the UI renderer can fail visibly with fallback text.
 */
public object A2uiDocumentParser {
    private val json = Json { ignoreUnknownKeys = true }

    public fun parseRaw(rawJson: String): A2uiParseResult {
        val bytes = rawJson.encodeToByteArray().size
        if (bytes > Limits.CARD_BYTES) {
            return A2uiParseResult.Invalid(
                reasonCode = "card_budget_exceeded",
                detail = "A2UI payload is $bytes bytes (limit ${Limits.CARD_BYTES})",
            )
        }
        val element = runCatching { json.parseToJsonElement(rawJson) }.getOrNull()
            ?: return A2uiParseResult.Invalid("invalid_json", "Payload is not valid JSON")
        val array = when (element) {
            is JsonArray -> element
            is JsonObject -> element["a2ui"] as? JsonArray
            else -> null
        } ?: return A2uiParseResult.Invalid("invalid_root", "Expected A2UI JSON array or object with 'a2ui' array")
        return parse(array)
    }

    public fun parse(envelopes: JsonArray): A2uiParseResult {
        val bytes = envelopes.toString().encodeToByteArray().size
        if (bytes > Limits.CARD_BYTES) {
            return A2uiParseResult.Invalid(
                reasonCode = "card_budget_exceeded",
                detail = "A2UI payload is $bytes bytes (limit ${Limits.CARD_BYTES})",
            )
        }
        if (envelopes.isEmpty()) {
            return A2uiParseResult.Invalid("empty_surface", "A2UI message list is empty")
        }

        var surfaceId: String? = null
        var catalogId: String = A2UI_V09_CATALOG_ID
        var explicitRootId: String? = null
        val components = LinkedHashMap<String, A2uiNode>()
        val dataModel = LinkedHashMap<String, JsonElement>()

        for ((idx, item) in envelopes.withIndex()) {
            val obj = runCatching { item.jsonObject }.getOrNull()
                ?: return A2uiParseResult.Invalid("invalid_envelope", "Envelope[$idx] must be an object")

            when {
                obj.containsKey("createSurface") -> {
                    val create = obj["createSurface"] as? JsonObject
                        ?: return A2uiParseResult.Invalid("invalid_create_surface", "createSurface must be an object")
                    val sid = create.str("surfaceId")
                        ?: return A2uiParseResult.Invalid("missing_surface_id", "createSurface requires surfaceId")
                    val cat = create.str("catalogId") ?: A2UI_V09_CATALOG_ID
                    if (cat != A2UI_V09_CATALOG_ID) {
                        return A2uiParseResult.Invalid("unsupported_catalog", "Unsupported catalogId '$cat'")
                    }
                    surfaceId = sid
                    catalogId = cat
                    explicitRootId = create.str("rootId") ?: create.str("root") ?: explicitRootId
                }

                obj.containsKey("updateComponents") -> {
                    val upd = obj["updateComponents"] as? JsonObject
                        ?: return A2uiParseResult.Invalid("invalid_components", "updateComponents must be an object")
                    val sid = upd.str("surfaceId")
                    if (surfaceId == null && sid != null) surfaceId = sid
                    explicitRootId = upd.str("rootId") ?: upd.str("root") ?: explicitRootId
                    val list = upd["components"] as? JsonArray
                        ?: return A2uiParseResult.Invalid("invalid_components", "updateComponents.components must be an array")
                    val seenInBatch = HashSet<String>()
                    for ((cIdx, cElem) in list.withIndex()) {
                        val cObj = runCatching { cElem.jsonObject }.getOrNull()
                            ?: return A2uiParseResult.Invalid("invalid_component", "component[$cIdx] must be an object")
                        val node = parseComponent(cObj)
                            ?: return A2uiParseResult.Invalid("invalid_component", "component[$cIdx] missing id or component type")
                        if (!seenInBatch.add(node.id)) {
                            return A2uiParseResult.Invalid("duplicate_component_id", "Duplicate component id '${node.id}'")
                        }
                        components[node.id] = node
                    }
                }

                obj.containsKey("updateDataModel") -> {
                    val upd = obj["updateDataModel"] as? JsonObject
                        ?: return A2uiParseResult.Invalid("invalid_data_model", "updateDataModel must be an object")
                    val sid = upd.str("surfaceId")
                    if (surfaceId == null && sid != null) surfaceId = sid
                    val valueObj = upd["value"] as? JsonObject ?: upd["data"] as? JsonObject
                    if (valueObj != null) {
                        val prefix = upd.str("path")?.trim()?.trim('/')?.takeIf { it.isNotEmpty() }
                        for ((k, v) in valueObj) {
                            val key = if (prefix != null) "$prefix/$k" else k
                            dataModel[key] = v
                        }
                    } else if (upd.containsKey("path") && upd.containsKey("value")) {
                        val key = upd.str("path")?.trim()?.trim('/')
                        if (!key.isNullOrEmpty()) {
                            dataModel[key] = upd["value"] ?: JsonNull
                        }
                    }
                }

                obj.containsKey("deleteSurface") -> {
                    // Valid v0.9 envelope; nothing to add to component tree.
                }

                else -> {
                    return A2uiParseResult.Invalid("unknown_envelope", "Envelope[$idx] has no recognized v0.9 verb")
                }
            }
        }

        val resolvedSurfaceId = surfaceId
            ?: return A2uiParseResult.Invalid("missing_surface_id", "No surfaceId declared")
        if (components.isEmpty()) {
            return A2uiParseResult.Invalid("empty_components", "Surface '$resolvedSurfaceId' contains no components")
        }
        val rootId = explicitRootId ?: if (components.containsKey("root")) "root" else components.keys.first()
        if (!components.containsKey(rootId)) {
            return A2uiParseResult.Invalid("missing_root_component", "Root component '$rootId' not found")
        }

        // Validate every child reference exists and that the graph is strictly acyclic.
        for ((_, node) in components) {
            for (childId in childIdsOf(node)) {
                if (!components.containsKey(childId)) {
                    return A2uiParseResult.Invalid(
                        "dangling_child_ref",
                        "Component '${node.id}' references missing child '$childId'",
                    )
                }
            }
        }
        if (hasCycle(rootId, components)) {
            return A2uiParseResult.Invalid("cyclic_component_graph", "Surface '$resolvedSurfaceId' contains a cycle")
        }

        return A2uiParseResult.Valid(
            A2uiSurfaceDocument(
                surfaceId = resolvedSurfaceId,
                catalogId = catalogId,
                rootId = rootId,
                components = components,
                dataModel = dataModel,
            ),
        )
    }

    public fun resolveString(value: JsonElement?, dataModel: Map<String, JsonElement>): String {
        if (value == null || value is JsonNull) return ""
        val resolved = resolveElement(value, dataModel)
        return when (resolved) {
            is JsonPrimitive -> resolved.content
            is JsonNull -> ""
            else -> resolved.toString()
        }
    }

    public fun resolveProgress(value: JsonElement?, dataModel: Map<String, JsonElement>): Float? {
        if (value == null || value is JsonNull) return null
        val resolved = resolveElement(value, dataModel) as? JsonPrimitive ?: return null
        val raw = resolved.doubleOrNull ?: return null
        val normalized = if (raw > 1.0) raw / 100.0 else raw
        return normalized.toFloat().coerceIn(0f, 1f)
    }

    public fun resolveBoolean(path: String, fallback: Boolean, dataModel: Map<String, JsonElement>): Boolean {
        val el = lookupPath(path, dataModel) as? JsonPrimitive ?: return fallback
        return el.booleanOrNull ?: fallback
    }

    public fun resolveBooleanElement(value: JsonElement?, dataModel: Map<String, JsonElement>): Boolean {
        if (value == null || value is JsonNull) return false
        val resolved = resolveElement(value, dataModel) as? JsonPrimitive ?: return false
        return resolved.booleanOrNull ?: false
    }

    public fun resolveStringPath(path: String, fallback: String, dataModel: Map<String, JsonElement>): String {
        val el = lookupPath(path, dataModel) as? JsonPrimitive ?: return fallback
        return if (el.isString) el.content else el.toString()
    }

    /** 仅放行显式 `http://` / `https://` 外链，拦截 `javascript:` / `file:` / `intent:` 等危险协议。 */
    public fun isSafeExternalUrl(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() || it.code < 0x20 }) return false
        val lower = trimmed.lowercase()
        val afterScheme = when {
            lower.startsWith("https://") -> trimmed.substring(8)
            lower.startsWith("http://") -> trimmed.substring(7)
            else -> return false
        }
        val host = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
        return host.isNotEmpty()
    }

    /** 解码内联 `data:image/<type>;base64,...` 图像字节，受最大字节上限约束，失败返回 null。 */
    @OptIn(ExperimentalEncodingApi::class)
    public fun decodeDataImageUri(raw: String, maxBytes: Int = 512 * 1024): ByteArray? {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("data:image/", ignoreCase = true)) return null
        val marker = ";base64,"
        val markerIdx = trimmed.indexOf(marker, ignoreCase = true)
        if (markerIdx < 0) return null
        val b64 = trimmed.substring(markerIdx + marker.length).filterNot { it.isWhitespace() }
        if (b64.isEmpty()) return null
        if ((b64.length * 3) / 4 > maxBytes) return null
        return runCatching { Base64.decode(b64) }.getOrNull()?.takeIf { it.size <= maxBytes }
    }

    private fun resolveElement(value: JsonElement, dataModel: Map<String, JsonElement>): JsonElement {
        if (value is JsonObject) {
            val path = value.str("path")
            if (path != null) {
                return lookupPath(path, dataModel) ?: JsonNull
            }
            val literal = value["literalString"] ?: value["literal"]
            if (literal != null) return literal
        }
        return value
    }

    private fun lookupPath(rawPath: String, dataModel: Map<String, JsonElement>): JsonElement? {
        val normalized = rawPath.trim().trim('/')
        if (normalized.isEmpty()) return null
        dataModel[normalized]?.let { return it }
        val parts = normalized.split('/')
        var current: JsonElement? = dataModel[parts.first()]
        for (i in 1 until parts.size) {
            val obj = current as? JsonObject ?: return null
            current = obj[parts[i]]
        }
        return current
    }

    private fun parseComponent(obj: JsonObject): A2uiNode? {
        val id = obj.str("id") ?: return null
        val compType = obj.str("component") ?: obj.str("type") ?: return null
        return when (compType) {
            "Column" -> A2uiNode.Column(id, obj.stringList("children"))
            "Row" -> A2uiNode.Row(id, obj.stringList("children"), align = obj.str("align"))
            "Grid" -> A2uiNode.Grid(
                id = id,
                columns = ((obj["columns"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 2).coerceIn(1, 4),
                children = obj.stringList("children"),
            )
            "Card" -> A2uiNode.Card(
                id = id,
                title = obj.str("title"),
                children = obj.stringList("children"),
                tone = parseTone(obj.str("tone")),
                badge = obj["badge"],
                badgeTone = parseTone(obj.str("badgeTone") ?: "muted"),
                avatar = (obj["avatar"] as? JsonPrimitive)?.content?.toIntOrNull()?.takeIf { it in 0..199 },
                avatarImage = obj["avatarImage"],
                actionId = obj.str("actionId"),
                compact = (obj["compact"] as? JsonPrimitive)?.booleanOrNull ?: false,
                maxWidth = obj.str("maxWidth"),
            )
            "List" -> A2uiNode.ListContainer(id, obj.stringList("children"))
            "Tabs" -> {
                val tabsArr = obj["tabs"] as? JsonArray ?: JsonArray(emptyList())
                val items = tabsArr.mapNotNull { el ->
                    val t = el as? JsonObject ?: return@mapNotNull null
                    val tid = t.str("id") ?: t.str("label") ?: return@mapNotNull null
                    val label = t.str("label") ?: tid
                    val child = t.str("child") ?: t.str("childId") ?: return@mapNotNull null
                    A2uiTabItem(id = tid, label = label, childId = child)
                }
                A2uiNode.Tabs(id, items)
            }
            "Collapsible" -> {
                val kids = obj.stringList("children").ifEmpty {
                    listOfNotNull(obj.str("child") ?: obj.str("childId"))
                }
                A2uiNode.Collapsible(
                    id = id,
                    title = obj["title"] ?: obj["label"] ?: JsonPrimitive(""),
                    children = kids,
                    defaultExpanded = (obj["defaultExpanded"] as? JsonPrimitive)?.booleanOrNull ?: false,
                )
            }
            "Divider" -> A2uiNode.Divider(id)
            "Text" -> A2uiNode.Text(
                id = id,
                text = obj["text"] ?: JsonPrimitive(""),
                style = parseTextStyle(obj.str("style") ?: obj.str("usageHint")),
                tone = parseTone(obj.str("tone")),
            )
            "Markdown" -> A2uiNode.Markdown(
                id = id,
                text = obj["text"] ?: obj["markdown"] ?: JsonPrimitive(""),
            )
            "Callout" -> A2uiNode.Callout(
                id = id,
                text = obj["text"] ?: JsonPrimitive(""),
                title = obj["title"],
                tone = parseTone(obj.str("tone")),
            )
            "Badge" -> A2uiNode.Badge(
                id = id,
                label = obj["label"] ?: obj["text"] ?: JsonPrimitive(""),
                tone = parseTone(obj.str("tone")),
            )
            "Progress" -> A2uiNode.Progress(
                id = id,
                value = obj["value"],
                label = obj["label"],
            )
            "KeyValue" -> A2uiNode.KeyValue(
                id = id,
                label = obj["label"] ?: JsonPrimitive(""),
                value = obj["value"] ?: JsonPrimitive(""),
            )
            "CodeBlock" -> A2uiNode.CodeBlock(
                id = id,
                code = obj["code"] ?: obj["text"] ?: JsonPrimitive(""),
                language = obj.str("language"),
            )
            "FileRef" -> A2uiNode.FileRef(
                id = id,
                path = obj["path"] ?: JsonPrimitive(""),
                line = (obj["line"] as? JsonPrimitive)?.content?.toIntOrNull(),
            )
            "Link" -> A2uiNode.Link(
                id = id,
                label = obj["label"] ?: obj["text"] ?: obj["title"] ?: obj["url"] ?: obj["href"] ?: JsonPrimitive(""),
                url = obj["url"] ?: obj["href"] ?: JsonPrimitive(""),
                subtitle = obj["subtitle"] ?: obj["description"],
            )
            "Image" -> A2uiNode.Image(
                id = id,
                src = obj["src"] ?: obj["url"] ?: JsonPrimitive(""),
                alt = obj["alt"],
                caption = obj["caption"],
            )
            "Button" -> A2uiNode.Button(
                id = id,
                label = obj["label"] ?: JsonPrimitive("Action"),
                actionId = extractActionId(obj, id),
                tone = parseTone(obj.str("tone") ?: obj.str("variant")),
                disabled = obj["disabled"],
            )
            "Switch" -> A2uiNode.Switch(
                id = id,
                label = obj["label"] ?: JsonPrimitive(""),
                bindingPath = obj.str("bindingPath") ?: obj.str("path") ?: id,
                defaultChecked = (obj["defaultChecked"] as? JsonPrimitive)?.booleanOrNull ?: false,
            )
            "Select" -> {
                val opts = (obj["options"] as? JsonArray).orEmpty().mapNotNull { el ->
                    val o = el as? JsonObject ?: return@mapNotNull null
                    val v = o.rawStr("value") ?: return@mapNotNull null
                    val l = o.str("label") ?: v
                    A2uiSelectOption(value = v, label = l, group = o.str("group"))
                }
                A2uiNode.Select(
                    id = id,
                    label = obj["label"] ?: JsonPrimitive(""),
                    bindingPath = obj.str("bindingPath") ?: obj.str("path") ?: id,
                    options = opts,
                    defaultValue = obj.rawStr("defaultValue") ?: opts.firstOrNull()?.value.orEmpty(),
                    filterByPath = obj.str("filterByPath"),
                )
            }
            "TextInput" -> {
                val multiline = (obj["multiline"] as? JsonPrimitive)?.booleanOrNull ?: false
                val rawMinLines = (obj["minLines"] as? JsonPrimitive)?.content?.toIntOrNull()
                A2uiNode.TextInput(
                    id = id,
                    label = obj["label"] ?: JsonPrimitive(""),
                    bindingPath = obj.str("bindingPath") ?: obj.str("path") ?: id,
                    placeholder = obj.str("placeholder").orEmpty(),
                    defaultValue = obj.rawStr("defaultValue").orEmpty(),
                    multiline = multiline,
                    minLines = (rawMinLines ?: if (multiline) 4 else 1).coerceIn(1, 12),
                )
            }
            "ConfirmAction" -> A2uiNode.ConfirmAction(
                id = id,
                label = obj["label"] ?: JsonPrimitive("Confirm"),
                confirmPrompt = obj["confirmPrompt"] ?: obj["confirmBody"] ?: obj["confirmTitle"] ?: obj["label"] ?: JsonPrimitive(""),
                actionId = extractActionId(obj, id),
                tone = parseTone(obj.str("tone") ?: obj.str("variant") ?: "danger"),
                disabled = obj["disabled"],
            )
            "AvatarPicker" -> A2uiNode.AvatarPicker(
                id = id,
                label = obj["label"] ?: JsonPrimitive(""),
                bindingPath = obj.str("bindingPath") ?: obj.str("path") ?: id,
                defaultAvatar = (obj["defaultAvatar"] as? JsonPrimitive)?.content?.toIntOrNull()?.coerceIn(-1, 199) ?: 0,
                imageBindingPath = obj.str("imageBindingPath"),
                defaultImagePath = obj.rawStr("defaultImagePath").orEmpty(),
                previewName = obj["previewName"],
                nameBindingPath = obj.str("nameBindingPath"),
                namePlaceholder = obj.rawStr("namePlaceholder").orEmpty(),
                nameDefaultValue = obj.rawStr("nameDefaultValue").orEmpty(),
            )
            else -> A2uiNode.Unknown(id = id, rawType = compType)
        }
    }

    private fun childIdsOf(node: A2uiNode): List<String> = when (node) {
        is A2uiNode.Column -> node.children
        is A2uiNode.Row -> node.children
        is A2uiNode.Grid -> node.children
        is A2uiNode.Card -> node.children
        is A2uiNode.ListContainer -> node.children
        is A2uiNode.Tabs -> node.tabs.map { it.childId }
        is A2uiNode.Collapsible -> node.children
        else -> emptyList()
    }

    private fun hasCycle(rootId: String, components: Map<String, A2uiNode>): Boolean {
        val visiting = HashSet<String>()
        val visited = HashSet<String>()

        fun dfs(id: String): Boolean {
            if (id in visiting) return true
            if (id in visited) return false
            visiting += id
            val node = components[id] ?: return false
            for (child in childIdsOf(node)) {
                if (dfs(child)) return true
            }
            visiting -= id
            visited += id
            return false
        }

        return dfs(rootId)
    }

    private fun extractActionId(obj: JsonObject, fallbackId: String): String {
        obj.str("actionId")?.let { return it }
        obj.str("action")?.let { return it }
        val actionObj = obj["action"] as? JsonObject
        if (actionObj != null) {
            actionObj.str("name")?.let { return it }
            actionObj.str("actionId")?.let { return it }
            val eventObj = actionObj["event"] as? JsonObject
            eventObj?.str("name")?.let { return it }
        }
        return fallbackId
    }

    private fun parseTone(raw: String?): A2uiTone = when (raw?.trim()?.lowercase()) {
        "primary" -> A2uiTone.PRIMARY
        "muted" -> A2uiTone.MUTED
        "success" -> A2uiTone.SUCCESS
        "warning", "warn" -> A2uiTone.WARNING
        "danger", "error" -> A2uiTone.DANGER
        else -> A2uiTone.DEFAULT
    }

    private fun parseTextStyle(raw: String?): A2uiTextStyle = when (raw?.trim()?.lowercase()) {
        "headline", "h1", "h2" -> A2uiTextStyle.HEADLINE
        "title", "h3", "subtitle" -> A2uiTextStyle.TITLE
        "caption", "small", "label" -> A2uiTextStyle.CAPTION
        else -> A2uiTextStyle.BODY
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() }

    private fun JsonObject.rawStr(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()

    private fun JsonObject.stringList(key: String): List<String> {
        val arr = this[key] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.trim()?.takeIf { s -> s.isNotEmpty() } }
    }
}
