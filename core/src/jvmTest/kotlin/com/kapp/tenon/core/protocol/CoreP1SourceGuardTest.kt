// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * IM-DEEP-REVIEW-2026-11-24B §2 core P1-5 / P1-6 的源码级钉子。
 *
 * P1-5：`agentState` 四态原本在校验端是私有字面量、生产端另写三份；取值域必须
 * 只有一个定义点并被两端共引用。编译期常量内联后运行期看不出「谁引用谁」，只能读源码。
 *
 * P1-6：`BotSenderId` 的 KDoc 曾声称按 UTF-8 字节算预算，而线上 `isStr` 实际按
 * UTF-16 码元 —— 错误的理由会误导后来的人放宽归一化。这里钉住文档与实际判据一致。
 */
class CoreP1SourceGuardTest {

    private val codecRel = "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecMsg.kt"
    private val noticeRel = "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AssistantQuestNotice.kt"
    private val botRel = "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/BotSenderId.kt"

    private fun live(relative: String): String = GuardSourceScan.stripComments(GuardSourceScan.read(relative))

    @Test
    fun agentStateValuesLiveInOnePublicDomainUsedByBothEnds() {
        val codec = live(codecRel)
        val notice = live(noticeRel)

        assertTrue("object GroupAgentStates" in codec, "四态必须提成 core 公共 object")
        for (declaration in listOf(
            "const val ACCEPT = \"accept\"",
            "const val BLOCKED = \"blocked\"",
            "const val COMPLETED = \"completed\"",
            "const val FAILED = \"failed\"",
        )) {
            assertTrue(declaration in codec, "公共取值域缺声明：$declaration")
        }
        assertTrue("GroupAgentStates.ALL" in codec, "校验端必须引用公共闭集，而不是自己的字面量")

        val producer = notice.substringAfter("fun QuestStatus.toProtocolAgentState()")
            .substringBefore("fun QuestStatus.toAgentCardState()")
        for (state in listOf("blocked", "completed", "failed")) {
            assertFalse(
                "\"$state\"" in producer,
                "生产端不能再抄 \"$state\" 字面量 —— 取值域漂移的 AGENTS §3 第 7 种缺陷",
            )
        }
        assertTrue("GroupAgentStates.BLOCKED" in producer)
        assertTrue("GroupAgentStates.COMPLETED" in producer)
        assertTrue("GroupAgentStates.FAILED" in producer)
    }

    @Test
    fun botSenderIdDocStatesTheActualReasonNotAnImaginedByteBudget() {
        val raw = GuardSourceScan.read(botRel)
        assertFalse("UTF-8" in raw, "线上 isStr 按 UTF-16 码元计长，不是 UTF-8 字节")
        assertFalse("按字节" in raw, "别再拿字节预算当放宽/收紧的理由")
        assertTrue("UTF-16" in raw || "码元" in raw, "KDoc 要写明真实判据")
        assertTrue("冒号" in raw, "真实理由之一是消掉 parse 的冒号歧义")
        assertTrue("AgentMemberName.slug" in raw, "真实理由之二是与成员名 slug 对齐")
    }
}
