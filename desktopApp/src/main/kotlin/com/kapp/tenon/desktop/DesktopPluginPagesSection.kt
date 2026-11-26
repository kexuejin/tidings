// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import com.kapp.tenon.bothost.BotPrivacyMode
import com.kapp.tenon.bothost.DiscoveredPluginEntry
import com.kapp.tenon.bothost.ManagedPluginState
import com.kapp.tenon.bothost.PublicBotDescriptor
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.desktop.hosting.DesktopBotHostBridge
import com.kapp.tenon.desktop.hosting.DesktopPluginA2uiClient
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.bot_host_botfather_add_all_to_group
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
import com.kapp.tenon.generated.resources.bot_host_plugin_mcp_bindings
import com.kapp.tenon.generated.resources.bot_host_plugin_no_mcp_servers
import com.kapp.tenon.generated.resources.bot_host_plugin_pages_title
import com.kapp.tenon.generated.resources.bot_host_plugin_state_failed
import com.kapp.tenon.generated.resources.bot_host_plugin_state_running
import com.kapp.tenon.generated.resources.bot_host_plugin_state_stopped
import com.kapp.tenon.generated.resources.bot_host_plugins_refresh
import com.kapp.tenon.generated.resources.bot_host_plugins_section_title
import com.kapp.tenon.ui.a2ui.PluginA2uiPageHost
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.ShapeRoles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.stringResource

private data class PluginPageSelection(
    val pluginId: String,
    val pageId: String,
    val label: String,
)

private data class IssuedTokenBanner(
    val botId: String,
    val token: String,
)

