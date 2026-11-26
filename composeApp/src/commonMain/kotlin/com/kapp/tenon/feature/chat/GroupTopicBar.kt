// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.mobile_topic_all
import com.kapp.tenon.generated.resources.mobile_topic_filter_label
import org.jetbrains.compose.resources.stringResource

/**
 * 群内 #主题栏（Discord 式讨论维度，U4 小增量）。
 *
 * 主题不是一级实体：这里只是消息/任务卡上的一个 tag 维度，取值从当前会话消息里
 * 动态发现（复用 agentIntent.requiredTag 的 tag 概念，不另立枚举）。点 #全部清空筛选。
 * 当会话尚无任何 #主题标签时自动隐藏，不占聊天区首屏高度。
 */
@Composable
fun GroupTopicBar(
    topics: List<String>,
    selected: String?,
    onSelect: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (topics.isEmpty()) return
    val sp = LocalAppSpacing.current
    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = MaterialTheme.colorScheme.surfaceVariant,
        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
        selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
        selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer,
    )
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = sp.lg, vertical = sp.xs),
        horizontalArrangement = Arrangement.spacedBy(sp.sm),
    ) {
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
}

/** 供无障碍语义与空态说明用的标题（避免各屏各写一份）。 */
@Composable
fun GroupTopicFilterLabel(): String = stringResource(Res.string.mobile_topic_filter_label)
