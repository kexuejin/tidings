// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.ui.components

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 守卫 UX 规范 V1 §2.4「宿主休眠 / 离线感知」的两条落点：`@` 候选徽标与发送侧温暖提示。
 *
 * ## 措辞上的一处如实收窄
 *
 * 规范写的是「电脑休眠中」，但本端**只有** `SenderIdentity.online == false` 这一个事实：
 * 休眠、断网、关机、进程被杀在节点表里长得一模一样。把它断言成「休眠」是编造，
 * 把「唤醒后自动断点续传」写成承诺也超出了协议能保证的范围（群消息为离线成员入队，
 * 宿主回来后是否继续跑由宿主决定）。所以资源文案只说「休眠/离线」与「消息已排队，
 * 恢复连接后继续处理」。已存在的会话内横幅不受本笔约束。
 *
 * ## 判据为什么是源码级
 *
 * 本仓没有 Compose UI 测试基建，而这两条都在 Composable / 局部函数内部：候选行画不画
 * 徽标、发送时置不置提示态，单测够不到。与 `WorkspaceGroupCreateDialogGuardTest`
 * 同一取舍：先剥注释再逐片段匹配，并且**每一段都必须能被摘除判红**（变异自检），
 * 否则「某个词在文件里出现过」这种弱判据会假绿。
 *
 * 反向验证：本守卫先于实现落地，实现前判红；实现后转绿。守卫自身不能引用尚不存在的
 * 新函数，否则实现前是编译错而不是测试红 —— 所以这里只用文本判据，不 `import` 新符号。
 */
class OfflineHostAwarenessGuardTest {

    private val composerPath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/MessageComposer.kt"
    private val chatPath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt"
    // 桌面侧必须进扫描根：此前只扫手机侧，桌面把候选行抄成内联副本、整块不读 isHostOffline
    // 时守卫照样绿 —— 用户可见的漂移就是这样漏过去的。
    private val desktopComposerPath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopComposer.kt"
    private val desktopPanePath = "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopChatPane.kt"
    private val zhPath = "composeApp/src/commonMain/composeResources/values/strings.xml"
    private val enPath = "composeApp/src/commonMain/composeResources/values-en/strings.xml"

    private fun live(path: String): String =
        GuardSourceScan.stripComments(GuardSourceScan.read(path))

    private val xmlComment = Regex("""<!--[\s\S]*?-->""")
    private val declaredEntry = Regex("""<string\s+name=""")
    private val entry = Regex("""<string\s+name="([^"]+)"\s*>([\s\S]*?)</string>""")

    /** 剥注释后逐条取值；解析数与声明数对不上就返回空表（宁可报红，不许恒真）。 */
    private fun values(xml: String): Map<String, String> {
        val stripped = xmlComment.replace(xml, "")
        val declared = declaredEntry.findAll(stripped).count()
        val parsed = entry.findAll(stripped).associate { it.groupValues[1] to it.groupValues[2].trim() }
        return if (declared == parsed.size) parsed else emptyMap()
    }

    private val keys = listOf("chat_mention_host_offline", "chat_offline_host_send_hint")

