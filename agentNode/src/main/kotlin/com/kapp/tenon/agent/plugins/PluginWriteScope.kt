// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import kotlinx.serialization.Serializable

/**
 * 插件清单里的 `writeScope` 声明（共享 schema + 每插件配置的**每插件配置**那一半）。
 *
 * 字段集与取值域的唯一真源是 `agent-contract/plugin-write-scope-spec.json`，运行期投影见
 * [WriteScopeProtocol]；本类型只是可序列化形状，不另立枚举：
 * - [worktreeOnly] 必须为 true 才承诺只写 quest worktree（false / 缺省 = 未声明受控写权限）；
 * - [allowedRoots] 是符号根名（如 `quest-worktree`），不是真实路径——真实路径由宿主在派单时
 *   经 [WriteScopeProtocol.resolveRoot] 注入，不写死进仓库或清单。
 *
 * 构建期 `pluginWriteScopeGate` 对每份 manifest 逐条校验缺声明 / 野路径 / 越权根；本类型在
 * 注册入口再做一次结构校验，两道都是 fail-closed。
 */
@Serializable
data class PluginWriteScope(
    val worktreeOnly: Boolean = false,
    val allowedRoots: List<String> = emptyList(),
)
