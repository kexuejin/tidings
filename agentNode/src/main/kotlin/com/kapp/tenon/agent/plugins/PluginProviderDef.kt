// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import kotlinx.serialization.Serializable

/**
 * 插件清单的 `provider` 声明（agent-plugin-form-spec §2 / §5）。
 *
 * 这里是**引用 + 覆盖**，不是驱动行为的定义：
 * - `driver`：用哪家 CLI 底座。取值域不是本文件抄一份字面量，而是
 *   [com.kapp.tenon.agent.drivers.CliDriverSpecs.keys] —— 运行期从 driver-specs.json
 *   派生，与构建期 `pluginManifestDriverRefGate` 读的是同一份真源。
 * - `model` / `sandbox`：可选覆盖（null = 用驱动默认）。它们的值域同样归
 *   driver-specs.json 的 `drivers[driver]` 所有，宿主不在清单侧另立第二份取值域。
 *
 * 严格解析纪律：本类型与 [PluginManifest] 共用同一个 `ignoreUnknownKeys = false` 解码器。
 * 往 `provider` 里塞 `argv` / `envKeys` 这类驱动字段会在注册入口直接被拒 ——
 * 构建期 Python 门禁也守同一条（AGENTS §2.1 `pluginManifestDriverRefGate`）。
 *
 * 向后兼容：整个 `provider` 可省（阶段二清单不写它照常注册）；一旦写了，
 * `driver` 必填且必须能在真源里查到。
 */
@Serializable
data class PluginProviderDef(
    val driver: String? = null,
    val model: String? = null,
    val sandbox: String? = null,
)