/**
 * Desktop Settings -> Plugins workbench backed by the pure `:bot-host` module:
 * 1. Auto-discovers local v2 plugin directories (`manifest.json`) with one-click enable/disable.
 * 2. Lets users visually authorize which running MCP servers each consumer plugin can mount.
 * 3. Provides Local BotFather controls (create/rotate/revoke bots + add/remove bots in groups).
 * 4. Renders every enabled plugin's declared A2UI standalone pages (`settings`, `board`, etc.)
 *    natively via the shared [PluginA2uiPageHost].
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopPluginPagesSection(
    bridge: DesktopBotHostBridge?,
    controller: RelayController? = null,
    groups: List<GroupMeta> = emptyList(),
    modifier: Modifier = Modifier,
) {
    if (bridge == null) return
    val spacing = LocalAppSpacing.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val client = remember(bridge) { DesktopPluginA2uiClient { bridge.gateway.baseUrl } }

    var refreshNonce by remember(bridge) { mutableIntStateOf(0) }
    var catalogEntries by remember(bridge) { mutableStateOf<List<DiscoveredPluginEntry>>(emptyList()) }
    var availableMcpServerIds by remember(bridge) { mutableStateOf<List<String>>(emptyList()) }
    var registeredBots by remember(bridge) { mutableStateOf<List<PublicBotDescriptor>>(emptyList()) }
    var pageEntries by remember(bridge) { mutableStateOf<List<PluginPageSelection>>(emptyList()) }
    var selectedPage by remember(bridge) { mutableStateOf<PluginPageSelection?>(null) }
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
        val pages = client.listRegisteredPages().flatMap { plugin ->
            plugin.pages.map { page ->
                PluginPageSelection(
                    pluginId = plugin.pluginId,
                    pageId = page.id,
                    label = "${plugin.pluginId} · ${page.title}",
                )
            }
        }
        catalogEntries = scanned
        availableMcpServerIds = servers
        registeredBots = bots
        pageEntries = pages
        if (selectedPage == null || pages.none { it.pluginId == selectedPage?.pluginId && it.pageId == selectedPage?.pageId }) {
            selectedPage = pages.firstOrNull()
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = spacing.lg, vertical = spacing.sm),
        verticalArrangement = Arrangement.spacedBy(spacing.sm),
    ) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = stringResource(Res.string.bot_host_plugins_section_title),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            OutlinedButton(onClick = { refreshNonce += 1 }) {
                Text(text = stringResource(Res.string.bot_host_plugins_refresh))
            }
        }

        val err = actionError
        if (err != null) {
            Text(
                text = err,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }

        for (entry in catalogEntries) {
            ManagedPluginRowCard(
                entry = entry,
                availableMcpServerIds = availableMcpServerIds,
                groups = if (controller != null) groups else emptyList(),
                hostNodeId = bridge.hostNodeId,
                busy = busyPluginId == entry.pluginId,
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

        // Local BotFather section: manual bot creation, token rotation/revocation, and group seat management.
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Text(
            text = stringResource(Res.string.bot_host_botfather_title),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            text = stringResource(Res.string.bot_host_botfather_gateway_label, bridge.gateway.baseUrl),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        val tokenBanner = issuedToken
        if (tokenBanner != null) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = ShapeRoles.ListCard,
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
            ) {
                Column(
                    modifier = Modifier.padding(spacing.md),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    Text(
                        text = "${stringResource(Res.string.bot_host_botfather_token_title)} (@${tokenBanner.botId})",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                    Text(
                        text = tokenBanner.token,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(spacing.xs)) {
                        Button(onClick = { clipboard.setText(AnnotatedString(tokenBanner.token)) }) {
                            Text(text = stringResource(Res.string.bot_host_botfather_copy_token))
                        }
                        OutlinedButton(onClick = { issuedToken = null }) {
                            Text(text = stringResource(Res.string.bot_host_botfather_dismiss_token))
                        }
                    }
                }
            }
        }

        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = ShapeRoles.ListCard,
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
            border = BorderStroke(spacing.xxs, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                modifier = Modifier.padding(spacing.md),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                ) {
                    OutlinedTextField(
                        value = newBotId,
                        onValueChange = { newBotId = it },
                        label = { Text(stringResource(Res.string.bot_host_botfather_id_label)) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = newBotName,
                        onValueChange = { newBotName = it },
                        label = { Text(stringResource(Res.string.bot_host_botfather_name_label)) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(Res.string.bot_host_botfather_privacy_all),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(
                        checked = newBotAllMessages,
                        onCheckedChange = { newBotAllMessages = it },
                    )
                }
                Button(
                    enabled = newBotId.isNotBlank(),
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
                ) {
                    Text(text = stringResource(Res.string.bot_host_botfather_create))
                }
            }
        }

        for (bot in registeredBots) {
            RegisteredBotCard(
                bot = bot,
                hostNodeId = bridge.hostNodeId,
                groups = if (controller != null) groups else emptyList(),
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

        if (pageEntries.isNotEmpty()) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Text(
                text = stringResource(Res.string.bot_host_plugin_pages_title),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                verticalArrangement = Arrangement.spacedBy(spacing.xs),
            ) {
                for (item in pageEntries) {
                    FilterChip(
                        selected = selectedPage?.pluginId == item.pluginId && selectedPage?.pageId == item.pageId,
                        onClick = { selectedPage = item },
                        label = { Text(item.label) },
                    )
                }
            }
            val active = selectedPage
            if (active != null) {
                PluginA2uiPageHost(
                    pluginId = active.pluginId,
                    pageId = active.pageId,
                    client = client,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RegisteredBotCard(
    bot: PublicBotDescriptor,
    hostNodeId: String,
    groups: List<GroupMeta>,
    onRotateToken: () -> Unit,
    onRevokeBot: () -> Unit,
    onToggleGroupSeat: (groupId: String, currentlyInGroup: Boolean) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val ownerBadge = bot.pluginId ?: stringResource(Res.string.bot_host_botfather_manual_badge)

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = ShapeRoles.ListCard,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = BorderStroke(spacing.xxs, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(spacing.md),
            verticalArrangement = Arrangement.spacedBy(spacing.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${bot.displayName} (@${bot.botId})",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Surface(
                            shape = MaterialTheme.shapes.extraSmall,
                            color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        ) {
                            Text(
                                text = ownerBadge,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                            )
                        }
                    }
                    Text(
                        text = "${bot.senderId} · ${bot.privacyMode.name.lowercase()}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(spacing.xs)) {
                    OutlinedButton(onClick = onRotateToken) {
                        Text(text = stringResource(Res.string.bot_host_botfather_rotate))
                    }
                    OutlinedButton(onClick = onRevokeBot) {
                        Text(text = stringResource(Res.string.bot_host_botfather_revoke))
                    }
                }
            }

            if (groups.isEmpty()) {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_no_groups),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_groups_label),
                    style = MaterialTheme.typography.labelMedium,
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
                        FilterChip(
                            selected = seated,
                            onClick = { onToggleGroupSeat(group.groupId, seated) },
                            label = { Text(group.name) },
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ManagedPluginRowCard(
    entry: DiscoveredPluginEntry,
    availableMcpServerIds: List<String>,
    groups: List<GroupMeta>,
    hostNodeId: String,
    busy: Boolean,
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
    val (badgeContainer, badgeContent) = when (entry.state) {
        ManagedPluginState.RUNNING ->
            MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.onPrimaryContainer
        ManagedPluginState.FAILED ->
            MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
        else ->
            MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = ShapeRoles.ListCard,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = BorderStroke(spacing.xxs, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(spacing.md),
            verticalArrangement = Arrangement.spacedBy(spacing.xs),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${entry.name} (${entry.pluginId})",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Surface(shape = MaterialTheme.shapes.extraSmall, color = badgeContainer) {
                            Text(
                                text = stateLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = badgeContent,
                                modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                            )
                        }
                    }
                    val tags = buildList {
                        add("v${entry.version}")
                        if (entry.manifest.mcp?.server != null) add("MCP:${entry.mcpServerId ?: entry.pluginId}")
                        if (entry.manifest.bots.isNotEmpty()) add("Bots:${entry.manifest.bots.joinToString(",") { it.botId }}")
                        if (entry.manifest.ui?.pages?.isNotEmpty() == true) add("A2UI:${entry.manifest.ui!!.pages.size}")
                    }.joinToString(" · ")
                    Text(
                        text = tags,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(
                    checked = entry.state == ManagedPluginState.RUNNING,
                    enabled = !busy,
                    onCheckedChange = onToggleEnabled,
                )
            }

            val err = entry.lastError
            if (!err.isNullOrBlank()) {
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            if (entry.manifest.mcp?.consumes?.isNotEmpty() == true) {
                Text(
                    text = stringResource(Res.string.bot_host_plugin_mcp_bindings),
                    style = MaterialTheme.typography.labelMedium,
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
                            FilterChip(
                                selected = serverId in entry.boundMcpServerIds,
                                enabled = !busy,
                                onClick = { onToggleMcpBinding(serverId) },
                                label = { Text(serverId) },
                            )
                        }
                    }
                }
            }

            if (entry.manifest.bots.size > 1 && groups.isNotEmpty()) {
                Text(
                    text = stringResource(Res.string.bot_host_botfather_add_all_to_group),
                    style = MaterialTheme.typography.labelMedium,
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
                        FilterChip(
                            selected = allSeated,
                            enabled = !busy,
                            onClick = { onAddAllBotsToGroup(group.groupId) },
                            label = { Text(group.name) },
                        )
                    }
                }
            }
        }
    }
}
