// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.domain.model.MessageUi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 「这条消息要不要触发宿主侧的 agent 执行」的判据。
 *
 * 判据只有一份（[RelayController.shouldTriggerAgent]），三个触发点都调它。这条测试钉的是
 * **它自己的语义**，因为这条规则改过一次、而且改之前是真机上看反过的：
 *
 * - 改之前：**1:1 要 `@dsh`**（点进跟宿主私聊还得再 @ 一遍），而**工作区群每条都触发**。
 * - 改之后：1:1 每条都触发；群要么 `@dsh` 点名、要么（工作区群里）**回复 agent 那条**。
 *
 * 为什么必须改：触发之后跑的是宿主本地的执行能力（默认驱动 `NativeRelayDriver`：`bash` /
 * 文件读写 / 代码搜索）。**最宽的触发原本挂在人最多的那个频道上**，而最直接的那条
 * （1:1 找 agent）反而要额外点名。真机实测：一条不带 @ 的群消息，1 秒后 `agent:native` 就回了。
 */
class AgentTriggerRuleTest {

    /** 测试样本种类：kind 是声明数据的替身，不是生产默认（债#6）。 */
    private val KINDS = setOf("dsh")


    @Test
    fun aOneToOneMessageAlwaysTriggers() {
        // 1:1：进这个会话本身就是在指名 agent，没有第三方旁观。
        assertTrue(RelayController.shouldTriggerAgent("随便聊两句", hasAgentIntent = true, groupId = null, isWorkspaceGroup = false, repliedToIsAgent = false, agentKinds = KINDS))
        assertTrue(RelayController.shouldTriggerAgent("@dsh 跑一下测试", hasAgentIntent = true, groupId = null, isWorkspaceGroup = false, repliedToIsAgent = false, agentKinds = KINDS))
    }

    @Test
    fun anOrdinaryGroupNeedsTheMention() {
        assertTrue(RelayController.shouldTriggerAgent("@dsh 帮我看看", hasAgentIntent = true, groupId = "g-1", isWorkspaceGroup = false, repliedToIsAgent = false, agentKinds = KINDS))
        assertFalse(
            RelayController.shouldTriggerAgent("我先去吃饭", hasAgentIntent = true, groupId = "g-1", isWorkspaceGroup = false, repliedToIsAgent = false, agentKinds = KINDS),
            "普通群里闲聊不该拉起宿主的 bash / 文件读写",
        )
        // 「回复 agent 那条」在**普通群**里不算触发 —— 那是工作区群才有的接话语义。
        assertFalse(
            RelayController.shouldTriggerAgent("好", hasAgentIntent = true, groupId = "g-1", isWorkspaceGroup = false, repliedToIsAgent = true, agentKinds = KINDS),
            "普通群里的接话不该变成一次执行",
        )
    }

    @Test
    fun aWorkspaceGroupTriggersOnTheMentionOrOnAPickUp() {
        assertTrue(
            RelayController.shouldTriggerAgent("@dsh 继续", hasAgentIntent = true, groupId = "ws-1", isWorkspaceGroup = true, repliedToIsAgent = false, agentKinds = KINDS),
            "点名永远算",
        )
        assertTrue(
            RelayController.shouldTriggerAgent("那就按这个来吧", hasAgentIntent = true, groupId = "ws-1", isWorkspaceGroup = true, repliedToIsAgent = true, agentKinds = KINDS),
            "接 agent 的话不必再 @ 一遍 —— 否则收窄群规则就成了纯损失",
        )
        assertFalse(
            RelayController.shouldTriggerAgent("我先去吃饭", hasAgentIntent = true, groupId = "ws-1", isWorkspaceGroup = true, repliedToIsAgent = false, agentKinds = KINDS),
            "工作区群里**别人之间的闲聊**不该触发 —— 这条正是这次改掉的东西",
        )
    }

