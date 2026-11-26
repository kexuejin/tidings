// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.kapp.tenon.domain.model.PeerUi
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.common_cancel
import com.kapp.tenon.generated.resources.common_offline
import com.kapp.tenon.generated.resources.common_online
import com.kapp.tenon.generated.resources.conv_new_group
import com.kapp.tenon.generated.resources.new_conv_bots_section
import com.kapp.tenon.generated.resources.new_conv_empty
import com.kapp.tenon.generated.resources.new_conv_pair_device
import com.kapp.tenon.generated.resources.new_conv_peers_section
import com.kapp.tenon.generated.resources.new_conv_title
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.ShapeRoles
import org.jetbrains.compose.resources.stringResource

/**
 * 新建会话选择器：直接挑选已注册的 Bot/智能体或已配对设备发起 1:1 私聊，
 * 并提供一键跳转「建群」或「配对新设备」的出口。
 */
@Composable
public fun NewConversationDialog(
    targets: List<PeerUi>,
    onDismiss: () -> Unit,
    onSelectTarget: (targetId: String) -> Unit,
    onCreateGroup: (() -> Unit)? = null,
    onPairNewDevice: (() -> Unit)? = null,
) {
    val sp = LocalAppSpacing.current
    val bots = remember(targets) {
        targets.filter { it.isAgent }
            .sortedWith(compareByDescending<PeerUi> { it.online }.thenBy { it.displayName })
    }
    val humans = remember(targets) {
        targets.filterNot { it.isAgent }
            .sortedWith(compareByDescending<PeerUi> { it.online }.thenBy { it.displayName })
    }

    RelayDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(Res.string.new_conv_title)) },
        content = {
            Column(verticalArrangement = Arrangement.spacedBy(sp.sm)) {
                if (bots.isEmpty() && humans.isEmpty()) {
                    Text(
                        text = stringResource(Res.string.new_conv_empty),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    RelayDialogContentHeight(defaultMaxHeight = ComponentSizes.MessageAvatarPhone * 10) { cap ->
                        LazyColumn(
                            modifier = Modifier.heightIn(max = cap),
                            verticalArrangement = Arrangement.spacedBy(sp.xxs),
                        ) {
                            if (bots.isNotEmpty()) {
                                item(key = "header_bots") {
                                    Text(
                                        text = stringResource(Res.string.new_conv_bots_section),
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.padding(top = sp.xs, bottom = sp.xxs),
                                    )
                                }
                                items(bots, key = { it.nodeId }) { bot ->
                                    NewConversationTargetRow(
                                        peer = bot,
                                        onClick = { onSelectTarget(bot.nodeId) },
                                    )
                                }
                            }
                            if (bots.isNotEmpty() && humans.isNotEmpty()) {
                                item(key = "divider_sections") {
                                    HorizontalDivider(
                                        color = MaterialTheme.colorScheme.outlineVariant,
                                        modifier = Modifier.padding(vertical = sp.xs),
                                    )
                                }
                            }
                            if (humans.isNotEmpty()) {
                                item(key = "header_peers") {
                                    Text(
                                        text = stringResource(Res.string.new_conv_peers_section),
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(top = sp.xs, bottom = sp.xxs),
                                    )
                                }
                                items(humans, key = { it.nodeId }) { peer ->
                                    NewConversationTargetRow(
                                        peer = peer,
                                        onClick = { onSelectTarget(peer.nodeId) },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(sp.xs)) {
                if (onPairNewDevice != null) {
                    RelayDialogButton(
                        text = stringResource(Res.string.new_conv_pair_device),
                        onClick = onPairNewDevice,
                    )
                }
                if (onCreateGroup != null) {
                    RelayDialogButton(
                        text = stringResource(Res.string.conv_new_group),
                        onClick = onCreateGroup,
                        primary = true,
                    )
                }
            }
        },
        dismissButton = {
            RelayDialogButton(
                text = stringResource(Res.string.common_cancel),
                onClick = onDismiss,
            )
        },
    )
}

@Composable
private fun NewConversationTargetRow(
    peer: PeerUi,
    onClick: () -> Unit,
) {
    val sp = LocalAppSpacing.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .clickable(onClick = onClick)
            .padding(horizontal = sp.xs, vertical = sp.sm),
        horizontalArrangement = Arrangement.spacedBy(sp.md10),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PeerAvatar(
            name = peer.displayName,
            isAgent = peer.isAgent,
            size = ComponentSizes.MessageAvatarPhone,
            shape = ShapeRoles.Avatar,
        )
        Column(Modifier.weight(1f)) {
            Text(
                text = peer.displayName,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = stringResource(
                    if (peer.online) Res.string.common_online else Res.string.common_offline,
                ),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (peer.isAgent) {
            KindBadge(isAgent = true)
        }
    }
}
