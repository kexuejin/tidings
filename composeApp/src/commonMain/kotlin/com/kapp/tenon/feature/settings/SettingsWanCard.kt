// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.settings

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.kapp.tenon.domain.WanHostStatus
import com.kapp.tenon.core.transport.WanHostConfigRules
import com.kapp.tenon.core.transport.WanSetupProblem
import com.kapp.tenon.ui.SectionCard
import com.kapp.tenon.ui.theme.LocalAppSpacing
import org.jetbrains.compose.resources.stringResource
import com.kapp.tenon.generated.resources.Res
import com.kapp.tenon.generated.resources.ic_link
import com.kapp.tenon.generated.resources.set_wan_card_desc
import com.kapp.tenon.generated.resources.set_wan_card_title
import com.kapp.tenon.generated.resources.set_wan_fact_endpoint
import com.kapp.tenon.generated.resources.set_wan_fact_peer
import com.kapp.tenon.generated.resources.set_wan_fact_punch
import com.kapp.tenon.generated.resources.set_wan_fact_relay
import com.kapp.tenon.generated.resources.set_wan_fact_relay_off
import com.kapp.tenon.generated.resources.set_wan_fact_relay_on
import com.kapp.tenon.generated.resources.set_wan_fact_relay_on_count
import com.kapp.tenon.generated.resources.set_wan_fact_stun
import com.kapp.tenon.generated.resources.set_wan_fact_stun_default
import com.kapp.tenon.generated.resources.set_wan_status_active
import com.kapp.tenon.generated.resources.set_wan_status_unconfigured
import com.kapp.tenon.generated.resources.set_wan_status_waiting
import com.kapp.tenon.generated.resources.set_wan_problem_endpoint_blank
import com.kapp.tenon.generated.resources.set_wan_problem_endpoint_scheme
import com.kapp.tenon.generated.resources.set_wan_problem_peer_key_blank
import com.kapp.tenon.generated.resources.set_wan_problem_peer_key_format
import com.kapp.tenon.generated.resources.set_wan_problem_psk_blank
import com.kapp.tenon.generated.resources.set_wan_problem_psk_too_short
import com.kapp.tenon.generated.resources.set_wan_problem_not_trusted

/**
 * 「跨网承载」卡：**只读**。
 *
 * ## 为什么没有输入框
 *
 * 用户知道的是「我这台和那一台要能通」，不知道也不该管 wss 地址、STUN 服务器、打洞预算 ——
 * 那些是发行方的基础设施；对端公钥与共享密钥在**扫码配对时**就已经自动派生并落盘
 * （`LuciolaHost.pairPeer` → `WanHostConfigRules.setupFromPairing`）。
 *
 * 所以这张卡的作用是**如实报告**：现在有没有条件、条件是什么、这次到底通没通。
 * 让人填这几格的结果是「配了但一直不通」，而那是本仓最贵的一类缺陷形状。
 *
 * [WanHostStatus.supported] 为 false 时整张卡不画（发行版没有跨网能力，就不该有入口）。
 */
