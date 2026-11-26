// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * team folder 退场的**反向钉**：批 1/2 删了协议与域层符号，本批把 UI 消费者也清掉。
 *
 * 为什么用源码守卫：这些残留既不会编译失败（大多数是**可空参数/多余分支**，留着照样绿），
 * 也不会让任何界面测试变红（本仓没有 Compose UI 测试基建）。唯一能钉住它们的办法是
 * 剥掉注释后扫活代码 —— 注释里正当留下历史读数不算残留（见 AGENTS §6）。
 *
 * 反向验证：往 [UI_SOURCES] 任一文件注入一个禁用符号，本测试立刻报出文件名；删掉即绿。
 */
class TeamFolderRemovedUiGuardTest {

    private val uiSources = listOf(
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/App.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/AgentContextCapsule.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatDialogs.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreenArgs.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationListPanel.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationRow.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationsScreen.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/Common.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/GroupInfoDialog.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/SetGroupAgentWorkspacesDialog.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopChatPane.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationWidgets.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt",
        "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopPreviewActions.kt",
    )

    /** 这些是 team folder 的 UI 接缝名；留着就是「域层删了、壳还在假装能用」。 */
    private val forbidden = Regex(
        """TeamFolderRows|TeamFolderProjection|foldTeamRows|expandedTeamConvs|""" +
            """teamFoldersByConv|onToggleTeam|teamSlot|initialExpandedTeamConvs|""" +
            """onSetTeamRoster|onAttachTeam|teamExecutionPort|teamProfiles|""" +
            """TeamMemberDraft|TeamExecutionPort|TeamRosterDialog|DriverModelPicker|""" +
            """\bisTeam\b|\bteamMembers\b|\bteamId\b""",
    )

    @Test
    fun noTeamFolderSeamSurvivesInUiProductionCode() {
        val offenders = mutableListOf<String>()
        uiSources.forEach { path ->
            val live = GuardSourceScan.stripComments(GuardSourceScan.read(path))
            forbidden.findAll(live).forEach { match ->
                val line = live.substring(0, match.range.first).count { it == '\n' } + 1
                offenders += "$path:$line -> ${match.value}"
            }
        }
        assertTrue(
            offenders.isEmpty(),
            "team folder 的 UI 接缝还在（编译不会红，但按钮/分支会假装还能用）：$offenders",
        )
    }

    @Test
    fun ordinaryGroupAndWorkspaceCapabilitiesStillHaveOneImplementation() {
        val panel = GuardSourceScan.stripComments(
            GuardSourceScan.read(
                "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationListPanel.kt",
            ),
        )
        assertTrue("InboxFeedItem.Workspace -> WorkspaceFeedRow(" in panel, "工作区行不能跟着 team 行一起删")

        val groupInfo = GuardSourceScan.stripComments(
            GuardSourceScan.read(
                "composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/GroupInfoDialog.kt",
            ),
        )
        assertTrue("onMentionMember" in groupInfo, "普通群成员长按 @ 是 bot 席位能力，不是 team 能力")
        assertTrue("onStationAgent" in groupInfo, "入驻入口必须保留")

        val bubbles = GuardSourceScan.stripComments(
            GuardSourceScan.read(
                "composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatBubbles.kt",
            ),
        )
        assertTrue("NoticeKind.AgentMentionAmbiguous" in bubbles, "歧义提示改名后 UI 必须消费新名")
        assertTrue("NoticeKind.TeamMentionAmbiguous" !in bubbles, "旧 notice 名不能复活")
    }
}
