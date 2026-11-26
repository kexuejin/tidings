// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.feature.chat

import com.kapp.tenon.core.protocol.ScreenPhase
import com.kapp.tenon.core.protocol.ScreenRole
import com.kapp.tenon.domain.model.ChatRowKind
import com.kapp.tenon.domain.model.ChatRowKinds
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.domain.model.NoticeKind
import com.kapp.tenon.domain.model.ScreenRecordUi
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 注册表的运行期真值表：系统行 > 屏幕历史卡 > 动态 A2UI 卡片三态 > 状态横幅 > 普通气泡。
 */
class MessageRowRegistryContractTest {

    private val unreadable = "卡片内容读不出来"

    private fun base(id: String = "m1", text: String = "hello"): MessageUi = MessageUi(
        id = id,
        peerId = "p",
        mine = false,
        text = text,
        at = 0L,
    )

    private fun a2uiCard(): kotlinx.serialization.json.JsonObject = buildJsonObject {
        put("cardId", "c1")
        put("rev", 1)
        put(
            "a2ui",
            buildJsonArray {
                add(
                    buildJsonObject {
                        put("version", "v0.9")
                        put(
                            "createSurface",
                            buildJsonObject {
                                put("surfaceId", "c1")
                            },
                        )
                    },
                )
            },
        )
    }

    private fun legacyNonA2uiCard(): kotlinx.serialization.json.JsonObject = buildJsonObject {
        put("cardId", "c1")
        put("rev", 1)
        put("type", "team-task-board")
        put("title", "legacy")
    }

    private fun resolve(message: MessageUi, visible: Set<String> = emptySet()): RowDecision =
        resolveRow(message, visible, unreadable)

    @Test
    fun adaptersFollowTheDeclaredPriority() {
        assertEquals(ChatRowKind.entries.toList(), ChatRowKinds.ordered, "新增 kind 必须同时进 ordered")
        assertEquals(
            ChatRowKinds.ordered,
            MessageRowRegistry.adapters.map { it.kind },
            "注册顺序不许另写一份",
        )
    }

    @Test
    fun noticeScreenAndAgentStateRenderTheirOwnKind() {
        val notice = assertIs<RowDecision.Render>(resolve(base().copy(notice = NoticeKind.RecalledBySelf)))
        assertEquals(ChatRowKind.Notice, notice.kind)

        val screen = ScreenRecordUi(
            v = 1,
            role = ScreenRole.Viewer,
            phase = ScreenPhase.Ended,
            requestedAt = 0L,
        )
        val screenDecision = assertIs<RowDecision.Render>(resolve(base().copy(screen = screen)))
        assertEquals(ChatRowKind.Screen, screenDecision.kind)

        val state = assertIs<RowDecision.Render>(resolve(base().copy(agentState = "accept")))
        assertEquals(ChatRowKind.AgentState, state.kind)

        val receiptNotice = assertIs<RowDecision.Render>(resolve(base().copy(text = "branch=main changed=1 untracked=0")))
        assertEquals(ChatRowKind.Notice, receiptNotice.kind)
    }

    @Test
    fun visibleA2uiCardRevisionRendersSurface() {
        val decision = assertIs<RowDecision.Render>(resolve(base().copy(card = a2uiCard()), setOf("m1")))
        assertEquals(ChatRowKind.AgentCard, decision.kind)
        assertTrue(decision.a2ui != null, "渲染态必须把 A2UI 信封数组交给渲染块")
    }

    @Test
    fun staleA2uiCardRevisionIsHidden() {
        assertIs<RowDecision.Hidden>(resolve(base().copy(card = a2uiCard()), emptySet()))
    }

    @Test
    fun legacyNonA2uiCardDelegatesToBubbleKeepingOriginalText() {
        val decision = assertIs<RowDecision.Delegate>(
            resolve(base(text = "原始正文").copy(card = legacyNonA2uiCard()), setOf("m1")),
        )
        assertEquals(ChatRowKind.Bubble, decision.kind)
        assertEquals("原始正文", decision.message.text)
    }

    @Test
    fun legacyNonA2uiCardWithBlankTextUsesTheInjectedFallback() {
        val decision = assertIs<RowDecision.Delegate>(
            resolve(base(text = "   ").copy(card = legacyNonA2uiCard()), setOf("m1")),
        )
        assertEquals(unreadable, decision.message.text)
    }

    @Test
    fun plainMessageDelegatesToBubbleUnchanged() {
        val message = base(text = "plain")
        val decision = assertIs<RowDecision.Delegate>(resolve(message))
        assertEquals(ChatRowKind.Bubble, decision.kind)
        assertEquals(message, decision.message)
    }

    @Test
    fun priorityComesFromOrderNotFromFieldPresence() {
        val all = base().copy(
            card = a2uiCard(),
            agentState = "accept",
            notice = NoticeKind.NudgedByPeer,
        )
        assertEquals(ChatRowKind.Notice, resolve(all, setOf("m1")).renderKind())

        val cardAndState = base().copy(card = a2uiCard(), agentState = "accept")
        assertEquals(ChatRowKind.AgentCard, resolve(cardAndState, setOf("m1")).renderKind())
    }

    @Test
    fun hiddenHasNoRenderKind() {
        assertNull(RowDecision.Hidden.renderKind())
    }
}
