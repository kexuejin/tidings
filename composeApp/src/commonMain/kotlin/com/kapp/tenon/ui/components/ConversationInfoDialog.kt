// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.conv_info_node_id
import com.kapp.tenon.generated.resources.conv_info_peer_title
import com.kapp.tenon.generated.resources.conv_info_remark_label
import com.kapp.tenon.generated.resources.quest_input_dialog_cancel
import com.kapp.tenon.generated.resources.quest_input_dialog_confirm
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.stringResource

/**
 * 1:1 会话详情对话框（查看节点/Bot 标识与修改备注；旧内置私人助理角色名册分支已退役）。
 */
@Composable
internal fun ConversationInfoDialog(
    isAssistant: Boolean = false,
    nodeId: String,
    currentDisplayName: String,
    currentRemark: String = "",
    currentAssistantRoleKey: String? = null,
    onDismiss: () -> Unit,
    onSaveRemark: ((String) -> Unit)? = null,
    onSaveAssistantConfig: ((customName: String?, roleKey: String?) -> Unit)? = null,
    onOpenAutomationConsole: (() -> Unit)? = null,
) {
    val sp = LocalAppSpacing.current
    var remarkText by remember { mutableStateOf(currentRemark) }
    // Keep unused compatibility parameters referenced cleanly without reviving legacy UI.
    run { isAssistant; currentDisplayName; currentAssistantRoleKey; onSaveAssistantConfig; onOpenAutomationConsole }

    RelayDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(Res.string.conv_info_peer_title)) },
        content = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(sp.sm),
            ) {
                Text(
                    text = stringResource(Res.string.conv_info_node_id),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = nodeId,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurface,
                )
                OutlinedTextField(
                    value = remarkText,
                    onValueChange = { remarkText = it },
                    label = { Text(stringResource(Res.string.conv_info_remark_label)) },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
            }
        },
        confirmButton = {
            RelayDialogButton(
                text = stringResource(Res.string.quest_input_dialog_confirm),
                onClick = {
                    onSaveRemark?.invoke(remarkText.trim())
                    onDismiss()
                },
            )
        },
        dismissButton = {
            RelayDialogButton(
                text = stringResource(Res.string.quest_input_dialog_cancel),
                onClick = onDismiss,
            )
        },
    )
}
