// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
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
 */
@Composable
fun GroupTopicBar(
    topics: List<String>,
    selected: String?,
    onSelect: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = LocalAppSpacing.current.md),
    ) {
        FilterChip(
            selected = selected == null,
            onClick = { onSelect(null) },
            label = { Text(stringResource(Res.string.mobile_topic_all)) },
        )
        topics.forEach { topic ->
            FilterChip(
                selected = selected == topic,
                onClick = { onSelect(topic) },
                label = { Text("#$topic") },
                modifier = Modifier.padding(start = LocalAppSpacing.current.sm),
            )
        }
    }
}

/** 供无障碍语义与空态说明用的标题（避免各屏各写一份）。 */
@Composable
fun GroupTopicFilterLabel(): String = stringResource(Res.string.mobile_topic_filter_label)
