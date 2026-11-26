// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.desktop

import com.kapp.tenon.domain.AgentSlice
import com.kapp.tenon.domain.PluginCatalogFailure
import com.kapp.tenon.domain.PluginCatalogResult

/**
 * 底导 Bot/插件页的加载态。与设置页的 [PluginCatalogResult] 三态同源，
 * 但有意为「真的空」和「读不到」留了不同的档位 ——
 * 把失败画成空列表等于告诉用户「没装插件」，那是另一件事（§2.7-3）。
 */
internal enum class MobileCatalogLoad { LOADING, READY, EMPTY, FAILED }

/** 底导页可见状态：名字 + 档位 + 机器可读的失败原因（文案由消费端翻译）。 */
internal data class MobileCatalogUi(
    val names: List<String> = emptyList(),
    val load: MobileCatalogLoad = MobileCatalogLoad.LOADING,
    val failure: PluginCatalogFailure? = null,
)

/**
 * 插件目录端口结果 → 底导插件页状态。纯函数、零 IO，jvmTest 直接喂值钉住。
 *
 * 失败绝不退化成空列表：只有 [PluginCatalogResult.Ready] 且确实零条目才是 EMPTY。
 */
internal fun mobileCatalogUi(result: PluginCatalogResult?): MobileCatalogUi = when (result) {
    null -> MobileCatalogUi(load = MobileCatalogLoad.LOADING)
    is PluginCatalogResult.Failed -> MobileCatalogUi(
        load = MobileCatalogLoad.FAILED,
        failure = result.reason,
    )
    is PluginCatalogResult.Ready -> {
        val names = result.entries.map { it.name.trim() }.filter { it.isNotEmpty() }.distinct()
        if (names.isEmpty()) {
            MobileCatalogUi(load = MobileCatalogLoad.EMPTY)
        } else {
            MobileCatalogUi(names = names, load = MobileCatalogLoad.READY)
        }
    }
}

/**
 * Bot 页名字：来自已上报 agent 会话里的 `alias` / `agentKind` —— 这是当前 UI 状态里
 * 唯一能证实「这台机器上有哪些 bot」的事实，不另造目录、不拿插件名硬当 bot 名。
 * 去重排序保证底导行稳定；没有会话就如实空着（空态文案给邀请/安装两条出路）。
 */
internal fun mobileBotNames(agentSlice: AgentSlice): List<String> =
    agentSlice.agentSessions.values
        .mapNotNull { it.alias ?: it.agentKind }
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .distinct()
        .sorted()
