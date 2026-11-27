// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.kapp.tenon.bothost.AgentModelBinding
import com.kapp.tenon.bothost.BotPrivacyMode
import com.kapp.tenon.bothost.DiscoveredPluginEntry
import com.kapp.tenon.bothost.ManagedPluginState
import com.kapp.tenon.bothost.PublicBotDescriptor
import com.kapp.tenon.bothost.RegisteredUiPluginPages
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.desktop.hosting.DesktopBotHostBridge
import com.kapp.tenon.desktop.hosting.DesktopPluginA2uiClient
import com.kapp.tenon.desktop.hosting.DiscoveredRunnerInfo
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.bot_host_auto_runner
import com.kapp.tenon.generated.resources.bot_host_back_to_plugins
import com.kapp.tenon.generated.resources.bot_host_botfather_chat
import com.kapp.tenon.generated.resources.bot_host_botfather_copy_token
import com.kapp.tenon.generated.resources.bot_host_botfather_create
import com.kapp.tenon.generated.resources.bot_host_botfather_dismiss_token
import com.kapp.tenon.generated.resources.bot_host_botfather_gateway_label
import com.kapp.tenon.generated.resources.bot_host_botfather_groups_label
import com.kapp.tenon.generated.resources.bot_host_botfather_id_label
import com.kapp.tenon.generated.resources.bot_host_botfather_manual_badge
import com.kapp.tenon.generated.resources.bot_host_botfather_name_label
import com.kapp.tenon.generated.resources.bot_host_botfather_no_groups
import com.kapp.tenon.generated.resources.bot_host_botfather_privacy_all
import com.kapp.tenon.generated.resources.bot_host_botfather_revoke
import com.kapp.tenon.generated.resources.bot_host_botfather_rotate
import com.kapp.tenon.generated.resources.bot_host_botfather_title
import com.kapp.tenon.generated.resources.bot_host_botfather_token_title
import com.kapp.tenon.generated.resources.bot_host_configure_action
import com.kapp.tenon.generated.resources.bot_host_default_agent_subtitle
import com.kapp.tenon.generated.resources.bot_host_default_agent_title
import com.kapp.tenon.generated.resources.bot_host_default_model_label
import com.kapp.tenon.generated.resources.bot_host_default_runner_label
import com.kapp.tenon.generated.resources.bot_host_detail_tab_agent
import com.kapp.tenon.generated.resources.bot_host_follow_global_default
import com.kapp.tenon.generated.resources.bot_host_follow_runner_default
import com.kapp.tenon.generated.resources.bot_host_group_seats_card_title
import com.kapp.tenon.generated.resources.bot_host_no_runners_running
import com.kapp.tenon.generated.resources.bot_host_open_web_console
import com.kapp.tenon.generated.resources.bot_host_open_workspace
import com.kapp.tenon.generated.resources.bot_host_pin_to_sidebar
import com.kapp.tenon.generated.resources.bot_host_plugin_agent_card_title
import com.kapp.tenon.generated.resources.bot_host_plugin_agent_inherit_hint
import com.kapp.tenon.generated.resources.bot_host_plugin_agent_model_label
import com.kapp.tenon.generated.resources.bot_host_plugin_agent_runner_label
import com.kapp.tenon.generated.resources.bot_host_plugin_agent_saved
import com.kapp.tenon.generated.resources.bot_host_plugin_mcp_bindings
import com.kapp.tenon.generated.resources.bot_host_plugin_no_mcp_servers
import com.kapp.tenon.generated.resources.bot_host_plugin_save_agent
import com.kapp.tenon.generated.resources.bot_host_plugin_start_to_configure
import com.kapp.tenon.generated.resources.bot_host_plugin_state_failed
import com.kapp.tenon.generated.resources.bot_host_plugin_state_running
import com.kapp.tenon.generated.resources.bot_host_plugin_state_stopped
import com.kapp.tenon.generated.resources.bot_host_plugins_refresh
import com.kapp.tenon.generated.resources.bot_host_plugins_section_title
import com.kapp.tenon.generated.resources.bot_host_section_bots
import com.kapp.tenon.generated.resources.bot_host_section_runners
import com.kapp.tenon.generated.resources.bot_host_sidebar_pinned_badge
import com.kapp.tenon.generated.resources.bot_host_tab_botfather
import com.kapp.tenon.generated.resources.bot_host_tab_plugins
import com.kapp.tenon.generated.resources.bot_host_workspace_manage_settings
import com.kapp.tenon.generated.resources.bot_host_workspace_plugin_stopped
import com.kapp.tenon.generated.resources.ic_arrow_back
import com.kapp.tenon.generated.resources.ic_chevd
import com.kapp.tenon.generated.resources.ic_external
import com.kapp.tenon.generated.resources.ic_settings
import com.kapp.tenon.ui.a2ui.PluginA2uiPageHost
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppButtonTone
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.components.AppSwitch
import com.kapp.tenon.ui.components.PressableSurface
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.IconSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.LocalCardShape
import com.kapp.tenon.ui.theme.ShapeRoles
import com.kapp.tenon.ui.theme.relayCardShadow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

private enum class PluginWorkbenchTab {
    PLUGINS,
    BOTFATHER,
}

private const val DETAIL_TAB_AGENT_PERMS = "__agent_permissions__"

private data class ActivePluginDetail(
    val pluginId: String,
    val selectedTabId: String,
)

private data class IssuedTokenBanner(
    val botId: String,
    val token: String,
)

private data class DropdownChoice(
    val value: String,
    val label: String,
)

private data class UnifiedModelOption(
    val value: String,
    val provider: String,
    val model: String,
    val label: String,
    val favorite: Boolean,
)

private data class UnifiedAgentOption(
    val key: String,
    val runnerServerId: String,
    val provider: String,
    val label: String,
    val models: List<UnifiedModelOption>,
)

private fun encodeAgentChoiceKey(runnerServerId: String, provider: String): String = when {
    runnerServerId.isBlank() -> ""
    provider.isNotBlank() -> "$runnerServerId::$provider"
    else -> runnerServerId
}

private fun decodeAgentChoiceKey(key: String): Pair<String, String> {
    val clean = key.trim()
    if (clean.isEmpty()) return "" to ""
    val idx = clean.indexOf("::")
    return if (idx >= 0) {
        clean.substring(0, idx).trim() to clean.substring(idx + 2).trim()
    } else {
        clean to ""
    }
}

private fun buildUnifiedAgentCatalog(
    runnerTargetsByServer: Map<String, DiscoveredRunnerInfo>,
): List<UnifiedAgentOption> {
    val multiRunner = runnerTargetsByServer.size > 1
    val ordered = LinkedHashMap<String, MutableList<UnifiedModelOption>>()
    val labels = LinkedHashMap<String, Triple<String, String, String>>()
    for ((serverId, info) in runnerTargetsByServer) {
        if (info.models.isEmpty()) {
            val key = serverId
            ordered.getOrPut(key) { mutableListOf() }
            labels.putIfAbsent(key, Triple(serverId, "", serverId))
            continue
        }
        for (m in info.models) {
            val prov = m.provider.trim()
            val key = encodeAgentChoiceKey(serverId, prov)
            val rawLabel = m.label.trim()
            val isFav = rawLabel.startsWith("★")
            val stripped = if (isFav) rawLabel.removePrefix("★").trim() else rawLabel
            val sep = stripped.indexOf('·')
            val provLabel = if (sep > 0) stripped.substring(0, sep).trim() else prov.ifBlank { serverId }
            val modelShort = if (sep > 0) stripped.substring(sep + 1).trim() else stripped.ifBlank { m.model }
            val agentLabel = when {
                prov.isBlank() -> serverId
                multiRunner -> "$provLabel ($serverId)"
                else -> provLabel
            }
            labels.putIfAbsent(key, Triple(serverId, prov, agentLabel))
            val list = ordered.getOrPut(key) { mutableListOf() }
            val modelVal = encodeModelChoiceKey(prov, m.model)
            if (modelVal.isNotEmpty() && list.none { it.value == modelVal }) {
                list += UnifiedModelOption(
                    value = modelVal,
                    provider = prov,
                    model = m.model,
                    label = if (isFav) "★ $modelShort" else modelShort,
                    favorite = isFav,
                )
            }
        }
    }
    return ordered.map { (key, models) ->
        val (srv, prov, lbl) = labels.getValue(key)
        UnifiedAgentOption(
            key = key,
            runnerServerId = srv,
            provider = prov,
            label = lbl,
            models = models.sortedByDescending { it.favorite },
        )
    }
}

