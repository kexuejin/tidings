// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/**
 * IM-DEEP-REVIEW-2026-11-24B §2 core P1-1 / P1-2 的反向钉。
 *
 * P1-1：`slugForSenderId` 曾经**不 lowercase**，而 `of()` 先 lowercase 再调它，
 * `AgentMemberName.slug` 自身 lowercase —— 三处规则不同。后果是大小写变体在线上
 * 合成一个人、全大写名在注册侧被误拒、长名截断在台账与线上算出两个身份。
 *
 * P1-2：`of()` 曾经只 require host 非空 —— 超长 host 产出注定被整帧拒收的
 * senderId；含冒号的 host 被 `parse()` 的 `substringBefore(':')` 静默改写身份。
 */
class BotSenderIdNormalizationTest {

    private val host = "a1b2c3d4-6e74-4a7c-aab1-20a1d1284cd6"

    @Test
    fun caseVariantsCollapseToOneSlug() {
        // P1-1 ①：注册去重写 `Dsh`、发帧走 `dsh`，两边必须算出同一个 slug。
        assertEquals(BotSenderId.slugForSenderId("dsh"), BotSenderId.slugForSenderId("Dsh"))
        assertEquals(BotSenderId.slugForSenderId("dsh"), BotSenderId.slugForSenderId("DSH"))
        assertEquals(BotSenderId.of(host, "Dsh"), BotSenderId.of(host, "dsh"))
    }

    @Test
    fun anAllUppercaseNameIsNotNormalizedToNothing() {
        // P1-1 ②：「DSH」必须归一成 dsh，而不是被 slug 抹成空串误拒。
        assertEquals("dsh", BotSenderId.slugForSenderId("DSH"))
        assertEquals("bot:$host:dsh", BotSenderId.of(host, "DSH"))
    }

    @Test
    fun theSenderSlugAndTheMemberSlugFollowTheSameCaseRule() {
        // KDoc 声称「与 AgentMemberName.slug 同一套规则」——这里兑现它。
        for (raw in listOf("DSH", "Dsh", "my-Agent", "Codex_Coder", "Echo-TEAM")) {
            assertEquals(
                AgentMemberName.slug(raw),
                BotSenderId.slugForSenderId(raw),
                "两个归一化入口对「$raw」给出了不同身份",
            )
        }
    }

    @Test
    fun aHostContainingAColonIsRejectedBeforeItRewritesIdentity() {
        assertFailsWith<IllegalArgumentException> {
            BotSenderId.of("host:evil", "dsh")
        }
    }

    @Test
    fun anOverlongHostIsRejectedInsteadOfProducingAnUndeliverableFrame() {
        assertFailsWith<IllegalArgumentException>("超长 host 会让整帧被 isStr(senderId, Limits.ID) 拒收") {
            BotSenderId.of("h".repeat(80), "dsh")
        }
        // UUID 长度仍是合法上限：64 - bot:(4) - :(1) - agentId(23) = 36。
        assertEquals("bot:${"h".repeat(36)}:dsh", BotSenderId.of("h".repeat(36), "dsh"))
    }
}
