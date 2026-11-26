// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.mobile_badge_chat
import com.kapp.tenon.generated.resources.mobile_badge_dispatch
import com.kapp.tenon.generated.resources.mobile_sender_all
import com.kapp.tenon.generated.resources.mobile_sender_bots
import com.kapp.tenon.generated.resources.mobile_sender_humans
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.stringResource

/**
 * U4 P0 的信号拆分（只做 UI 表达，域层真信号另任务）：
 * - 有 agentIntent（显式派活）⇒ 卡片挂「派活」徽标；
 * - 普通 @ / 无 intent ⇒ 聊天气泡/回复挂「聊天」徽标，**不建卡**。
 *
 * 这条区分能挡住真机事故："@bot 早上好别干活" 不该变成一次真实命令。
 * 判据只认消息上已有的 intent 事实，不在 UI 里嗅探文本。
 */
enum class MessageDispatchKind { CHAT, DISPATCH }

fun dispatchKindOf(hasAgentIntent: Boolean): MessageDispatchKind =
    if (hasAgentIntent) MessageDispatchKind.DISPATCH else MessageDispatchKind.CHAT

@Composable
fun DispatchBadge(kind: MessageDispatchKind) {
    Text(
        when (kind) {
            MessageDispatchKind.DISPATCH -> stringResource(Res.string.mobile_badge_dispatch)
            MessageDispatchKind.CHAT -> stringResource(Res.string.mobile_badge_chat)
        },
    )
}

/** 只看人 / 只看 bot 过滤：谓词由调用方给（读既有身份事实），这里不另造身份判定。 */
enum class SenderFilter { ALL, HUMANS, BOTS }

fun filterBySender(
    messages: List<MessageUi>,
    filter: SenderFilter,
    isBot: (MessageUi) -> Boolean,
): List<MessageUi> = when (filter) {
    SenderFilter.ALL -> messages
    SenderFilter.HUMANS -> messages.filterNot(isBot)
    SenderFilter.BOTS -> messages.filter(isBot)
}

@Composable
fun SenderFilterChips(selected: SenderFilter, onSelect: (SenderFilter) -> Unit) {
    val sp = LocalAppSpacing.current
    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = MaterialTheme.colorScheme.surfaceVariant,
        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
        selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
        selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer,
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = sp.lg, vertical = sp.xs),
        horizontalArrangement = Arrangement.spacedBy(sp.sm),
    ) {
        SenderFilter.entries.forEach { filter ->
            val isSelected = filter == selected
            FilterChip(
                selected = isSelected,
                onClick = { onSelect(filter) },
                shape = CircleShape,
                border = null,
                colors = chipColors,
                label = {
                    Text(
                        text = when (filter) {
                            SenderFilter.ALL -> stringResource(Res.string.mobile_sender_all)
                            SenderFilter.HUMANS -> stringResource(Res.string.mobile_sender_humans)
                            SenderFilter.BOTS -> stringResource(Res.string.mobile_sender_bots)
                        },
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    )
                },
            )
        }
    }
}