/**
 * Standalone full-width workspace pane rendered directly inside the main DesktopShell
 * when a user selects a sidebar-registered plugin (`manifest.ui.pages[].placement == "nav"`).
 * Keeps daily plugin operations (e.g. Kanban board, projects, prompts, RSS digest) one click away
 * from Conversations, while delegating lifecycle/permissions management to Settings.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopPluginWorkspacePane(
    pluginId: String,
    defaultPageId: String,
    bridge: DesktopBotHostBridge?,
    onOpenPluginSettings: (pluginId: String) -> Unit,
    overlayActive: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (bridge == null) return
    val spacing = LocalAppSpacing.current
    val uriHandler = LocalUriHandler.current
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val client = remember(bridge) { DesktopPluginA2uiClient { bridge.gateway.baseUrl } }

    var refreshNonce by remember(bridge, pluginId) { mutableIntStateOf(0) }
    var entry by remember(bridge, pluginId) { mutableStateOf<DiscoveredPluginEntry?>(null) }
    var uiInfo by remember(bridge, pluginId) { mutableStateOf<RegisteredUiPluginPages?>(null) }
    var selectedPageId by remember(pluginId, defaultPageId) { mutableStateOf(defaultPageId) }

    LaunchedEffect(bridge, pluginId, refreshNonce) {
        val scanned = withContext(Dispatchers.IO) { bridge.catalog.scanCatalog() }
        val pages = client.listRegisteredPages().associateBy { it.pluginId }
        entry = scanned.firstOrNull { it.pluginId == pluginId }
        uiInfo = pages[pluginId]
    }

    val currentEntry = entry
    val declaredPages = uiInfo?.pages ?: currentEntry?.manifest?.ui?.pages.orEmpty()
    val effectivePageId = if (declaredPages.any { it.id == selectedPageId }) {
        selectedPageId
    } else {
        declaredPages.firstOrNull { it.id == defaultPageId }?.id
            ?: declaredPages.firstOrNull()?.id
            ?: defaultPageId
    }
    val selectedPageSpec = declaredPages.firstOrNull { it.id == effectivePageId }
    val resolvedWebUrl = uiInfo?.resolveWebUrlForPage(effectivePageId) ?: uiInfo?.webUrl
    val isRunning = currentEntry?.state == ManagedPluginState.RUNNING
    val dotColor = when (currentEntry?.state) {
        ManagedPluginState.RUNNING -> MaterialTheme.colorScheme.primary
        ManagedPluginState.FAILED -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.outline
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
    ) {
        // Streamlined single-row workspace header (Title + inline sub-page tabs | Web / Refresh / Settings)
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.lg, vertical = spacing.md10),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f),
                ) {
                    val title = currentEntry?.name ?: pluginId
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PluginIconTile(
                            letter = title.firstOrNull()?.uppercase() ?: "P",
                            containerColor = MaterialTheme.colorScheme.secondaryContainer,
                            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                            statusDotColor = dotColor,
                        )
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (declaredPages.size > 1) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                            verticalArrangement = Arrangement.spacedBy(spacing.xs),
                        ) {
                            for (page in declaredPages) {
                                CompactTogglePill(
                                    label = page.title,
                                    selected = effectivePageId == page.id,
                                    onClick = { selectedPageId = page.id },
                                )
                            }
                        }
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val webUrl = uiInfo?.webUrl
                    if (isRunning && !webUrl.isNullOrBlank()) {
                        AppOutlinedButton(
                            text = stringResource(Res.string.bot_host_open_web_console),
                            onClick = { runCatching { uriHandler.openUri(webUrl) } },
                            leadingIcon = Res.drawable.ic_external,
                            size = AppButtonSize.Compact,
                        )
                    }
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_host_plugins_refresh),
                        onClick = { refreshNonce += 1 },
                        size = AppButtonSize.Compact,
                    )
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_host_workspace_manage_settings),
                        onClick = { onOpenPluginSettings(pluginId) },
                        leadingIcon = Res.drawable.ic_settings,
                        size = AppButtonSize.Compact,
                    )
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // Rich plugin pages (mode == "web") render full-bleed inside the native WebView container;
        // lightweight A2UI pages stay centered inside the native Compose canvas.
        if (currentEntry != null && !isRunning) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = spacing.xl, vertical = spacing.lg),
                contentAlignment = Alignment.TopCenter,
            ) {
                Surface(
                    modifier = Modifier
                        .widthIn(max = ComponentSizes.EmptyGlyphCircle * 18)
                        .fillMaxWidth(),
                    shape = LocalCardShape.current,
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(Dp.Hairline, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(spacing.lg),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(Res.string.bot_host_workspace_plugin_stopped),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                        AppButton(
                            text = stringResource(Res.string.bot_host_workspace_manage_settings),
                            onClick = { onOpenPluginSettings(pluginId) },
                            size = AppButtonSize.Compact,
                        )
                    }
                }
            }
        } else if (selectedPageSpec?.isWebContainer() == true && !resolvedWebUrl.isNullOrBlank()) {
            DesktopEmbeddedWebView(
                url = resolvedWebUrl,
                activePageId = effectivePageId,
                isDark = isDark,
                visible = !overlayActive,
                reloadNonce = refreshNonce,
                onOpenExternal = { target -> runCatching { uriHandler.openUri(target) } },
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            )
        } else {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = spacing.xl, vertical = spacing.lg),
                contentAlignment = Alignment.TopCenter,
            ) {
                Column(
                    modifier = Modifier
                        .widthIn(max = ComponentSizes.EmptyGlyphCircle * 18)
                        .fillMaxWidth(),
                ) {
                    key(pluginId, effectivePageId, refreshNonce) {
                        PluginA2uiPageHost(
                            pluginId = pluginId,
                            pageId = effectivePageId,
                            client = client,
                            scrollable = false,
                            autoRefreshIntervalMs = if (effectivePageId == "board") 3_000L else 0L,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Product-grade Desktop Settings -> Plugins workbench backed by the pure `:bot-host` module:
 * 1. Global Default Agent Runner & Model card (clean native dropdowns populated from live runner MCPs).
 * 2. Grouped directory separating Agent Runners (MCP) and Bots/Plugins — scannable rows with zero chip clutter.
 * 3. Dedicated Plugin Detail page with plugin-native A2UI pages, optional local Web Console button,
 *    and clean per-plugin Agent/Model override ("Follow Global Default" when unset), MCP permissions, and Group Seats.
 * 4. Dedicated BotFather tab for local Bot creation, tokens, and group seat management.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopPluginPagesSection(
    bridge: DesktopBotHostBridge?,
    controller: RelayController? = null,
    groups: List<GroupMeta> = emptyList(),
    onOpenBotChat: ((senderId: String) -> Unit)? = null,
    initialDetailPluginId: String? = null,
    onClearInitialDetail: (() -> Unit)? = null,
    onOpenPluginWorkspace: ((pluginId: String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    if (bridge == null) return
    val spacing = LocalAppSpacing.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val uriHandler = LocalUriHandler.current
    val client = remember(bridge) { DesktopPluginA2uiClient { bridge.gateway.baseUrl } }

    var refreshNonce by remember(bridge) { mutableIntStateOf(0) }
    var catalogEntries by remember(bridge) { mutableStateOf<List<DiscoveredPluginEntry>>(emptyList()) }
    var availableMcpServerIds by remember(bridge) { mutableStateOf<List<String>>(emptyList()) }
    var runnerTargetsByServer by remember(bridge) { mutableStateOf<Map<String, DiscoveredRunnerInfo>>(emptyMap()) }
    var defaultAgent by remember(bridge) { mutableStateOf(AgentModelBinding()) }
    var registeredBots by remember(bridge) { mutableStateOf<List<PublicBotDescriptor>>(emptyList()) }
    var registeredUiPlugins by remember(bridge) { mutableStateOf<Map<String, RegisteredUiPluginPages>>(emptyMap()) }
    var activeTab by remember(bridge) { mutableStateOf(PluginWorkbenchTab.PLUGINS) }
    var activeDetail by remember(bridge) { mutableStateOf<ActivePluginDetail?>(null) }
    var busyPluginId by remember(bridge) { mutableStateOf<String?>(null) }
    var actionError by remember(bridge) { mutableStateOf<String?>(null) }
    var statusToast by remember(bridge) { mutableStateOf<String?>(null) }

    var newBotId by remember(bridge) { mutableStateOf("") }
    var newBotName by remember(bridge) { mutableStateOf("") }
    var newBotAllMessages by remember(bridge) { mutableStateOf(false) }
    var issuedToken by remember(bridge) { mutableStateOf<IssuedTokenBanner?>(null) }

    LaunchedEffect(bridge, refreshNonce) {
        val scanned = withContext(Dispatchers.IO) { bridge.catalog.scanCatalog() }
        val servers = withContext(Dispatchers.IO) { bridge.mcpHost.listServers() }
        val bots = withContext(Dispatchers.IO) { bridge.registry.listPublicCatalog() }
        val defBinding = withContext(Dispatchers.IO) { bridge.catalog.getDefaultAgentBinding() }
        val uiPlugins = client.listRegisteredPages().associateBy { it.pluginId }
        val discoveredRunners = LinkedHashMap<String, DiscoveredRunnerInfo>()
        for (srv in servers) {
            if (srv.profile == "runner") {
                discoveredRunners[srv.serverId] = client.listRunnerTargets(srv)
            }
        }
        catalogEntries = scanned
        availableMcpServerIds = servers.map { it.serverId }
        runnerTargetsByServer = discoveredRunners
        defaultAgent = defBinding
        registeredBots = bots
        controller?.let { bridge.syncRegisteredBotsTo(it) }
        registeredUiPlugins = uiPlugins
    }

    // Jump straight to a plugin's management detail page when opened from its sidebar workspace header.
    LaunchedEffect(initialDetailPluginId, catalogEntries) {
        val targetId = initialDetailPluginId?.takeIf { it.isNotBlank() } ?: return@LaunchedEffect
        val matched = catalogEntries.firstOrNull { it.pluginId == targetId } ?: return@LaunchedEffect
        val hasAgentOrPerms = matched.manifest.mcp?.consumes?.isNotEmpty() == true || matched.manifest.bots.isNotEmpty()
        val hasNavPage = matched.manifest.ui?.pages?.any { it.placement == "nav" } == true
        val initialTab = if (hasNavPage && hasAgentOrPerms) {
            DETAIL_TAB_AGENT_PERMS
        } else {
            registeredUiPlugins[matched.pluginId]?.pages?.firstOrNull()?.id
                ?: matched.manifest.ui?.pages?.firstOrNull()?.id
                ?: DETAIL_TAB_AGENT_PERMS
        }
        activeTab = PluginWorkbenchTab.PLUGINS
        activeDetail = ActivePluginDetail(matched.pluginId, initialTab)
        onClearInitialDetail?.invoke()
    }

    fun togglePluginEnabled(entry: DiscoveredPluginEntry, enable: Boolean) {
        scope.launch {
            busyPluginId = entry.pluginId
            actionError = null
            statusToast = null
            val outcome = withContext(Dispatchers.IO) {
                runCatching {
                    if (enable) {
                        val defaultBindings = if (
                            entry.boundMcpServerIds.isEmpty() &&
                            entry.manifest.mcp?.consumes?.isNotEmpty() == true
                        ) {
                            bridge.mcpHost.listServers().map { it.serverId }
                        } else {
                            null
                        }
                        bridge.catalog.enablePlugin(entry.pluginId, boundMcpServerIds = defaultBindings)
                    } else {
                        bridge.catalog.disablePlugin(entry.pluginId)
                    }
                }
            }
            outcome.onFailure { t ->
                actionError = "${entry.pluginId}: ${t.message ?: t::class.simpleName}"
            }
            busyPluginId = null
            refreshNonce += 1
        }
    }

    val savedAgentNotice = stringResource(Res.string.bot_host_plugin_agent_saved)

    // Dedicated Plugin Detail / Configuration Page
    val detailState = activeDetail
    if (detailState != null) {
        val entry = catalogEntries.firstOrNull { it.pluginId == detailState.pluginId }
        if (entry == null) {
            activeDetail = null
        } else {
            val uiInfo = registeredUiPlugins[entry.pluginId]
            val declaredPages = uiInfo?.pages ?: entry.manifest.ui?.pages.orEmpty()
            // Settings detail hosts lightweight A2UI pages AND plugin-scoped web config pages (`placement == "plugin"`).
            val settingsPages = declaredPages.filter { !it.isWebContainer() || it.placement == "plugin" }
            val livePluginBotIds = registeredBots
                .filter { it.pluginId == entry.pluginId }
                .map { it.botId }
                .ifEmpty { entry.manifest.bots.map { it.botId } }
                .distinct()
            val hasAgentOrPerms = entry.manifest.mcp?.consumes?.isNotEmpty() == true || livePluginBotIds.isNotEmpty()
            val validTabIds = settingsPages.map { it.id } + if (hasAgentOrPerms) listOf(DETAIL_TAB_AGENT_PERMS) else emptyList()
            val currentTabId = if (detailState.selectedTabId in validTabIds) {
                detailState.selectedTabId
            } else {
                validTabIds.firstOrNull() ?: DETAIL_TAB_AGENT_PERMS
            }

            PluginDetailView(
                entry = entry,
                uiInfo = uiInfo,
                declaredPages = settingsPages,
                livePluginBotIds = livePluginBotIds,
                hasAgentOrPerms = hasAgentOrPerms,
                selectedTabId = currentTabId,
                defaultAgent = defaultAgent,
                availableMcpServerIds = availableMcpServerIds,
                runnerTargetsByServer = runnerTargetsByServer,
                groups = if (controller != null) groups else emptyList(),
                hostNodeId = bridge.hostNodeId,
                client = client,
                refreshNonce = refreshNonce,
                busy = busyPluginId == entry.pluginId,
                errorText = actionError,
                statusToast = statusToast,
                onBack = {
                    activeDetail = null
                    actionError = null
                    statusToast = null
                },
                onSelectTab = { tabId ->
                    activeDetail = detailState.copy(selectedTabId = tabId)
                    statusToast = null
                },
                onRefresh = { refreshNonce += 1 },
                onOpenWebConsole = { url -> runCatching { uriHandler.openUri(url) } },
                onOpenWorkspace = if (
                    onOpenPluginWorkspace != null &&
                    declaredPages.any { it.placement == "nav" }
                ) {
                    { onOpenPluginWorkspace(entry.pluginId) }
                } else {
                    null
                },
                onTogglePinnedToNav = if (declaredPages.any { it.placement == "nav" }) {
                    { pinned ->
                        scope.launch {
                            withContext(Dispatchers.IO) {
                                bridge.catalog.setPluginPinnedToNav(entry.pluginId, pinned)
                            }
                            refreshNonce += 1
                        }
                    }
                } else {
                    null
                },
                onToggleEnabled = { enable -> togglePluginEnabled(entry, enable) },
                onSaveAgentOverride = { nextBinding ->
                    scope.launch {
                        busyPluginId = entry.pluginId
                        actionError = null
                        val res = withContext(Dispatchers.IO) {
                            runCatching {
                                bridge.catalog.setPluginAgentBinding(entry.pluginId, nextBinding, restartIfRunning = true)
                            }
                        }
                        res.onSuccess {
                            statusToast = savedAgentNotice
                        }.onFailure { t ->
                            actionError = "${entry.pluginId}: ${t.message ?: t::class.simpleName}"
                        }
                        busyPluginId = null
                        refreshNonce += 1
                    }
                },
                onToggleMcpBinding = { serverId ->
                    scope.launch {
                        busyPluginId = entry.pluginId
                        actionError = null
                        val next = if (serverId in entry.boundMcpServerIds) {
                            entry.boundMcpServerIds.filterNot { it == serverId }
                        } else {
                            entry.boundMcpServerIds + serverId
                        }
                        val outcome = withContext(Dispatchers.IO) {
                            runCatching {
                                bridge.catalog.setConsumerMcpBindings(entry.pluginId, next, restartIfRunning = true)
                            }
                        }
                        outcome.onFailure { t ->
                            actionError = "${entry.pluginId}: ${t.message ?: t::class.simpleName}"
                        }
                        busyPluginId = null
                        refreshNonce += 1
                    }
                },
                onToggleGroupBots = { groupId, currentlySeated ->
                    if (controller != null) {
                        for (botId in livePluginBotIds) {
                            if (currentlySeated) {
                                controller.removeGroupBot(groupId, botId)
                            } else {
                                controller.addGroupBot(groupId, botId, botId)
                            }
                        }
                    }
                },
                modifier = modifier,
            )
            return
        }
    }

    // Overview Workbench (Global Default Agent + Clean Grouped Directory | BotFather)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = spacing.lg, vertical = spacing.md),
        verticalArrangement = Arrangement.spacedBy(spacing.md),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                Text(
                    text = stringResource(Res.string.bot_host_plugins_section_title),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = stringResource(Res.string.bot_host_botfather_gateway_label, bridge.gateway.baseUrl),
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CompactTogglePill(
                    label = stringResource(Res.string.bot_host_tab_plugins),
                    selected = activeTab == PluginWorkbenchTab.PLUGINS,
                    onClick = { activeTab = PluginWorkbenchTab.PLUGINS },
                )
                CompactTogglePill(
                    label = stringResource(Res.string.bot_host_tab_botfather),
                    selected = activeTab == PluginWorkbenchTab.BOTFATHER,
                    onClick = { activeTab = PluginWorkbenchTab.BOTFATHER },
                )
                AppOutlinedButton(
                    text = stringResource(Res.string.bot_host_plugins_refresh),
                    onClick = { refreshNonce += 1 },
                    size = AppButtonSize.Compact,
                )
            }
        }

        val err = actionError
        if (err != null) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.errorContainer,
            ) {
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                )
            }
        }

        if (activeTab == PluginWorkbenchTab.PLUGINS) {
            GlobalDefaultAgentCard(
                defaultAgent = defaultAgent,
                runnerTargetsByServer = runnerTargetsByServer,
                onUpdateDefault = { next ->
                    scope.launch {
                        actionError = null
                        val res = withContext(Dispatchers.IO) {
                            runCatching {
                                bridge.catalog.setDefaultAgentBinding(next, restartInheritingConsumers = true)
                            }
                        }
                        res.onFailure { t ->
                            actionError = t.message ?: t::class.simpleName
                        }
                        refreshNonce += 1
                    }
                },
            )

            val runnerPlugins = catalogEntries.filter { it.manifest.mcp?.server != null }
            val botPlugins = catalogEntries.filter { it.manifest.mcp?.server == null }

            if (runnerPlugins.isNotEmpty()) {
                val runningRunners = runnerPlugins.count { it.state == ManagedPluginState.RUNNING }
                PrototypeGroupedCard(
                    title = stringResource(Res.string.bot_host_section_runners),
                    trailingNote = "$runningRunners / ${runnerPlugins.size}",
                ) {
                    runnerPlugins.forEachIndexed { idx, entry ->
                        if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        CleanPluginDirectoryRow(
                            entry = entry,
                            agentSummaryTag = null,
                            busy = busyPluginId == entry.pluginId,
                            onConfigure = {
                                val firstPage = registeredUiPlugins[entry.pluginId]?.pages?.firstOrNull()?.id
                                    ?: entry.manifest.ui?.pages?.firstOrNull()?.id
                                    ?: DETAIL_TAB_AGENT_PERMS
                                activeDetail = ActivePluginDetail(entry.pluginId, firstPage)
                            },
                            onToggleEnabled = { enable -> togglePluginEnabled(entry, enable) },
                        )
                    }
                }
            }

            if (botPlugins.isNotEmpty()) {
                val runningBots = botPlugins.count { it.state == ManagedPluginState.RUNNING }
                val followDefaultLabel = stringResource(Res.string.bot_host_follow_global_default)
                PrototypeGroupedCard(
                    title = stringResource(Res.string.bot_host_section_bots),
                    trailingNote = "$runningBots / ${botPlugins.size}",
                ) {
                    botPlugins.forEachIndexed { idx, entry ->
                        if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        val agentTag = if (entry.manifest.mcp?.consumes?.isNotEmpty() == true) {
                            if (entry.agentBinding.isDefault()) {
                                followDefaultLabel
                            } else {
                                listOf(entry.agentBinding.runnerServerId, entry.agentBinding.model)
                                    .filter { it.isNotBlank() }
                                    .joinToString(" · ")
                            }
                        } else {
                            null
                        }
                        val hasNavPage = entry.manifest.ui?.pages?.any { it.placement == "nav" } == true
                        CleanPluginDirectoryRow(
                            entry = entry,
                            agentSummaryTag = agentTag,
                            showSidebarBadge = hasNavPage && entry.pinnedToNav,
                            busy = busyPluginId == entry.pluginId,
                            onOpenWorkspace = if (
                                onOpenPluginWorkspace != null &&
                                hasNavPage &&
                                entry.state == ManagedPluginState.RUNNING &&
                                entry.pinnedToNav
                            ) {
                                { onOpenPluginWorkspace(entry.pluginId) }
                            } else {
                                null
                            },
                            onConfigure = {
                                val hasAgentOrPerms = entry.manifest.mcp?.consumes?.isNotEmpty() == true || entry.manifest.bots.isNotEmpty()
                                val firstPage = if (hasNavPage && hasAgentOrPerms) {
                                    DETAIL_TAB_AGENT_PERMS
                                } else {
                                    registeredUiPlugins[entry.pluginId]?.pages?.firstOrNull()?.id
                                        ?: entry.manifest.ui?.pages?.firstOrNull()?.id
                                        ?: DETAIL_TAB_AGENT_PERMS
                                }
                                activeDetail = ActivePluginDetail(entry.pluginId, firstPage)
                            },
                            onToggleEnabled = { enable -> togglePluginEnabled(entry, enable) },
                        )
                    }
                }
            }
            return
        }

        // BotFather tab (one-time token banner + creation form + registered bots & group seats)
        val tokenBanner = issuedToken
        if (tokenBanner != null) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.primaryContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    modifier = Modifier.padding(spacing.md),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    Text(
                        text = "${stringResource(Res.string.bot_host_botfather_token_title)} (@${tokenBanner.botId})",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surface,
                    ) {
                        Text(
                            text = tokenBanner.token,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xs),
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(spacing.xs)) {
                        AppButton(
                            text = stringResource(Res.string.bot_host_botfather_copy_token),
                            onClick = { clipboard.setText(AnnotatedString(tokenBanner.token)) },
                            size = AppButtonSize.Compact,
                        )
                        AppOutlinedButton(
                            text = stringResource(Res.string.bot_host_botfather_dismiss_token),
                            onClick = { issuedToken = null },
                            size = AppButtonSize.Compact,
                        )
                    }
                }
            }
        }

        PrototypeGroupedCard(
            title = stringResource(Res.string.bot_host_botfather_title),
            trailingNote = "${registeredBots.size} bots",
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.lg14, vertical = spacing.sm),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                ) {
                    CompactInputField(
                        label = stringResource(Res.string.bot_host_botfather_id_label),
                        value = newBotId,
                        onValueChange = { newBotId = it },
                        modifier = Modifier.weight(1f),
                    )
                    CompactInputField(
                        label = stringResource(Res.string.bot_host_botfather_name_label),
                        value = newBotName,
                        onValueChange = { newBotName = it },
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        AppSwitch(
                            checked = newBotAllMessages,
                            onCheckedChange = { newBotAllMessages = it },
                        )
                        Text(
                            text = stringResource(Res.string.bot_host_botfather_privacy_all),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    AppButton(
                        text = stringResource(Res.string.bot_host_botfather_create),
                        enabled = newBotId.isNotBlank(),
                        size = AppButtonSize.Compact,
                        onClick = {
                            scope.launch {
                                actionError = null
                                val id = newBotId.trim().lowercase()
                                val display = newBotName.trim().ifEmpty { id }
                                val privacy = if (newBotAllMessages) {
                                    BotPrivacyMode.ALL_MESSAGES
                                } else {
                                    BotPrivacyMode.MENTION_ONLY
                                }
                                val created = withContext(Dispatchers.IO) {
                                    runCatching {
                                        bridge.registry.registerBot(
                                            rawBotId = id,
                                            displayName = display,
                                            pluginId = null,
                                            privacyMode = privacy,
                                        )
                                    }
                                }
                                created.onSuccess { reg ->
                                    issuedToken = IssuedTokenBanner(reg.bot.botId, reg.botToken)
                                    newBotId = ""
                                    newBotName = ""
                                    newBotAllMessages = false
                                }.onFailure { t ->
                                    actionError = t.message ?: t::class.simpleName
                                }
                                refreshNonce += 1
                            }
                        },
                    )
                }
            }

            for (bot in registeredBots) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                RegisteredBotRow(
                    bot = bot,
                    hostNodeId = bridge.hostNodeId,
                    groups = if (controller != null) groups else emptyList(),
                    onOpenChat = onOpenBotChat?.let { open -> { open(bot.senderId) } },
                    onRotateToken = {
                        scope.launch {
                            actionError = null
                            val rotated = withContext(Dispatchers.IO) {
                                runCatching { bridge.registry.rotateBotToken(bot.botId) }
                            }
                            rotated.onSuccess { freshToken ->
                                issuedToken = IssuedTokenBanner(bot.botId, freshToken)
                            }.onFailure { t ->
                                actionError = t.message ?: t::class.simpleName
                            }
                            refreshNonce += 1
                        }
                    },
                    onRevokeBot = {
                        scope.launch {
                            actionError = null
                            withContext(Dispatchers.IO) {
                                runCatching { bridge.registry.revokeBot(bot.botId) }
                            }
                            if (issuedToken?.botId == bot.botId) issuedToken = null
                            refreshNonce += 1
                        }
                    },
                    onToggleGroupSeat = { groupId, currentlyInGroup ->
                        if (controller != null) {
                            if (currentlyInGroup) {
                                controller.removeGroupBot(groupId, bot.botId)
                            } else {
                                controller.addGroupBot(groupId, bot.botId, bot.botId)
                            }
                        }
                    },
                )
            }
        }
    }
}

private fun encodeModelChoiceKey(provider: String, model: String): String = when {
    model.isBlank() -> ""
    provider.isNotBlank() -> "$provider::$model"
    else -> model
}

private fun decodeModelChoiceKey(key: String): Pair<String, String> {
    val clean = key.trim()
    if (clean.isEmpty()) return "" to ""
    val idx = clean.indexOf("::")
    return if (idx >= 0) {
        clean.substring(0, idx).trim() to clean.substring(idx + 2).trim()
    } else {
        "" to clean
    }
}

@Composable
private fun GlobalDefaultAgentCard(
    defaultAgent: AgentModelBinding,
    runnerTargetsByServer: Map<String, DiscoveredRunnerInfo>,
    onUpdateDefault: (AgentModelBinding) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val autoRunnerLabel = stringResource(Res.string.bot_host_auto_runner)
    val followRunnerModelLabel = stringResource(Res.string.bot_host_follow_runner_default)
    val catalog = remember(runnerTargetsByServer) { buildUnifiedAgentCatalog(runnerTargetsByServer) }
    val selectedAgentKey = encodeAgentChoiceKey(defaultAgent.runnerServerId, defaultAgent.provider)
    val agentChoices = buildList {
        add(DropdownChoice("", autoRunnerLabel))
        for (agent in catalog) {
            add(DropdownChoice(agent.key, agent.label))
        }
        if (selectedAgentKey.isNotBlank() && catalog.none { it.key == selectedAgentKey }) {
            val fallback = listOf(defaultAgent.provider, defaultAgent.runnerServerId)
                .filter { it.isNotBlank() }
                .joinToString(" · ")
            add(DropdownChoice(selectedAgentKey, fallback))
        }
    }
    val matchedAgent = catalog.firstOrNull { it.key == selectedAgentKey }
    val filteredModels = if (matchedAgent != null) {
        matchedAgent.models
    } else if (defaultAgent.runnerServerId.isNotBlank()) {
        catalog.filter { it.runnerServerId == defaultAgent.runnerServerId }.flatMap { it.models }
    } else {
        catalog.flatMap { it.models }
    }
    val selectedModelKey = encodeModelChoiceKey(defaultAgent.provider, defaultAgent.model)
    val modelChoices = buildList {
        add(DropdownChoice("", followRunnerModelLabel))
        val seen = LinkedHashSet<String>()
        val showAgentPrefix = matchedAgent == null && catalog.size > 1
        for (m in filteredModels) {
            if (m.value.isNotEmpty() && seen.add(m.value)) {
                val lbl = if (showAgentPrefix && m.provider.isNotBlank()) "${m.provider} · ${m.label}" else m.label
                add(DropdownChoice(m.value, lbl))
            }
        }
        if (selectedModelKey.isNotEmpty() && seen.add(selectedModelKey)) {
            val fallbackLabel = listOf(defaultAgent.provider, defaultAgent.model).filter { it.isNotBlank() }.joinToString(" · ")
            add(DropdownChoice(selectedModelKey, fallbackLabel))
        }
    }

    val selectedAgentLabel = agentChoices.firstOrNull { it.value == selectedAgentKey }?.label ?: autoRunnerLabel
    val selectedModelLabel = modelChoices.firstOrNull { it.value == selectedModelKey }?.label ?: followRunnerModelLabel
    val summaryNote = listOf(selectedAgentLabel, selectedModelLabel).joinToString(" · ")

    PrototypeGroupedCard(
        title = stringResource(Res.string.bot_host_default_agent_title),
        trailingNote = summaryNote,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = spacing.lg14, vertical = spacing.md),
            verticalArrangement = Arrangement.spacedBy(spacing.sm),
        ) {
            Text(
                text = stringResource(Res.string.bot_host_default_agent_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (runnerTargetsByServer.isEmpty()) {
                Text(
                    text = stringResource(Res.string.bot_host_no_runners_running),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                ) {
                    CompactDropdownSelect(
                        label = stringResource(Res.string.bot_host_default_runner_label),
                        selectedValue = selectedAgentKey,
                        options = agentChoices,
                        onSelect = { nextAgentKey ->
                            val (srv, prov) = decodeAgentChoiceKey(nextAgentKey)
                            onUpdateDefault(AgentModelBinding(runnerServerId = srv, provider = prov, model = ""))
                        },
                        modifier = Modifier.weight(1f),
                    )
                    CompactDropdownSelect(
                        label = stringResource(Res.string.bot_host_default_model_label),
                        selectedValue = selectedModelKey,
                        options = modelChoices,
                        onSelect = { nextKey ->
                            val (prov, mod) = decodeModelChoiceKey(nextKey)
                            val inferredServer = defaultAgent.runnerServerId.ifBlank {
                                catalog.firstOrNull { ag -> ag.models.any { it.value == nextKey } }?.runnerServerId.orEmpty()
                            }
                            onUpdateDefault(
                                AgentModelBinding(
                                    runnerServerId = inferredServer,
                                    provider = prov.ifBlank { defaultAgent.provider },
                                    model = mod,
                                ),
                            )
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun CleanPluginDirectoryRow(
    entry: DiscoveredPluginEntry,
    agentSummaryTag: String?,
    showSidebarBadge: Boolean = false,
    busy: Boolean,
    onOpenWorkspace: (() -> Unit)? = null,
    onConfigure: () -> Unit,
    onToggleEnabled: (Boolean) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val stateLabel = when (entry.state) {
        ManagedPluginState.RUNNING -> stringResource(Res.string.bot_host_plugin_state_running)
        ManagedPluginState.FAILED -> stringResource(Res.string.bot_host_plugin_state_failed)
        else -> stringResource(Res.string.bot_host_plugin_state_stopped)
    }
    val (badgeContainer, badgeContent, dotColor) = when (entry.state) {
        ManagedPluginState.RUNNING -> Triple(
            MaterialTheme.colorScheme.primaryContainer,
            MaterialTheme.colorScheme.onPrimaryContainer,
            MaterialTheme.colorScheme.primary,
        )
        ManagedPluginState.FAILED -> Triple(
            MaterialTheme.colorScheme.errorContainer,
            MaterialTheme.colorScheme.onErrorContainer,
            MaterialTheme.colorScheme.error,
        )
        else -> Triple(
            MaterialTheme.colorScheme.surfaceContainerHighest,
            MaterialTheme.colorScheme.onSurfaceVariant,
            MaterialTheme.colorScheme.outline,
        )
    }
    val isMcpServer = entry.manifest.mcp?.server != null
    val (tileBg, tileFg) = if (isMcpServer) {
        MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
    } else {
        MaterialTheme.colorScheme.secondaryContainer to MaterialTheme.colorScheme.onSecondaryContainer
    }
    val subtitle = entry.manifest.description.ifBlank { entry.pluginId }

    PressableSurface(
        onClick = onConfigure,
        color = Color.Transparent,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = spacing.lg14, vertical = spacing.md),
            verticalArrangement = Arrangement.spacedBy(spacing.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PluginIconTile(
                    letter = entry.name.firstOrNull()?.uppercase() ?: "P",
                    containerColor = tileBg,
                    contentColor = tileFg,
                    statusDotColor = dotColor,
                )
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = entry.name,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        PillBadge(
                            text = stateLabel,
                            containerColor = badgeContainer,
                            contentColor = badgeContent,
                        )
                        if (showSidebarBadge) {
                            PillBadge(
                                text = stringResource(Res.string.bot_host_sidebar_pinned_badge),
                                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                            )
                        }
                        if (!agentSummaryTag.isNullOrBlank()) {
                            PillBadge(
                                text = agentSummaryTag,
                                containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (onOpenWorkspace != null) {
                        AppButton(
                            text = stringResource(Res.string.bot_host_open_workspace),
                            onClick = onOpenWorkspace,
                            size = AppButtonSize.Compact,
                        )
                    }
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_host_configure_action),
                        onClick = onConfigure,
                        size = AppButtonSize.Compact,
                    )
                    AppSwitch(
                        checked = entry.state == ManagedPluginState.RUNNING,
                        enabled = !busy,
                        onCheckedChange = onToggleEnabled,
                    )
                }
            }
            val err = entry.lastError
            if (!err.isNullOrBlank()) {
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(start = ComponentSizes.MessageAvatarPhone + spacing.sm),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PluginDetailView(
    entry: DiscoveredPluginEntry,
    uiInfo: RegisteredUiPluginPages?,
    declaredPages: List<com.kapp.tenon.bothost.ManifestUiPageSpec>,
    livePluginBotIds: List<String>,
    hasAgentOrPerms: Boolean,
    selectedTabId: String,
    defaultAgent: AgentModelBinding,
    availableMcpServerIds: List<String>,
    runnerTargetsByServer: Map<String, DiscoveredRunnerInfo>,
    groups: List<GroupMeta>,
    hostNodeId: String,
    client: DesktopPluginA2uiClient,
    refreshNonce: Int,
    busy: Boolean,
    errorText: String?,
    statusToast: String?,
    onBack: () -> Unit,
    onSelectTab: (String) -> Unit,
    onRefresh: () -> Unit,
    onOpenWebConsole: (String) -> Unit,
    onOpenWorkspace: (() -> Unit)? = null,
    onTogglePinnedToNav: ((Boolean) -> Unit)? = null,
    onToggleEnabled: (Boolean) -> Unit,
    onSaveAgentOverride: (AgentModelBinding) -> Unit,
    onToggleMcpBinding: (String) -> Unit,
    onToggleGroupBots: (groupId: String, currentlySeated: Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val spacing = LocalAppSpacing.current
    val isRunning = entry.state == ManagedPluginState.RUNNING
    val isMcpServer = entry.manifest.mcp?.server != null
    val (tileBg, tileFg) = if (isMcpServer) {
        MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
    } else {
        MaterialTheme.colorScheme.secondaryContainer to MaterialTheme.colorScheme.onSecondaryContainer
    }
    val dotColor = when (entry.state) {
        ManagedPluginState.RUNNING -> MaterialTheme.colorScheme.primary
        ManagedPluginState.FAILED -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.outline
    }

    val selectedPageSpec = declaredPages.firstOrNull { it.id == selectedTabId }
    val resolvedWebUrl = uiInfo?.resolveWebUrlForPage(selectedTabId) ?: uiInfo?.webUrl
    val isWebDetailPage = isRunning && selectedPageSpec?.isWebContainer() == true && !resolvedWebUrl.isNullOrBlank()
    val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    Column(
        modifier = if (isWebDetailPage) {
            modifier
                .fillMaxSize()
                .padding(horizontal = spacing.lg, vertical = spacing.md)
        } else {
            modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = spacing.lg, vertical = spacing.md)
        },
        verticalArrangement = Arrangement.spacedBy(spacing.md),
    ) {
        // Dedicated Detail Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f),
            ) {
                AppOutlinedButton(
                    text = stringResource(Res.string.bot_host_back_to_plugins),
                    onClick = onBack,
                    leadingIcon = Res.drawable.ic_arrow_back,
                    size = AppButtonSize.Compact,
                )
                PluginIconTile(
                    letter = entry.name.firstOrNull()?.uppercase() ?: "P",
                    containerColor = tileBg,
                    contentColor = tileFg,
                    statusDotColor = dotColor,
                )
                Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = entry.name,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        PillBadge(
                            text = "v${entry.version}",
                            containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (entry.manifest.description.isNotBlank()) {
                        Text(
                            text = entry.manifest.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onTogglePinnedToNav != null) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(Res.string.bot_host_pin_to_sidebar),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        AppSwitch(
                            checked = entry.pinnedToNav,
                            enabled = !busy,
                            onCheckedChange = onTogglePinnedToNav,
                        )
                    }
                }
                if (isRunning && onOpenWorkspace != null && entry.pinnedToNav) {
                    AppButton(
                        text = stringResource(Res.string.bot_host_open_workspace),
                        onClick = onOpenWorkspace,
                        size = AppButtonSize.Compact,
                    )
                }
                val webUrl = uiInfo?.webUrl
                if (isRunning && !webUrl.isNullOrBlank()) {
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_host_open_web_console),
                        onClick = { onOpenWebConsole(webUrl) },
                        leadingIcon = Res.drawable.ic_external,
                        size = AppButtonSize.Compact,
                    )
                }
                AppOutlinedButton(
                    text = stringResource(Res.string.bot_host_plugins_refresh),
                    onClick = onRefresh,
                    size = AppButtonSize.Compact,
                )
                AppSwitch(
                    checked = isRunning,
                    enabled = !busy,
                    onCheckedChange = onToggleEnabled,
                )
            }
        }

        if (!errorText.isNullOrBlank()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.errorContainer,
            ) {
                Text(
                    text = errorText,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                )
            }
        } else if (!statusToast.isNullOrBlank()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.primaryContainer,
            ) {
                Text(
                    text = statusToast,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                )
            }
        }

        // Plugin sub-navigation tabs
        val tabCount = declaredPages.size + if (hasAgentOrPerms) 1 else 0
        if (tabCount > 1) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                for (page in declaredPages) {
                    CompactTogglePill(
                        label = page.title,
                        selected = selectedTabId == page.id,
                        onClick = { onSelectTab(page.id) },
                    )
                }
                if (hasAgentOrPerms) {
                    CompactTogglePill(
                        label = stringResource(Res.string.bot_host_detail_tab_agent),
                        selected = selectedTabId == DETAIL_TAB_AGENT_PERMS,
                        onClick = { onSelectTab(DETAIL_TAB_AGENT_PERMS) },
                    )
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        if (selectedTabId == DETAIL_TAB_AGENT_PERMS) {
            PluginAgentAndPermissionsTab(
                entry = entry,
                livePluginBotIds = livePluginBotIds,
                defaultAgent = defaultAgent,
                availableMcpServerIds = availableMcpServerIds,
                runnerTargetsByServer = runnerTargetsByServer,
                groups = groups,
                hostNodeId = hostNodeId,
                busy = busy,
                onSaveAgentOverride = onSaveAgentOverride,
                onToggleMcpBinding = onToggleMcpBinding,
                onToggleGroupBots = onToggleGroupBots,
            )
        } else if (!isRunning) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = LocalCardShape.current,
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(Dp.Hairline, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_plugin_start_to_configure),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(spacing.lg),
                )
            }
        } else if (isWebDetailPage && !resolvedWebUrl.isNullOrBlank()) {
            DesktopEmbeddedWebView(
                url = resolvedWebUrl,
                activePageId = selectedTabId,
                isDark = isDark,
                visible = true,
                reloadNonce = refreshNonce,
                onOpenExternal = onOpenWebConsole,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            )
        } else {
            key(entry.pluginId, selectedTabId, refreshNonce) {
                PluginA2uiPageHost(
                    pluginId = entry.pluginId,
                    pageId = selectedTabId,
                    client = client,
                    scrollable = false,
                    autoRefreshIntervalMs = if (selectedTabId == "board") 3_000L else 0L,
                )
            }
        }
    }
}

@Composable
private fun PluginAgentAndPermissionsTab(
    entry: DiscoveredPluginEntry,
    livePluginBotIds: List<String>,
    defaultAgent: AgentModelBinding,
    availableMcpServerIds: List<String>,
    runnerTargetsByServer: Map<String, DiscoveredRunnerInfo>,
    groups: List<GroupMeta>,
    hostNodeId: String,
    busy: Boolean,
    onSaveAgentOverride: (AgentModelBinding) -> Unit,
    onToggleMcpBinding: (String) -> Unit,
    onToggleGroupBots: (groupId: String, currentlySeated: Boolean) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val consumesRunner = entry.manifest.mcp?.consumes?.any { it.profile == "runner" } == true
    val followGlobalLabel = stringResource(Res.string.bot_host_follow_global_default)
    val autoRunnerLabel = stringResource(Res.string.bot_host_auto_runner)
    val followRunnerModelLabel = stringResource(Res.string.bot_host_follow_runner_default)

    if (consumesRunner) {
        val catalog = remember(runnerTargetsByServer) { buildUnifiedAgentCatalog(runnerTargetsByServer) }
        var draftAgentKey by remember(entry.pluginId, entry.agentBinding) {
            mutableStateOf(encodeAgentChoiceKey(entry.agentBinding.runnerServerId, entry.agentBinding.provider))
        }
        var draftModelKey by remember(entry.pluginId, entry.agentBinding) {
            mutableStateOf(encodeModelChoiceKey(entry.agentBinding.provider, entry.agentBinding.model))
        }
        val effectiveAgentKey = draftAgentKey.ifBlank {
            encodeAgentChoiceKey(defaultAgent.runnerServerId, defaultAgent.provider)
        }
        val matchedAgent = catalog.firstOrNull { it.key == effectiveAgentKey }
        val filteredModels = if (matchedAgent != null) {
            matchedAgent.models
        } else {
            catalog.flatMap { it.models }
        }

        val inheritAgentLabel = catalog.firstOrNull {
            it.key == encodeAgentChoiceKey(defaultAgent.runnerServerId, defaultAgent.provider)
        }?.label ?: defaultAgent.runnerServerId.ifBlank { autoRunnerLabel }

        val agentChoices = buildList {
            add(DropdownChoice("", "$followGlobalLabel ($inheritAgentLabel)"))
            for (agent in catalog) {
                add(DropdownChoice(agent.key, agent.label))
            }
            if (draftAgentKey.isNotBlank() && catalog.none { it.key == draftAgentKey }) {
                add(DropdownChoice(draftAgentKey, draftAgentKey))
            }
        }
        val modelChoices = buildList {
            val inheritModelNote = defaultAgent.model.ifBlank { followRunnerModelLabel }
            add(DropdownChoice("", "$followGlobalLabel ($inheritModelNote)"))
            val seen = LinkedHashSet<String>()
            val showAgentPrefix = matchedAgent == null && catalog.size > 1
            for (m in filteredModels) {
                if (m.value.isNotEmpty() && seen.add(m.value)) {
                    val lbl = if (showAgentPrefix && m.provider.isNotBlank()) "${m.provider} · ${m.label}" else m.label
                    add(DropdownChoice(m.value, lbl))
                }
            }
            if (draftModelKey.isNotEmpty() && seen.add(draftModelKey)) {
                val (p, m) = decodeModelChoiceKey(draftModelKey)
                val fallback = listOf(p, m).filter { it.isNotBlank() }.joinToString(" · ")
                add(DropdownChoice(draftModelKey, fallback))
            }
        }
        val selectedAgentLabel = agentChoices.firstOrNull { it.value == draftAgentKey }?.label ?: inheritAgentLabel
        val selectedModelLabel = modelChoices.firstOrNull { it.value == draftModelKey }?.label
            ?: defaultAgent.model.ifBlank { followRunnerModelLabel }
        val effectiveSummary = listOf(selectedAgentLabel, selectedModelLabel).joinToString(" · ")

        PrototypeGroupedCard(
            title = stringResource(Res.string.bot_host_plugin_agent_card_title),
            trailingNote = effectiveSummary,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.lg14, vertical = spacing.md),
                verticalArrangement = Arrangement.spacedBy(spacing.sm),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_plugin_agent_inherit_hint, effectiveSummary),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                ) {
                    CompactDropdownSelect(
                        label = stringResource(Res.string.bot_host_plugin_agent_runner_label),
                        selectedValue = draftAgentKey,
                        options = agentChoices,
                        onSelect = { next ->
                            draftAgentKey = next
                            draftModelKey = ""
                        },
                        modifier = Modifier.weight(1f),
                    )
                    CompactDropdownSelect(
                        label = stringResource(Res.string.bot_host_plugin_agent_model_label),
                        selectedValue = draftModelKey,
                        options = modelChoices,
                        onSelect = { next -> draftModelKey = next },
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                ) {
                    AppButton(
                        text = stringResource(Res.string.bot_host_plugin_save_agent),
                        enabled = !busy,
                        size = AppButtonSize.Compact,
                        onClick = {
                            val (srv, agentProv) = decodeAgentChoiceKey(draftAgentKey)
                            val (modelProv, mod) = decodeModelChoiceKey(draftModelKey)
                            val resolvedServer = srv.ifBlank {
                                if (draftModelKey.isNotBlank()) {
                                    catalog.firstOrNull { ag -> ag.models.any { it.value == draftModelKey } }?.runnerServerId.orEmpty()
                                } else {
                                    ""
                                }
                            }
                            onSaveAgentOverride(
                                AgentModelBinding(
                                    runnerServerId = resolvedServer,
                                    provider = modelProv.ifBlank { agentProv },
                                    model = mod,
                                ),
                            )
                        },
                    )
                }
            }
        }
    }

    if (entry.manifest.mcp?.consumes?.isNotEmpty() == true) {
        PrototypeGroupedCard(
            title = stringResource(Res.string.bot_host_plugin_mcp_bindings),
            trailingNote = "${entry.boundMcpServerIds.size} / ${availableMcpServerIds.size}",
        ) {
            if (availableMcpServerIds.isEmpty()) {
                Text(
                    text = stringResource(Res.string.bot_host_plugin_no_mcp_servers),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = spacing.lg14, vertical = spacing.md),
                )
            } else {
                availableMcpServerIds.forEachIndexed { idx, serverId ->
                    if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    val info = runnerTargetsByServer[serverId]
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = spacing.lg14, vertical = spacing.sm),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(spacing.xxs),
                        ) {
                            Text(
                                text = serverId,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            if (info != null && info.detail.isNotBlank()) {
                                Text(
                                    text = info.detail,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        AppSwitch(
                            checked = serverId in entry.boundMcpServerIds,
                            enabled = !busy,
                            onCheckedChange = { onToggleMcpBinding(serverId) },
                        )
                    }
                }
            }
        }
    }

    if (livePluginBotIds.isNotEmpty()) {
        PrototypeGroupedCard(
            title = stringResource(Res.string.bot_host_group_seats_card_title),
            trailingNote = "${groups.size}",
        ) {
            if (groups.isEmpty()) {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_no_groups),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = spacing.lg14, vertical = spacing.md),
                )
            } else {
                groups.forEachIndexed { idx, group ->
                    if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    val allSeated = livePluginBotIds.all { botId ->
                        group.virtualAgents.orEmpty().any {
                            it.hostNodeId == hostNodeId && it.agentId.equals(botId, ignoreCase = true)
                        }
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = spacing.lg14, vertical = spacing.sm),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = group.name,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        AppSwitch(
                            checked = allSeated,
                            enabled = !busy,
                            onCheckedChange = { onToggleGroupBots(group.groupId, allSeated) },
                        )
                    }
                }
            }
        }
    }
}

/** Crisp native dropdown selector matching Tenon's compact form field geometry. */
@Composable
private fun CompactDropdownSelect(
    label: String,
    selectedValue: String,
    options: List<DropdownChoice>,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val spacing = LocalAppSpacing.current
    var expanded by remember { mutableStateOf(false) }
    val selectedLabel = options.firstOrNull { it.value == selectedValue }?.label
        ?: selectedValue.ifBlank { options.firstOrNull()?.label.orEmpty() }
    val borderColor = if (expanded) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(spacing.xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Box(modifier = Modifier.fillMaxWidth()) {
            PressableSurface(
                onClick = { if (options.isNotEmpty()) expanded = true },
                enabled = options.isNotEmpty(),
                shape = ShapeRoles.Avatar,
                color = MaterialTheme.colorScheme.background,
                modifier = Modifier
                    .fillMaxWidth()
                    .border(BorderStroke(Dp.Hairline, borderColor), ShapeRoles.Avatar),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = spacing.md10, vertical = spacing.sm),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = selectedLabel,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(
                        painter = painterResource(Res.drawable.ic_chevd),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier
                            .size(IconSizes.Inline)
                            .graphicsLayer { rotationZ = if (expanded) 180f else 0f },
                    )
                }
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                containerColor = MaterialTheme.colorScheme.surface,
            ) {
                for (opt in options) {
                    val isSelected = opt.value == selectedValue
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = opt.label,
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (isSelected) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.onSurface
                                },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        onClick = {
                            expanded = false
                            onSelect(opt.value)
                        },
                    )
                }
            }
        }
    }
}

