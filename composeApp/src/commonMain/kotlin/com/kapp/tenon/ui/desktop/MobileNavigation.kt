// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.desktop

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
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
import com.kapp.tenon.ui.EmptyState
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.feature.settings.pluginFailureText
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.desktop_view_cabinet
import com.kapp.tenon.generated.resources.desktop_view_files
import com.kapp.tenon.generated.resources.desktop_view_nodes
import com.kapp.tenon.generated.resources.mobile_bots_empty_hint
import com.kapp.tenon.generated.resources.mobile_bot_guide_body
import com.kapp.tenon.generated.resources.mobile_bot_guide_title
import com.kapp.tenon.generated.resources.mobile_bots_empty_title
import com.kapp.tenon.generated.resources.mobile_plugins_empty_hint
import com.kapp.tenon.generated.resources.mobile_plugins_empty_title
import com.kapp.tenon.generated.resources.mobile_plugins_loading_title
import com.kapp.tenon.generated.resources.mobile_plugins_unavailable_title
import com.kapp.tenon.generated.resources.mobile_settings_secondary_title
import com.kapp.tenon.generated.resources.mobile_tab_bots
import com.kapp.tenon.generated.resources.mobile_tab_conversations
import com.kapp.tenon.generated.resources.mobile_tab_plugins
import com.kapp.tenon.generated.resources.mobile_tab_settings
import com.kapp.tenon.generated.resources.set_plugins_loading
import com.kapp.tenon.generated.resources.ic_bot
import com.kapp.tenon.generated.resources.ic_chat_bubble
import com.kapp.tenon.generated.resources.ic_settings
import com.kapp.tenon.generated.resources.ic_terminal
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/**
 * U4 移动端底导四视图：会话 / Bot / 插件 / 设置。
 *
 * 与桌面 Web 一级导航同语义、不同代码（MOBILE-UI-ALIGNMENT §1）。旧的
 * Agents / Automation 控制台入口**不在这里**：Automation 能力归插件页，
 * bot 管理归 Bot 页（bot 仍是群成员，不是一等公民控制台）。
 * 任务卡仍在会话消息流里呈现，不再单列一级入口。
 * Files/Cabinet/Nodes 降为设置页里的二级入口，不占一级底导。
 *
 * 顺序即底导顺序；CompactNavigationBar 只遍历这里的 entries，旧 DesktopView.entries
 * 不再出现在窄屏底导上（旧 pane 代码仍在，供二级入口与宽窗复用）。
 */
public enum class MobileTab(val label: StringResource) {
    Conversations(Res.string.mobile_tab_conversations),
    Bots(Res.string.mobile_tab_bots),
    Plugins(Res.string.mobile_tab_plugins),
    Settings(Res.string.mobile_tab_settings),
}

/** 底导图标：与竖导一样走 sprite 表里的 drawable，不另画 icon。 */
@Composable
public fun mobileViewIcon(tab: MobileTab): androidx.compose.ui.graphics.painter.Painter = when (tab) {
    MobileTab.Conversations -> painterResource(Res.drawable.ic_chat_bubble)
    MobileTab.Bots -> painterResource(Res.drawable.ic_bot)
    MobileTab.Plugins -> painterResource(Res.drawable.ic_terminal)
    MobileTab.Settings -> painterResource(Res.drawable.ic_settings)
}

/**
 * 四视图的内容区。只收窄片，不读整状态——与桌面壳的订阅面纪律一致。
 * 任务卡仍在会话消息流里呈现，底导不再单列看板页。
 *
 * 插件页收的是**端口结果投影**而不是一张裸名单：[pluginFailure] 非空时画原因、
 * [pluginsLoading] 时画加载态；两者都为空且 [pluginNames] 为空才是真的「没装插件」。
 * 绝不把「读不到」画成空列表（§2.7-3）。
 */
