// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 团队概念在 `:app` 域层退场的**反向钉**。
 *
 * 团队投影/名册/档案/派单路由一旦被谁「顺手加回来」，本测试立刻红 —— 不是靠
 * 编译失败偶然发现，而是主动断言活代码里一个 team 符号都没有（剥注释后匹配，
 * 避免被正常的说明性注释绊倒，AGENTS §4）。
 *
 * 同时钉住**保留能力**：bot 席位 @ 判据、工作区归因、员工档案与 driver 模型、
 * 声明构造收口都还在。删 team 不得以牺牲这些能力为代价。
 */
class TeamFolderRemovedDomainGuardTest {

    private fun appProductionFiles(): List<File> {
        val root = GuardSourceScan.scaffoldRoot()
        return listOf("commonMain", "jvmSharedMain", "jvmMain", "androidMain")
            .mapNotNull { set -> File(root, "app/src/$set/kotlin").takeIf { it.isDirectory } }
            .flatMap { dir -> dir.walkTopDown().filter { it.isFile && it.extension == "kt" } }
    }

    /** 活代码（剥掉注释）里出现任一 team 符号的相对路径。 */
    private fun filesWithTeamSymbols(needles: Set<String>): Set<String> = appProductionFiles()
        .map { it to GuardSourceScan.stripComments(it.readText()) }
        .filter { (_, text) -> needles.any { it in text } }
        .map { (file, _) -> file.absolutePath.removePrefix(GuardSourceScan.scaffoldRoot().absolutePath + "/") }
        .toSet()

    private val removedTeamSymbols = setOf(
        // 团队专属文件 / 模型 / 投影
        "TeamFolders", "TeamFolderUi", "TeamMemberUi", "TeamProfile", "TeamScaffold",
        "TeamExecution", "TeamMemberInfo", "TeamMemberDraft", "TeamRosterValidation",
        "AgentTeamUi", "AgentHubTeamMemberUi", "AgentAssignmentUi", "agentAssignments",
        "ExecutionMatrix", "teamDisplayName", "orphanTeams",
        // core 已删的协议字段 / 取值域（app 里不得再引用）
        "EntityTypes", "isTeam", "entityType", "teamMembers", "teamId", "teamName",
        "teamProfiles", "resolveTeamMention", "resolveTeamNameMention",
        "resolveTeamMemberToken", "occupiedTeamMentionSpans", "TeamMention",
        // 写路径 / 入口 / 桥 / 横幅
        "SetTeamRoster", "AttachTeam", "DetachTeam", "handleSetGroupTeamDeclaration",
        "onDelegationTeamConfig", "teamExecutionPort", "teamScaffoldBridge",
        "TeamMentionAmbiguous",
    )

    @Test
    fun noTeamSymbolRemainsInAppProductionCode() {
        assertEquals(
            emptySet(),
            filesWithTeamSymbols(removedTeamSymbols),
            "团队概念已全清：任何 team 符号回到 :app 生产活代码都是回归（反向验证见证据文档）",
        )
    }

    @Test
    fun botSeatAndWorkspaceCapabilitiesSurviveTheRemoval() {
        val core = GuardSourceScan.stripComments(
            GuardSourceScan.read("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/GroupMeta.kt"),
        )
        assertTrue(
            "fun GroupMeta.seatsMatchingToken(" in core && "fun declarationFor(" in core,
            "bot @ 判据与声明构造收口必须仍在 core（团队退场时原样保留）",
        )
        val prompt = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/AgentPromptTarget.kt"),
        )
        assertTrue(
            "PromptTarget.Seat" in prompt && "PromptTarget.Ambiguous" in prompt,
            "席位点名与跨席位重名 fail-closed 是 bot 路由能力，不随 team 删除",
        )
        val writePath = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/GroupDeclarationWritePath.kt"),
        )
        assertTrue(
            "fun RelayController.declarationTokenPool(" in writePath &&
                "fun RelayController.applyDeclaration(" in writePath,
            "工作区/bot 席位的唯一写路径与 token 池必须保留",
        )
        val driverModels = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/DriverAuthUi.kt"),
        )
        assertTrue(
            "data class DriverRosterEntryUi" in driverModels &&
                "enum class DriverAuthStateUi" in driverModels,
            "driver 名册/登录态模型是员工与工位能力，随文件搬出而非删除",
        )
        val employeePath = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/EmployeeProfileWritePath.kt"),
        )
        assertTrue(
            "fun RelayController.agentKindOf(" in employeePath,
            "员工入驻派生默认名用的 agentKindOf 必须保留",
        )
        val settings = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/RelaySettings.kt"),
        )
        assertTrue(
            "val employeeProfiles:" in settings && "val groups:" in settings,
            "设置里的员工档案与群列表是 bot/工作区能力，不随 team 删除",
        )
    }
}
