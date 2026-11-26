// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kapp.tenon.domain.QuestStreamState
import com.kapp.tenon.domain.QuestStreamUnavailableReason
import com.kapp.tenon.ui.theme.LocalAppSpacing

/** 支线作战室整页：标题摘要 + 全高终端 + 补丁审查。 */
@Composable
internal fun WarRoomView(
    title: String?,
    summary: String?,
    state: QuestStreamState,
    unavailableReason: QuestStreamUnavailableReason?,
    lines: List<String>,
    patchText: String?,
    modifier: Modifier = Modifier,
) {
    val sp = LocalAppSpacing.current
    Column(modifier = modifier) {
        if (!title.isNullOrBlank() || !summary.isNullOrBlank()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = sp.lg, vertical = sp.sm),
                verticalArrangement = Arrangement.spacedBy(sp.xs),
            ) {
                if (!title.isNullOrBlank()) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (!summary.isNullOrBlank()) {
                    Text(
                        text = summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        QuestTerminalContent(
            state = state,
            unavailableReason = unavailableReason,
            lines = lines,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = sp.lg),
        )
        if (patchText != null) {
            QuestDiffReviewPanel(
                patchText = patchText,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = sp.lg, vertical = sp.xs)
                    .heightIn(max = 280.dp),
            )
        }
    }
}
