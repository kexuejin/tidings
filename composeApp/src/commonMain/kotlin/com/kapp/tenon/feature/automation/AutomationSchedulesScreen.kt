// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.automation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.kapp.tenon.feature.settings.Hint
import com.kapp.tenon.feature.settings.SettingRow
import com.kapp.tenon.feature.settings.SettingSwitchRow
import com.kapp.tenon.feature.settings.SettingsPageScaffold
import com.kapp.tenon.feature.settings.TagTone
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.sched_action_failed
import com.kapp.tenon.generated.resources.sched_cancel
import com.kapp.tenon.generated.resources.sched_delete
import com.kapp.tenon.generated.resources.sched_dismiss
import com.kapp.tenon.generated.resources.sched_edit
import com.kapp.tenon.generated.resources.sched_edit_title
import com.kapp.tenon.generated.resources.sched_empty_desc
import com.kapp.tenon.generated.resources.sched_empty_title
import com.kapp.tenon.generated.resources.sched_field_bot
import com.kapp.tenon.generated.resources.sched_field_conv
import com.kapp.tenon.generated.resources.sched_field_cron
import com.kapp.tenon.generated.resources.sched_field_enabled
import com.kapp.tenon.generated.resources.sched_field_name
import com.kapp.tenon.generated.resources.sched_field_policy
import com.kapp.tenon.generated.resources.sched_field_prompt
import com.kapp.tenon.generated.resources.sched_field_tz
import com.kapp.tenon.generated.resources.sched_hint_failclosed
import com.kapp.tenon.generated.resources.sched_last_run_never
import com.kapp.tenon.generated.resources.sched_loading
import com.kapp.tenon.generated.resources.sched_missed_runs
import com.kapp.tenon.generated.resources.sched_new
import com.kapp.tenon.generated.resources.sched_new_title
import com.kapp.tenon.generated.resources.sched_read_failed
import com.kapp.tenon.generated.resources.sched_retry
import com.kapp.tenon.generated.resources.sched_row_disabled
import com.kapp.tenon.generated.resources.sched_row_enabled
import com.kapp.tenon.generated.resources.sched_row_schedule
import com.kapp.tenon.generated.resources.sched_row_target
import com.kapp.tenon.generated.resources.sched_run_notran
import com.kapp.tenon.generated.resources.sched_run_ok
import com.kapp.tenon.generated.resources.sched_run_now
import com.kapp.tenon.generated.resources.sched_save
import com.kapp.tenon.generated.resources.sched_save_failed
import com.kapp.tenon.generated.resources.sched_save_ok
import com.kapp.tenon.generated.resources.sched_save_rejected
import com.kapp.tenon.generated.resources.sched_subtitle
import com.kapp.tenon.generated.resources.sched_title
import com.kapp.tenon.generated.resources.sched_unavailable_desc
import com.kapp.tenon.generated.resources.sched_unavailable_title
import com.kapp.tenon.generated.resources.sched_validation_cron
import com.kapp.tenon.generated.resources.sched_validation_policy
import com.kapp.tenon.generated.resources.sched_validation_required
import com.kapp.tenon.generated.resources.sched_validation_tz
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppButtonTone
import com.kapp.tenon.ui.components.AppTextButton
import com.kapp.tenon.ui.theme.LocalAppSpacing
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/**
 * 定时任务列表 + 新增/编辑（桌面/移动共用同一份内容，§2.6）。
 *
 * 「打开就知道做什么」：进来先看到「新建任务」按钮；空态给一条能点的出路；读失败给原因 +
 * 重试；每条任务直接给启停/立即运行/编辑/删除四个动作，运行与保存的回执如实显示成功或
 * 失败理由。默认不自动触发，UI 里唯一的派单口是「立即运行一次」。
 */
