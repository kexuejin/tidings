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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppButtonTone
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.components.AppSwitch
import com.kapp.tenon.ui.components.PressableSurface
import com.kapp.tenon.bothost.BotPrivacyMode
import com.kapp.tenon.bothost.DiscoveredPluginEntry
import com.kapp.tenon.bothost.ManagedPluginState
import com.kapp.tenon.bothost.ManifestUiPageSpec
import com.kapp.tenon.bothost.PublicBotDescriptor
import com.kapp.tenon.bothost.RegisteredUiPluginPages
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.desktop.hosting.DesktopBotHostBridge
import com.kapp.tenon.desktop.hosting.DesktopPluginA2uiClient
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.bot_host_back_to_plugins
import com.kapp.tenon.generated.resources.bot_host_botfather_add_all_to_group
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
import com.kapp.tenon.generated.resources.bot_host_open_page_hint
import com.kapp.tenon.generated.resources.bot_host_open_web_console
import com.kapp.tenon.generated.resources.bot_host_plugin_mcp_bindings
import com.kapp.tenon.generated.resources.bot_host_plugin_no_mcp_servers
import com.kapp.tenon.generated.resources.bot_host_plugin_state_failed
import com.kapp.tenon.generated.resources.bot_host_plugin_state_running
import com.kapp.tenon.generated.resources.bot_host_plugin_state_stopped
import com.kapp.tenon.generated.resources.bot_host_plugins_refresh
import com.kapp.tenon.generated.resources.bot_host_plugins_section_title
import com.kapp.tenon.generated.resources.bot_host_tab_botfather
import com.kapp.tenon.generated.resources.bot_host_tab_plugins
import com.kapp.tenon.generated.resources.ic_arrow_back
import com.kapp.tenon.generated.resources.ic_external
import com.kapp.tenon.ui.a2ui.PluginA2uiPageHost
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.LocalCardShape
import com.kapp.tenon.ui.theme.ShapeRoles
import com.kapp.tenon.ui.theme.relayCardShadow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.stringResource

private enum class PluginWorkbenchTab {
    PLUGINS,
    BOTFATHER,
}

private data class ActivePluginPage(
    val pluginId: String,
    val pluginName: String,
    val pageId: String,
)

private data class IssuedTokenBanner(
    val botId: String,
    val token: String,
)

