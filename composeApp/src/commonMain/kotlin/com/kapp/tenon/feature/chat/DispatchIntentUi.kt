// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import androidx.compose.foundation.layout.Row
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.mobile_badge_chat
import com.kapp.tenon.generated.resources.mobile_badge_dispatch
import com.kapp.tenon.generated.resources.mobile_sender_all
import com.kapp.tenon.generated.resources.mobile_sender_bots
import com.kapp.tenon.generated.resources.mobile_sender_humans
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
    Row {
        SenderFilter.entries.forEach { filter ->
            FilterChip(
                selected = filter == selected,
                onClick = { onSelect(filter) },
                label = {
                    Text(when (filter) {
                        SenderFilter.ALL -> stringResource(Res.string.mobile_sender_all)
                        SenderFilter.HUMANS -> stringResource(Res.string.mobile_sender_humans)
                        SenderFilter.BOTS -> stringResource(Res.string.mobile_sender_bots)
                    })
                },
            )
        }
    }
}
