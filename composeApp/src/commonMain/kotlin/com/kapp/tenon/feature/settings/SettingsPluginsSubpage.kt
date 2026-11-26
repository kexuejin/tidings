// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.kapp.tenon.domain.NoLocalControlPlaneCatalog
import com.kapp.tenon.domain.PluginCatalog
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult
import com.kapp.tenon.domain.PluginListEntry
import com.kapp.tenon.domain.PluginRunState
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.set_plugins_empty_body
import com.kapp.tenon.generated.resources.set_plugins_empty_title
import com.kapp.tenon.generated.resources.set_plugins_error_bad_response
import com.kapp.tenon.generated.resources.set_plugins_error_http
import com.kapp.tenon.generated.resources.set_plugins_error_no_control_plane
import com.kapp.tenon.generated.resources.set_plugins_error_transport
import com.kapp.tenon.generated.resources.set_plugins_hint
import com.kapp.tenon.generated.resources.set_plugins_home_summary
import com.kapp.tenon.generated.resources.set_plugins_home_unavailable
import com.kapp.tenon.generated.resources.set_plugins_installed_group
import com.kapp.tenon.generated.resources.set_plugins_loading
import com.kapp.tenon.generated.resources.set_plugins_loading_short
import com.kapp.tenon.generated.resources.set_plugins_retry
import com.kapp.tenon.generated.resources.set_plugins_row_sub
import com.kapp.tenon.generated.resources.set_plugins_state_disabled
import com.kapp.tenon.generated.resources.set_plugins_state_installed
import com.kapp.tenon.generated.resources.set_plugins_state_offline
import com.kapp.tenon.generated.resources.set_plugins_state_online
import com.kapp.tenon.generated.resources.set_plugins_state_unknown
import com.kapp.tenon.generated.resources.set_plugins_subtitle
import com.kapp.tenon.generated.resources.set_plugins_summary
import com.kapp.tenon.generated.resources.set_plugins_title
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 屏幕的四种状态；从端口结果纯函数投影而来，便于无 Compose 基建的 jvmTest 直接钉住。 */
internal enum class PluginScreenState { LOADING, READY, EMPTY, ERROR }

internal fun pluginScreenState(result: PluginCatalogResult?): PluginScreenState = when (result) {
    null -> PluginScreenState.LOADING
    is PluginCatalogResult.Failed -> PluginScreenState.ERROR
    is PluginCatalogResult.Ready ->
        if (result.entries.isEmpty()) PluginScreenState.EMPTY else PluginScreenState.READY
}

/** 首值 = 已启用数，次值 = 已安装总数；与原型「已启用 N / 已安装 M」同口径。 */
internal fun pluginCounts(entries: List<PluginListEntry>): Pair<Int, Int> =
    entries.count { it.enabled } to entries.size

/** 失败原因到文案资源的唯一映射；界面不自己拼原因，也不把失败画成空列表。 */
internal fun pluginFailureText(reason: PluginCatalogFailure): StringResource = when (reason) {
    PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE -> Res.string.set_plugins_error_no_control_plane
    PluginCatalogFailure.TRANSPORT_FAILED -> Res.string.set_plugins_error_transport
    PluginCatalogFailure.HTTP_ERROR -> Res.string.set_plugins_error_http
    PluginCatalogFailure.BAD_RESPONSE -> Res.string.set_plugins_error_bad_response
}

private fun pluginStateText(state: PluginRunState): StringResource = when (state) {
    PluginRunState.ONLINE -> Res.string.set_plugins_state_online
    PluginRunState.OFFLINE -> Res.string.set_plugins_state_offline
    PluginRunState.INSTALLED -> Res.string.set_plugins_state_installed
    PluginRunState.DISABLED -> Res.string.set_plugins_state_disabled
    PluginRunState.UNKNOWN -> Res.string.set_plugins_state_unknown
}

/**
 * 端口结果 → Composable 状态。null = 还在读；端口自己不抛错，这里仍兜一层，
 * 免得一个实现上的疏漏把整张设置页打崩。
 */
@Composable
internal fun rememberPluginCatalogResult(catalog: PluginCatalog): PluginCatalogResult? {
    var result by remember(catalog) { mutableStateOf<PluginCatalogResult?>(null) }
    LaunchedEffect(catalog) {
        result = runCatching { catalog.load() }
            .getOrElse { PluginCatalogResult.Failed(PluginCatalogFailure.TRANSPORT_FAILED) }
    }
    return result
}

/**
 * 设置首页那一行的 (副标题, 值列)。读不到时值是「—」、副标题换成原因 ——
 * 绝不伪装成「已装 0 个」。调用方只加载一次端口结果，再把它传进来。
 */
