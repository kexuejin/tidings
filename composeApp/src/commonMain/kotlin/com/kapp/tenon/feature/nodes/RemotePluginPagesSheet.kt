// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.nodes

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.kapp.tenon.core.protocol.CodecInvoke
import com.kapp.tenon.domain.model.RemotePluginUiEntry
import com.kapp.tenon.domain.model.RemotePluginUiPagesResult
import com.kapp.tenon.domain.model.RemotePluginUiSurfaceResult
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.remote_plugin_ui_denied_body
import com.kapp.tenon.generated.resources.remote_plugin_ui_denied_title
import com.kapp.tenon.generated.resources.remote_plugin_ui_empty
import com.kapp.tenon.generated.resources.remote_plugin_ui_loading
import com.kapp.tenon.generated.resources.remote_plugin_ui_retry
import com.kapp.tenon.generated.resources.remote_plugin_ui_sheet_title
import com.kapp.tenon.generated.resources.remote_plugin_ui_unavailable
import com.kapp.tenon.ui.a2ui.A2uiActionEvent
import com.kapp.tenon.ui.a2ui.PluginA2uiPageClient
import com.kapp.tenon.ui.a2ui.PluginA2uiPageHost
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.RelayShapes
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import org.jetbrains.compose.resources.stringResource

/**
 * Plugin-agnostic cross-device A2UI bridge passed from [App] into [NodesScreen] / [NodeDetailBody].
 * Zero plugin IDs or business schemas live in the host or mobile shell.
 */
public data class RemotePluginUiActions(
    val onListPages: suspend (hostNodeId: String) -> RemotePluginUiPagesResult,
    val onFetchSurface: suspend (hostNodeId: String, pluginId: String, pageId: String) -> RemotePluginUiSurfaceResult,
    val onSubmitAction: suspend (
        hostNodeId: String,
        pluginId: String,
        surfaceId: String,
        actionId: String,
        dataModel: JsonObject,
    ) -> RemotePluginUiSurfaceResult,
)

