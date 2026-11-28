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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.CodecInvoke
import com.kapp.tenon.domain.model.RemoteBotCreateRoleDraft
import com.kapp.tenon.domain.model.RemoteBotStudioAgentProvider
import com.kapp.tenon.domain.model.RemoteBotStudioCatalog
import com.kapp.tenon.domain.model.RemoteBotStudioResult
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.remote_studio_apply_template_btn
import com.kapp.tenon.generated.resources.remote_studio_chat_role
import com.kapp.tenon.generated.resources.remote_studio_create_btn
import com.kapp.tenon.generated.resources.remote_studio_creating
import com.kapp.tenon.generated.resources.remote_studio_denied_body
import com.kapp.tenon.generated.resources.remote_studio_denied_title
import com.kapp.tenon.generated.resources.remote_studio_field_brief
import com.kapp.tenon.generated.resources.remote_studio_field_brief_hint
import com.kapp.tenon.generated.resources.remote_studio_field_id
import com.kapp.tenon.generated.resources.remote_studio_field_id_hint
import com.kapp.tenon.generated.resources.remote_studio_field_model
import com.kapp.tenon.generated.resources.remote_studio_field_name
import com.kapp.tenon.generated.resources.remote_studio_field_name_hint
import com.kapp.tenon.generated.resources.remote_studio_field_prompt
import com.kapp.tenon.generated.resources.remote_studio_field_prompt_hint
import com.kapp.tenon.generated.resources.remote_studio_field_provider
import com.kapp.tenon.generated.resources.remote_studio_loading
import com.kapp.tenon.generated.resources.remote_studio_provider_default
import com.kapp.tenon.generated.resources.remote_studio_retry
import com.kapp.tenon.generated.resources.remote_studio_roles_empty
import com.kapp.tenon.generated.resources.remote_studio_sheet_title
import com.kapp.tenon.generated.resources.remote_studio_tab_custom
import com.kapp.tenon.generated.resources.remote_studio_tab_roles
import com.kapp.tenon.generated.resources.remote_studio_tab_templates
import com.kapp.tenon.generated.resources.remote_studio_templates_empty
import com.kapp.tenon.generated.resources.remote_studio_unavailable
import com.kapp.tenon.generated.resources.remote_studio_worktree_label
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.components.AppTextButton
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.RelayShapes
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * Callbacks bridging the mobile/cross-device Remote Role Studio sheet to [RelayController].
 * Keeping all three operations in one value object keeps [NodeDetailBody] and [NodesScreen] signatures concise.
 */
public data class RemoteBotStudioActions(
    val onFetchCatalog: suspend (hostNodeId: String) -> RemoteBotStudioResult,
    val onCreateRole: suspend (hostNodeId: String, draft: RemoteBotCreateRoleDraft) -> RemoteBotStudioResult,
    val onApplyTemplate: suspend (hostNodeId: String, templateId: String, modelKey: String?) -> RemoteBotStudioResult,
)

private enum class RemoteStudioTab { Custom, Templates, Roles }

