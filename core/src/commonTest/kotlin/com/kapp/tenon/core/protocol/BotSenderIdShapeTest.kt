// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * **`senderId` 必须能被无歧义地还原，且永不超 `Limits.ID` 字节。**
 *
 * 两个真实缺陷（都在这一版修掉，各有真机后果）：
 *
 * ## ① 非 ASCII 名字吃掉整条身份的码元预算
 *
 * `Limits.ID = 64`，线上 `isStr` 按 **UTF-16 码元**计长；ASCII 短名的一个字符就是一个
 * 码元，而中文等增补字符会占两个。归一化成 ASCII 之后，这里的字符数检查与线上判据
 * 才是同一把尺子（本测试额外按 UTF-8 字节做更保守的自检）。不归一化时超预算会让
 * `isStr(o["senderId"], Limits.ID)` 为假 ⇒ **整帧拒收**，而发送侧拿不到任何错误 ——
 * 症状是「对方没收到」，与 `BotSenderId` 类 KDoc 记的那条一模一样。
 *
 * ## ② 写侧不禁冒号、读侧按冒号切
 *
 * 写进 `bot:host:my:agent`、`parse` 用 `substringAfterLast(':')` 读回来是
 * `(host, "agent")` —— 身份被悄悄改写，两个不同的 agent 会合并成同一个人。
 */
class BotSenderIdShapeTest {

    private val host = "a1b2c3d4-6e74-4a7c-aab1-20a1d1284cd6"

    /** **产出的 id 必须放得进 `Limits.ID` 字节。** 混合名里的 ASCII 部分也不许超。 */
    @Test
    fun theProducedIdNeverExceedsTheByteBudget() {
        val cases = listOf(
            "dsh",
            "a".repeat(200),
            "codex-with-a-very-long-alias",
            "中文-混合-English-名字",
        )
        for (raw in cases) {
            val id = BotSenderId.of(host, raw, "dsh")
            val bytes = id.encodeToByteArray().size
            assertTrue(
                bytes <= Limits.ID,
                "senderId 超字节预算会让整帧被拒收（发送侧无感知）：" + raw.take(12) +
                    " → " + bytes + " > " + Limits.ID,
            )
        }
    }

    /** **写进去什么，读回来就是什么** —— 含冒号的 agent 名不许被截断。 */
    @Test
    fun aColonInTheAgentNameDoesNotChangeTheParsedIdentity() {
        val id = BotSenderId.of(host, "my:agent", "dsh")
        val parsed = BotSenderId.parse(id)
        assertEquals(host, parsed?.first, "host 必须还原")
        assertTrue(
            parsed?.second?.isNotEmpty() == true,
            "agentId 不该被切成空：写侧要保证它不含分隔符",
        )
        // 归一化之后冒号变成 `-`，身份不会再被切开。
        assertEquals("my-agent", parsed?.second)
    }

    /** 往返恒等：任意输入产出的 id，parse 回来必须还是 (host, 规范化后的名字)。 */
    @Test
    fun everyProducedIdRoundTrips() {
        val names = listOf("dsh", "DSH", "my:agent", "a b_c", "x".repeat(80))
        for (raw in names) {
            val id = BotSenderId.of(host, raw, "dsh")
            val parsed = BotSenderId.parse(id)
            assertEquals(host, parsed?.first, "host 往返失败：" + raw)
            assertTrue(
                parsed?.second?.isNotBlank() == true,
                "agentId 往返成了空：" + raw + " → " + id,
            )
            // 再跑一遍不该再变（幂等）
            assertEquals(id, BotSenderId.of(host, parsed?.second, "dsh"), "归一化必须幂等：" + raw)
        }
    }

    /** 协议硬切、无兼容层：旧端 `agent:` 前缀按旧端处理，`parse` 一律返回 null。 */
    @Test
    fun theOldAgentPrefixIsNotRecognized() {
        assertNull(BotSenderId.parse("agent:dsh"))
        assertNull(BotSenderId.parse("agent:$host:dsh"))
    }

    /**
     * **全非 ASCII 的名字拒绝产出身份**（债#6）：slug 归一化后为空 ⇒ 大声失败，
     * 而不是静默退回某个内置种类的幽灵身份。注册方（插件清单）必须在源头给出
     * 可 slug 化的名字。混合名（含 ASCII 段）不受影响 —— 保留 ASCII 部分即可。
     */
    @Test
    fun aNameThatCannotBeSlugifiedIsRejected() {
        assertFailsWith<IllegalArgumentException> {
            BotSenderId.of(host, "智能体名字很长很长的二十一个字", null)
        }
        assertFailsWith<IllegalArgumentException> {
            BotSenderId.of(host, "中文名", null)
        }
    }
}