/**
 * Generic cross-device container rendering ANY plugin's declared `manifest.ui.pages`
 * on a trusted remote host via [PluginA2uiPageHost].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemotePluginPagesSheet(
    hostNodeId: String,
    hostDisplayName: String,
    actions: RemotePluginUiActions,
    onDismiss: () -> Unit,
) {
    val sp = LocalAppSpacing.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var loading by remember(hostNodeId) { mutableStateOf(true) }
    var denied by remember(hostNodeId) { mutableStateOf(false) }
    var errorMessage by remember(hostNodeId) { mutableStateOf<String?>(null) }
    var noticeMessage by remember(hostNodeId) { mutableStateOf<String?>(null) }
    var plugins by remember(hostNodeId) { mutableStateOf<List<RemotePluginUiEntry>>(emptyList()) }
    var selectedPluginId by remember(hostNodeId) { mutableStateOf("") }
    var selectedPageId by remember(hostNodeId) { mutableStateOf("") }

    fun loadPluginList() {
        scope.launch {
            loading = true
            denied = false
            errorMessage = null
            val res = actions.onListPages(hostNodeId)
            loading = false
            if (res.ok) {
                plugins = res.plugins
                val firstPlugin = res.plugins.firstOrNull { it.pluginId == selectedPluginId }
                    ?: res.plugins.firstOrNull()
                selectedPluginId = firstPlugin?.pluginId.orEmpty()
                selectedPageId = firstPlugin?.pages?.firstOrNull { it.id == selectedPageId }?.id
                    ?: firstPlugin?.pages?.firstOrNull()?.id.orEmpty()
            } else if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                denied = true
            } else {
                errorMessage = res.error
            }
        }
    }

    LaunchedEffect(hostNodeId) {
        loadPluginList()
    }

    val remoteClient = remember(hostNodeId, actions) {
        object : PluginA2uiPageClient {
            override suspend fun fetchPageRaw(pluginId: String, pageId: String): Result<String> {
                val res = actions.onFetchSurface(hostNodeId, pluginId, pageId)
                if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                    denied = true
                }
                val body = res.rawA2uiJson
                return if (res.ok && !body.isNullOrBlank()) {
                    Result.success(body)
                } else {
                    Result.failure(IllegalStateException(res.error ?: res.status))
                }
            }

            override suspend fun submitActionRaw(pluginId: String, event: A2uiActionEvent): Result<String> {
                val res = actions.onSubmitAction(
                    hostNodeId,
                    pluginId,
                    event.surfaceId,
                    event.actionId,
                    event.dataModel,
                )
                if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                    denied = true
                }
                res.notice?.takeIf { it.isNotBlank() }?.let { noticeMessage = it }
                val body = res.rawA2uiJson
                return if (res.ok && !body.isNullOrBlank()) {
                    Result.success(body)
                } else {
                    Result.failure(IllegalStateException(res.error ?: res.status))
                }
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 640.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = sp.lg, vertical = sp.sm),
            verticalArrangement = Arrangement.spacedBy(sp.md),
        ) {
            Text(
                text = stringResource(Res.string.remote_plugin_ui_sheet_title, hostDisplayName),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )

            noticeMessage?.let { msg ->
                Surface(
                    shape = RelayShapes.small,
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = msg,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                        modifier = Modifier.padding(sp.sm),
                    )
                }
            }

            when {
                loading -> {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = sp.lg),
                        horizontalArrangement = Arrangement.spacedBy(sp.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CircularProgressIndicator()
                        Text(
                            text = stringResource(Res.string.remote_plugin_ui_loading),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                denied -> {
                    Surface(
                        shape = RelayShapes.medium,
                        color = MaterialTheme.colorScheme.errorContainer,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(sp.md),
                            verticalArrangement = Arrangement.spacedBy(sp.xs),
                        ) {
                            Text(
                                text = stringResource(Res.string.remote_plugin_ui_denied_title),
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                            Text(
                                text = stringResource(Res.string.remote_plugin_ui_denied_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                        }
                    }
                    AppOutlinedButton(
                        text = stringResource(Res.string.remote_plugin_ui_retry),
                        onClick = { loadPluginList() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                errorMessage != null -> {
                    Text(
                        text = errorMessage?.takeIf { it.isNotBlank() }
                            ?: stringResource(Res.string.remote_plugin_ui_unavailable),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppOutlinedButton(
                        text = stringResource(Res.string.remote_plugin_ui_retry),
                        onClick = { loadPluginList() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                plugins.isEmpty() -> {
                    Text(
                        text = stringResource(Res.string.remote_plugin_ui_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppOutlinedButton(
                        text = stringResource(Res.string.remote_plugin_ui_retry),
                        onClick = { loadPluginList() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                else -> {
                    val activePlugin = plugins.firstOrNull { it.pluginId == selectedPluginId } ?: plugins.first()
                    val activePage = activePlugin.pages.firstOrNull { it.id == selectedPageId }
                        ?: activePlugin.pages.firstOrNull()

                    if (plugins.size > 1) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(sp.xs),
                        ) {
                            for (plugin in plugins) {
                                FilterChip(
                                    selected = plugin.pluginId == activePlugin.pluginId,
                                    onClick = {
                                        selectedPluginId = plugin.pluginId
                                        selectedPageId = plugin.pages.firstOrNull()?.id.orEmpty()
                                        noticeMessage = null
                                    },
                                    label = { Text(plugin.pluginId) },
                                )
                            }
                        }
                    }

                    if (activePlugin.pages.size > 1) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(sp.xs),
                        ) {
                            for (page in activePlugin.pages) {
                                FilterChip(
                                    selected = page.id == activePage?.id,
                                    onClick = {
                                        selectedPageId = page.id
                                        noticeMessage = null
                                    },
                                    label = { Text(page.title) },
                                )
                            }
                        }
                    }

                    if (activePage != null) {
                        HorizontalDivider()
                        PluginA2uiPageHost(
                            pluginId = activePlugin.pluginId,
                            pageId = activePage.id,
                            client = remoteClient,
                            scrollable = false,
                        )
                    }
                }
            }
            Spacer(modifier = Modifier.height(sp.md))
        }
    }
}