@Composable
internal fun SettingsWanCard(
    status: WanHostStatus,
    modifier: Modifier = Modifier,
) {
    if (!status.supported) return
    val setup = status.setup

    SectionCard(
        title = stringResource(Res.string.set_wan_card_title),
        icon = Res.drawable.ic_link,
        modifier = modifier.fillMaxWidth().padding(top = LocalAppSpacing.current.md),
    ) {
        CardHeaderNote(stringResource(Res.string.set_wan_card_desc))

        // 状态行：先说「现在是什么」，再说「为什么不是」。三态互斥，由控制器一次读数给出。
        val problem = status.problem
        val statusText = when {
            status.active -> stringResource(Res.string.set_wan_status_active)
            setup == null -> stringResource(Res.string.set_wan_status_unconfigured)
            problem != null -> problemText(problem)
            else -> stringResource(Res.string.set_wan_status_waiting)
        }
        Text(
            text = statusText,
            style = MaterialTheme.typography.bodySmall,
            color = if (status.active) {
                MaterialTheme.colorScheme.onSecondaryContainer
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
            modifier = Modifier.fillMaxWidth().padding(bottom = LocalAppSpacing.current.xs),
        )

        // 条件齐备时才逐项列出「条件是什么」—— 未配置时列一堆空值只是噪声。
        if (setup != null) {
            FactRow(
                label = stringResource(Res.string.set_wan_fact_peer),
                value = shortFingerprint(setup.expectedPeerFingerprint),
            )
            FactRow(
                label = stringResource(Res.string.set_wan_fact_endpoint),
                value = endpointHostOf(setup.signalingEndpoint),
            )
            // 三行数值走**引擎同一组**取实际值的函数（`WanHostConfigRules.effective*`）：
            // 卡片照抄落盘值就会出现「卡说 0s、引擎实际 1s」「卡说 2 个中继、引擎拿到 0 个」
            // 这种自相矛盾的读数，而两边都不报错。
            val relayEndpoints = WanHostConfigRules.effectiveRelayEndpoints(setup)
            FactRow(
                label = stringResource(Res.string.set_wan_fact_relay),
                value = when {
                    !setup.allowRelay -> stringResource(Res.string.set_wan_fact_relay_off)
                    relayEndpoints.isEmpty() -> stringResource(Res.string.set_wan_fact_relay_on)
                    else -> stringResource(Res.string.set_wan_fact_relay_on_count, relayEndpoints.size)
                },
            )
            FactRow(
                label = stringResource(Res.string.set_wan_fact_stun),
                value = WanHostConfigRules.effectiveStunServer(setup)
                    ?: stringResource(Res.string.set_wan_fact_stun_default),
            )
            FactRow(
                label = stringResource(Res.string.set_wan_fact_punch),
                value = (WanHostConfigRules.effectivePunchTimeoutMs(setup) / 1000L).toString() + "s",
            )
        }
    }
}

/** 一行只读事实：左标签、右值。值过长时右对齐换行，不截断（截断会让两个指纹看起来一样）。 */
@Composable
private fun FactRow(label: String, value: String) {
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

/**
 * 指纹的短形态：`sha256:` 之后的**前 16 位**，中间不留省略号以外的修饰。
 *
 * 为什么只取前 16 位：完整 64 位在手机上一行放不下，折行会让两个不同指纹看起来像同一个；
 * 这里展示的是「让你确认是我以为的那台」，不是判据 —— 判据始终是落盘的全值。
 */
internal fun shortFingerprint(fingerprint: String): String {
    val body = fingerprint.substringAfter(':', missingDelimiterValue = fingerprint).trim()
    if (body.length <= 16) return body
    return body.take(16) + "…"
}

/**
 * 端点只显示 `host:port`（去掉 scheme 与 path）。
 *
 * 完整 wss 地址对用户没有意义，而 path 里有时带租户信息 —— 设置页不该把它照抄出来。
 */
internal fun endpointHostOf(endpoint: String): String {
    val noScheme = endpoint.substringAfter("://", missingDelimiterValue = endpoint)
    val authority = noScheme.substringBefore('/')
    return authority.ifBlank { endpoint }
}

/** 问题码 → 文案。放在 UI 层：core 与控制器不产出用户可见字符串。 */
@Composable
internal fun problemText(problem: WanSetupProblem): String = when (problem) {
    WanSetupProblem.ENDPOINT_BLANK -> stringResource(Res.string.set_wan_problem_endpoint_blank)
    WanSetupProblem.ENDPOINT_SCHEME -> stringResource(Res.string.set_wan_problem_endpoint_scheme)
    WanSetupProblem.PEER_KEY_BLANK -> stringResource(Res.string.set_wan_problem_peer_key_blank)
    WanSetupProblem.PEER_KEY_FORMAT -> stringResource(Res.string.set_wan_problem_peer_key_format)
    WanSetupProblem.PSK_BLANK -> stringResource(Res.string.set_wan_problem_psk_blank)
    WanSetupProblem.PSK_TOO_SHORT -> stringResource(Res.string.set_wan_problem_psk_too_short)
    WanSetupProblem.PEER_NOT_TRUSTED -> stringResource(Res.string.set_wan_problem_not_trusted)
}