/** Elevated white card matching prototype `.card` + `.card > h3` green section header. */
@Composable
private fun PrototypeGroupedCard(
    title: String,
    trailingNote: String,
    content: @Composable () -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val cardShape = LocalCardShape.current
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .relayCardShadow(shape = cardShape),
        shape = cardShape,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.lg14, vertical = spacing.sm),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                )
                Text(
                    text = trailingNote,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            content()
        }
    }
}

/** Rounded icon badge with live status dot matching prototype `plgIco`. */
@Composable
private fun PluginIconTile(
    letter: String,
    containerColor: Color,
    contentColor: Color,
    statusDotColor: Color,
) {
    val spacing = LocalAppSpacing.current
    Box(modifier = Modifier.size(ComponentSizes.MessageAvatarPhone)) {
        Box(
            modifier = Modifier
                .size(ComponentSizes.MessageAvatarPhone)
                .clip(ShapeRoles.Avatar)
                .background(containerColor),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = letter,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = contentColor,
            )
        }
        Box(
            modifier = Modifier
                .size(spacing.md10)
                .align(Alignment.BottomEnd)
                .clip(CircleShape)
                .background(statusDotColor)
                .border(spacing.xxs, MaterialTheme.colorScheme.surface, CircleShape),
        )
    }
}

