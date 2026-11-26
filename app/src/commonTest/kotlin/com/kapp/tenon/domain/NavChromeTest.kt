// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.navigation.AppRoutes
import kotlin.test.Test
import kotlin.test.assertEquals
import com.kapp.tenon.domain.model.PeerUi

/**
 * 导航外壳的聚合：底栏徽标。
 *
 * 徽标投影住在 `App.kt` 之外（见 `navBadges` 的 KDoc）就是为了能被这里盯住 ——
 * 截图门禁渲染的是同一份数字，"门禁上的徽标"和"应用上的徽标"不能是两个算法。
 *
 * 这里原来还验证过会话标签条的模型（`sessionTabsOf`）。那条标签条已按产品决策
 * 整体移除；
 * 其中「群不能显示成 `group:3a`」那条守卫搬去了 [RelayUiStateTest]，盯的是同一个
 * `convTitle`。
 */
class NavChromeTest {

    private fun peer(
        nodeId: String,
        nick: String,
        online: Boolean = true,
        caps: List<String> = emptyList(),
    ) = PeerUi(nodeId = nodeId, nick = nick, online = online, caps = caps)

    @Test
    fun conversationsBadgeIsTheUnreadTotal() {
        val state = RelayUiState(
            peers = listOf(peer("a", "甲"), peer("b", "乙")),
            unreadByPeer = mapOf("a" to 2, "b" to 3),
        )
        assertEquals(5, navBadges(state.toChatSlice(), state.toAgentSlice(), state.toNodeSlice(), state.toSettingsSlice())[AppRoutes.CONVERSATIONS])
    }

    @Test
    fun zeroCountsAreLeftOutRatherThanDrawnAsAnEmptyBadge() {
        val state = RelayUiState(
            peers = listOf(peer("agent", "codex · 终端")),
        )
        // 空 map，而不是 {conversations: 0}：0 会让 Badge 画出一个小圆点。
        // 原来这里还验证过 Agent 页签的待处理徽标；那个页签随 agent 残留屏撤销，用例一并删除。
        assertEquals(emptyMap(), navBadges(state.toChatSlice(), state.toAgentSlice(), state.toNodeSlice(), state.toSettingsSlice()))
    }
}
