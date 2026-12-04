// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain.screenshot

import com.kapp.tenon.domain.model.RemotePluginPageItem
import com.kapp.tenon.domain.model.RemotePluginUiEntry
import com.kapp.tenon.domain.model.RemotePluginUiPagesResult
import com.kapp.tenon.domain.model.RemotePluginUiSurfaceResult
import com.kapp.tenon.feature.nodes.RemotePluginUiActions

/**
 * 节点页「远程插件页」桥的预览替身。
 *
 * 为什么必须有它：`NodesScreen(remotePluginUiActions = null)` 时，`NodeDetail` 里
 * `if (remotePluginUiActions != null && isAgent && online)` 那一支**根本不渲染** ——
 * 图里没有它、也没有空白或占位提示，看起来和「这条产品线不存在」一模一样。
 * `design-preview-pairing` 把这类参数叫「可空闸门」：夹具不传 = 欠武装。
 *
 * 替身返回的是**结构合法的空壳**（一个插件 + 一页），不是空列表：空列表会让入口
 * 出现后又立刻落进「没有页面」，与「桥没接」在图上区分不开。真实插件页的内容由
 * A2UI 在运行时决定，截图只需要证明**入口在那里且可点**。
 */
internal val previewRemotePluginUiActions: RemotePluginUiActions = RemotePluginUiActions(
    onListPages = { hostNodeId ->
        RemotePluginUiPagesResult(
            ok = true,
            status = "ok",
            hostNodeId = hostNodeId,
            plugins = listOf(
                RemotePluginUiEntry(
                    pluginId = "agent-cli-mcp",
                    pages = listOf(RemotePluginPageItem(id = "settings", title = "智能体提供方")),
                ),
            ),
        )
    },
    onFetchSurface = { _, _, _ -> RemotePluginUiSurfaceResult(ok = true, status = "ok") },
    onSubmitAction = { _, _, _, _, _ -> RemotePluginUiSurfaceResult(ok = true, status = "ok") },
)
