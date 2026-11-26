// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * agent 残留批 4 的**上层反向钉**：跨模块的那两半判据住在这里，不放在 `:app`。
 *
 * 原因见 [GuardsLiveInTheUpperLayerTest]：`:composeApp` 依赖 `:app`，只有上层能同时
 * 读两边的源码；在 `:app` 的测试里拼 `composeApp/...` 相对路径会触发那条守卫。
 *
 * 钉住两件事：① 死枚举摘除后，live 的 `attach-team:` wire 前缀及其 composeApp 消费点
 * 仍在；② 21 条自迭代死文案中英成对退场，键集仍逐键对齐且非空。
 */
class AgentResidueUpperLayerGuardTest {

    @Test
    fun attachTeamWirePrefixStillHasItsLiveConsumer() {
        val cardActions = GuardSourceScan.stripComments(
            GuardSourceScan.read("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/AgentCards.kt"),
        )
        assertTrue(
            "ATTACH_TEAM_ACTION_PREFIX + card.attachTeamId" in cardActions,
            "attach-team: 是 live 派单卡动作前缀，不能随 DispatchBlockedCode 死枚举一起删",
        )
    }

    @Test
    fun deadSelfIterationStringKeysAreGoneFromBothLocales() {
        val root = GuardSourceScan.scaffoldRoot()
        val values = listOf(
            "composeApp/src/commonMain/composeResources/values/strings.xml",
            "composeApp/src/commonMain/composeResources/values-en/strings.xml",
        )
        val keySets = values.map { rel ->
            val text = File(root, rel).readText()
            assertTrue("self_iteration_" !in text, "$rel 里还有自迭代死文案")
            Regex("<string\\s+name=\"([^\"]+)\"").findAll(text).map { it.groupValues[1] }.toSet()
        }
        assertEquals(keySets[0], keySets[1], "中英 strings 键集必须逐键对齐")
        assertTrue(keySets[0].isNotEmpty(), "键集为空时对齐恒真 —— 不允许空集通过")
    }
}
