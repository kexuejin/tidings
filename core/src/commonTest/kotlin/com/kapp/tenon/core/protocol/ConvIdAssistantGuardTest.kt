// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ConvIdAssistantGuardTest {

    @Test
    fun assistantConvIdDoesNotContainColon() {
        assertEquals("assistant", ConvId.ASSISTANT)
        assertFalse(ConvId.ASSISTANT.contains(':'), "ASSISTANT must not contain colon to avoid projection filter drops")
        assertTrue(ConvId.isAssistant(ConvId.ASSISTANT))
        assertFalse(ConvId.isGroup(ConvId.ASSISTANT))
        assertFalse(ConvId.isExternalAgent(ConvId.ASSISTANT))
    }

    @Test
    fun externalAgentConvIdFormattingAndRecognition() {
        val externalId = ConvId.externalAgent("node-12345678", "coder")
        assertEquals("bot:node-12345678/coder", externalId)
        assertTrue(ConvId.isExternalAgent(externalId))
        assertFalse(ConvId.isGroup(externalId))
        assertFalse(ConvId.isAssistant(externalId))
        assertFalse(ConvId.isQuest(externalId))
    }

    @Test
    fun agentSessionKeyPrefixIsHardCutAndLegacyKeysAreInvalid() {
        assertEquals("bot:", ConvId.AGENT_PREFIX, "会话键前缀必须与协议身份前缀同为 bot:")
        val legacyKey = "agent:node-12345678/coder"
        assertFalse(
            ConvId.isExternalAgent(legacyKey),
            "历史 agent: 会话键已失效：按旧端处理，不再识别为外部 Agent 会话",
        )
        assertFalse(ConvId.isExternalAgent("agent:dsh"), "历史两段式 agent: 键同样不识别")
        val current = ConvId.externalAgent("node-12345678", "coder")
        assertTrue(current.startsWith("bot:"), "只产 bot: 新键：$current")
        assertTrue(ConvId.isExternalAgent(current))
    }

    @Test
    fun questConvIdFormattingAndRecognition() {
        val questWarRoom = ConvId.quest("quest-99")
        assertEquals("quest:quest-99", questWarRoom)
        assertTrue(ConvId.isQuest(questWarRoom))
        assertFalse(ConvId.isAssistant(questWarRoom))
        assertFalse(ConvId.isGroup(questWarRoom))
        assertFalse(ConvId.isExternalAgent(questWarRoom))

        val subagentSession = ConvId.quest("quest-99", "worker-1")
        assertEquals("quest:quest-99/worker-1", subagentSession)
        assertTrue(ConvId.isQuest(subagentSession))
    }
}