@Composable
internal fun pluginHomeTexts(result: PluginCatalogResult?): Pair<String, String> {
    val sub = if (result is PluginCatalogResult.Failed) {
        stringResource(pluginFailureText(result.reason))
    } else {
        stringResource(Res.string.set_plugins_subtitle)
    }
    val value = when (result) {
        null -> stringResource(Res.string.set_plugins_loading_short)
        is PluginCatalogResult.Failed -> stringResource(Res.string.set_plugins_home_unavailable)
        is PluginCatalogResult.Ready -> {
            val (enabled, total) = pluginCounts(result.entries)
            stringResource(Res.string.set_plugins_home_summary, enabled, total)
        }
    }
    return sub to value
}

/**
 * 设置 · 插件管理二级屏。
 *
 * 形态对齐原型：大标题 + 副标题计数 + 分组卡 + 一行一个插件（名称、版本标签、
 * 类型与 id、状态）。**不画开关、不画安装按钮**：安装与启停都要人工授权，
 * 本屏只负责查看；画一颗按下去没反应的按钮比没有更糟。
 */
@Composable
fun SettingsPluginsSubpage(
    catalog: PluginCatalog,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    var reloadEpoch by remember { mutableIntStateOf(0) }
    // 重试必须换一个 remember key，否则 LaunchedEffect 不重跑、按钮点了没反应。
    val reloadCatalog = remember(catalog, reloadEpoch) { ReloadingCatalog(catalog) }
    val result = rememberPluginCatalogResult(reloadCatalog)
    val subtitle = when (result) {
        null -> stringResource(Res.string.set_plugins_loading)
        is PluginCatalogResult.Failed -> stringResource(pluginFailureText(result.reason))
        is PluginCatalogResult.Ready -> {
            val (enabled, total) = pluginCounts(result.entries)
            stringResource(Res.string.set_plugins_summary, total, enabled)
        }
    }

    SettingsPageScaffold(
        title = stringResource(Res.string.set_plugins_title),
        subtitle = subtitle,
        onBack = onBack,
        modifier = modifier,
    ) {
        when (pluginScreenState(result)) {
            PluginScreenState.LOADING -> {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(LocalAppSpacing.current.lg),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator()
                    Text(
                        text = stringResource(Res.string.set_plugins_loading),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = LocalAppSpacing.current.md),
                    )
                }
            }

            PluginScreenState.ERROR -> {
                val reason = (result as PluginCatalogResult.Failed).reason
                PluginMessageCard(
                    title = stringResource(Res.string.set_plugins_title),
                    body = stringResource(pluginFailureText(reason)),
                    retry = { reloadEpoch++ },
                )
            }

            PluginScreenState.EMPTY -> {
                PluginMessageCard(
                    title = stringResource(Res.string.set_plugins_empty_title),
                    body = stringResource(Res.string.set_plugins_empty_body),
                    retry = { reloadEpoch++ },
                )
            }

            PluginScreenState.READY -> {
                val entries = (result as PluginCatalogResult.Ready).entries
                SettingsGroupBlock(
                    title = stringResource(Res.string.set_plugins_installed_group, entries.size),
                ) {
                    entries.forEachIndexed { index, entry ->
                        if (index > 0) {
                            HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                        }
                        PluginEntryRow(entry = entry)
                    }
                }
                Text(
                    text = stringResource(Res.string.set_plugins_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = LocalAppSpacing.current.xs),
                )
            }
        }
    }
}

/** 把重试变成「换一个对象」——端口实现无状态，这样不用改端口契约就能重新读一次。 */
private class ReloadingCatalog(private val delegate: PluginCatalog) : PluginCatalog {
    override suspend fun load(): PluginCatalogResult = delegate.load()
}

@Composable
private fun PluginEntryRow(entry: PluginListEntry) {
    val stateText = stringResource(pluginStateText(entry.state))
    SettingRow(
        title = entry.name,
        subtitle = stringResource(Res.string.set_plugins_row_sub, entry.type, entry.pluginId, stateText),
        badge = entry.version,
        badgeTone = if (entry.enabled) TagTone.Ok else TagTone.Plain,
        trailing = {
            Text(
                text = stateText,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (entry.enabled) {
                    MaterialTheme.colorScheme.primary
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
        },
        modifier = Modifier.fillMaxWidth().padding(horizontal = LocalAppSpacing.current.lg),
    )
}

@Composable
private fun PluginMessageCard(
    title: String,
    body: String,
    retry: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
    ) {
        Column(Modifier.padding(LocalAppSpacing.current.lg)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(
                body,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = LocalAppSpacing.current.sm6),
            )
            TextButton(onClick = retry) {
                Text(stringResource(Res.string.set_plugins_retry))
            }
        }
    }
}

// 让移动端即使忘了注入也走诚实空态，而不是悄悄拿到别的实现。
internal val defaultPluginCatalog: PluginCatalog = NoLocalControlPlaneCatalog
