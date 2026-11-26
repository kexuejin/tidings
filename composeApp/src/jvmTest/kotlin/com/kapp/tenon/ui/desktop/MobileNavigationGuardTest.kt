// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.desktop

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * U4 底导纪律的源码级守卫（AGENTS §4：能区分对错的守卫，不是"文件里有这个函数名"）。
 *
 * 反向验证：把 `DesktopView.Agents` 或 `DesktopView.Automation` 塞回
 * CompactNavigationBar 的函数体（或让它遍历 DesktopView.entries），本用例必须变红。
 */
class MobileNavigationGuardTest {

    private val navPath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopNavigation.kt"
    private val mobilePath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/MobileNavigation.kt"

    private fun blockOf(path: String, marker: String): String {
        val src = GuardSourceScan.read(path)
        val start = src.indexOf(marker)
        assertTrue(start >= 0, "$path 里找不到 $marker（导航结构被改写了？）")
        val open = src.indexOf('{', start)
        var depth = 0
        for (i in open until src.length) {
            when (src[i]) {
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) return src.substring(open, i)
                }
            }
        }
        error("$marker 的花括号没有闭合")
    }

    @Test
    fun bottomBarIteratesOnlyTheFourMobileTabs() {
        val body = blockOf(navPath, "public fun CompactNavigationBar(")
        assertTrue("MobileTab.entries" in body, "底导必须遍历 MobileTab.entries（四项）")
        assertFalse("DesktopView.entries" in body, "底导不许再遍历旧 DesktopView.entries（七项）")
        for (old in listOf("DesktopView.Agents", "DesktopView.Automation", "desktop_view_agents", "desktop_view_automation")) {
            assertFalse(old in body, "底导里残留旧智能体控制台入口 $old")
        }
    }

    @Test
    fun mobileTabEnumHasExactlyFourEntries() {
        val body = blockOf(mobilePath, "public enum class MobileTab(")
        val count = Regex("\\b(Conversations|Bots|Plugins|Settings)\\(").findAll(body).count()
        assertEquals(4, count, "MobileTab 必须恰好四项：会话/Bot/插件/设置，实得 $count")
        assertFalse("Board(" in body, "底导看板 tab 已裁决删除，MobileTab 不许把它注回来")
        for (old in listOf("Agents", "Automation", "Files", "Cabinet", "Nodes")) {
            assertFalse(Regex("\\b$old\\(").containsMatchIn(body), "MobileTab 不许含旧一级项 $old")
        }
    }

    /**
     * 空态是内容，手机与桌面只许一份定义。桌面此前私有一份 `EmptyState(title, hint)`
     * （只剩两行 Text），与共享组件的图形锚点/副文/出路按钮视觉不同，且后续单边改不同步。
     *
     * 反向验证：把私有副本放回去、或把任一处改回私有调用、或删掉共享组件的图形锚点，
     * 本用例立刻变红。
     */
    @Test
    fun emptyStatesUseTheSharedComponentNotAPrivateCopy() {
        val mobile = GuardSourceScan.stripComments(GuardSourceScan.read(mobilePath))
        assertFalse(
            "private fun EmptyState(" in mobile,
            "桌面又私有一份 EmptyState —— 空态内容会再次单边漂移",
        )
        assertTrue(
            "import com.kapp.tenon.ui.EmptyState" in mobile,
            "桌面没有引用共享的 com.kapp.tenon.ui.EmptyState",
        )
        assertEquals(
            1,
            Regex("""EmptyState\(""").findAll(mobile).count(),
            "Bot/插件名单空态必须走共享组件（看板空态已随 tab 删除）",
        )
        assertTrue(
            "actionLabel = null" in mobile,
            "空态没有显式声明「无行动按钮」—— 文案自带出路，不该凭空多一颗按钮",
        )
        val shared = GuardSourceScan.stripComments(
            GuardSourceScan.read("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/AppStates.kt"),
        )
        assertTrue(
            "fun EmptyState(" in shared && "EmptyGlyph(it)" in shared,
            "共享空态丢了图形锚点 —— 桌面改调它也只会得到另一份缩水空态",
        )
    }

    @Test
    fun dispatchModeDefaultsOffAndPlainAtStaysChat() {
        val chat = GuardSourceScan.read("composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt")
        assertTrue(
            "questDispatchMode by rememberSaveable(peerId) { mutableStateOf(false) }" in chat,
            "派活模式必须默认关——无 intent 的 @ 只能是聊天，不能建卡/真执行",
        )
        assertTrue(
            "intentSelection != null && onSendWithIntent != null" in chat,
            "只有显式 intent 才走 onSendWithIntent；普通 @ 走 onSend（聊天）",
        )
    }

    /**
     * 聊天主题筛选用的是 `topicOf`，它曾住在 feature.board；删底导 tab 时如果连它一起删，
     * 聊天屏会直接编译不过。这里钉住它已落到聊天 feature，且聊天屏不再引用 board 包。
     */
    @Test
    fun chatKeepsItsTopicFilterAfterTheBoardFeatureIsRemoved() {
        val chatScreen = GuardSourceScan.read(
            "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt")
        assertFalse("feature.board" in chatScreen, "聊天屏不许再 import 已删除的 feature.board")
        val topic = GuardSourceScan.read(
            "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/MessageTopic.kt")
        assertTrue("fun topicOf(" in topic, "topicOf 必须留在 feature/chat——聊天按 #主题筛选依赖它")
    }
}
