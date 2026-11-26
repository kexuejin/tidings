// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.MsgKinds
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.makeEnvelope
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * P0-1 的反向钉：远程中继收件箱 100% 静默丢弃 + 游标在调用前前推。
 *
 * 夹具必须写**agentNode 真正写进 `/v1/inbox` 的那种信封**：顶层只有
 * `v/type/id/from/ts/payload`，正文在 `payload.text`。用 `{text=...}` 这种
 * 「看起来像正文」的假信封会把判据落在半路上 —— 那正是本仓最贵的假绿形态。
 */
class RemoteRelayInboxSilentLossTest {

    private val wireJson = Json { ignoreUnknownKeys = true }
    private val config = RemoteRelayConfig(
        url = "http://relay.invalid",
        token = "",
        nodeId = "peer-x",
        nick = null,
        enabled = true,
    )

    @Test
    fun aRealEnvelopeFromAgentNodeBecomesAnIncomingBubble() = runBlocking {
        val controller = controller(this)
        val item = RelayInboxItem(
            seq = 7L,
            peerId = "peer-x",
            direction = "in",
            at = 1_700_000_000_000L,
            envelope = agentNodeEnvelope("远程中继的消息"),
        )

        controller.settingsCtl.handleRemoteInboxItem(item, config)

        val rows = messagesWith(controller.state.value.toChatSlice(), "peer-x")
        assertEquals(1, rows.size, "agentNode 写的完整 Envelope 必须落成一条会话消息，不能静默丢弃")
        assertEquals("远程中继的消息", rows.single().text)
        assertEquals("remote-7", rows.single().id)
        assertFalse(rows.single().mine, "中继收到的是对方发来的消息")
    }

    @Test
    fun cursorAdvancesOnlyAfterTheItemIsHandled() = runBlocking {
        val controller = controller(this)

        controller.settingsCtl.handleRemoteInboxItem(
            RelayInboxItem(7L, "peer-x", "in", 1L, agentNodeEnvelope("第一条")),
            config,
        )
        assertEquals(7L, controller.lastRemoteSeq, "处理成功后游标才允许前推")

        // 处理失败（信封解析不出正文）时游标不许前推，否则下一轮 since 不再含这条 ⇒ 永久丢。
        controller.settingsCtl.handleRemoteInboxItem(
            RelayInboxItem(8L, "peer-x", "in", 2L, buildJsonObject { put("text", "老格式的无信封载荷") }),
            config,
        )
        assertEquals(7L, controller.lastRemoteSeq, "处理失败不能前推游标，否则这条消息永不重取")
    }

    /** agentNode `ControlPlaneInboxRoutes.inbox()` 写进 `envelope` 键的那份 JsonObject。 */
    private fun agentNodeEnvelope(text: String): JsonObject {
        val envelope = makeEnvelope(
            type = MsgTypes.MSG,
            from = "peer-x",
            payload = buildJsonObject {
                put("kind", MsgKinds.TEXT)
                put("text", text)
            },
            id = "env-relay-7",
            ts = 1_700_000_000_000L,
        )
        return wireJson.parseToJsonElement(Codec.encode(envelope)) as JsonObject
    }

    private fun controller(scope: CoroutineScope): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = object : SettingsStore {
            override fun load(): RelaySettings? = RelaySettings(
                nodeId = "peer-x",
                udpPort = 0,
                tcpPort = 0,
                persistMessages = false,
                persistMessagesDecided = true,
            )
            override fun save(settings: RelaySettings) = Unit
        },
        scope = scope,
        version = "relay-test",
        messageStore = InMemoryMessageStore(),
    )
}
