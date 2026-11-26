// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.ConvId
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.transport.PeerEndpoint
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.nowMillis
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.transport.DatagramTransport
import com.kapp.tenon.core.transport.ReceivedDatagram
import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.testutil.awaitUntil
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * 批4 P1-5：远端卡片动作的 `actionId` 超长时 `take(64)` 截断。
 *
 * 截断产出的是**合法但语义被改**的帧：接收端解码通过、按被截短的动作 id 执行，
 * 用户以为点了「批准」，实际执行的是另一个 id（或找不到动作），发送侧拿不到任何错误。
 * 正确做法是 fail-closed：超长直接拒绝并明确报错，绝不发帧。
 *
 * 测试夹具先证明捕获传输真的能看见正常动作发出的帧（对照组），再断言超长动作
 * 既报错又不发帧。`diagnosticLogSink` 是确定事件探针，不靠固定 delay 赌时序。
 */
class AppP1ActionIdRejectTest {

    private val self = "11111111-1111-4111-8111-111111111111"
    private val remote = "22222222-2222-4222-8222-222222222222"
    private val groupId = "g-action"
    private val cardId = "card-action-1"

    private class CapturingTransport : DatagramTransport {
        val frames = CopyOnWriteArrayList<ByteArray>()
        override val incoming = MutableSharedFlow<ReceivedDatagram>()
        override val boundPort: Int = -1
        override suspend fun start() = Unit
        override fun stop() = Unit
        override suspend fun restart() = Unit
        override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
            frames += bytes
            return true
        }
    }

    private fun fixture(scope: CoroutineScope): Triple<RelayController, CapturingTransport, CopyOnWriteArrayList<String>> {
        val transport = CapturingTransport()
        val c = RelayController(
            platform = InMemoryAppPlatform(),
            store = InMemorySettingsStore(
                RelaySettings.firstRun().copy(
                    nodeId = self,
                    udpPort = 0,
                    tcpPort = 0,
                    persistMessages = false,
                    persistMessagesDecided = true,
                ),
            ),
            scope = scope,
            version = "relay-test",
        )
        val rt = NodeRuntime(
            profile = Profile.agent(
                nodeId = self,
                nick = "me",
                host = "127.0.0.1",
                ver = "relay-test",
                platform = "test",
            ),
            messengerTransportFactory = { transport },
            udpPort = 0,
            bindHost = "127.0.0.1",
            enableTcp = false,
        )
        // endpointsFor 先要 registry 里有一条当前记录，候选池才会被试。
        rt.rememberPairedPeer(remote, null, "127.0.0.1", 17878, null)
        rt.setPeerEndpoints(remote, listOf(PeerEndpoint("127.0.0.1", 17879)))
        c.runtime = rt
        c.handleAppendMessage(
            MessageUi(
                id = "msg-$cardId",
                peerId = ConvId.group(groupId),
                mine = false,
                text = "card",
                at = nowMillis(),
                senderId = BotSenderId.of(remote, cardId),
                card = buildJsonObject {
                    put("cardId", cardId)
                    put("rev", 1)
                    put("title", "action card")
                },
            ),
            incoming = true,
        )
        val logs = CopyOnWriteArrayList<String>()
        c.diagnosticLogSink = { tag, msg -> logs += "$tag:$msg" }
        return Triple(c, transport, logs)
    }

    @Test
    fun normalActionIdStillSendsAFrame() = runBlocking {
        val scope = CoroutineScope(Job())
        try {
            val (c, transport, _) = fixture(scope)
            c.handleCardAction(groupId, cardId, 1, "allow")
            awaitUntil("正常长度动作必须真的发出帧（证明夹具可观测）", 3_000L) { transport.frames.isNotEmpty() }
            assertEquals(1, transport.frames.size)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun overlongActionIdIsRejectedWithoutAFrame() = runBlocking {
        val scope = CoroutineScope(Job())
        try {
            val (c, transport, logs) = fixture(scope)
            val overlong = "x".repeat(Limits.AGENT_RUN_ID + 1)

            c.handleCardAction(groupId, cardId, 1, overlong)

            // 拒绝是同步落地的确定事件；等到它再断言"没有帧"，不赌时序。
            awaitUntil("超长动作必须同步给出明确拒绝", 3_000L) {
                logs.any { it.startsWith("RELAY-CARD:") && it.contains("too long", ignoreCase = true) }
            }
            assertTrue(
                transport.frames.isEmpty(),
                "超长 actionId 必须整条拒绝，不许截断成合法帧发走（实际发了 ${transport.frames.size} 帧）",
            )
        } finally {
            scope.cancel()
        }
    }
}
