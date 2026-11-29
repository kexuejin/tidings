// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.kapp.tenon.bothost.BotAutomationDraft
import com.kapp.tenon.bothost.BotAutomationRule
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.desktop.hosting.DesktopBotHostBridge
import com.kapp.tenon.domain.model.RegisteredBotUi
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.bot_auto_cancel
import com.kapp.tenon.generated.resources.bot_auto_conv_dm
import com.kapp.tenon.generated.resources.bot_auto_delete
import com.kapp.tenon.generated.resources.bot_auto_edit
import com.kapp.tenon.generated.resources.bot_auto_empty_desc
import com.kapp.tenon.generated.resources.bot_auto_empty_title
import com.kapp.tenon.generated.resources.bot_auto_field_bot
import com.kapp.tenon.generated.resources.bot_auto_field_bot_empty
import com.kapp.tenon.generated.resources.bot_auto_field_conv
import com.kapp.tenon.generated.resources.bot_auto_field_cron
import com.kapp.tenon.generated.resources.bot_auto_field_interval_mins
import com.kapp.tenon.generated.resources.bot_auto_field_name
import com.kapp.tenon.generated.resources.bot_auto_field_name_hint
import com.kapp.tenon.generated.resources.bot_auto_field_prompt
import com.kapp.tenon.generated.resources.bot_auto_field_prompt_hint
import com.kapp.tenon.generated.resources.bot_auto_field_sched_type
import com.kapp.tenon.generated.resources.bot_auto_field_time
import com.kapp.tenon.generated.resources.bot_auto_form_create_title
import com.kapp.tenon.generated.resources.bot_auto_form_edit_title
import com.kapp.tenon.generated.resources.bot_auto_list_title
import com.kapp.tenon.generated.resources.bot_auto_meta_next
import com.kapp.tenon.generated.resources.bot_auto_meta_runs
import com.kapp.tenon.generated.resources.bot_auto_new_action
import com.kapp.tenon.generated.resources.bot_auto_preset_bug_desc
import com.kapp.tenon.generated.resources.bot_auto_preset_bug_prompt
import com.kapp.tenon.generated.resources.bot_auto_preset_bug_title
import com.kapp.tenon.generated.resources.bot_auto_preset_req_desc
import com.kapp.tenon.generated.resources.bot_auto_preset_req_prompt
import com.kapp.tenon.generated.resources.bot_auto_preset_req_title
import com.kapp.tenon.generated.resources.bot_auto_preset_rss_desc
import com.kapp.tenon.generated.resources.bot_auto_preset_rss_title
import com.kapp.tenon.generated.resources.bot_auto_preset_sec_desc
import com.kapp.tenon.generated.resources.bot_auto_preset_sec_prompt
import com.kapp.tenon.generated.resources.bot_auto_preset_sec_title
import com.kapp.tenon.generated.resources.bot_auto_preset_use
import com.kapp.tenon.generated.resources.bot_auto_presets_title
import com.kapp.tenon.generated.resources.bot_auto_run_now
import com.kapp.tenon.generated.resources.bot_auto_save
import com.kapp.tenon.generated.resources.bot_auto_sched_cron
import com.kapp.tenon.generated.resources.bot_auto_sched_daily
import com.kapp.tenon.generated.resources.bot_auto_sched_fmt_daily
import com.kapp.tenon.generated.resources.bot_auto_sched_fmt_interval
import com.kapp.tenon.generated.resources.bot_auto_sched_fmt_weekdays
import com.kapp.tenon.generated.resources.bot_auto_sched_interval
import com.kapp.tenon.generated.resources.bot_auto_sched_weekdays
import com.kapp.tenon.generated.resources.bot_auto_status_enabled
import com.kapp.tenon.generated.resources.bot_auto_status_dispatched
import com.kapp.tenon.generated.resources.bot_auto_status_error
import com.kapp.tenon.generated.resources.bot_auto_status_paused
import com.kapp.tenon.generated.resources.bot_auto_status_running
import com.kapp.tenon.generated.resources.bot_auto_subtitle
import com.kapp.tenon.generated.resources.bot_auto_toast_dispatched
import com.kapp.tenon.generated.resources.bot_auto_toast_saved
import com.kapp.tenon.generated.resources.desktop_view_automation
import com.kapp.tenon.generated.resources.ic_chevd
import com.kapp.tenon.generated.resources.ic_clock_pending
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppButtonTone
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.components.AppSwitch
import com.kapp.tenon.ui.components.AppTextButton
import com.kapp.tenon.ui.components.PeerAvatar
import com.kapp.tenon.ui.components.PressableSurface
import com.kapp.tenon.ui.theme.ComponentSizes
import com.kapp.tenon.ui.theme.IconSizes
import com.kapp.tenon.ui.theme.LocalAppSpacing
import com.kapp.tenon.ui.theme.LocalCardShape
import com.kapp.tenon.ui.theme.ShapeRoles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private data class AutomationPresetSpec(
    val id: String,
    val title: String,
    val desc: String,
    val scheduleType: String,
    val intervalMinutes: Int,
    val timeOfDay: String,
    val cron: String,
    val preferredBotIds: List<String>,
    val prompt: String,
)