@Composable
fun AutomationSchedulesScreen(
    controller: AutomationController,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    var tasks by remember { mutableStateOf<List<AutomationTask>>(emptyList()) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<Notice?>(null) }
    var editing by remember { mutableStateOf<AutomationDraft?>(null) }
    var reloadEpoch by remember { mutableIntStateOf(0) }
    // 单飞：同一条任务的「立即运行」在途时按钮禁用，快速双击不再并发派两个 bot 任务。
    var runningIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    suspend fun refresh() {
        val result = controller.load()
        tasks = result.tasks
        loadError = result.error
        loaded = true
    }

    LaunchedEffect(controller, reloadEpoch) {
        if (controller.available) refresh()
    }

    if (editing != null) {
        AutomationTaskEditScreen(
            draft = editing!!,
            controller = controller,
            onCancel = { editing = null },
            onNotice = { notice = it },
            onSaved = {
                editing = null
                scope.launch { refresh() }
            },
            onBack = { editing = null },
            modifier = modifier,
        )
        return
    }

    SettingsPageScaffold(
        title = stringResource(Res.string.sched_title),
        subtitle = stringResource(Res.string.sched_subtitle),
        onBack = onBack,
        modifier = modifier,
        banner = notice?.let { n ->
            @Composable { AutomationNotice(n, onDismiss = { notice = null }) }
        },
    ) {
        if (!controller.available) {
            Text(stringResource(Res.string.sched_unavailable_title), style = MaterialTheme.typography.titleMedium)
            Text(
                stringResource(Res.string.sched_unavailable_desc),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            return@SettingsPageScaffold
        }

        val startNew: () -> Unit = {
            editing = AutomationDraft(
                timezone = controller.defaultTimezone(),
                missedFirePolicy = controller.missedFirePolicies().firstOrNull().orEmpty(),
            )
        }
        AppTextButton(text = stringResource(Res.string.sched_new), onClick = startNew)
        Hint(stringResource(Res.string.sched_hint_failclosed))

        when {
            !loaded -> Text(stringResource(Res.string.sched_loading), style = MaterialTheme.typography.bodySmall)
            loadError != null -> {
                Text(
                    stringResource(Res.string.sched_read_failed) + ": " + loadError,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
                AppTextButton(text = stringResource(Res.string.sched_retry), onClick = { reloadEpoch++ })
            }
            tasks.isEmpty() -> {
                Text(stringResource(Res.string.sched_empty_title), style = MaterialTheme.typography.titleSmall)
                Text(
                    stringResource(Res.string.sched_empty_desc),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AppTextButton(text = stringResource(Res.string.sched_new), onClick = startNew)
            }
            else -> tasks.forEach { task ->
                TaskCard(
                    task = task,
                    runInFlight = task.id in runningIds,
                    onEdit = { editing = draftOf(task) },
                    onDelete = {
                        scope.launch {
                            when (val r = controller.delete(task.id)) {
                                AutomationAction.Ok -> {
                                    notice = Notice.Saved
                                    refresh()
                                }
                                is AutomationAction.Failed -> notice = Notice.ActionFailed(r.reason)
                            }
                        }
                    },
                    onRun = {
                        if (task.id !in runningIds) {
                            runningIds = runningIds + task.id
                            scope.launch {
                                try {
                                    notice = when (val r = controller.runNow(task.id)) {
                                        is AutomationRunResult.Ran -> Notice.Ran(r.sessionId, r.status)
                                        is AutomationRunResult.NotRan -> Notice.NotRan(r.reason)
                                    }
                                    refresh()
                                } finally {
                                    runningIds = runningIds - task.id
                                }
                            }
                        }
                    },
                    onEnabledChange = { enabled ->
                        scope.launch {
                            when (val r = controller.setEnabled(task.id, enabled)) {
                                AutomationAction.Ok -> {
                                    notice = Notice.Saved
                                    refresh()
                                }
                                is AutomationAction.Failed -> notice = Notice.ActionFailed(r.reason)
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun TaskCard(
    task: AutomationTask,
    runInFlight: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    onRun: () -> Unit,
    onEnabledChange: (Boolean) -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(LocalAppSpacing.current.md)) {
            SettingRow(
                title = task.name,
                subtitle = stringResource(Res.string.sched_row_schedule, task.cron, task.timezone),
                badge = if (task.enabled) stringResource(Res.string.sched_row_enabled) else stringResource(Res.string.sched_row_disabled),
                badgeTone = if (task.enabled) TagTone.Ok else TagTone.Plain,
            ) {
                AppTextButton(text = stringResource(Res.string.sched_edit), onClick = onEdit, size = AppButtonSize.Small)
            }
            Text(
                stringResource(Res.string.sched_row_target, task.botPluginId, task.convId),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val last = task.lastRunAt?.toString() ?: stringResource(Res.string.sched_last_run_never)
            Text(last, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (task.missedRuns > 0) {
                Text(
                    stringResource(Res.string.sched_missed_runs, task.missedRuns),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            HorizontalDivider(modifier = Modifier.padding(vertical = LocalAppSpacing.current.sm))
            SettingSwitchRow(
                title = stringResource(Res.string.sched_field_enabled),
                checked = task.enabled,
                onCheckedChange = onEnabledChange,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.sm)) {
                AppTextButton(
                    text = stringResource(Res.string.sched_run_now),
                    onClick = onRun,
                    enabled = !runInFlight,
                    size = AppButtonSize.Small,
                )
                AppTextButton(
                    text = stringResource(Res.string.sched_delete),
                    onClick = onDelete,
                    size = AppButtonSize.Small,
                    tone = AppButtonTone.Danger,
                )
            }
        }
    }
}

/** 回执 typed 化：文案在组合作用域里解析，协程里只记事实，不在非组合上下文调 stringResource。 */
private sealed interface Notice {
    data object Saved : Notice
    data class Rejected(val reason: String) : Notice
    data class SaveFailed(val reason: String) : Notice
    data class ActionFailed(val reason: String) : Notice
    data class Ran(val sessionId: String, val status: String) : Notice
    data class NotRan(val reason: String) : Notice
}

@Composable
private fun Notice.text(): String = when (this) {
    Notice.Saved -> stringResource(Res.string.sched_save_ok)
    is Notice.Rejected -> stringResource(Res.string.sched_save_rejected, reason)
    is Notice.SaveFailed -> stringResource(Res.string.sched_save_failed, reason)
    is Notice.ActionFailed -> stringResource(Res.string.sched_action_failed, reason)
    is Notice.Ran -> stringResource(Res.string.sched_run_ok, sessionId, status)
    is Notice.NotRan -> stringResource(Res.string.sched_run_notran, reason)
}

@Composable
private fun AutomationNotice(notice: Notice, onDismiss: () -> Unit) {
    val success = notice is Notice.Saved || notice is Notice.Ran
    Surface(
        color = if (success) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.errorContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(LocalAppSpacing.current.md), verticalAlignment = Alignment.CenterVertically) {
            Text(
                notice.text(),
                style = MaterialTheme.typography.bodySmall,
                color = if (success) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.weight(1f),
            )
            AppTextButton(text = stringResource(Res.string.sched_dismiss), onClick = onDismiss, size = AppButtonSize.Small)
        }
    }
}

/** 编辑/新增表单：字段校验 fail-closed，非法时给出解析器/校验的真实理由。 */
@Composable
private fun AutomationTaskEditScreen(
    draft: AutomationDraft,
    controller: AutomationController,
    onCancel: () -> Unit,
    onNotice: (Notice) -> Unit,
    onSaved: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var name by remember(draft.id) { mutableStateOf(draft.name) }
    var cron by remember(draft.id) { mutableStateOf(draft.cron) }
    var timezone by remember(draft.id) { mutableStateOf(draft.timezone.ifEmpty { controller.defaultTimezone() }) }
    var policy by remember(draft.id) { mutableStateOf(draft.missedFirePolicy.ifEmpty { controller.missedFirePolicies().firstOrNull().orEmpty() }) }
    var bot by remember(draft.id) { mutableStateOf(draft.botPluginId) }
    var prompt by remember(draft.id) { mutableStateOf(draft.prompt) }
    var conv by remember(draft.id) { mutableStateOf(draft.convId) }
    var enabled by remember(draft.id) { mutableStateOf(draft.enabled) }
    var error by remember(draft.id) { mutableStateOf<String?>(null) }
    // 单飞：保存按钮在 controller.save 在途时禁用；失败时留在表单上，不丢用户填的内容。
    var saving by remember(draft.id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    // 校验文案要在组合作用域解析；校验动作本身返回理由串，交给下面的 error 状态显示。
    val requiredText = stringResource(Res.string.sched_validation_required)
    val cronErrorText = stringResource(Res.string.sched_validation_cron)
    val tzErrorText = stringResource(Res.string.sched_validation_tz)
    val policyErrorText = stringResource(Res.string.sched_validation_policy)

    fun validate(): String? {
        if (name.isBlank() || cron.isBlank() || bot.isBlank() || prompt.isBlank() || conv.isBlank()) {
            return requiredText
        }
        controller.validateCron(cron)?.let { return cronErrorText + ": " + it }
        controller.validateTimezone(timezone)?.let { return tzErrorText + ": " + it }
        if (policy !in controller.missedFirePolicies()) {
            return policyErrorText + ": " + policy
        }
        return null
    }

    SettingsPageScaffold(
        title = if (draft.id == null) stringResource(Res.string.sched_new_title) else stringResource(Res.string.sched_edit_title),
        subtitle = stringResource(Res.string.sched_subtitle),
        onBack = onBack,
        modifier = modifier,
    ) {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(Res.string.sched_field_name)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = cron,
            onValueChange = { cron = it },
            label = { Text(stringResource(Res.string.sched_field_cron)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = timezone,
            onValueChange = { timezone = it },
            label = { Text(stringResource(Res.string.sched_field_tz)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = policy,
            onValueChange = { policy = it },
            label = { Text(stringResource(Res.string.sched_field_policy)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = bot,
            onValueChange = { bot = it },
            label = { Text(stringResource(Res.string.sched_field_bot)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = conv,
            onValueChange = { conv = it },
            label = { Text(stringResource(Res.string.sched_field_conv)) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = prompt,
            onValueChange = { prompt = it },
            label = { Text(stringResource(Res.string.sched_field_prompt)) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 3,
        )
        SettingSwitchRow(
            title = stringResource(Res.string.sched_field_enabled),
            checked = enabled,
            onCheckedChange = { enabled = it },
        )
        error?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(LocalAppSpacing.current.sm)) {
            AppTextButton(
                text = stringResource(Res.string.sched_save),
                onClick = {
                    if (saving) return@AppTextButton
                    val reason = validate()
                    if (reason != null) {
                        error = reason
                        return@AppTextButton
                    }
                    error = null
                    // 先占住单飞标志再 launch：同一帧的第二次点击进不来，不会生成两条不同 id 任务。
                    saving = true
                    scope.launch {
                        try {
                            when (val result = controller.save(
                                AutomationDraft(
                                    id = draft.id,
                                    name = name.trim(),
                                    cron = cron.trim(),
                                    timezone = timezone.trim(),
                                    enabled = enabled,
                                    missedFirePolicy = policy.trim(),
                                    botPluginId = bot.trim(),
                                    prompt = prompt.trim(),
                                    convId = conv.trim(),
                                ),
                            )) {
                                is AutomationSave.Ok -> {
                                    onNotice(Notice.Saved)
                                    onSaved()
                                }
                                is AutomationSave.Rejected -> error = result.reason
                                is AutomationSave.Failed -> error = result.reason
                            }
                        } finally {
                            saving = false
                        }
                    }
                },
                enabled = !saving,
            )
            AppTextButton(text = stringResource(Res.string.sched_cancel), onClick = onCancel)
        }
        Spacer(Modifier.height(LocalAppSpacing.current.lg))
        Text(
            stringResource(Res.string.sched_hint_failclosed),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

private fun draftOf(task: AutomationTask) = AutomationDraft(
    id = task.id,
    name = task.name,
    cron = task.cron,
    timezone = task.timezone,
    enabled = task.enabled,
    missedFirePolicy = task.missedFirePolicy,
    botPluginId = task.botPluginId,
    prompt = task.prompt,
    convId = task.convId,
)