    /**
     * 实现必须同时满足的六组事实；任何一组摘掉都得判红。
     *
     * 桌面那一组是本次补的：数据（`MentionTarget.isHostOffline`）经 `ChatScreen` →
     * `DesktopChatPane` → `DesktopComposer` 传到，但**渲染此前整块丢失**。所以这里不只
     * 看数据有没有传，还看桌面是否真的调用共享渲染、是否把过滤后的 `visibleTargets`
     * 交了进去 —— 只检查「文件里出现过 isHostOffline」会假绿。
     */
    private fun wired(
        composer: String,
        chat: String,
        desktop: String,
        desktopPane: String,
        zh: String,
        en: String,
    ): Boolean {
        val zhValues = values(zh)
        val enValues = values(en)
        if (zhValues.isEmpty() || enValues.isEmpty()) return false
        if (keys.any { zhValues[it].isNullOrBlank() || enValues[it].isNullOrBlank() }) return false
        return listOf(
            // ① 候选模型带离线位，默认 false（漏传的调用点不会凭空标红）。
            "val isHostOffline: Boolean = false,",
            // ② 共享纯投影把这个位翻成「置灰 + 徽标」，渲染只认投影。
            "internal fun mentionItemVisual(",
            "offlineBadge = target.isHostOffline,",
            "if (visual.offlineBadge) {",
            "Res.string.chat_mention_host_offline",
            // ③ 匹配助手必须存在（调用方在聊天屏，那里另有判据）。
            "internal fun offlineMentionTokenIn(",
        ).all { composer.contains(it) } && listOf(
            // ④ 离线位只由「agent 宿主明确报了离线」推出来，null（不知道）不标红。
            "isHostOffline = identity.isAgent && identity.online == false",
            "val offlineMentionByToken",
            "var offlineHostName by remember(peerId)",
            // ⑤ 发送即评估；下一次编辑草稿就撤掉提示，不是永久挂着。
            "offlineHostName = offlineMentionTokenIn(body, offlineMentionByToken.keys)",
            "offlineHostName = null",
            // ⑥ 提示真的画在输入区上方，用资源文案而不是硬编码中文。
            "Res.string.chat_offline_host_send_hint",
        ).all { chat.contains(it) } && listOf(
            // ⑦ 桌面数据入口仍是同一个模型（isHostOffline 随对象一起过来）。
            "mentionTargets: List<MentionTarget> = emptyList(),",
            // ⑧ 桌面真的调用共享渲染，而不是自己内联一份候选行。
            "MentionDropdownItems(",
            "visibleTargets = visibleTargets,",
            // ⑨ 插文本 / 移光标留在桌面回调里（外壳接缝，不塞进共享组件）。
            "onSelectMention = { token ->",
        ).all { desktop.contains(it) } && listOf(
            // ⑩ ChatScreen 的候选（含离线位）确实透传到了桌面壳。
            "mentionTargets = args.mentionTargets,",
        ).all { desktopPane.contains(it) }
    }

    private fun liveSources() = listOf(
        live(composerPath),
        live(chatPath),
        live(desktopComposerPath),
        live(desktopPanePath),
        GuardSourceScan.read(zhPath),
        GuardSourceScan.read(enPath),
    )

    @Test
    fun offlineAwarenessIsWiredEndToEnd() {
        val s = liveSources()
        assertTrue(
            wired(s[0], s[1], s[2], s[3], s[4], s[5]),
            "§2.4 的候选徽标 / 离线位派生 / 桌面共享渲染 / 发送侧提示没有全链路接线",
        )
    }

    @Test
    fun bothLocalesCarryTheSameKeys() {
        val zhValues = values(GuardSourceScan.read(zhPath))
        val enValues = values(GuardSourceScan.read(enPath))
        assertTrue(zhValues.isNotEmpty() && enValues.isNotEmpty(), "资源解析完整性")
        keys.forEach { key ->
            assertTrue(zhValues.containsKey(key), "中文资源缺 $key")
            assertTrue(enValues.containsKey(key), "英文资源缺 $key")
        }
        // 新文案不许把刚收口掉的「工作区」再带回来。
        keys.forEach { key ->
            assertFalse(zhValues[key].orEmpty().contains("工作区"), "$key 的中文值带回了工程词汇")
            assertFalse(enValues[key].orEmpty().contains("Workspace", ignoreCase = true), "$key 的英文值带回了工程词汇")
        }
        assertEquals(zhValues.size, enValues.size, "双语逐键对账")
    }

