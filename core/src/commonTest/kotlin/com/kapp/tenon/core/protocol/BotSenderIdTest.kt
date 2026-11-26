// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * agent 的群消息身份 = **(设备, agent)**。
 *
 * 真机现场（2026-10-20 桌面 relay.db）：同一个 agent 在库里是 `agent:DSH` 860 条 /
 * `agent:dsh` 794 条 —— 只差大小写，一个 agent 显示成两个人。而更根本的是：
 * 只写 `bot:<kind>` 时，**两台设备上同名的 agent 在 senderId 里完全一样**，
 * 会被合并成同一个人（用户：「某个设备支持的工具？因为可能存在不同设备有自己的不同的 agent」）。
 */
class BotSenderIdTest {

    private val host = "a1b2c3d4-6e74-4a7c-aab1-20a1d1284cd6"

    @Test
    fun theIdentityCarriesTheHostDevice() {
        assertEquals("bot:$host:dsh", BotSenderId.of(host, "dsh"))
    }

    /** 两台设备上同名的 agent 必须是**两个**发送者。 */
    @Test
    fun theSameAgentNameOnTwoDevicesIsTwoIdentities() {
        val a = BotSenderId.of(host, "dsh")
        val b = BotSenderId.of("bd2d73c5-0ee0-4709-9600-02f650312115", "dsh")
        assertTrue(a != b, "两台设备上的 dsh 不能被当成同一个人：$a vs $b")
    }

    /** agentId 缺失时退回 kind —— 这是唯一的兜底；kind 也没有就**拒绝产出身份**。 */
    @Test
    fun aMissingAgentIdFallsBackToTheKind() {
        assertEquals("bot:$host:native", BotSenderId.of(host, null, "native"))
    }

    /**
     * **债#6：不再有任何内置默认种类。** agentId 与 kind 双缺（或归一化后为空）时
     * 大声失败，而不是静默产出一个 `bot:<host>:dsh` 的幽灵身份 —— 那个名字不是
     * 任何声明给的，收端却会把它当成一个真实 agent 渲染。身份必须来自注册的清单
     * （M2 起）或会话/工作区帧里自报的 kind。
     */
    @Test
    fun anUnnamedAgentRefusesToProduceAnIdentity() {
        assertFailsWith<IllegalArgumentException>("agentId 与 kind 双缺必须大声失败") {
            BotSenderId.of(host, "  ", null)
        }
        assertFailsWith<IllegalArgumentException> {
            BotSenderId.of(host, null, "///")
        }
        assertFailsWith<IllegalArgumentException>("宿主缺失同样不许产出两段式幽灵身份") {
            BotSenderId.of("", "dsh")
        }
    }

    /**
     * **长度预算**：`Limits.ID = 64`。超了会被接收侧 `isStr(senderId, Limits.ID)` 整帧拒收，
     * 而发送侧拿不到任何错误 —— 表现就是"对方没收到"。所以必须主动截断。
     */
    @Test
    fun theIdNeverExceedsTheProtocolLimit() {
        val long = "x".repeat(80)
        val id = BotSenderId.of(host, long)
        assertTrue(id.length <= Limits.ID, "senderId 超长会被整帧拒收：len=${id.length} > ${Limits.ID}")
        assertEquals(BotSenderId.MAX_AGENT_ID, id.removePrefix("bot:$host:").length)
    }

    /** 预算是 23（bot:4 + uuid36 + :1），不是 agent: 时代的 21。 */
    @Test
    fun theAgentIdBudgetIsTwentyThree() {
        assertEquals(23, BotSenderId.MAX_AGENT_ID)
        assertEquals(23, BotSenderId.of(host, "a".repeat(23)).removePrefix("bot:$host:").length)
        assertEquals(
            23,
            BotSenderId.of(host, "a".repeat(24)).removePrefix("bot:$host:").length,
            "超预算要截断，不能产出注定被拒的帧",
        )
    }

    /** 读侧认 `bot:` 的完整形态和两段形态。 */
    @Test
    fun bothBotShapesAreParseable() {
        assertEquals(host to "dsh", BotSenderId.parse("bot:$host:dsh"))
        assertEquals(null to "dsh", BotSenderId.parse("bot:dsh"), "两段式没有设备")
        assertNull(BotSenderId.parse("a1b2c3d4-6e74-4a7c-aab1-20a1d1284cd6"), "人的 nodeId 不是 agent")
        assertNull(BotSenderId.parse("bot:"))
    }

    /** 协议硬切、无兼容层：旧端 `agent:` 消息按旧端处理，parse 返回 null。 */
    @Test
    fun theOldAgentPrefixIsNotParsed() {
        assertNull(BotSenderId.parse("agent:$host:dsh"), "硬切后不认旧前缀")
        assertNull(BotSenderId.parse("agent:dsh"), "旧形态两段式也不认")
    }
}
