// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** 上层反向守卫：自迭代死文案中英成对退场，键集逐键对齐且非空。 */
class AgentResidueUpperLayerGuardTest {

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
