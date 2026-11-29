// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.mobile_sender_all
import com.kapp.tenon.generated.resources.mobile_sender_bots
import com.kapp.tenon.generated.resources.mobile_sender_humans
import com.kapp.tenon.generated.resources.mobile_topic_all
import com.kapp.tenon.generated.resources.mobile_topic_filter_label
import org.jetbrains.compose.resources.stringResource

/**
 * 群筛选栏：主题 chips 与发送者筛选**同一行**。
 *
 * 主题不是一级实体：这里只是消息/任务卡上的一个 tag 维度，取值从当前会话消息里
 * 动态发现（复用 agentIntent.requiredTag 的 tag 概念，不另立枚举）。点 #全部清空筛选。
 *
 * 真机反馈：主题行 +「全部消息/只看人/只看 bot」行两行占掉约 160px，
 * 聊天区首屏只剩一条气泡。现在发送者筛选收成行尾一颗循环 chip
 * （全部 → 只看人 → 只看 bot → 全部），与主题共用一行；没有可筛选身份时整颗不画。
 */
@Composable
fun GroupTopicBar(
    topics: List<String>,
    selected: String?,
    onSelect: (String?) -> Unit,
    modifier: Modifier = Modifier,
    senderFilter: SenderFilter = SenderFilter.ALL,
    onSenderFilter: ((SenderFilter) -> Unit)? = null,
) {
    if (topics.isEmpty() && onSenderFilter == null) return
    val sp = LocalAppSpacing.current
    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = MaterialTheme.colorScheme.surfaceVariant,
        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
        selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
        selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer,
    )
    val scroll = rememberScrollState()
    Box(modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(scroll)
                .padding(horizontal = sp.lg, vertical = sp.xs),
            horizontalArrangement = Arrangement.spacedBy(sp.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (topics.isNotEmpty()) {
                FilterChip(
                    selected = selected == null,
                    onClick = { onSelect(null) },
                    shape = CircleShape,
                    border = null,
                    colors = chipColors,
                    label = {
                        Text(
                            text = stringResource(Res.string.mobile_topic_all),
                            fontWeight = if (selected == null) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    },
                )
                topics.forEach { topic ->
                    val isSelected = selected == topic
                    FilterChip(
                        selected = isSelected,
                        onClick = { onSelect(topic) },
                        shape = CircleShape,
                        border = null,
                        colors = chipColors,
                        label = {
                            Text(
                                text = "#$topic",
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        },
                    )
                }
            }
            // 发送者筛选作为行尾一颗 chip：点一下按 全部 → 只看人 → 只看 bot 循环。
            // 选中非全部时用 selected 态高亮，用户始终看得见当前筛选维度。
            if (onSenderFilter != null) {
                FilterChip(
                    selected = senderFilter != SenderFilter.ALL,
                    onClick = {
                        onSenderFilter(
                            when (senderFilter) {
                                SenderFilter.ALL -> SenderFilter.HUMANS
                                SenderFilter.HUMANS -> SenderFilter.BOTS
                                SenderFilter.BOTS -> SenderFilter.ALL
                            },
                        )
                    },
                    shape = CircleShape,
                    border = null,
                    colors = chipColors,
                    label = {
                        Text(
                            text = when (senderFilter) {
                                SenderFilter.ALL -> stringResource(Res.string.mobile_sender_all)
                                SenderFilter.HUMANS -> stringResource(Res.string.mobile_sender_humans)
                                SenderFilter.BOTS -> stringResource(Res.string.mobile_sender_bots)
                            },
                            fontWeight = if (senderFilter != SenderFilter.ALL) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    },
                )
            }
        }
        // 窄窗里 chip 行会横向溢出。只有滚动能力存在时才画右侧渐隐：滚到底自动消失，
        // 让"后面还有内容"这件事自己被看见，而不是让用户盯着被窗口切掉一半的 chip 猜。
        if (scroll.canScrollForward) {
            Box(
                Modifier
                    .matchParentSize()
                    .padding(vertical = sp.xs),
            ) {
                Box(
                    Modifier
                        .align(Alignment.CenterEnd)
                        .fillMaxHeight()
                        .width(sp.lg)
                        .background(
                            Brush.horizontalGradient(
                                listOf(Color.Transparent, MaterialTheme.colorScheme.surface),
                            ),
                        ),
                )
            }
        }
    }
}

/** 供无障碍语义与空态说明用的标题（避免各屏各写一份）。 */
@Composable
fun GroupTopicFilterLabel(): String = stringResource(Res.string.mobile_topic_filter_label)
