// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.a2ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.a2ui_page_loading
import com.kapp.tenon.generated.resources.a2ui_page_retry
import com.kapp.tenon.ui.theme.LocalAppSpacing
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * Transport-agnostic bridge allowing [PluginA2uiPageHost] to fetch and interact with
 * any plugin's A2UI page (settings forms, boards, dashboards) across Desktop, Android, and iOS.
 */
public interface PluginA2uiPageClient {
    public suspend fun fetchPageRaw(pluginId: String, pageId: String): Result<String>
    public suspend fun submitActionRaw(pluginId: String, event: A2uiActionEvent): Result<String>
}

/**
 * Generic three-platform container for standalone plugin pages (`settings`, `board`, etc.).
 * Any plugin declaring `manifest.ui.pages` renders natively here with zero host-side domain code.
 */
@Composable
public fun PluginA2uiPageHost(
    pluginId: String,
    pageId: String,
    client: PluginA2uiPageClient,
    modifier: Modifier = Modifier,
    scrollable: Boolean = true,
    autoRefreshIntervalMs: Long = 0L,
) {
    val spacing = LocalAppSpacing.current
    val scope = rememberCoroutineScope()
    var reloadNonce by remember(pluginId, pageId) { mutableIntStateOf(0) }
    var loading by remember(pluginId, pageId) { mutableStateOf(true) }
    var errorMessage by remember(pluginId, pageId) { mutableStateOf<String?>(null) }
    var rawPayload by remember(pluginId, pageId) { mutableStateOf<String?>(null) }

    LaunchedEffect(pluginId, pageId, reloadNonce) {
        loading = true
        errorMessage = null
        val fetched = client.fetchPageRaw(pluginId, pageId)
        fetched.onSuccess { body ->
            rawPayload = body
            loading = false
        }.onFailure { err ->
            errorMessage = err.message ?: err::class.simpleName ?: "load_failed"
            loading = false
        }
    }

    LaunchedEffect(pluginId, pageId, autoRefreshIntervalMs) {
        if (autoRefreshIntervalMs <= 0L) return@LaunchedEffect
        while (true) {
            delay(autoRefreshIntervalMs)
            if (!loading) {
                val refreshed = client.fetchPageRaw(pluginId, pageId)
                refreshed.onSuccess { body ->
                    if (body != rawPayload) {
                        rawPayload = body
                    }
                    errorMessage = null
                }
            }
        }
    }

    val containerModifier = if (scrollable) {
        modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(spacing.md)
    } else {
        modifier.fillMaxWidth()
    }

    Column(
        modifier = containerModifier,
        verticalArrangement = Arrangement.spacedBy(spacing.sm),
    ) {
        if (loading) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            Text(
                text = stringResource(Res.string.a2ui_page_loading),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        val err = errorMessage
        if (err != null) {
            Text(
                text = err,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
            OutlinedButton(onClick = { reloadNonce += 1 }) {
                Text(text = stringResource(Res.string.a2ui_page_retry))
            }
        }

        val payload = rawPayload
        if (payload != null) {
            A2uiSurfaceRenderer(
                rawJson = payload,
                fallbackText = "$pluginId / $pageId",
                onAction = { event ->
                    scope.launch {
                        loading = true
                        errorMessage = null
                        client.submitActionRaw(pluginId, event)
                            .onSuccess { refreshed ->
                                rawPayload = refreshed
                                loading = false
                            }
                            .onFailure { submitErr ->
                                errorMessage = submitErr.message ?: submitErr::class.simpleName ?: "action_failed"
                                loading = false
                            }
                    }
                },
            )
        }
    }
}
