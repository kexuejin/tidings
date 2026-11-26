// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import org.jetbrains.compose.resources.painterResource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.kapp.tenon.domain.APP_VERSION
import com.kapp.tenon.domain.BannerTone
import com.kapp.tenon.domain.BannerUi
import com.kapp.tenon.domain.NodeSlice
import com.kapp.tenon.domain.PluginCatalog
import com.kapp.tenon.domain.SettingsSlice
import com.kapp.tenon.domain.ChromeSlice
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.desk_nav_group_appear
import com.kapp.tenon.generated.resources.desk_nav_group_conn
import com.kapp.tenon.generated.resources.desk_nav_group_data
import com.kapp.tenon.generated.resources.ic_chev
import com.kapp.tenon.generated.resources.ic_clock_pending
import com.kapp.tenon.generated.resources.ic_grid
import com.kapp.tenon.generated.resources.ic_refresh
import com.kapp.tenon.generated.resources.ic_shield
import com.kapp.tenon.generated.resources.r2_set_profile_rev_chip
import com.kapp.tenon.generated.resources.set_access_subtitle
import com.kapp.tenon.generated.resources.set_access_title
import com.kapp.tenon.generated.resources.set_automation_entry_desc
import com.kapp.tenon.generated.resources.set_automation_entry_title
import com.kapp.tenon.generated.resources.set_appear_subtitle
import com.kapp.tenon.generated.resources.set_caps_none
import com.kapp.tenon.generated.resources.set_caps_peer_visible
import com.kapp.tenon.generated.resources.set_caps_title
import com.kapp.tenon.generated.resources.set_home_host_auth_count
import com.kapp.tenon.generated.resources.set_host_auth_desc
import com.kapp.tenon.generated.resources.set_host_auth_title
import com.kapp.tenon.generated.resources.set_conn_subtitle
import com.kapp.tenon.generated.resources.set_conn_title
import com.kapp.tenon.generated.resources.set_data_dir
import com.kapp.tenon.generated.resources.set_data_subtitle
import com.kapp.tenon.generated.resources.set_diag_subtitle
import com.kapp.tenon.generated.resources.set_diag_title
import com.kapp.tenon.generated.resources.set_home_broadcast_hint
import com.kapp.tenon.generated.resources.set_home_notify_all
import com.kapp.tenon.generated.resources.set_home_notify_mention_only
import com.kapp.tenon.generated.resources.set_home_notify_quiet
import com.kapp.tenon.generated.resources.set_home_online_nodes
import com.kapp.tenon.generated.resources.set_home_subtitle
import com.kapp.tenon.generated.resources.set_more_appearance_title
import com.kapp.tenon.generated.resources.set_more_data_title
import com.kapp.tenon.generated.resources.set_more_notif_title
import com.kapp.tenon.generated.resources.set_notify_subtitle
import com.kapp.tenon.generated.resources.set_profile_org_empty
import com.kapp.tenon.generated.resources.set_plugins_title
import com.kapp.tenon.generated.resources.set_profile_title
import com.kapp.tenon.generated.resources.set_theme_dark
import com.kapp.tenon.generated.resources.set_theme_light
import com.kapp.tenon.generated.resources.set_theme_system
import com.kapp.tenon.generated.resources.set_title
import com.kapp.tenon.generated.resources.set_update_subtitle
import com.kapp.tenon.generated.resources.set_update_title
import com.kapp.tenon.ui.ContentWidths
import com.kapp.tenon.ui.centerCapped
import com.kapp.tenon.ui.components.AppBanner
import com.kapp.tenon.ui.components.LargeTitleBar
import com.kapp.tenon.ui.components.PeerAvatar
import com.kapp.tenon.ui.components.TitleBarDivider
import org.jetbrains.compose.resources.stringResource
import com.kapp.tenon.ui.theme.LocalAppSpacing