@Composable
private fun PillBadge(
    text: String,
    containerColor: Color,
    contentColor: Color,
) {
    val spacing = LocalAppSpacing.current
    Surface(
        shape = CircleShape,
        color = containerColor,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = contentColor,
            modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
        )
    }
}

/** Compact prototype-matched input field (~34dp tall, 9dp corners, paper background). */
@Composable
private fun CompactInputField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val spacing = LocalAppSpacing.current
    var focused by remember { mutableStateOf(false) }
    val borderColor = if (focused) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(spacing.xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(
            shape = ShapeRoles.Avatar,
            color = MaterialTheme.colorScheme.background,
            border = BorderStroke(1.dp, borderColor),
        ) {
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.md10, vertical = spacing.sm)
                    .onFocusChanged { focused = it.isFocused },
            )
        }
    }
}

/** Compact prototype-matched selectable pill for tab switches. */
@Composable
private fun CompactTogglePill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    enabled: Boolean = true,
) {
    val spacing = LocalAppSpacing.current
    val bg = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.background
    val fg = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface
    val borderColor = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
    PressableSurface(
        onClick = onClick,
        enabled = enabled,
        shape = ShapeRoles.Avatar,
        color = bg,
        modifier = Modifier.border(BorderStroke(1.dp, borderColor), ShapeRoles.Avatar),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = fg,
            modifier = Modifier.padding(horizontal = spacing.md10, vertical = spacing.oxs5),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RegisteredBotRow(
    bot: PublicBotDescriptor,
    hostNodeId: String,
    groups: List<GroupMeta>,
    onOpenChat: (() -> Unit)? = null,
    onRotateToken: () -> Unit,
    onRevokeBot: () -> Unit,
    onToggleGroupSeat: (groupId: String, currentlyInGroup: Boolean) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val ownerBadge = bot.pluginId ?: stringResource(Res.string.bot_host_botfather_manual_badge)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = spacing.lg14, vertical = spacing.sm),
        verticalArrangement = Arrangement.spacedBy(spacing.xs),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(spacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PluginIconTile(
                letter = bot.displayName.firstOrNull()?.uppercase() ?: "@",
                containerColor = MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                statusDotColor = MaterialTheme.colorScheme.primary,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(spacing.xxs),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = bot.displayName,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "@${bot.botId}",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.primary,
                    )
                    PillBadge(
                        text = ownerBadge,
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text(
                    text = "${bot.senderId} · ${bot.privacyMode.name.lowercase()}",
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(spacing.xs)) {
                if (onOpenChat != null) {
                    AppButton(
                        text = stringResource(Res.string.bot_host_botfather_chat),
                        onClick = onOpenChat,
                        size = AppButtonSize.Compact,
                    )
                }
                AppOutlinedButton(
                    text = stringResource(Res.string.bot_host_botfather_rotate),
                    onClick = onRotateToken,
                    size = AppButtonSize.Compact,
                )
                AppOutlinedButton(
                    text = stringResource(Res.string.bot_host_botfather_revoke),
                    onClick = onRevokeBot,
                    size = AppButtonSize.Compact,
                    tone = AppButtonTone.Danger,
                )
            }
        }

        val indent = ComponentSizes.MessageAvatarPhone + spacing.sm
        if (groups.isEmpty()) {
            Text(
                text = stringResource(Res.string.bot_host_botfather_no_groups),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = indent),
            )
        } else {
            Column(
                modifier = Modifier.padding(start = indent),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_groups_label),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    for (group in groups) {
                        val seated = group.virtualAgents.orEmpty().any {
                            it.hostNodeId == hostNodeId && it.agentId.equals(bot.botId, ignoreCase = true)
                        }
                        CompactTogglePill(
                            label = group.name,
                            selected = seated,
                            onClick = { onToggleGroupSeat(group.groupId, seated) },
                        )
                    }
                }
            }
        }
    }
}