@Composable
public fun MobileTabScreen(
    tab: MobileTab,
    botNames: List<String>,
    pluginNames: List<String>,
    pluginFailure: PluginCatalogFailure? = null,
    pluginsLoading: Boolean = false,
    onOpenSecondary: (DesktopView) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        when (tab) {
            MobileTab.Conversations -> Unit // 壳的旧会话 pane 已画，这里不重复
            MobileTab.Bots -> {
                // 新人引导：本群 Bot 能做什么、怎么 @、派活与聊天的区别。
                Text(stringResource(Res.string.mobile_bot_guide_title), style = MaterialTheme.typography.titleMedium)
                Text(stringResource(Res.string.mobile_bot_guide_body), style = MaterialTheme.typography.bodySmall)
                NameListPane(
                    title = stringResource(Res.string.mobile_tab_bots),
                    names = botNames,
                    emptyTitle = stringResource(Res.string.mobile_bots_empty_title),
                    emptyHint = stringResource(Res.string.mobile_bots_empty_hint),
                )
            }
            MobileTab.Plugins -> NameListPane(
                title = stringResource(Res.string.mobile_tab_plugins),
                names = pluginNames,
                emptyTitle = stringResource(Res.string.mobile_plugins_empty_title),
                emptyHint = stringResource(Res.string.mobile_plugins_empty_hint),
                failureText = pluginFailure?.let { stringResource(pluginFailureText(it)) },
                loadingText = if (pluginsLoading) stringResource(Res.string.set_plugins_loading) else null,
            )
            MobileTab.Settings -> SecondaryEntriesPane(onOpenSecondary)
        }
    }
}

@Composable
private fun NameListPane(
    title: String,
    names: List<String>,
    emptyTitle: String,
    emptyHint: String,
    failureText: String? = null,
    loadingText: String? = null,
) {
    Column(Modifier.fillMaxSize().padding(LocalAppSpacing.current.lg)) {
        Text(title, style = MaterialTheme.typography.titleLarge)
        when {
            // 读不到 ≠ 空列表：先把原因说清楚，绝不画成「还没装一个」。
            failureText != null -> {
                Text(
                    stringResource(Res.string.mobile_plugins_unavailable_title),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    failureText,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = LocalAppSpacing.current.sm),
                )
            }
            // 端口还在读：如实标注，不拿「空」冒充「加载完且为 0」。
            loadingText != null -> {
                Text(
                    stringResource(Res.string.mobile_plugins_loading_title),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    loadingText,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = LocalAppSpacing.current.sm),
                )
            }
            names.isEmpty() -> {
                // 共享空态：标题 + 原因与出路副文；两条空态文案都自带「去哪装/去哪邀请」，
                // 所以这里不额外给行动按钮（actionLabel = null）。
                EmptyState(
                    title = emptyTitle,
                    message = emptyHint,
                    actionLabel = null,
                    modifier = Modifier.fillMaxSize(),
                )
            }
            else -> LazyColumn(verticalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.sm)) {
                items(names, key = { it }) { name ->
                    Text(name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(LocalAppSpacing.current.md))
                    HorizontalDivider()
                }
            }
        }
    }
}

@Composable
private fun SecondaryEntriesPane(onOpenSecondary: (DesktopView) -> Unit) {
    Column(Modifier.fillMaxSize().padding(LocalAppSpacing.current.lg)) {
        Text(stringResource(Res.string.mobile_settings_secondary_title), style = MaterialTheme.typography.titleLarge)
        listOf(
            DesktopView.Files to Res.string.desktop_view_files,
            DesktopView.Cabinet to Res.string.desktop_view_cabinet,
            DesktopView.Nodes to Res.string.desktop_view_nodes,
        ).forEach { (view, labelRes) ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { onOpenSecondary(view) }
                    .padding(LocalAppSpacing.current.lg),
                verticalAlignment = Alignment.CenterVertically,
            ) { Text(stringResource(labelRes), style = MaterialTheme.typography.bodyLarge) }
            HorizontalDivider()
        }
    }
}