private val AUTO_TIME_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("MM/dd HH:mm")

private fun formatAutomationTime(epochMs: Long?): String {
    if (epochMs == null || epochMs <= 0L) return "—"
    return runCatching {
        Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()).format(AUTO_TIME_FMT)
    }.getOrDefault("—")
}

/**
 * Platform-level primary sidebar view (`自动化`) powered by `:bot-host`'s [com.kapp.tenon.bothost.BotAutomationScheduler].
 *
 * Works uniformly across ALL registered bots (team-bot roles, rss-bot, or custom external bots)
 * and dispatches scheduled prompts/commands into any selected IM group or 1:1 bot DM.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DesktopAutomationPane(
    bridge: DesktopBotHostBridge?,
    registeredBots: List<RegisteredBotUi>,
    groups: List<GroupMeta>,
    avatarCache: Map<String, ByteArray>,
    modifier: Modifier = Modifier,
) {
    if (bridge == null) return
    val spacing = LocalAppSpacing.current
    val scope = rememberCoroutineScope()

    var rev by remember(bridge) { mutableIntStateOf(0) }
    var rules by remember(bridge) { mutableStateOf(bridge.scheduler.listRules()) }
    var editingDraft by remember(bridge) { mutableStateOf<BotAutomationDraft?>(null) }
    var noticeText by remember(bridge) { mutableStateOf<String?>(null) }
    var errorText by remember(bridge) { mutableStateOf<String?>(null) }

    DisposableEffect(bridge) {
        val handle = bridge.scheduler.addChangeListener { rev += 1 }
        onDispose { handle.close() }
    }
    LaunchedEffect(bridge, rev) {
        rules = withContext(Dispatchers.IO) { bridge.scheduler.listRules() }
    }

    val savedToast = stringResource(Res.string.bot_auto_toast_saved)
    val dispatchedToast = stringResource(Res.string.bot_auto_toast_dispatched)
    val dmLabel = stringResource(Res.string.bot_auto_conv_dm)
    val botById = remember(registeredBots) { registeredBots.associateBy { it.botId.lowercase() } }
    val groupByConvId = remember(groups) { groups.associateBy { "group:${it.groupId}" } }

    val presets = listOf(
        AutomationPresetSpec(
            id = "bug-fix",
            title = stringResource(Res.string.bot_auto_preset_bug_title),
            desc = stringResource(Res.string.bot_auto_preset_bug_desc),
            scheduleType = "interval",
            intervalMinutes = 60,
            timeOfDay = "09:30",
            cron = "0 * * * *",
            preferredBotIds = listOf("chief", "triage", "coder", "dev"),
            prompt = stringResource(Res.string.bot_auto_preset_bug_prompt),
        ),
        AutomationPresetSpec(
            id = "req-analysis",
            title = stringResource(Res.string.bot_auto_preset_req_title),
            desc = stringResource(Res.string.bot_auto_preset_req_desc),
            scheduleType = "weekdays",
            intervalMinutes = 1440,
            timeOfDay = "09:30",
            cron = "30 9 * * 1-5",
            preferredBotIds = listOf("pm", "chief", "dev"),
            prompt = stringResource(Res.string.bot_auto_preset_req_prompt),
        ),
        AutomationPresetSpec(
            id = "daily-sec",
            title = stringResource(Res.string.bot_auto_preset_sec_title),
            desc = stringResource(Res.string.bot_auto_preset_sec_desc),
            scheduleType = "daily",
            intervalMinutes = 1440,
            timeOfDay = "09:00",
            cron = "0 9 * * *",
            preferredBotIds = listOf("reviewer", "chief", "ops"),
            prompt = stringResource(Res.string.bot_auto_preset_sec_prompt),
        ),
        AutomationPresetSpec(
            id = "rss-digest",
            title = stringResource(Res.string.bot_auto_preset_rss_title),
            desc = stringResource(Res.string.bot_auto_preset_rss_desc),
            scheduleType = "daily",
            intervalMinutes = 1440,
            timeOfDay = "08:30",
            cron = "30 8 * * *",
            preferredBotIds = listOf("rss"),
            prompt = "/latest",
        ),
    )

    fun defaultTargetBotId(preferred: List<String> = emptyList()): String {
        for (id in preferred) {
            botById[id]?.let { return it.botId }
        }
        return registeredBots.firstOrNull { it.botId != "guide" }?.botId
            ?: registeredBots.firstOrNull()?.botId
            ?: ""
    }

    fun defaultGroupConvFor(botId: String): String {
        val seated = groups.firstOrNull { g ->
            g.virtualAgents.orEmpty().any { it.agentId.equals(botId, ignoreCase = true) }
        }
        return seated?.let { "group:${it.groupId}" }
            ?: groups.firstOrNull()?.let { "group:${it.groupId}" }
            ?: ""
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
    ) {
        // Clean single-row platform header
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = spacing.lg, vertical = spacing.md10),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f),
                ) {
                    Surface(
                        shape = ShapeRoles.Avatar,
                        color = MaterialTheme.colorScheme.primaryContainer,
                        modifier = Modifier.size(ComponentSizes.MessageAvatarPhone),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                painter = painterResource(Res.drawable.ic_clock_pending),
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onPrimaryContainer,
                                modifier = Modifier.size(IconSizes.Inline),
                            )
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                        Text(
                            text = stringResource(Res.string.desktop_view_automation),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = stringResource(Res.string.bot_auto_subtitle),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                AppButton(
                    text = stringResource(Res.string.bot_auto_new_action),
                    onClick = {
                        errorText = null
                        noticeText = null
                        val botId = defaultTargetBotId()
                        editingDraft = BotAutomationDraft(
                            name = "",
                            enabled = true,
                            scheduleType = "weekdays",
                            intervalMinutes = 60,
                            timeOfDay = "09:30",
                            cron = "30 9 * * 1-5",
                            targetBotId = botId,
                            conversationId = defaultGroupConvFor(botId),
                            prompt = "",
                        )
                    },
                    size = AppButtonSize.Compact,
                )
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = spacing.xl, vertical = spacing.lg),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = ComponentSizes.EmptyGlyphCircle * 18)
                    .fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(spacing.lg),
            ) {
                if (!errorText.isNullOrBlank()) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = LocalCardShape.current,
                        color = MaterialTheme.colorScheme.errorContainer,
                    ) {
                        Text(
                            text = errorText.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                        )
                    }
                } else if (!noticeText.isNullOrBlank()) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = LocalCardShape.current,
                        color = MaterialTheme.colorScheme.primaryContainer,
                    ) {
                        Text(
                            text = noticeText.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.sm),
                        )
                    }
                }

                val activeDraft = editingDraft
                if (activeDraft != null) {
                    AutomationEditorCard(
                        initial = activeDraft,
                        registeredBots = registeredBots,
                        groups = groups,
                        dmLabel = dmLabel,
                        onCancel = {
                            editingDraft = null
                            errorText = null
                        },
                        onSave = { nextDraft ->
                            scope.launch {
                                errorText = null
                                val outcome = withContext(Dispatchers.IO) {
                                    runCatching { bridge.scheduler.upsertRule(nextDraft) }
                                }
                                outcome.onSuccess {
                                    editingDraft = null
                                    noticeText = savedToast
                                }.onFailure { err ->
                                    errorText = err.message ?: err::class.simpleName
                                }
                            }
                        },
                    )
                } else {
                    // Quick cross-bot presets
                    Column(verticalArrangement = Arrangement.spacedBy(spacing.sm)) {
                        Text(
                            text = stringResource(Res.string.bot_auto_presets_title),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        presets.chunked(2).forEach { pair ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(spacing.md),
                            ) {
                                for (preset in pair) {
                                    Surface(
                                        modifier = Modifier.weight(1f),
                                        shape = LocalCardShape.current,
                                        color = MaterialTheme.colorScheme.surface,
                                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(spacing.md),
                                            verticalArrangement = Arrangement.spacedBy(spacing.sm),
                                        ) {
                                            Text(
                                                text = preset.title,
                                                style = MaterialTheme.typography.titleSmall,
                                                fontWeight = FontWeight.SemiBold,
                                                color = MaterialTheme.colorScheme.onSurface,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = preset.desc,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            AppOutlinedButton(
                                                text = stringResource(Res.string.bot_auto_preset_use),
                                                onClick = {
                                                    errorText = null
                                                    noticeText = null
                                                    val botId = defaultTargetBotId(preset.preferredBotIds)
                                                    if (botId.isBlank()) {
                                                        editingDraft = BotAutomationDraft(
                                                            name = preset.title,
                                                            enabled = true,
                                                            scheduleType = preset.scheduleType,
                                                            intervalMinutes = preset.intervalMinutes,
                                                            timeOfDay = preset.timeOfDay,
                                                            cron = preset.cron,
                                                            targetBotId = "",
                                                            conversationId = "",
                                                            prompt = preset.prompt,
                                                        )
                                                    } else {
                                                        scope.launch {
                                                            val res = withContext(Dispatchers.IO) {
                                                                runCatching {
                                                                    bridge.scheduler.upsertRule(
                                                                        BotAutomationDraft(
                                                                            name = preset.title,
                                                                            enabled = true,
                                                                            scheduleType = preset.scheduleType,
                                                                            intervalMinutes = preset.intervalMinutes,
                                                                            timeOfDay = preset.timeOfDay,
                                                                            cron = preset.cron,
                                                                            targetBotId = botId,
                                                                            conversationId = defaultGroupConvFor(botId),
                                                                            prompt = preset.prompt,
                                                                        ),
                                                                    )
                                                                }
                                                            }
                                                            res.onSuccess { noticeText = savedToast }
                                                                .onFailure { errorText = it.message }
                                                        }
                                                    }
                                                },
                                                size = AppButtonSize.Compact,
                                            )
                                        }
                                    }
                                }
                                if (pair.size == 1) {
                                    Box(modifier = Modifier.weight(1f))
                                }
                            }
                        }
                    }

                    // Configured automation rules list
                    Column(verticalArrangement = Arrangement.spacedBy(spacing.sm)) {
                        Text(
                            text = stringResource(Res.string.bot_auto_list_title, rules.size),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (rules.isEmpty()) {
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                shape = LocalCardShape.current,
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(Dp.Hairline, MaterialTheme.colorScheme.outlineVariant),
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(spacing.xl),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                                ) {
                                    Text(
                                        text = stringResource(Res.string.bot_auto_empty_title),
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    Text(
                                        text = stringResource(Res.string.bot_auto_empty_desc),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        } else {
                            rules.forEach { rule ->
                                val bot = botById[rule.targetBotId.lowercase()]
                                val groupLabel = groupByConvId[rule.conversationId]?.name ?: dmLabel
                                AutomationRuleCard(
                                    rule = rule,
                                    bot = bot,
                                    avatarBytes = bot?.avatarHash?.let { avatarCache[it] },
                                    conversationLabel = groupLabel,
                                    onRunNow = {
                                        errorText = null
                                        noticeText = dispatchedToast
                                        scope.launch {
                                            val outcome = withContext(Dispatchers.IO) {
                                                bridge.scheduler.runNow(rule.id, "manual")
                                            }
                                            if (!outcome.ok) {
                                                errorText = outcome.detail
                                                noticeText = null
                                            }
                                        }
                                    },
                                    onToggleEnabled = { next ->
                                        scope.launch {
                                            withContext(Dispatchers.IO) {
                                                bridge.scheduler.setEnabled(rule.id, next)
                                            }
                                        }
                                    },
                                    onEdit = {
                                        errorText = null
                                        noticeText = null
                                        editingDraft = BotAutomationDraft(
                                            id = rule.id,
                                            name = rule.name,
                                            enabled = rule.enabled,
                                            scheduleType = rule.scheduleType,
                                            intervalMinutes = rule.intervalMinutes,
                                            timeOfDay = rule.timeOfDay,
                                            cron = rule.cron,
                                            targetBotId = rule.targetBotId,
                                            conversationId = rule.conversationId,
                                            prompt = rule.prompt,
                                        )
                                    },
                                    onDelete = {
                                        scope.launch {
                                            withContext(Dispatchers.IO) {
                                                bridge.scheduler.deleteRule(rule.id)
                                            }
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun scheduleSummaryText(rule: BotAutomationRule): String = when (rule.scheduleType) {
    "daily" -> stringResource(Res.string.bot_auto_sched_fmt_daily, rule.timeOfDay)
    "weekdays" -> stringResource(Res.string.bot_auto_sched_fmt_weekdays, rule.timeOfDay)
    "cron" -> "Cron ${rule.cron}"
    else -> stringResource(Res.string.bot_auto_sched_fmt_interval, rule.intervalMinutes)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AutomationRuleCard(
    rule: BotAutomationRule,
    bot: RegisteredBotUi?,
    avatarBytes: ByteArray?,
    conversationLabel: String,
    onRunNow: () -> Unit,
    onToggleEnabled: (Boolean) -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val spacing = LocalAppSpacing.current
    val isRunning = rule.lastStatus == "running"
    val (badgeText, badgeBg, badgeFg) = when {
        isRunning -> Triple(
            stringResource(Res.string.bot_auto_status_running),
            MaterialTheme.colorScheme.secondaryContainer,
            MaterialTheme.colorScheme.onSecondaryContainer,
        )
        rule.lastStatus == "error" -> Triple(
            stringResource(Res.string.bot_auto_status_error),
            MaterialTheme.colorScheme.errorContainer,
            MaterialTheme.colorScheme.onErrorContainer,
        )
        // webhook 2xx 只证明已投递，不是任务成功 —— 不把它显示成「成功」。
        rule.lastStatus == "dispatched" -> Triple(
            stringResource(Res.string.bot_auto_status_dispatched),
            MaterialTheme.colorScheme.tertiaryContainer,
            MaterialTheme.colorScheme.onTertiaryContainer,
        )
        rule.enabled -> Triple(
            stringResource(Res.string.bot_auto_status_enabled),
            MaterialTheme.colorScheme.primaryContainer,
            MaterialTheme.colorScheme.onPrimaryContainer,
        )
        else -> Triple(
            stringResource(Res.string.bot_auto_status_paused),
            MaterialTheme.colorScheme.surfaceContainerHighest,
            MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = LocalCardShape.current,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(spacing.lg),
            verticalArrangement = Arrangement.spacedBy(spacing.sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f),
                ) {
                    PeerAvatar(
                        name = bot?.displayName ?: rule.targetBotId,
                        isAgent = true,
                        size = ComponentSizes.MessageAvatarPhone,
                        avatar = bot?.avatar?.takeIf { it >= 0 },
                        avatarBytes = avatarBytes,
                        shape = ShapeRoles.Avatar,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(spacing.xxs)) {
                        Text(
                            text = rule.name,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "${scheduleSummaryText(rule)} · ${bot?.displayName ?: rule.targetBotId} · $conversationLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(shape = CircleShape, color = badgeBg) {
                        Text(
                            text = badgeText,
                            style = MaterialTheme.typography.labelSmall,
                            color = badgeFg,
                            modifier = Modifier.padding(horizontal = spacing.sm, vertical = spacing.xxs),
                        )
                    }
                    AppSwitch(
                        checked = rule.enabled,
                        onCheckedChange = onToggleEnabled,
                    )
                }
            }

            Text(
                text = rule.prompt,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                    verticalArrangement = Arrangement.spacedBy(spacing.xs),
                ) {
                    Text(
                        text = stringResource(
                            Res.string.bot_auto_meta_next,
                            if (rule.enabled) formatAutomationTime(rule.nextRunAt) else "—",
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = stringResource(Res.string.bot_auto_meta_runs, rule.runCount),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (rule.lastSummary.isNotBlank()) {
                        Text(
                            text = rule.lastSummary,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AppButton(
                        text = stringResource(Res.string.bot_auto_run_now),
                        onClick = onRunNow,
                        enabled = !isRunning,
                        size = AppButtonSize.Compact,
                    )
                    AppOutlinedButton(
                        text = stringResource(Res.string.bot_auto_edit),
                        onClick = onEdit,
                        size = AppButtonSize.Compact,
                    )
                    AppTextButton(
                        text = stringResource(Res.string.bot_auto_delete),
                        onClick = onDelete,
                        tone = AppButtonTone.Danger,
                        size = AppButtonSize.Small,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AutomationEditorCard(
    initial: BotAutomationDraft,
    registeredBots: List<RegisteredBotUi>,
    groups: List<GroupMeta>,
    dmLabel: String,
    onCancel: () -> Unit,
    onSave: (BotAutomationDraft) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    var name by remember(initial) { mutableStateOf(initial.name) }
    var targetBotId by remember(initial) { mutableStateOf(initial.targetBotId) }
    var conversationId by remember(initial) { mutableStateOf(initial.conversationId) }
    var scheduleType by remember(initial) { mutableStateOf(initial.scheduleType) }
    var intervalText by remember(initial) { mutableStateOf(initial.intervalMinutes.toString()) }
    var timeOfDay by remember(initial) { mutableStateOf(initial.timeOfDay) }
    var cron by remember(initial) { mutableStateOf(initial.cron) }
    var prompt by remember(initial) { mutableStateOf(initial.prompt) }
    var enabled by remember(initial) { mutableStateOf(initial.enabled) }

    var botMenuOpen by remember { mutableStateOf(false) }
    var convMenuOpen by remember { mutableStateOf(false) }

    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Surface(
            modifier = Modifier
                .widthIn(max = ComponentSizes.EmptyGlyphCircle * 10)
                .fillMaxWidth(),
            shape = LocalCardShape.current,
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                modifier = Modifier.padding(spacing.lg),
                verticalArrangement = Arrangement.spacedBy(spacing.md),
            ) {
                Text(
                    text = stringResource(
                        if (initial.id == null) Res.string.bot_auto_form_create_title else Res.string.bot_auto_form_edit_title,
                    ),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )

                AutoTextField(
                    label = stringResource(Res.string.bot_auto_field_name),
                    value = name,
                    placeholder = stringResource(Res.string.bot_auto_field_name_hint),
                    onValueChange = { name = it },
                )

                // Target Bot & Conversation selectors
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(spacing.md),
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        Text(
                            text = stringResource(Res.string.bot_auto_field_bot),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        val selectedBotLabel = registeredBots
                            .firstOrNull { it.botId.equals(targetBotId, ignoreCase = true) }
                            ?.displayName
                            ?: targetBotId.ifBlank { stringResource(Res.string.bot_auto_field_bot_empty) }
                        Box {
                            AutoDropdownTrigger(
                                label = selectedBotLabel,
                                onClick = { if (registeredBots.isNotEmpty()) botMenuOpen = true },
                            )
                            DropdownMenu(
                                expanded = botMenuOpen,
                                onDismissRequest = { botMenuOpen = false },
                            ) {
                                for (bot in registeredBots) {
                                    DropdownMenuItem(
                                        text = { Text("${bot.displayName} (${bot.pluginId ?: bot.botId})") },
                                        onClick = {
                                            targetBotId = bot.botId
                                            botMenuOpen = false
                                        },
                                    )
                                }
                            }
                        }
                    }

                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        Text(
                            text = stringResource(Res.string.bot_auto_field_conv),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        val selectedConvLabel = groups
                            .firstOrNull { "group:${it.groupId}" == conversationId }
                            ?.name
                            ?: dmLabel
                        Box {
                            AutoDropdownTrigger(
                                label = selectedConvLabel,
                                onClick = { convMenuOpen = true },
                            )
                            DropdownMenu(
                                expanded = convMenuOpen,
                                onDismissRequest = { convMenuOpen = false },
                            ) {
                                DropdownMenuItem(
                                    text = { Text(dmLabel) },
                                    onClick = {
                                        conversationId = ""
                                        convMenuOpen = false
                                    },
                                )
                                for (g in groups) {
                                    DropdownMenuItem(
                                        text = { Text(g.name) },
                                        onClick = {
                                            conversationId = "group:${g.groupId}"
                                            convMenuOpen = false
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                // Schedule type selector
                Column(verticalArrangement = Arrangement.spacedBy(spacing.xs)) {
                    Text(
                        text = stringResource(Res.string.bot_auto_field_sched_type),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    val schedOptions = listOf(
                        "interval" to stringResource(Res.string.bot_auto_sched_interval),
                        "daily" to stringResource(Res.string.bot_auto_sched_daily),
                        "weekdays" to stringResource(Res.string.bot_auto_sched_weekdays),
                        "cron" to stringResource(Res.string.bot_auto_sched_cron),
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(spacing.xs),
                        verticalArrangement = Arrangement.spacedBy(spacing.xs),
                    ) {
                        for ((key, lbl) in schedOptions) {
                            val selected = scheduleType == key
                            PressableSurface(
                                onClick = { scheduleType = key },
                                shape = MaterialTheme.shapes.small,
                                color = if (selected) {
                                    MaterialTheme.colorScheme.primaryContainer
                                } else {
                                    MaterialTheme.colorScheme.surfaceContainerLow
                                },
                            ) {
                                Text(
                                    text = lbl,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) {
                                        MaterialTheme.colorScheme.onPrimaryContainer
                                    } else {
                                        MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                    modifier = Modifier.padding(horizontal = spacing.md, vertical = spacing.xs),
                                )
                            }
                        }
                    }
                }

                when (scheduleType) {
                    "interval" -> AutoTextField(
                        label = stringResource(Res.string.bot_auto_field_interval_mins),
                        value = intervalText,
                        placeholder = "60",
                        onValueChange = { intervalText = it.filter(Char::isDigit) },
                    )
                    "daily", "weekdays" -> AutoTextField(
                        label = stringResource(Res.string.bot_auto_field_time),
                        value = timeOfDay,
                        placeholder = "09:30",
                        onValueChange = { timeOfDay = it },
                    )
                    else -> AutoTextField(
                        label = stringResource(Res.string.bot_auto_field_cron),
                        value = cron,
                        placeholder = "0 9 * * 1-5",
                        onValueChange = { cron = it },
                    )
                }

                AutoTextField(
                    label = stringResource(Res.string.bot_auto_field_prompt),
                    value = prompt,
                    placeholder = stringResource(Res.string.bot_auto_field_prompt_hint),
                    multiline = true,
                    onValueChange = { prompt = it },
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AppSwitch(checked = enabled, onCheckedChange = { enabled = it })
                    Row(horizontalArrangement = Arrangement.spacedBy(spacing.sm)) {
                        AppOutlinedButton(
                            text = stringResource(Res.string.bot_auto_cancel),
                            onClick = onCancel,
                            size = AppButtonSize.Compact,
                        )
                        AppButton(
                            text = stringResource(Res.string.bot_auto_save),
                            onClick = {
                                onSave(
                                    BotAutomationDraft(
                                        id = initial.id,
                                        name = name,
                                        enabled = enabled,
                                        scheduleType = scheduleType,
                                        intervalMinutes = intervalText.toIntOrNull() ?: 60,
                                        timeOfDay = timeOfDay,
                                        cron = cron,
                                        targetBotId = targetBotId,
                                        conversationId = conversationId,
                                        prompt = prompt,
                                    ),
                                )
                            },
                            size = AppButtonSize.Compact,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AutoDropdownTrigger(
    label: String,
    onClick: () -> Unit,
) {
    val spacing = LocalAppSpacing.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLowest, MaterialTheme.shapes.small)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, MaterialTheme.shapes.small)
            .clickable(onClick = onClick)
            .padding(horizontal = spacing.md, vertical = spacing.sm),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Icon(
            painter = painterResource(Res.drawable.ic_chevd),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(IconSizes.Inline),
        )
    }
}

@Composable
private fun AutoTextField(
    label: String,
    value: String,
    placeholder: String,
    multiline: Boolean = false,
    onValueChange: (String) -> Unit,
) {
    val spacing = LocalAppSpacing.current
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(spacing.xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = !multiline,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            modifier = Modifier
                .fillMaxWidth()
                .then(if (multiline) Modifier.heightIn(min = ComponentSizes.EmptyGlyphCircle * 2) else Modifier)
                .background(MaterialTheme.colorScheme.surfaceContainerLowest, MaterialTheme.shapes.small)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, MaterialTheme.shapes.small)
                .padding(horizontal = spacing.md, vertical = spacing.sm),
            decorationBox = { inner ->
                Box(contentAlignment = if (multiline) Alignment.TopStart else Alignment.CenterStart) {
                    if (value.isEmpty()) {
                        Text(
                            text = placeholder,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
                        )
                    }
                    inner()
                }
            },
        )
    }
}