/**
 * Desktop Settings -> Plugins workbench backed by the pure `:bot-host` module, styled to match
 * Tenon's prototype card language (`surface` elevated cards + hairline dividers + rounded icon
 * tiles with status dots + forest-green `.card > h3` section headers + pill tags):
 * 1. Managed Bot & MCP plugin directory with one-click enable/disable and visual MCP binding.
 * 2. Local BotFather account management (create/rotate/revoke + group seat toggles).
 * 3. Native A2UI standalone pages rendered via [PluginA2uiPageHost].
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopPluginPagesSection(
    bridge: DesktopBotHostBridge?,
    controller: RelayController? = null,
    groups: List<GroupMeta> = emptyList(),
    onOpenBotChat: ((senderId: String) -> Unit)? = null,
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
    var registeredBots by remember(bridge) { mutableStateOf<List<PublicBotDescriptor>>(emptyList()) }
    var registeredUiPlugins by remember(bridge) { mutableStateOf<Map<String, RegisteredUiPluginPages>>(emptyMap()) }
    var activeTab by remember(bridge) { mutableStateOf(PluginWorkbenchTab.PLUGINS) }
    var activePage by remember(bridge) { mutableStateOf<ActivePluginPage?>(null) }
    var busyPluginId by remember(bridge) { mutableStateOf<String?>(null) }
    var actionError by remember(bridge) { mutableStateOf<String?>(null) }

    var newBotId by remember(bridge) { mutableStateOf("") }
    var newBotName by remember(bridge) { mutableStateOf("") }
    var newBotAllMessages by remember(bridge) { mutableStateOf(false) }
    var issuedToken by remember(bridge) { mutableStateOf<IssuedTokenBanner?>(null) }

    LaunchedEffect(bridge, refreshNonce) {
        val scanned = withContext(Dispatchers.IO) { bridge.catalog.scanCatalog() }
        val servers = withContext(Dispatchers.IO) { bridge.mcpHost.listServers().map { it.serverId } }
        val bots = withContext(Dispatchers.IO) { bridge.registry.listPublicCatalog() }
        val uiPlugins = client.listRegisteredPages().associateBy { it.pluginId }
        catalogEntries = scanned
        availableMcpServerIds = servers
        registeredBots = bots
        controller?.let { bridge.syncRegisteredBotsTo(it) }
        registeredUiPlugins = uiPlugins
        val current = activePage
        if (current != null && current.pluginId !in uiPlugins) {
            activePage = null
        }
    }

    // 独立插件页面钻取模式（DSH 式独立视图：顶部返回 + 同插件页签 + 一键打开本地 Web 控制台，零卡片套卡片）
    val drilledPage = activePage
    if (drilledPage != null) {
        val uiInfo = registeredUiPlugins[drilledPage.pluginId]
        val pluginPages = uiInfo?.pages.orEmpty()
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
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_host_back_to_plugins),
                        onClick = { activePage = null },
                        leadingIcon = Res.drawable.ic_arrow_back,
                        size = AppButtonSize.Compact,
                    )
                    Text(
                        text = drilledPage.pluginName,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(spacing.xs)) {
                    val webUrl = uiInfo?.webUrl
                    if (!webUrl.isNullOrBlank()) {
                        AppButton(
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
                }
            }
            if (pluginPages.size > 1) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    for (page in pluginPages) {
                        CompactTogglePill(
                            label = page.title,
                            selected = page.id == drilledPage.pageId,
                            onClick = { activePage = drilledPage.copy(pageId = page.id) },
                        )
                    }
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            key(drilledPage.pluginId, drilledPage.pageId, refreshNonce) {
                PluginA2uiPageHost(
                    pluginId = drilledPage.pluginId,
                    pageId = drilledPage.pageId,
                    client = client,
                    scrollable = false,
                )
            }
        }
        return
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = spacing.lg, vertical = spacing.md),
        verticalArrangement = Arrangement.spacedBy(spacing.md),
    ) {
        // Top workbench header bar + clean segmented switcher (Plugins | BotFather)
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
            if (catalogEntries.isNotEmpty()) {
                val runningCount = catalogEntries.count { it.state == ManagedPluginState.RUNNING }
                PrototypeGroupedCard(
                    title = stringResource(Res.string.bot_host_plugins_section_title),
                    trailingNote = "$runningCount / ${catalogEntries.size}",
                ) {
                    catalogEntries.forEachIndexed { idx, entry ->
                        if (idx > 0) {
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        }
                        val uiInfo = registeredUiPlugins[entry.pluginId]
                        ManagedPluginRow(
                            entry = entry,
                            availableMcpServerIds = availableMcpServerIds,
                            groups = if (controller != null) groups else emptyList(),
                            hostNodeId = bridge.hostNodeId,
                            uiPages = uiInfo?.pages.orEmpty(),
                            webUrl = uiInfo?.webUrl,
                            busy = busyPluginId == entry.pluginId,
                            onOpenPage = { pageId ->
                                activePage = ActivePluginPage(
                                    pluginId = entry.pluginId,
                                    pluginName = entry.name,
                                    pageId = pageId,
                                )
                            },
                            onOpenWebConsole = { url ->
                                runCatching { uriHandler.openUri(url) }
                            },
                            onToggleEnabled = { enable ->
                                scope.launch {
                                    busyPluginId = entry.pluginId
                                    actionError = null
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
                            onAddAllBotsToGroup = { groupId ->
                                if (controller != null) {
                                    for (bot in entry.manifest.bots) {
                                        controller.addGroupBot(groupId, bot.botId, bot.botId)
                                    }
                                }
                            },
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

/** Compact prototype-matched selectable pill replacing chunky M3 FilterChip. */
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ManagedPluginRow(
    entry: DiscoveredPluginEntry,
    availableMcpServerIds: List<String>,
    groups: List<GroupMeta>,
    hostNodeId: String,
    uiPages: List<ManifestUiPageSpec>,
    webUrl: String?,
    busy: Boolean,
    onOpenPage: (String) -> Unit,
    onOpenWebConsole: (String) -> Unit,
    onToggleEnabled: (Boolean) -> Unit,
    onToggleMcpBinding: (String) -> Unit,
    onAddAllBotsToGroup: (String) -> Unit,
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
                    )
                    PillBadge(
                        text = stateLabel,
                        containerColor = badgeContainer,
                        contentColor = badgeContent,
                    )
                    PillBadge(
                        text = "v${entry.version}",
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                val tags = buildList {
                    add(entry.pluginId)
                    if (isMcpServer) add("MCP:${entry.mcpServerId ?: entry.pluginId}")
                    if (entry.manifest.bots.isNotEmpty()) add("Bots:${entry.manifest.bots.joinToString(",") { it.botId }}")
                    if (entry.manifest.ui?.pages?.isNotEmpty() == true) add("A2UI:${entry.manifest.ui!!.pages.size}")
                }.joinToString(" · ")
                Text(
                    text = tags,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AppSwitch(
                checked = entry.state == ManagedPluginState.RUNNING,
                enabled = !busy,
                onCheckedChange = onToggleEnabled,
            )
        }

        val indent = ComponentSizes.MessageAvatarPhone + spacing.sm
        if (entry.state == ManagedPluginState.RUNNING && (uiPages.isNotEmpty() || !webUrl.isNullOrBlank())) {
            Column(
                modifier = Modifier.padding(start = indent),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_open_page_hint),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    for (page in uiPages) {
                        AppOutlinedButton(
                            text = page.title,
                            onClick = { onOpenPage(page.id) },
                            size = AppButtonSize.Compact,
                        )
                    }
                    if (!webUrl.isNullOrBlank()) {
                        AppButton(
                            text = stringResource(Res.string.bot_host_open_web_console),
                            onClick = { onOpenWebConsole(webUrl) },
                            leadingIcon = Res.drawable.ic_external,
                            size = AppButtonSize.Compact,
                        )
                    }
                }
            }
        }
        val err = entry.lastError
        if (!err.isNullOrBlank()) {
            Text(
                text = err,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(start = indent),
            )
        }

        if (entry.manifest.mcp?.consumes?.isNotEmpty() == true) {
            Column(
                modifier = Modifier.padding(start = indent),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_plugin_mcp_bindings),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (availableMcpServerIds.isEmpty()) {
                    Text(
                        text = stringResource(Res.string.bot_host_plugin_no_mcp_servers),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        for (serverId in availableMcpServerIds) {
                            CompactTogglePill(
                                label = serverId,
                                selected = serverId in entry.boundMcpServerIds,
                                enabled = !busy,
                                onClick = { onToggleMcpBinding(serverId) },
                            )
                        }
                    }
                }
            }
        }

        if (entry.manifest.bots.size > 1 && groups.isNotEmpty()) {
            Column(
                modifier = Modifier.padding(start = indent),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_add_all_to_group),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    for (group in groups) {
                        val allSeated = entry.manifest.bots.all { bot ->
                            group.virtualAgents.orEmpty().any {
                                it.hostNodeId == hostNodeId && it.agentId.equals(bot.botId, ignoreCase = true)
                            }
                        }
                        CompactTogglePill(
                            label = group.name,
                            selected = allSeated,
                            enabled = !busy,
                            onClick = { onAddAllBotsToGroup(group.groupId) },
                        )
                    }
                }
            }
        }
    }
}
