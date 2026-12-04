// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import com.kapp.tenon.domain.RemoteRelayProblem
import com.kapp.tenon.domain.RemoteRelayStatus
import com.kapp.tenon.domain.normalizeRemoteRelayUrl
import com.kapp.tenon.domain.parseRemoteRelayDraft
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.ic_link
import com.kapp.tenon.generated.resources.set_relay_card_desc
import com.kapp.tenon.generated.resources.set_relay_card_title
import com.kapp.tenon.generated.resources.set_relay_clear
import com.kapp.tenon.generated.resources.set_relay_empty
import com.kapp.tenon.generated.resources.set_relay_fact_node
import com.kapp.tenon.generated.resources.set_relay_fact_token
import com.kapp.tenon.generated.resources.set_relay_fact_url
import com.kapp.tenon.generated.resources.set_relay_field_token
import com.kapp.tenon.generated.resources.set_relay_field_url
import com.kapp.tenon.generated.resources.set_relay_paste_action
import com.kapp.tenon.generated.resources.set_relay_paste_bad
import com.kapp.tenon.generated.resources.set_relay_paste_label
import com.kapp.tenon.generated.resources.set_relay_problem_no_http
import com.kapp.tenon.generated.resources.set_relay_save
import com.kapp.tenon.generated.resources.set_relay_saved
import com.kapp.tenon.generated.resources.set_relay_status_offline
import com.kapp.tenon.generated.resources.set_relay_status_online
import com.kapp.tenon.generated.resources.set_relay_token_none
import com.kapp.tenon.generated.resources.set_relay_token_set
import com.kapp.tenon.generated.resources.set_relay_url_bad
import com.kapp.tenon.ui.components.AppButton
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppOutlinedButton
import com.kapp.tenon.ui.SectionCard
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.stringResource

/** 分析埋点用的字段键（与 [KEY_DEFAULT_PORT] 同一套命名）。 */
internal const val KEY_RELAY_URL = "relayUrl"
internal const val KEY_RELAY_TOKEN = "relayToken"

/**
 * 「公网中继」卡：手填 / 粘贴中继地址，或清除已有配置。
 *
 * 为什么这张卡以前不存在、现在必须有：中继这条链原本只靠「扫一张码」配好，而生成那张码
 * 的入口从来没做过（`remotePairingPayload` 除测试外没有调用方）—— 于是能扫、没人能出示，
 * 链断在最后一米。跨网自建中继（把 [RemoteRelayClient] 指向自己的域名）只能靠手填。
 *
 * 三条如实呈现（AGENTS §2.5「诊断字段要么如实、要么不存在」）：
 * 1. 已保存 ≠ 在线：状态行读的是探活结果，不是「配了就绿」；
 * 2. 本机没有 HTTP 通路时明说「存得下、连不上」，而不是让用户对着「一直离线」猜地址填错；
 * 3. 令牌在摘要行里只写「已保存」，输入框里也用 [PasswordVisualTransformation] 遮蔽 ——
 *    这张卡会出现在投屏与截图里。字段仍带着原值，是为了一改地址不必重填令牌；
 *
 * 为什么没有原型参照：`prototype/relay.html` 里没有这张卡（当时中继只走扫码）。
 * 形状照同页的 `SettingsWanCard`：SectionCard + CardHeaderNote + FactRow，不另创一种排版。
 */
