// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.bothost

import kotlinx.serialization.Serializable

/**
 * Declarative v2 plugin manifest (pure IM Bot + A2UI Page + standard MCP server/consumer).
 * A plugin may expose 0..N bots, 0..N A2UI pages, an MCP server, and/or MCP consumers.
 */
@Serializable
public data class PluginManifestV2(
    val pluginId: String,
    val name: String,
    val version: String,
    val entrypoint: String,
    val description: String = "",
    val bots: List<ManifestBotSpec> = emptyList(),
    val ui: ManifestUiSpec? = null,
    val mcp: ManifestMcpSpec? = null,
)

@Serializable
public data class ManifestBotSpec(
    val botId: String,
    val displayName: String,
    val privacyMode: BotPrivacyMode = BotPrivacyMode.MENTION_ONLY,
    val commands: List<BotCommandSpec> = emptyList(),
    val avatar: Int = -1,
    val avatarFilePath: String? = null,
)

@Serializable
public data class ManifestUiSpec(
    val a2uiCatalog: String = BotHostConstants.A2UI_CATALOG_ID,
    val pages: List<ManifestUiPageSpec> = emptyList(),
    val webPath: String? = null,
    val webFallback: String? = null,
) {
    public fun effectiveWebPath(): String? = (webPath ?: webFallback)?.trim()?.takeIf { it.isNotEmpty() }
}

@Serializable
public data class ManifestUiPageSpec(
    val id: String,
    val title: String,
    val placement: String = "plugin",
    val navLabel: String? = null,
    val icon: String? = null,
    /** Rendering container mode: `"a2ui"` (default, for lightweight settings/forms) or `"web"` (embedded WebView workspace). */
    val mode: String = "a2ui",
    /** Optional loopback path/query relative to the plugin's HTTP root when `mode == "web"` (defaults to `ui.webPath`). */
    val webPath: String? = null,
) {
    public fun isWebContainer(): Boolean = mode.equals("web", ignoreCase = true)
}

@Serializable
public data class ManifestMcpSpec(
    val server: ManifestMcpServerSpec? = null,
    val consumes: List<ManifestMcpConsumeSpec> = emptyList(),
)

@Serializable
public data class ManifestMcpServerSpec(
    val transport: String = "streamable-http",
    val path: String = "/mcp",
    val profile: String,
    val tools: List<String> = emptyList(),
)

@Serializable
public data class ManifestMcpConsumeSpec(
    val profile: String,
    val required: Boolean = false,
    val multiple: Boolean = true,
)