@Composable
internal fun SettingsHomeScreen(
    onNavigateProfile: () -> Unit,
    onNavigateConnection: () -> Unit,
    onOpenPage: ((String) -> Unit)?,
    onDismissBanner: () -> Unit,
    onClearNote: () -> Unit,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
    /**
     * 「版本与更新」行值列显示的当前版本。默认取领域侧的 [APP_VERSION] 常量 ——
     * 与 `RelayController.version` 的默认值同源，手机组合根没传时也是真值。
     */
    appVersion: String? = APP_VERSION,
    /**
     * Phase 4 订阅面切片（蓝图 §4.4）：默认值由 [state] 投影，未迁移/预览路径行为不变。
     */
    nodeSlice: NodeSlice,
    settingsSlice: SettingsSlice,
    chromeSlice: ChromeSlice,
    /**
     * 声明了 `atr1` 的已配对宿主数（调用方过滤，与免批规则 source 工厂同一谓词）。
     * 值列的读数：0 台时点进去也是如实的空态，不藏这一行。
     */
    hostAuthPeerCount: Int = 0,
    /**
     * 插件管理入口的读数来源。默认 = 本机没有控制面：值列给「—」、副标题给原因，
     * 不假装「已装 0 个」。桌面宿主注入直连回环控制面的实现。
     */
    pluginCatalog: PluginCatalog = defaultPluginCatalog,
) {
    val settings = settingsSlice.settings
    val pluginHomeTexts = pluginHomeTexts(rememberPluginCatalogResult(pluginCatalog))
    // 「能力声明」这一行读**真实开关**：以前写死 tw1 · mrec1，用户在子页关掉后
    // 首页仍宣称开着 —— 界面在说假话。全关时说「未声明」，不假报。
    val declaredCaps = declaredCapabilityCodes(
        waitFrameCapability = settings.waitFrameCapability,
        recordMessageCapability = settings.recordMessageCapability,
    )
    val capsText = if (declaredCaps.isEmpty()) {
        stringResource(Res.string.set_caps_none)
    } else {
        declaredCaps.joinToString(" · ")
    }
    val onlinePeerCount = nodeSlice.peers.count { it.online }

    Column(modifier = modifier.fillMaxSize()) {
        LargeTitleBar(
            title = stringResource(Res.string.set_title),
            subtitle = stringResource(Res.string.set_home_subtitle),
            onBack = onBack,
            contentMaxWidth = ContentWidths.Settings,
        )
        TitleBarDivider()

        Column(
            modifier = Modifier
                .weight(1f)
                // 宽屏收列（原型 `.pad.set{max-width:640px;margin:0 auto}`，:1045）。
                // 放在 verticalScroll **之前**：被夹过的这一列就是滚动容器本身，
                // 于是滚动条、overscroll 与内容列边界三者重合，不会出现"能滚的比能看的宽"。
                .centerCapped(ContentWidths.Settings)
                .verticalScroll(rememberScrollState())
                .padding(
                    start = LocalAppSpacing.current.lg,
                    top = LocalAppSpacing.current.lg14,
                    end = LocalAppSpacing.current.lg,
                    bottom = LocalAppSpacing.current.lg,
                ),
            verticalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.md),
        ) {
        // 失败/告警横幅由组合根的全局宿主统一画（见 App.kt 的 RelayApp）；
        // 这里只剩「保存回执」这一条 note。**同一时刻最多一条提示**：两条同时出现会在
        // 屏幕同一位置叠成两层浮层（`AppBanner` 是 Popup），谁也读不全。
        if (chromeSlice.banner == null) {
                chromeSlice.settingsNote?.let { note ->
                    AppBanner(banner = BannerUi(note, BannerTone.Info), onDismiss = onClearNote)
                }
        }

            // 资料卡入口
            Card(
                onClick = onNavigateProfile,
                modifier = Modifier.fillMaxWidth().padding(top = LocalAppSpacing.current.sm),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(LocalAppSpacing.current.lg14),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.md),
                ) {
                    PeerAvatar(
                        name = settings.nick,
                        size = 44.dp,
                        avatar = settings.avatar,
                        // 原型 `.navrow .navav{width:44px;height:44px;font-size:16px;
                        // border-radius:12px}`：44×44 的圆角方块，不是正圆（PeerAvatar 默认圆形）。
                        shape = RoundedCornerShape(12.dp),
                    )
                    Column(Modifier.weight(1f)) {
                        // 原型这张卡是 `.navrow.tint`，标题走的是同一套 `.navrow .bv .t1`
                        // （`prototype/relay.html:1319`，14px/600）—— 不是 16sp 的 titleMedium，
                        // 那正是差集里最后一条 `font-size 只代码{16}`。
                        Text(
                            text = settings.nick.ifBlank { stringResource(Res.string.set_profile_title) },
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val orgInfo = listOf(settings.company, settings.dept, settings.team)
                            .map { it.trim() }
                            .filter { it.isNotEmpty() }
                            .joinToString(" · ")
                        Text(
                            text = orgInfo.ifEmpty { stringResource(Res.string.set_profile_org_empty) },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = stringResource(Res.string.r2_set_profile_rev_chip, settings.profileRev),
                        style = MaterialTheme.typography.labelMedium,
                        // 原型 `.navrow .val.pri{color:var(--primary);font-weight:600}`：
                        // 12px / 600 / primary（labelMedium 自带 12sp，只差字重）。
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Icon(
                        painter = painterResource(Res.drawable.ic_chev),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        // 原型 `.navrow .chev svg{width:18px;height:18px}`（:1323）。
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            // 分组 1：连接与通知
            SettingsGroupBlock(title = stringResource(Res.string.desk_nav_group_conn)) {
                Column {
                    SettingsNavRow(
                        icon = Icons.Outlined.Link,
                        title = stringResource(Res.string.set_conn_title),
                        sub = stringResource(Res.string.set_conn_subtitle),
                        valText = "UDP ${settings.udpPort}",
                        onClick = onNavigateConnection,
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    // 接入与通道（§4.8）：节点链路 / 外部桥的注入判定 / 配对入口。
                    // 它排在「连接」之后而不是塞进「数据与诊断」：这一页问的是「谁在跟我说话」，
                    // 与端口一样属于连接语境；诊断页只回答「这台机器自己的读数」。
                    SettingsNavRow(
                        icon = Res.drawable.ic_shield,
                        title = stringResource(Res.string.set_access_title),
                        sub = stringResource(Res.string.set_access_subtitle),
                        // 与诊断页那一行同一个读数（在线节点数）—— 不另编一个指标：
                        // 这一页的第一块就是「这对节点」。
                        valText = stringResource(Res.string.set_home_online_nodes, onlinePeerCount),
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_ACCESS) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    SettingsNavRow(
                        icon = Icons.Outlined.Notifications,
                        title = stringResource(Res.string.set_more_notif_title),
                        sub = stringResource(Res.string.set_notify_subtitle),
                        // 三个开关可能同时开着；只报其中一个（以前「仅@」优先）会让另一个
                        // 看起来"没生效"。两个都开时并列，一个都没开时报「全部提醒」。
                        // 文案先取出来再拼：`stringResource` 只能在可组合作用域里调，
                        // 别把它塞进非内联 lambda（编译期会拦，但那种改法也没法读）。
                        valText = listOfNotNull(
                            stringResource(Res.string.set_home_notify_mention_only)
                                .takeIf { settings.notifyMentionOnly },
                            stringResource(Res.string.set_home_notify_quiet)
                                .takeIf { settings.notifyQuietHours },
                        ).ifEmpty { listOf(stringResource(Res.string.set_home_notify_all)) }
                            .joinToString(" · "),
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_NOTIFY) },
                    )
                }
            }

            // 分组 2：外观与能力。「头像」行整行移除（用户裁决）：顶部
            // 资料卡 → 资料编辑页的头像分段控件第三档「上传图片」就是头像修改的
            // 入口，设置首页不必再开一扇重复的门。SETTINGS_PAGE_AVATAR 路由保留
            // （资料页的 onOpenAvatarPage 仍走它），SetAvatarPage 不因此变孤儿。
            SettingsGroupBlock(title = stringResource(Res.string.desk_nav_group_appear)) {
                Column {
                    SettingsNavRow(
                        icon = Icons.Outlined.DarkMode,
                        title = stringResource(Res.string.set_more_appearance_title),
                        sub = stringResource(Res.string.set_appear_subtitle),
                        valText = when (settings.themeMode) {
                            THEME_MODE_DARK -> stringResource(Res.string.set_theme_dark)
                            THEME_MODE_LIGHT -> stringResource(Res.string.set_theme_light)
                            else -> stringResource(Res.string.set_theme_system)
                        },
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_APPEAR) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    SettingsNavRow(
                        icon = Icons.Outlined.Security,
                        title = stringResource(Res.string.set_caps_title),
                        sub = stringResource(Res.string.set_caps_peer_visible),
                        valText = capsText,
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_CAPS) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    // 插件管理（原型 m-set-plugins，「外观与能力」组最后一行）。
                    // 值列来自控制面的真实读数；读不到时是「—」且副标题说明原因。
                    SettingsNavRow(
                        icon = Res.drawable.ic_grid,
                        title = stringResource(Res.string.set_plugins_title),
                        sub = pluginHomeTexts.first,
                        valText = pluginHomeTexts.second,
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_PLUGINS) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    // 定时任务（bot 派活）入口：与插件管理同组，icon 走主题色容器，
                    // 副标题直接说清「定时给 bot 派活」——打开这一页就知道能做什么。
                    // 这条路由此前只有常量、没有首页入口，是用户最初问的「界面入口」。
                    SettingsNavRow(
                        icon = Res.drawable.ic_clock_pending,
                        title = stringResource(Res.string.set_automation_entry_title),
                        sub = stringResource(Res.string.set_automation_entry_desc),
                        valText = null,
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_AUTOMATION) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    // 宿主授权（免批规则读撤，cap atr1）：补发现性 —— 原先唯一入口在
                    // 智能体工作区详情里两层深（真机走查的发现）。值列 = 可读宿主数，
                    // 与「接入与通道」行的在线节点数同一口径（不另编指标）。
                    SettingsNavRow(
                        icon = Icons.Outlined.VerifiedUser,
                        title = stringResource(Res.string.set_host_auth_title),
                        sub = stringResource(Res.string.set_host_auth_desc),
                        valText = stringResource(Res.string.set_home_host_auth_count, hostAuthPeerCount),
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_HOST_AUTH) },
                    )
                }
            }

            // 分组 3：数据与诊断
            SettingsGroupBlock(title = stringResource(Res.string.desk_nav_group_data)) {
                Column {
                    SettingsNavRow(
                        icon = Icons.Outlined.Folder,
                        title = stringResource(Res.string.set_more_data_title),
                        sub = stringResource(Res.string.set_data_subtitle),
                        valText = stringResource(Res.string.set_data_dir),
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_DATA) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    SettingsNavRow(
                        icon = Icons.Outlined.Info,
                        title = stringResource(Res.string.set_diag_title),
                        sub = stringResource(Res.string.set_diag_subtitle),
                        valText = stringResource(Res.string.set_home_online_nodes, onlinePeerCount),
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_DIAG) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(horizontal = LocalAppSpacing.current.lg))
                    SettingsNavRow(
                        // 「版本与更新」此前只有 when 分支、没有任何入口（死路由）：
                        // 这一行是它唯一的门。值列显示当前应用版本。
                        icon = Res.drawable.ic_refresh,
                        title = stringResource(Res.string.set_update_title),
                        sub = stringResource(Res.string.set_update_subtitle),
                        valText = appVersion,
                        onClick = { onOpenPage?.invoke(SETTINGS_PAGE_UPDATE) },
                    )
                }
            }

            Text(
                text = stringResource(Res.string.set_home_broadcast_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = LocalAppSpacing.current.xs, vertical = LocalAppSpacing.current.sm),
            )

        }
    }
}

/**
 * 首页「能力声明」这一行要显示的能力码，按开关**如实**给出。
 *
 * 以前这里写死 tw1 · mrec1：用户在能力声明子页把两个开关都关掉后，首页仍然宣称开着 ——
 * 界面在说假话。空列表表示一个都没声明，调用点据此显示「未声明」而不是画一个空串。
 * 顺序与 [com.kapp.tenon.domain.RelaySettings.caps] 的追加顺序一致（tw1 在前、mrec1 在后）。
 */
internal fun declaredCapabilityCodes(
    waitFrameCapability: Boolean,
    recordMessageCapability: Boolean,
): List<String> = buildList {
    if (waitFrameCapability) add("tw1")
    if (recordMessageCapability) add("mrec1")
}