@Composable
internal fun SettingsRemoteRelayCard(
    status: RemoteRelayStatus,
    onSubmit: (url: String, token: String, nodeId: String?, nick: String?) -> Unit,
    onClear: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val spacing = LocalAppSpacing.current
    val saved = status.configured
    var pasted by remember { mutableStateOf("") }
    // 以已保存值为种子；配置从外面被改掉（扫码配好）时重新播种，否则这张卡会显示旧地址。
    var urlText by remember(saved?.url) { mutableStateOf(saved?.url.orEmpty()) }
    var tokenText by remember(saved?.token) { mutableStateOf(saved?.token.orEmpty()) }
    var nodeIdText by remember(saved?.nodeId) { mutableStateOf(saved?.nodeId.orEmpty()) }
    var nickText by remember(saved?.nick) { mutableStateOf(saved?.nick.orEmpty()) }
    var urlInvalid by remember { mutableStateOf(false) }
    var pasteInvalid by remember { mutableStateOf(false) }
    var justSaved by remember { mutableStateOf(false) }

    fun resetFeedback() {
        urlInvalid = false
        pasteInvalid = false
        justSaved = false
    }

    SectionCard(
        title = stringResource(Res.string.set_relay_card_title),
        icon = Res.drawable.ic_link,
        modifier = modifier.fillMaxWidth().padding(top = spacing.md),
    ) {
        CardHeaderNote(stringResource(Res.string.set_relay_card_desc))

        if (saved == null) {
            Text(
                text = stringResource(Res.string.set_relay_empty),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(top = spacing.sm),
            )
        } else {
            Text(
                text = stringResource(
                    if (status.online) Res.string.set_relay_status_online else Res.string.set_relay_status_offline,
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = if (status.online) {
                    MaterialTheme.colorScheme.primary
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                modifier = Modifier.fillMaxWidth().padding(top = spacing.sm),
            )
            RelayFactRow(stringResource(Res.string.set_relay_fact_url), saved.url)
            RelayFactRow(
                stringResource(Res.string.set_relay_fact_token),
                stringResource(
                    if (saved.token.isBlank()) Res.string.set_relay_token_none else Res.string.set_relay_token_set,
                ),
            )
            saved.nodeId?.let { RelayFactRow(stringResource(Res.string.set_relay_fact_node), it) }
        }

        // 本机条件缺什么，**填之前**就说：这是设备级事实，与「配没配过」无关。
        // 放在 if/else 之外，是因为让用户在填完地址、点完保存之后才知道连不上，
        // 与「诊断字段要么如实」相悖 —— 那时他已经在怀疑自己地址写错了。
        status.problem?.let { problem ->
            val reason = when (problem) {
                RemoteRelayProblem.NoHttpClient -> Res.string.set_relay_problem_no_http
            }
            Text(
                text = stringResource(reason),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.fillMaxWidth().padding(top = spacing.xs),
            )
        }

        // ---- 粘贴区：把「中继配对码」原文贴进来，解析后填到下面的两个字段。
        // 走的就是扫码那条解析（parseRemoteRelayDraft → parseQr），不另立一套规则。
        Column(modifier = Modifier.fillMaxWidth().padding(top = spacing.md), verticalArrangement = Arrangement.spacedBy(spacing.sm)) {
            OutlinedTextField(
                value = pasted,
                onValueChange = { pasted = it; pasteInvalid = false },
                modifier = Modifier.fillMaxWidth(),
                textStyle = MaterialTheme.typography.bodySmall,
                label = { Text(stringResource(Res.string.set_relay_paste_label), style = MaterialTheme.typography.bodySmall) },
                singleLine = false,
                maxLines = 3,
                isError = pasteInvalid,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(spacing.sm, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (pasteInvalid) {
                    Text(
                        text = stringResource(Res.string.set_relay_paste_bad),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.weight(1f),
                    )
                }
                AppOutlinedButton(
                    text = stringResource(Res.string.set_relay_paste_action),
                    onClick = {
                        val draft = parseRemoteRelayDraft(pasted)
                        if (draft == null) {
                            pasteInvalid = true
                        } else {
                            resetFeedback()
                            urlText = draft.url
                            tokenText = draft.token
                            nodeIdText = draft.nodeId.orEmpty()
                            nickText = draft.nick.orEmpty()
                            pasted = ""
                        }
                    },
                    size = AppButtonSize.Small,
                )
            }
        }

        LabeledFieldWithKey(
            label = stringResource(Res.string.set_relay_field_url),
            fieldKey = KEY_RELAY_URL,
            value = urlText,
            onValueChange = { urlText = it; urlInvalid = false; justSaved = false },
            modifier = Modifier.fillMaxWidth().padding(top = spacing.sm),
            hint = "https://relay.example.com",
            supporting = if (urlInvalid) stringResource(Res.string.set_relay_url_bad) else null,
            isError = urlInvalid,
        )
        LabeledFieldWithKey(
            label = stringResource(Res.string.set_relay_field_token),
            fieldKey = KEY_RELAY_TOKEN,
            value = tokenText,
            onValueChange = { tokenText = it; justSaved = false },
            modifier = Modifier.fillMaxWidth().padding(top = spacing.sm),
            visualTransformation = PasswordVisualTransformation(),
        )

        Row(
            modifier = Modifier.fillMaxWidth().padding(top = spacing.md),
            horizontalArrangement = Arrangement.spacedBy(spacing.sm, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (justSaved) {
                Text(
                    text = stringResource(Res.string.set_relay_saved),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
            } else if (saved != null) {
                // 清除只在「确实存过」时出现：没配置时一颗清不掉的按钮只会让人怀疑自己点错。
                AppOutlinedButton(
                    text = stringResource(Res.string.set_relay_clear),
                    onClick = {
                        resetFeedback()
                        pasted = ""
                        urlText = ""
                        tokenText = ""
                        nodeIdText = ""
                        nickText = ""
                        onClear()
                    },
                    size = AppButtonSize.Small,
                )
            }
            AppButton(
                text = stringResource(Res.string.set_relay_save),
                onClick = {
                    // 界面上先拦一道，是为了**当场**给出「为什么存不了」；领域层还有同一道闸
                    // （handleSetRemoteRelay），两条入口都不能把脏值落盘。
                    val normalized = normalizeRemoteRelayUrl(urlText)
                    if (normalized == null) {
                        urlInvalid = true
                    } else {
                        resetFeedback()
                        justSaved = true
                        onSubmit(
                            normalized,
                            tokenText.trim(),
                            nodeIdText.trim().ifEmpty { null },
                            nickText.trim().ifEmpty { null },
                        )
                    }
                },
                size = AppButtonSize.Small,
            )
        }
    }
}

/** 与 `SettingsWanCard` 里的 FactRow 同形（label 在左、值在右，不截断）。 */
@Composable
private fun RelayFactRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(top = LocalAppSpacing.current.xxs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(end = LocalAppSpacing.current.sm),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
