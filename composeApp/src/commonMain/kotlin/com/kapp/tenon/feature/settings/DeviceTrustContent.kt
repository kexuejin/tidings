// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.kapp.tenon.core.protocol.DeviceTrustPolicies
import com.kapp.tenon.domain.DeviceTrustHandle
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.device_trust_approve
import com.kapp.tenon.generated.resources.device_trust_auto
import com.kapp.tenon.generated.resources.device_trust_auto_desc
import com.kapp.tenon.generated.resources.device_trust_desc
import com.kapp.tenon.generated.resources.device_trust_note
import com.kapp.tenon.generated.resources.device_trust_pending
import com.kapp.tenon.generated.resources.device_trust_pending_empty
import com.kapp.tenon.generated.resources.device_trust_reject
import com.kapp.tenon.generated.resources.device_trust_verify
import com.kapp.tenon.generated.resources.device_trust_verify_desc
import com.kapp.tenon.generated.resources.device_trust_whitelist
import com.kapp.tenon.generated.resources.device_trust_whitelist_desc
import com.kapp.tenon.ui.components.AppButtonSize
import com.kapp.tenon.ui.components.AppTextButton
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.stringResource

/**
 * 「设备接入」的**内容原语**：三档信任单选 + 说明 + 待处理申请 + 批准/拒绝。
 *
 * ## 为什么抽出来（IM-DEEP-REVIEW §2 composeApp P1-1 / AGENTS §2.6）
 *
 * 手机设置页（`SectionCard` 外壳）与桌面可信设备面板（手写 `Surface` 外壳）此前各画
 * 一份这段内容：同一套语义、两处实现，`ux-scoreboard.duplicate_composables` 从 0 涨到 1
 * 判「变差」。判据是"把外壳换掉之后这块像素还应不应该一样"——应该，所以内容共享；
 * 卡壳、标题位置、桌面独有的邀请二维码是外壳/独占块，参数化与插槽解决。
 *
 * 合并顺序遵守 §2.6：**先统一模型**（两端都收 [DeviceTrustHandle] 窄口，桌面用
 * `ControllerDeviceTrust` 适配 `RelayController`），**再统一组件**（这份内容），
 * **最后拆外壳**（两端的卡壳各自留在原文件）。
 *
 * 可见性说明：§2.6 建议领域内共享组件提为 `internal`，但本组件要被 `:desktopApp`
 * 这个**独立 Gradle 模块**直接调用，而 Kotlin 的 `internal` 是模块内可见 —— 提 internal
 * 会让桌面壳编译不过。故这里显式 `public`，但仍留在 `feature/settings/`（**不进**
 * `ui/components/`），不把它伪装成通用组件。
 *
 * ## 状态
 *
 * [tick] 是调用方的心跳：申请从网络来，页面开着时它自己会变。点档位时本地先乐观置位，
 * 再让心跳校准回来 —— 否则用户点完要等下一次心跳才看到选中态，看起来像没生效。
 *
 * ## 插槽
 *
 * [inviteSlot] 是桌面独有的「邀请设备二维码 + 复制」整块；手机不传就是留空。
 * 不把桌面独占结构硬塞进共享内容，也不让它成为重抄整段的借口。
 */
@Composable
public fun DeviceTrustContent(
    handle: DeviceTrustHandle,
    tick: Long,
    inviteSlot: (@Composable () -> Unit)? = null,
) {
    val sp = LocalAppSpacing.current
    var shownPolicy by remember(handle) { mutableStateOf(handle.deviceTrustPolicy()) }
    LaunchedEffect(tick) { shownPolicy = handle.deviceTrustPolicy() }
    val pending = remember(handle, tick) { handle.pendingPairingRequests() }
    val rows = listOf(
        Triple(
            DeviceTrustPolicies.VERIFY,
            stringResource(Res.string.device_trust_verify),
            stringResource(Res.string.device_trust_verify_desc),
        ),
        Triple(
            DeviceTrustPolicies.AUTO,
            stringResource(Res.string.device_trust_auto),
            stringResource(Res.string.device_trust_auto_desc),
        ),
        Triple(
            DeviceTrustPolicies.WHITELIST,
            stringResource(Res.string.device_trust_whitelist),
            stringResource(Res.string.device_trust_whitelist_desc),
        ),
    )
    Column {
        Text(
            text = stringResource(Res.string.device_trust_desc),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = sp.md),
        )
        rows.forEach { (key, label, detail) ->
            val selected = key == shownPolicy
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                        handle.setDeviceTrustPolicy(key)
                        shownPolicy = key
                    }
                    .padding(horizontal = sp.md, vertical = sp.xs),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(sp.sm),
            ) {
                RadioButton(
                    selected = selected,
                    onClick = {
                        handle.setDeviceTrustPolicy(key)
                        shownPolicy = key
                    },
                )
                Column(verticalArrangement = Arrangement.spacedBy(sp.xxs)) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    )
                    Text(
                        text = detail,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        inviteSlot?.invoke()
        Text(
            text = stringResource(Res.string.device_trust_note),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = sp.md, end = sp.md, top = sp.sm),
        )
        Text(
            text = stringResource(Res.string.device_trust_pending),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(start = sp.md, end = sp.md, top = sp.md),
        )
        if (pending.isEmpty()) {
            Text(
                text = stringResource(Res.string.device_trust_pending_empty),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(
                    start = sp.md,
                    end = sp.md,
                    top = sp.xs,
                    bottom = sp.md,
                ),
            )
        } else {
            pending.forEach { (nodeId, detail) ->
                val parts = detail.split('|')
                val name = parts.getOrNull(0)?.ifBlank { null } ?: nodeId.take(8)
                val host = parts.getOrNull(1).orEmpty()
                val sas = parts.getOrNull(2).orEmpty()
                val subtitle = buildList {
                    add(host.ifBlank { nodeId })
                    if (sas.isNotEmpty()) add("核对码 $sas")
                }.joinToString(" · ")
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = sp.md, vertical = sp.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(sp.sm),
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(sp.xxs),
                    ) {
                        Text(text = name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = subtitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    AppTextButton(
                        text = stringResource(Res.string.device_trust_approve),
                        size = AppButtonSize.Small,
                        onClick = { handle.approveSecretlessPairing(nodeId) },
                    )
                    AppTextButton(
                        text = stringResource(Res.string.device_trust_reject),
                        size = AppButtonSize.Small,
                        onClick = { handle.rejectSecretlessPairing(nodeId) },
                    )
                }
            }
        }
    }
}
