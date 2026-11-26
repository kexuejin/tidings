// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.kapp.tenon.desktop.hosting.DesktopBotHostBridge
import com.kapp.tenon.desktop.hosting.DesktopPluginA2uiClient
import com.kapp.tenon.ui.a2ui.PluginA2uiPageHost
import com.kapp.tenon.ui.theme.LocalAppSpacing

private data class PluginPageSelection(
    val pluginId: String,
    val pageId: String,
    val label: String,
)

/**
 * Renders any standalone A2UI pages declared by managed plugins (`settings`, `board`, etc.)
 * directly inside the Desktop Settings -> Plugins tab with zero hardcoded plugin schemas.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopPluginPagesSection(
    bridge: DesktopBotHostBridge?,
    modifier: Modifier = Modifier,
) {
    if (bridge == null) return
    val client = remember(bridge) { DesktopPluginA2uiClient { bridge.gateway.baseUrl } }
    var entries by remember(bridge) { mutableStateOf<List<PluginPageSelection>>(emptyList()) }
    var selected by remember(bridge) { mutableStateOf<PluginPageSelection?>(null) }

    LaunchedEffect(bridge) {
        val loaded = client.listRegisteredPages().flatMap { plugin ->
            plugin.pages.map { page ->
                PluginPageSelection(
                    pluginId = plugin.pluginId,
                    pageId = page.id,
                    label = "${plugin.pluginId} · ${page.title}",
                )
            }
        }
        entries = loaded
        if (selected == null || loaded.none { it.pluginId == selected?.pluginId && it.pageId == selected?.pageId }) {
            selected = loaded.firstOrNull()
        }
    }

    if (entries.isEmpty()) return

    val spacing = LocalAppSpacing.current
    Column(
        modifier = modifier.fillMaxWidth().padding(horizontal = spacing.lg, vertical = spacing.sm),
        verticalArrangement = Arrangement.spacedBy(spacing.sm),
    ) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(spacing.xs),
            verticalArrangement = Arrangement.spacedBy(spacing.xs),
        ) {
            for (item in entries) {
                FilterChip(
                    selected = selected?.pluginId == item.pluginId && selected?.pageId == item.pageId,
                    onClick = { selected = item },
                    label = { Text(item.label) },
                )
            }
        }
        val active = selected
        if (active != null) {
            PluginA2uiPageHost(
                pluginId = active.pluginId,
                pageId = active.pageId,
                client = client,
            )
        }
    }
}
