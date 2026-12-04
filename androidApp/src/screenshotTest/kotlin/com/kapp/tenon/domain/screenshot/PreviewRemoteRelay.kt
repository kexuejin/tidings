// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain.screenshot

import com.kapp.tenon.domain.RemoteRelayConfig
import com.kapp.tenon.domain.RemoteRelayProblem
import com.kapp.tenon.domain.RemoteRelayStatus

/**
 * 设置 → 连接 里「公网中继」那张卡的预览读数。
 *
 * 为什么必须有它：`SettingsConnectionSubpage` 的三个中继槽任一为 null 时整张卡不画
 * （与 CIDR 卡同一条纪律），夹具不传就等于这张卡**从来没有进过任何一帧** ——
 * `design-preview-pairing` 把这类参数叫「可空闸门」，不传就是欠武装。
 *
 * 为什么 `online = false` 且 `problem = NoHttpClient`：这是 Android 上的**真实**读数。
 * `AndroidAppPlatform` 没有实现 `AppPlatform.httpClient`（基类默认是
 * `UnavailableSimpleHttpClient`，一调就抛），所以中继在这条产品线上现在只能存配置、
 * 连不上。预览要画的是那条诚实的样子（卡上写明"本机没有 HTTP 通路"），
 * 而不是一张看起来已经连上的假图。
 */
internal val RelayStatusPreview: RemoteRelayStatus = RemoteRelayStatus(
    configured = RemoteRelayConfig(
        url = "https://relay.example.com",
        token = "tok_preview",
        nodeId = "agent-srv",
        nick = "ServerAgent",
    ),
    online = false,
    problem = RemoteRelayProblem.NoHttpClient,
)
