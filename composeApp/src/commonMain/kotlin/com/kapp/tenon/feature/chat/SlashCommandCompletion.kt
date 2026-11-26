// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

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
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.domain.model.RegisteredBotUi
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing

/**
 * 输入框 `/` 命令补全候选条目（来自已注册 Bot 的公开命令目录）。
 */
internal data class SlashCommandItem(
    val command: String,
    val description: String,
    val botDisplayName: String,
    val botId: String,
)

/**
 * 提取当前会话可用的斜杠命令：
 * - 1:1 Bot 私聊：仅取目标 Bot 声明的命令；
 * - 群聊：取本群已入驻（`virtualAgents`）Bot 声明的命令合集；
 * - 普通真人私聊：返回空列表。
 */
internal fun slashCommandsForConversation(
    convId: String?,
    group: GroupMeta?,
    registeredBots: List<RegisteredBotUi>,
): List<SlashCommandItem> {
    if (convId.isNullOrBlank() || registeredBots.isEmpty()) return emptyList()
    val matchedBots = if (group != null) {
        val seats = group.virtualAgents.orEmpty()
        if (seats.isEmpty()) return emptyList()
        seats.mapNotNull { seat ->
            registeredBots.firstOrNull { bot ->
                bot.botId.equals(seat.agentId, ignoreCase = true) &&
                    bot.hostNodeId == seat.hostNodeId
            }
        }.distinctBy { "${it.hostNodeId}:${it.botId.lowercase()}" }
    } else {
        val parsed = BotSenderId.parse(convId) ?: return emptyList()
        val (hostNode, botId) = parsed
        val bot = registeredBots.firstOrNull { candidate ->
            candidate.botId.equals(botId, ignoreCase = true) &&
                (hostNode == null || candidate.hostNodeId == hostNode)
        } ?: return emptyList()
        listOf(bot)
    }

    val seen = LinkedHashSet<String>()
    val result = ArrayList<SlashCommandItem>()
    for (bot in matchedBots) {
        for (cmd in bot.commands) {
            val cleanName = cmd.name.trim().removePrefix("/")
            if (cleanName.isEmpty()) continue
            val dedupKey = "${bot.botId.lowercase()}:${cleanName.lowercase()}"
            if (seen.add(dedupKey)) {
                result.add(
                    SlashCommandItem(
                        command = cleanName,
                        description = cmd.description.trim(),
                        botDisplayName = bot.displayName.ifBlank { bot.botId },
                        botId = bot.botId,
                    ),
                )
            }
        }
    }
    return result.sortedWith(compareBy<SlashCommandItem> { it.command.lowercase() }.thenBy { it.botId.lowercase() })
}

/**
 * 当草稿处于首行命令输入态（以 `/` 开头且尚未键入空格或换行）时返回命令前缀；否则返回 `null`。
 */
internal fun slashQueryAtStart(draft: String): String? {
    if (!draft.startsWith("/")) return null
    if (draft.contains(' ') || draft.contains('\n') || draft.contains('\t')) return null
    return draft.removePrefix("/")
}

/**
 * 按前缀优先、描述包含次之的顺序过滤命令候选。
 */
internal fun filterSlashCommands(
    items: List<SlashCommandItem>,
    query: String,
): List<SlashCommandItem> {
    if (query.isEmpty()) return items
    val q = query.trim()
    val prefixMatches = items.filter { it.command.startsWith(q, ignoreCase = true) }
    val containsMatches = items.filter { item ->
        !item.command.startsWith(q, ignoreCase = true) &&
            (item.command.contains(q, ignoreCase = true) || item.description.contains(q, ignoreCase = true))
    }
    return prefixMatches + containsMatches
}

/**
 * 悬浮在聊天输入区上方的 `/` 命令补全面板（桌面与手机共用）。
 */
@Composable
internal fun SlashCommandPalette(
    commands: List<SlashCommandItem>,
    onSelect: (SlashCommandItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (commands.isEmpty()) return
    val sp = LocalAppSpacing.current
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = MaterialTheme.shapes.medium,
        modifier = modifier,
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = ComponentSizes.MessageAvatarPhone * 6),
        ) {
            items(commands, key = { "${it.botId}:${it.command}" }) { item ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onSelect(item) }
                        .padding(horizontal = sp.md, vertical = sp.sm),
                    horizontalArrangement = Arrangement.spacedBy(sp.md10),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "/${item.command}",
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                        ),
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        if (item.description.isNotEmpty()) {
                            Text(
                                text = item.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Text(
                        text = item.botDisplayName,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
    }
}
