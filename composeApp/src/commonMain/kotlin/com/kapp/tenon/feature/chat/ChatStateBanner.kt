// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.agent_state_banner_failed
import com.kapp.tenon.generated.resources.chat_agent_request_grant
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.accents
import org.jetbrains.compose.resources.stringResource

private const val STATE_BANNER_MAX_LINES = 4

/** 执行状态横幅色调：accept → Info、blocked → Warn、completed → Success、failed → Error。 */
enum class ChatStateBannerTone { Info, Success, Warn, Error }

/** 未知状态返回 null ⇒ 不画。 */
fun agentStateBannerToneOf(state: String?): ChatStateBannerTone? = when (state) {
    "accept" -> ChatStateBannerTone.Info
    "blocked" -> ChatStateBannerTone.Warn
    "completed" -> ChatStateBannerTone.Success
    "failed" -> ChatStateBannerTone.Error
    else -> null
}

@Composable
private fun bannerColorsOf(tone: ChatStateBannerTone): Pair<Color, Color> = when (tone) {
    ChatStateBannerTone.Info ->
        MaterialTheme.accents.agentAccent.copy(alpha = 0.06f) to MaterialTheme.accents.agentAccentText
    ChatStateBannerTone.Success ->
        MaterialTheme.accents.online.copy(alpha = 0.07f) to MaterialTheme.colorScheme.onPrimaryContainer
    ChatStateBannerTone.Warn ->
        MaterialTheme.accents.warn.copy(alpha = 0.08f) to MaterialTheme.colorScheme.onSecondaryContainer
    ChatStateBannerTone.Error ->
        MaterialTheme.colorScheme.error.copy(alpha = 0.08f) to MaterialTheme.colorScheme.error
}

/** 群流里的轻状态横幅（Bot 失败/受阻/接收提示）。 */
@Composable
fun AgentStateBannerRow(
    state: String,
    text: String,
    modifier: Modifier = Modifier,
    onRequestGrant: (() -> Unit)? = null,
) {
    val tone = agentStateBannerToneOf(state) ?: return
    val (container, contentColor) = bannerColorsOf(tone)
    val sp = LocalAppSpacing.current
    Surface(
        shape = MaterialTheme.shapes.small,
        color = container,
        contentColor = contentColor,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Min),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .width(sp.oxs3)
                    .background(contentColor),
            )
            Row(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = sp.lg14, vertical = sp.md10),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = text.ifBlank {
                        if (state == "failed") stringResource(Res.string.agent_state_banner_failed) else ""
                    },
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = STATE_BANNER_MAX_LINES,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (onRequestGrant != null) {
                    Text(
                        text = stringResource(Res.string.chat_agent_request_grant),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier
                            .padding(start = sp.sm)
                            .clickable { onRequestGrant() },
                    )
                }
            }
        }
    }
}