    @Test
    fun theMentionMatchIsCaseInsensitiveAndWordBounded() {
        assertTrue(RelayController.isMentioningAgent("@dsh 在吗", KINDS))
        assertTrue(RelayController.isMentioningAgent("@DSH 在吗", KINDS))
        assertTrue(RelayController.isMentioningAgent("hey @Dsh 在吗", KINDS))
        assertFalse(RelayController.isMentioningAgent("@dshx 这不是点名", KINDS), "词边界：@dshx 不是 @dsh")
        assertFalse(RelayController.isMentioningAgent("dsh 没有 @", KINDS))
    }

    /**
     * **`@<kind>-<workspace>` 也要能叫醒**（与 `mentionToken` 同源）。
     *
     * 真身：`mentionToken` 现在产出 `@dsh-teahouse`（带 workspace 名），而正则只认裸
     * `@dsh` 的话，插入的名字与判据就分叉了 —— 那就是本仓反复出现的「@ 了却叫不醒」。
     */
    @Test
    fun aWorkspaceQualifiedMentionAlsoWakesTheAgent() {
        assertTrue(RelayController.isMentioningAgent("@dsh-teahouse 跑一下测试", KINDS))
        assertTrue(RelayController.isMentioningAgent("@DSH-TEAHOUSE 大小写不敏感", KINDS))
        // 边界仍然要严：`@dshx` 与 `@dsh_extra` 都不是点名（既有测试钉着，别放松）。
        assertFalse(RelayController.isMentioningAgent("@dshx 不是", KINDS))
        assertFalse(RelayController.isMentioningAgent("@dsh_extra 不是", KINDS))
        // 剥掉 mention 之后正文要干净（`-` 那段一起剥，不留残渣）。
        assertEquals("跑一下测试", RelayController.extractAgentPrompt("@dsh-teahouse 跑一下测试", KINDS))
    }

    /**
     * 「@所有人」是**称呼**不是任务内容：真机 UX 轮现场（2026-11-19），`@所有人 @e2e
     * 追加xx` 的工单标题是「@所有人 追加xx」—— 地址词漏进标题，用户点的 @e2e 被剥了、
     * 群发称呼却留在卡面上。剥 agent mention 的同一条契约（D18：prompt 剥净 @）要
     * 覆盖到称呼。
     */
    @Test
    fun theAllMentionIsStrippedFromThePromptLikeAnyAgentMention() {
        // 中文形态（手机端 zh locale 插入的 token）
        assertEquals("追加xx", RelayController.extractAgentPrompt("@所有人 @dsh 追加xx", KINDS))
        // 英文形态（桌面端 en locale 插入的 token；大小写不敏感）
        assertEquals("追加xx", RelayController.extractAgentPrompt("@All @dsh 追加xx", KINDS))
        assertEquals("追加xx", RelayController.extractAgentPrompt("@all 追加xx", KINDS))
        // 词边界：`@allx` 不是称呼，原样保留
        assertEquals("@allx 加一下", RelayController.extractAgentPrompt("@allx 加一下", KINDS))
        // 没有 agent 点名时称呼照样剥（它在 any-mention 剥离集合里，与 agentKinds 无关）
        assertEquals("重跑", RelayController.extractAgentPrompt("@所有人 重跑", emptySet()))
        // 兜底不变：全剥空了就还原原文，绝不派一句空 prompt
        assertEquals("@dsh", RelayController.extractAgentPrompt("@dsh", KINDS))
    }

    @Test
    fun onlyAnAgentAuthoredMessageCountsAsTheReplyTarget() {
        fun msg(senderId: String?) = MessageUi(id = "m", peerId = "group:g-1", mine = false, text = "x", at = 1, senderId = senderId)
        assertTrue(RelayController.isAgentAuthored(msg("bot:dsh")))
        assertTrue(RelayController.isAgentAuthored(msg("bot:native")))
        assertFalse(RelayController.isAgentAuthored(msg("agent:dsh")), "协议硬切：旧端 agent: 前缀按旧端处理")
        assertFalse(RelayController.isAgentAuthored(msg("bd2d73c5-0ee0-4709-9600-02f650312115")), "真人 nodeId 不算")
        assertFalse(RelayController.isAgentAuthored(msg(null)))
        assertFalse(RelayController.isAgentAuthored(null), "找不到那条消息 = 不是接 agent 的话")
    }
}