    @Test
    fun everyCriticalFragmentIsRemovalSensitive() {
        val s = liveSources()
        val composer = s[0]; val chat = s[1]; val desktop = s[2]
        val desktopPane = s[3]; val zh = s[4]; val en = s[5]
        assertTrue(wired(composer, chat, desktop, desktopPane, zh, en), "变异自检的起点必须是绿")

        val composerFragments = listOf(
            "val isHostOffline: Boolean = false,",
            "internal fun mentionItemVisual(",
            "offlineBadge = target.isHostOffline,",
            "if (visual.offlineBadge) {",
            "Res.string.chat_mention_host_offline",
            "internal fun offlineMentionTokenIn(",
        )
        val chatFragments = listOf(
            "isHostOffline = identity.isAgent && identity.online == false",
            "val offlineMentionByToken",
            "var offlineHostName by remember(peerId)",
            "offlineHostName = offlineMentionTokenIn(body, offlineMentionByToken.keys)",
            "offlineHostName = null",
            "Res.string.chat_offline_host_send_hint",
        )
        // 桌面三段各自都能单独把判据弄红：只留数据不调共享渲染、或调了渲染却传全量
        // 候选，都不算接线。
        val desktopFragments = listOf(
            "mentionTargets: List<MentionTarget> = emptyList(),",
            "MentionDropdownItems(",
            "visibleTargets = visibleTargets,",
            "onSelectMention = { token ->",
        )
        val desktopPaneFragments = listOf("mentionTargets = args.mentionTargets,")
        composerFragments.forEach { why ->
            assertFalse(
                wired(composer.replace(why, ""), chat, desktop, desktopPane, zh, en),
                "摘掉「$why」后判据仍为真 ⇒ 这段是摆设",
            )
        }
        chatFragments.forEach { why ->
            assertFalse(
                wired(composer, chat.replace(why, ""), desktop, desktopPane, zh, en),
                "摘掉「$why」后判据仍为真 ⇒ 这段是摆设",
            )
        }
        desktopFragments.forEach { why ->
            assertFalse(
                wired(composer, chat, desktop.replace(why, ""), desktopPane, zh, en),
                "摘掉桌面「$why」后判据仍为真 ⇒ 桌面这一半是摆设",
            )
        }
        desktopPaneFragments.forEach { why ->
            assertFalse(
                wired(composer, chat, desktop, desktopPane.replace(why, ""), zh, en),
                "摘掉透传「$why」后判据仍为真 ⇒ 离线位没真正到桌面",
            )
        }
        keys.forEach { key ->
            listOf(zhPath to zh, enPath to en).forEach { (path, xml) ->
                val mutated = xml.replace(Regex("""<string name="$key">[\s\S]*?</string>"""), "")
                assertFalse(
                    wired(composer, chat, desktop, desktopPane, if (path == zhPath) mutated else zh, if (path == enPath) mutated else en),
                    "$key 在 $path 里被摘掉后判据仍为真",
                )
            }
        }
        // 反向对照：换掉一段无关文本不该把判据弄红（防止「任何改动都判红」的假绿）。
        assertTrue(
            wired(composer.replace("chat_mention_all", "chat_mention_all_placeholder"), chat, desktop, desktopPane, zh, en),
            "无关文本替换不该影响判据",
        )
    }

    @Test
    fun guardIsNotFooledByCommentsOrEmptySources() {
        val zh = GuardSourceScan.read(zhPath)
        val en = GuardSourceScan.read(enPath)
        assertFalse(wired("", "", "", "", zh, en), "空源码必须判红，不能恒真")
        assertFalse(
            wired(
                "// val isHostOffline: Boolean = false,\n/* Res.string.chat_mention_host_offline */",
                "/* Res.string.chat_offline_host_send_hint */",
                "// MentionDropdownItems(",
                "/* mentionTargets = args.mentionTargets, */",
                zh,
                en,
            ),
            "只出现在注释里的片段不能算接线",
        )
    }

    /* ===== 匹配助手的行为判据 =====
     *
     * 这几条只能在实现落地之后写：实现前引用尚不存在的符号是编译错，不是测试红，
     * 那会毁掉「先红后绿」的读数。源码级守卫负责反向验证，这里负责行为边界。
     */

    @Test
    fun offlineTokenMatchesWholeWordsOnly() {
        val offline = setOf("@DSH", "@coder")
        assertEquals("@DSH", offlineMentionTokenIn("@DSH 请跑一下门禁", offline))
        assertEquals("@coder", offlineMentionTokenIn("麻烦 @coder, 看看这个补丁", offline))
        // `@coder2` 是一个不同的席位，不能让 `@coder` 的子串命中它。
        assertEquals(null, offlineMentionTokenIn("@coder2 请跑一下门禁", offline))
        assertEquals(null, offlineMentionTokenIn("普通一句话", offline))
    }

