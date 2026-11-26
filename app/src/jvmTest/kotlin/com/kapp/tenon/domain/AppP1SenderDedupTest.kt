// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.VirtualAgentMember
import com.kapp.tenon.domain.model.PeerUi
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * 批4 P1-3：成员面板的去重键 `agentIdentityKey` 只取 kind（`agentKind ?:
 * BotSenderId.parse(id)?.second`），不含 host。
 *
 * 现场：三段式 `bot:<host>:<agentId>` 下，两台宿主各有同名 agent（都叫 dsh）时
 * `getOrPut("bot:dsh")` 命中同一行，第二个 agent 从面板里消失；@ 候选与成员判定也
 * 跟着少一行。修法是把 `BotSenderId.parse` 的 host 一并放进键。
 */
class AppP1SenderDedupTest {

    private val self = "self-node-0001"
    private val hostA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    private val hostB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

    @Test
    fun twoHostsWithTheSameAgentKindAreTwoRows() {
        val group = GroupMeta(
            groupId = "g-dedup",
            name = "群",
            members = listOf(self, hostA, hostB),
            rev = 1,
            updatedBy = self,
            updatedTs = 0L,
            virtualAgents = listOf(
                VirtualAgentMember(
                    agentId = "dsh",
                    hostNodeId = hostA,
                    name = "dsh-on-host-a",
                    defaultWsId = null,
                ),
                VirtualAgentMember(
                    agentId = "dsh",
                    hostNodeId = hostB,
                    name = "dsh-on-host-b",
                    defaultWsId = null,
                ),
            ),
        )
        val ctx = SenderIdentityContext(
            selfNodeId = self,
            selfNick = "我",
            peers = listOf(
                PeerUi(nodeId = hostA, nick = "A", online = true),
                PeerUi(nodeId = hostB, nick = "B", online = true),
            ),
            group = group,
            agentKindsByHost = mapOf(hostA to setOf("dsh"), hostB to setOf("dsh")),
            agentAliasesByHost = emptyMap(),
            agentSenderIds = setOf(),
        )

        val names = groupParticipantRows(ctx).agents.map { it.displayName }
        assertEquals(
            setOf("dsh-on-host-a", "dsh-on-host-b"),
            names.toSet(),
            "两个宿主的同名 agent 必须各占一行；旧键 'bot:dsh' 会把它们合成一行",
        )
        assertEquals(2, names.size, "成员面板 agent 行数必须是 2")
    }
}
