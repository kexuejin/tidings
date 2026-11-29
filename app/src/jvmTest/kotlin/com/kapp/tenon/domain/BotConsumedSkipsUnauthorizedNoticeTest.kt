// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.MsgKinds
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.makeEnvelope
import com.kapp.tenon.domain.model.NoticeKind
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * bot 已消费 @ 命令后，不能再落一条 `AgentNotAuthorized`。
 *
 * 真机现场（owner  Pixel 6 @chief /status）：TeamBot 正常回复了状态，
 * 同一时刻群流里又冒出一条「没有权限驱动 chief」—— 因为 `onBotInboundMessage`
 * 过去返回 Unit，领域层不知道 bot 已经处理，继续走通用 Agent 授权判据。
 * 现在回调返回 Boolean（是否消费），领域层据此跳过提示。
 *
 * 两条对照：bot 未消费时提示仍要出现，不能借这次修复把真拒绝一并吞掉。
 */
class BotConsumedSkipsUnauthorizedNoticeTest {
    private val scope = CoroutineScope(Job())

    @AfterTest
    fun tearDown() {
        scope.cancel()
    }

    private val peerNode = "22222222-2222-4222-8222-222222222222"

    private fun controller(): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = InMemorySettingsStore(
            RelaySettings.firstRun().copy(persistMessages = false, persistMessagesDecided = true),
        ),
        messageStore = InMemoryMessageStore(),
        agentStore = InMemoryAgentStore(),
        scope = scope,
    )

    private fun hostedGroup(host: RelayController): String {
        val groupId = host.createGroup("托管群", listOf(peerNode))!!
        host.recordLocalWorkspace(
            wsId = "ws-1", wsTitle = "WS", wsPath = null,
            agentKey = null, agentKind = "chief", online = true,
        )
        host.handleAddGroupAgent(groupId, "chief", null)
        return groupId
    }

    private fun groupText(id: String, text: String, groupId: String) = makeEnvelope(
        type = MsgTypes.MSG,
        id = id,
        from = peerNode,
        payload = buildJsonObject {
            put("kind", MsgKinds.GROUP_TEXT)
            put("text", text)
            put("groupId", groupId)
            put("groupRev", 1)
            put("mentions", kotlinx.serialization.json.buildJsonArray {
                add(kotlinx.serialization.json.JsonPrimitive(
                    com.kapp.tenon.core.protocol.BotSenderId.of(
                        hostNodeId = "33333333-3333-4333-8333-333333333333", "chief",
                    ),
                ))
            })
        },
    )

    private fun RelayController.unauthorizedCount(groupId: String): Int =
        state.value.messages[com.kapp.tenon.core.protocol.ConvId.group(groupId)]
            .orEmpty()
            .count { it.notice == NoticeKind.AgentNotAuthorized }

    @Test
    fun consumedByBotSkipsTheFakeUnauthorizedNotice() = runBlocking {
        val host = controller()
        val groupId = hostedGroup(host)
        // 未授权：没有 grants ⇒ 通用判据本来会报「没有权限」。
        host.invokeGrantAllows = { _, _ -> false }
        var consumed = false
        host.onBotInboundMessage = { _, _, _, _, _, _, _, _, _ ->
            consumed = true
            true // bot 已消费
        }

        host.messagesCtl.handleOnInbound(groupText("env-bot-consumed-1", "@chief /status", groupId))

        assertEquals(true, consumed, "bot 路由必须真的被调用")
        assertEquals(
            0, host.unauthorizedCount(groupId),
            "bot 已正常处理 ⇒ 不许再落一条自相矛盾的 AgentNotAuthorized",
        )
        host.stop()
    }

    @Test
    fun unconsumedMessageStillShowsTheRealUnauthorizedNotice() = runBlocking {
        val host = controller()
        val groupId = hostedGroup(host)
        host.invokeGrantAllows = { _, _ -> false }
        host.onBotInboundMessage = { _, _, _, _, _, _, _, _, _ ->
            false // 本机没有 bot 消费
        }

        host.messagesCtl.handleOnInbound(groupText("env-bot-unconsumed-1", "@chief /status", groupId))

        assertEquals(
            1, host.unauthorizedCount(groupId),
            "这次是真实拒绝：bot 没消费，通用授权提示必须照旧出现，不能被这次修复吞掉",
        )
        host.stop()
    }
}