    @Test
    fun offlineTokenNeedsBothANonEmptyBodyAndOfflineCandidates() {
        assertEquals(null, offlineMentionTokenIn("", setOf("@DSH")))
        assertEquals(null, offlineMentionTokenIn("   ", setOf("@DSH")))
        // 在线态未知 / 全体在线时不该凭空弹提示。
        assertEquals(null, offlineMentionTokenIn("@DSH 开始", emptySet()))
    }

    /* ===== 候选行展示投影的行为判据（手机与桌面共用同一份） =====
     *
     * 没有 Compose UI 测试基建，所以「徽标到底画没画」靠共享纯投影 + 源码守卫：
     * 投影判错 ⇒ 这里红；投影对了但渲染没用它 ⇒ wired() 的「if (visual.offlineBadge)」红。
     */

    @Test
    fun offlineHostIsDimmedAndBadgedInTheSharedProjection() {
        val visual = mentionItemVisual(
            MentionTarget(
                token = "@DSH",
                label = "DSH",
                note = "资料未到",
                isAgent = true,
                isHostOffline = true,
            ),
        )
        assertTrue(visual.titleMuted, "离线宿主的 token 必须置灰")
        assertTrue(visual.offlineBadge, "离线宿主必须前置「休眠/离线」徽标")
        assertEquals("资料未到", visual.note, "副文不能因为离线而丢失")
        assertTrue(visual.botBadge, "agent 的 BOT 徽标与离线徽标同槽共存")
    }

    @Test
    fun onlineHostHasNoOfflinePresentation() {
        val visual = mentionItemVisual(
            MentionTarget(token = "@DSH", label = "DSH", isAgent = true, isHostOffline = false),
        )
        assertFalse(visual.titleMuted, "在线宿主不许置灰")
        assertFalse(visual.offlineBadge, "在线宿主不许画离线徽标")
        assertEquals(null, visual.note, "没有副文就不画")
        assertTrue(visual.botBadge, "在线 agent 仍有 BOT 徽标")
    }

    @Test
    fun filteringCandidatesKeepsTheOfflineFlag() {
        val targets = listOf(
            MentionTarget("@DSH", "DSH", isAgent = true, isHostOffline = true),
            MentionTarget("@panda", "panda", isAgent = true),
        )
        val filtered = filterMentionTargets(targets, "dsh")
        // 桌面把过滤后的列表交给共享渲染；若过滤把离线位抹掉，徽标仍然到不了用户。
        assertTrue(filtered.any { it.token == "@DSH" && it.isHostOffline }, "前缀过滤丢了离线位")
        assertTrue(filtered.none { it.token == "@panda" }, "前缀过滤没生效")
    }

    @Test
    fun hostLabelAndGrantBadgeProjectCleanlyInMentionVisual() {
        val visual = mentionItemVisual(
            MentionTarget(
                token = "@coder",
                label = "Coder",
                note = null,
                isAgent = true,
                isHostOffline = false,
                hostLabel = "Mac Studio",
                requiresHostGrant = true,
                structuredId = "bot:mac-studio:coder",
            ),
        )
        assertEquals("Mac Studio", visual.note)
        assertTrue(visual.botBadge)
        assertTrue(visual.requiresGrantBadge)
        assertFalse(visual.offlineBadge)

        val offlineVisual = mentionItemVisual(
            MentionTarget(
                token = "@coder",
                label = "Coder",
                note = "profile missing",
                isAgent = true,
                isHostOffline = true,
                hostLabel = "Mac Studio",
                requiresHostGrant = true,
            ),
        )
        assertEquals("Mac Studio · profile missing", offlineVisual.note)
        assertTrue(offlineVisual.offlineBadge)
        assertFalse(offlineVisual.requiresGrantBadge, "offline badge takes precedence over grant badge")
    }
}
