// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.agent.plugins.PluginAgentRef
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * IM-DEEP-REVIEW-2026-11-24B §2 core P1-1 的注册侧反向钉。
 *
 * 注册去重用 `slugForSenderId(原文)`、发帧走 `of()`（先 lowercase）——两个函数算出
 * 的身份不同，于是「注册看到两个人、线上合成一个人」。这里同时钉：
 *  ① 大小写变体必须判重复；
 *  ② 全大写 `DSH` 不再被误拒；
 *  ③ 去重必须调用与 `of()` **同一个**归一化函数（源码级守卫，类型系统表达不了）。
 */
class PluginSenderIdentityDedupTest {

    private fun manifest(leaderId: String, memberIds: List<String>) = PluginManifest(
        pluginId = "p1",
        name = "P1",
        leader = PluginAgentRef(agentId = leaderId, name = leaderId, role = "lead"),
        members = memberIds.map { PluginAgentRef(agentId = it, name = it, role = "member") },
    )

    @Test
    fun caseVariantsAreOneIdentityAtRegistration() {
        val verdict = PluginRegistration.validate(manifest("Dsh", listOf("dsh")))
        assertTrue(
            verdict is PluginRegistration.Verdict.Rejected && verdict.error == "duplicate-agent-id",
            "Dsh / dsh 在 senderId 里是同一个人，注册必须判重：$verdict",
        )
    }

    @Test
    fun aPairThatTheFrameBuilderCollapsesIsAlsoCaughtAtRegistration() {
        // 现行 bug 的形状：首字符大小写让注册 slug 不同（"b"*22 vs "a"+"b"*22），
        // 但 of() lowercase 后两者都截成 "a"+"b"*22 —— 线上合成一个人。
        val leader = "A" + "b".repeat(22)
        val member = "a" + "b".repeat(22)
        assertEquals(BotSenderId.of("node-1", leader), BotSenderId.of("node-1", member))
        val verdict = PluginRegistration.validate(manifest(leader, listOf(member)))
        assertTrue(
            verdict is PluginRegistration.Verdict.Rejected && verdict.error == "duplicate-agent-id",
            "of() 已把两者合成一个 senderId，注册不能放行：$verdict",
        )
    }

    @Test
    fun anAllUppercaseAgentIdIsNotFalselyRejected() {
        val verdict = PluginRegistration.validate(manifest("DSH", emptyList()))
        assertNull(verdict, "DSH 归一后是 dsh，不该被 slug 误拒：$verdict")
    }

    @Test
    fun registrationDedupCallsTheSameNormalizerAsTheFrameBuilder() {
        val manifestSrc = GuardSourceScan.stripComments(
            GuardSourceScan.read("agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginManifest.kt"),
        )
        val botSrc = GuardSourceScan.stripComments(
            GuardSourceScan.read("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/BotSenderId.kt"),
        )
        val dedup = manifestSrc.substringAfter("val slugs = HashSet<String>()")
            .substringBefore("manifest.capabilities.forEach")
        assertTrue("senderSlug(" in dedup, "注册去重必须走 of() 的同一个归一化入口")
        assertFalse("slugForSenderId(" in dedup, "注册去重不得再单独调原始 slug 函数")

        val ofBody = botSrc.substringAfter("fun of(").substringBefore("fun senderSlug(")
        assertTrue("senderSlug(" in ofBody, "of() 也必须走同一个归一化入口")
    }
}