internal fun encodeUnifiedModelKey(provider: RemoteBotStudioAgentProvider?, modelId: String): String {
    if (provider == null) return ""
    val m = modelId.trim()
    return listOf(provider.runner, provider.provider, m).joinToString("::")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteBotStudioSheet(
    hostNodeId: String,
    hostDisplayName: String,
    actions: RemoteBotStudioActions,
    onOpenBotChat: ((botConvId: String) -> Unit)?,
    onDismiss: () -> Unit,
) {
    val sp = LocalAppSpacing.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var loading by remember(hostNodeId) { mutableStateOf(true) }
    var submitting by remember(hostNodeId) { mutableStateOf(false) }
    var catalog by remember(hostNodeId) { mutableStateOf<RemoteBotStudioCatalog?>(null) }
    var denied by remember(hostNodeId) { mutableStateOf(false) }
    var errorMessage by remember(hostNodeId) { mutableStateOf<String?>(null) }
    var noticeMessage by remember(hostNodeId) { mutableStateOf<String?>(null) }
    var activeTab by remember(hostNodeId) { mutableStateOf(RemoteStudioTab.Custom) }

    var roleName by remember(hostNodeId) { mutableStateOf("") }
    var roleIdInput by remember(hostNodeId) { mutableStateOf("") }
    var roleBrief by remember(hostNodeId) { mutableStateOf("") }
    var rolePrompt by remember(hostNodeId) { mutableStateOf("") }
    var selectedProviderKey by remember(hostNodeId) { mutableStateOf("") }
    var selectedModelId by remember(hostNodeId) { mutableStateOf("") }
    var worktreeIsolation by remember(hostNodeId) { mutableStateOf(true) }

    fun loadCatalog() {
        scope.launch {
            loading = true
            denied = false
            errorMessage = null
            val res = actions.onFetchCatalog(hostNodeId)
            loading = false
            if (res.ok && res.catalog != null) {
                catalog = res.catalog
            } else if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                denied = true
            } else {
                errorMessage = res.error
            }
        }
    }

    LaunchedEffect(hostNodeId) {
        loadCatalog()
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
                text = stringResource(Res.string.remote_studio_sheet_title, hostDisplayName),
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
                            text = stringResource(Res.string.remote_studio_loading),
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
                                text = stringResource(Res.string.remote_studio_denied_title),
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                            Text(
                                text = stringResource(Res.string.remote_studio_denied_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                        }
                    }
                    AppOutlinedButton(
                        text = stringResource(Res.string.remote_studio_retry),
                        onClick = { loadCatalog() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                catalog == null -> {
                    Text(
                        text = errorMessage?.takeIf { it.isNotBlank() }
                            ?: stringResource(Res.string.remote_studio_unavailable),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppOutlinedButton(
                        text = stringResource(Res.string.remote_studio_retry),
                        onClick = { loadCatalog() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                else -> {
                    val data = catalog!!
                    val selectedProvider = data.agents.firstOrNull { it.key == selectedProviderKey }
                    val effectiveModelKey = encodeUnifiedModelKey(selectedProvider, selectedModelId)

                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(sp.xs),
                    ) {
                        FilterChip(
                            selected = activeTab == RemoteStudioTab.Custom,
                            onClick = { activeTab = RemoteStudioTab.Custom },
                            label = { Text(stringResource(Res.string.remote_studio_tab_custom)) },
                        )
                        FilterChip(
                            selected = activeTab == RemoteStudioTab.Templates,
                            onClick = { activeTab = RemoteStudioTab.Templates },
                            label = { Text(stringResource(Res.string.remote_studio_tab_templates)) },
                        )
                        FilterChip(
                            selected = activeTab == RemoteStudioTab.Roles,
                            onClick = { activeTab = RemoteStudioTab.Roles },
                            label = { Text(stringResource(Res.string.remote_studio_tab_roles, data.roles.size)) },
                        )
                    }

                    if (activeTab == RemoteStudioTab.Custom || activeTab == RemoteStudioTab.Templates) {
                        if (data.agents.isNotEmpty()) {
                            Text(
                                text = stringResource(Res.string.remote_studio_field_provider),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(sp.xs),
                            ) {
                                FilterChip(
                                    selected = selectedProviderKey.isEmpty(),
                                    onClick = {
                                        selectedProviderKey = ""
                                        selectedModelId = ""
                                    },
                                    label = { Text(stringResource(Res.string.remote_studio_provider_default)) },
                                )
                                for (prov in data.agents) {
                                    FilterChip(
                                        selected = selectedProviderKey == prov.key,
                                        onClick = {
                                            selectedProviderKey = prov.key
                                            selectedModelId = prov.models.firstOrNull()?.id.orEmpty()
                                        },
                                        label = { Text(prov.label) },
                                    )
                                }
                            }
                            val models = selectedProvider?.models.orEmpty()
                            if (models.isNotEmpty()) {
                                Text(
                                    text = stringResource(Res.string.remote_studio_field_model),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(sp.xs),
                                ) {
                                    for (m in models) {
                                        FilterChip(
                                            selected = selectedModelId == m.id,
                                            onClick = { selectedModelId = m.id },
                                            label = { Text(m.label) },
                                        )
                                    }
                                }
                            }
                        }
                    }

                    when (activeTab) {
                        RemoteStudioTab.Custom -> {
                            OutlinedTextField(
                                value = roleName,
                                onValueChange = { roleName = it },
                                label = { Text(stringResource(Res.string.remote_studio_field_name)) },
                                placeholder = { Text(stringResource(Res.string.remote_studio_field_name_hint)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = roleIdInput,
                                onValueChange = { roleIdInput = it },
                                label = { Text(stringResource(Res.string.remote_studio_field_id)) },
                                placeholder = { Text(stringResource(Res.string.remote_studio_field_id_hint)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = roleBrief,
                                onValueChange = { roleBrief = it },
                                label = { Text(stringResource(Res.string.remote_studio_field_brief)) },
                                placeholder = { Text(stringResource(Res.string.remote_studio_field_brief_hint)) },
                                maxLines = 3,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = rolePrompt,
                                onValueChange = { rolePrompt = it },
                                label = { Text(stringResource(Res.string.remote_studio_field_prompt)) },
                                placeholder = { Text(stringResource(Res.string.remote_studio_field_prompt_hint)) },
                                maxLines = 4,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = stringResource(Res.string.remote_studio_worktree_label),
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                                Switch(
                                    checked = worktreeIsolation,
                                    onCheckedChange = { worktreeIsolation = it },
                                )
                            }
                            AppButton(
                                text = stringResource(
                                    if (submitting) Res.string.remote_studio_creating
                                    else Res.string.remote_studio_create_btn,
                                ),
                                enabled = !submitting && (roleName.isNotBlank() || roleBrief.isNotBlank()),
                                onClick = {
                                    scope.launch {
                                        submitting = true
                                        noticeMessage = null
                                        val res = actions.onCreateRole(
                                            hostNodeId,
                                            RemoteBotCreateRoleDraft(
                                                displayName = roleName.trim(),
                                                description = roleBrief.trim(),
                                                roleId = roleIdInput.trim(),
                                                basePrompt = rolePrompt.trim(),
                                                modelKey = effectiveModelKey,
                                                isolation = if (worktreeIsolation) "worktree" else "none",
                                            ),
                                        )
                                        submitting = false
                                        if (res.ok) {
                                            res.catalog?.let { catalog = it }
                                            noticeMessage = res.notice
                                            roleName = ""
                                            roleIdInput = ""
                                            roleBrief = ""
                                            rolePrompt = ""
                                            activeTab = RemoteStudioTab.Roles
                                        } else if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                                            denied = true
                                        } else {
                                            noticeMessage = res.error ?: res.notice
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }

                        RemoteStudioTab.Templates -> {
                            if (data.templates.isEmpty()) {
                                Text(
                                    text = stringResource(Res.string.remote_studio_templates_empty),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            } else {
                                for (tpl in data.templates) {
                                    Surface(
                                        shape = RelayShapes.small,
                                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(sp.sm),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(sp.sm),
                                        ) {
                                            Column(
                                                modifier = Modifier.weight(1f),
                                                verticalArrangement = Arrangement.spacedBy(sp.xxs),
                                            ) {
                                                Text(
                                                    text = tpl.name,
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                                if (tpl.description.isNotBlank()) {
                                                    Text(
                                                        text = tpl.description,
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                        maxLines = 2,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                            AppTextButton(
                                                text = stringResource(Res.string.remote_studio_apply_template_btn),
                                                size = AppButtonSize.Small,
                                                enabled = !submitting,
                                                onClick = {
                                                    scope.launch {
                                                        submitting = true
                                                        noticeMessage = null
                                                        val res = actions.onApplyTemplate(
                                                            hostNodeId,
                                                            tpl.templateId,
                                                            effectiveModelKey.ifBlank { null },
                                                        )
                                                        submitting = false
                                                        if (res.ok) {
                                                            res.catalog?.let { catalog = it }
                                                            noticeMessage = res.notice
                                                            activeTab = RemoteStudioTab.Roles
                                                        } else if (res.status == CodecInvoke.InvokeResultStates.DENIED) {
                                                            denied = true
                                                        } else {
                                                            noticeMessage = res.error ?: res.notice
                                                        }
                                                    }
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        RemoteStudioTab.Roles -> {
                            if (data.roles.isEmpty()) {
                                Text(
                                    text = stringResource(Res.string.remote_studio_roles_empty),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            } else {
                                data.roles.forEachIndexed { idx, role ->
                                    if (idx > 0) HorizontalDivider()
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(vertical = sp.xs),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(sp.sm),
                                    ) {
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(sp.xxs),
                                        ) {
                                            Text(
                                                text = "${role.displayName} (@${role.roleId})",
                                                style = MaterialTheme.typography.bodyMedium,
                                                fontWeight = FontWeight.SemiBold,
                                            )
                                            val meta = listOf(role.provider, role.model, role.title)
                                                .filter { it.isNotBlank() }
                                                .joinToString(" · ")
                                            if (meta.isNotBlank()) {
                                                Text(
                                                    text = meta,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                        if (onOpenBotChat != null) {
                                            AppTextButton(
                                                text = stringResource(Res.string.remote_studio_chat_role),
                                                size = AppButtonSize.Small,
                                                onClick = {
                                                    onDismiss()
                                                    onOpenBotChat(BotSenderId.of(hostNodeId, role.roleId))
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Spacer(modifier = Modifier.height(sp.md))
        }
    }
}
