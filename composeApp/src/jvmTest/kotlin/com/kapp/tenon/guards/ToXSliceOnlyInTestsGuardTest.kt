// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** 4.5 守卫 D：toXSlice() 只许在测试/预览里出现（生产壳不得借它把整状态喂回去）。 */
class ToXSliceOnlyInTestsGuardTest {

    private val roots = listOf(
        "composeApp/src/commonMain/kotlin",
        "desktopApp/src/main/kotlin",
    )

    @Test
    fun productionUiDoesNotProjectTheWholeState() {
        val files = GuardSourceScan.kotlinFiles(*roots.toTypedArray())
        // 纯反例守卫：扫描清单一旦为空，"没有 offender" 恒真。先证明扫到了东西。
        assertTrue(files.isNotEmpty(), "ToXSlice 守卫一个 .kt 都没扫到 —— 空清单会让本用例恒真")
        val offenders = mutableListOf<String>()
        for (path in files) {
            val live = GuardSourceScan.stripComments(GuardSourceScan.read(path))
            for (fn in listOf("toChatSlice(", "toAgentSlice(", "toNodeSlice(", "toSettingsSlice(", "toChromeSlice(", "toTransferSlice(", "toAvatarSlice(")) {
                if (live.contains(fn)) offenders += path + " -> " + fn
            }
        }
        assertTrue(offenders.isEmpty(), "生产 UI 出现整状态投影（toXSlice 只许测试/预览使用）：" + offenders.joinToString(" | "))
    }

    @Test
    fun aMissingScanRootFailsClosed() {
        // 量具自检：根写错必须报错，不许静默返回空清单（否则本文件上一条会假绿）。
        assertFailsWith<AssertionError> {
            GuardSourceScan.kotlinFiles("composeApp/src/this-root-does-not-exist")
        }
    }
}
