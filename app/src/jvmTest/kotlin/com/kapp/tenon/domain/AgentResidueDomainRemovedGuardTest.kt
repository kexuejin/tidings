// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * agent 时代死投影/策略在 `:app` 域层退场的**反向钉**（批 4）。
 *
 * 这些概念的共同形状是「产品已不要，但投影/存储/写路径还活着，只靠自证测试证明自己」，
 * 与上一批 team folder 相同。谁把它们「顺手加回来」，本测试立刻红 —— 不是在编译失败时
 * 偶然发现，而是主动断言生产活代码里一个符号都没有（先剥注释再匹配，避免被正常的
 * 说明性注释绊倒，AGENTS §4）。
 *
 * 同时钉住**保留能力**：sameAgent 身份归一、attach-team wire 前缀、刻意保持 null 的
 * 两个扩展端口缝。员工档案登记簿（EmployeeProfileProjection）已确认零生产消费者，
 * 随本批退场，本测试反向钉它不得复活。删死概念不得以牺牲其余 live 能力为代价。
 */
class AgentResidueDomainRemovedGuardTest {

    private fun appProductionFiles(): List<File> {
        val root = GuardSourceScan.scaffoldRoot()
        return listOf("commonMain", "jvmSharedMain", "jvmMain", "androidMain")
            .mapNotNull { set -> File(root, "app/src/$set/kotlin").takeIf { it.isDirectory } }
            .flatMap { dir -> dir.walkTopDown().filter { it.isFile && it.extension == "kt" } }
    }

    /** 活代码（剥掉注释）里出现任一被删符号的相对路径。 */
    private fun filesWithSymbols(needles: Set<String>): Set<String> = appProductionFiles()
        .map { it to GuardSourceScan.stripComments(it.readText()) }
        .filter { (_, text) -> needles.any { it in text } }
        .map { (file, _) -> file.absolutePath.removePrefix(GuardSourceScan.scaffoldRoot().absolutePath + "/") }
        .toSet()

    private val removedSymbols = setOf(
        // hub 时代投影：hub 屏已不存在，唯一外部用途是 EmployeeProfileProjection 的死函数
        "AgentHubUi", "AgentHubProjection", "hubAgents", "agentHubDetail",
        "AgentHubArtifactUi", "AgentHubRowKind", "AgentHubStatusRow", "AgentHubDetailUi",
        "AgentHubGroupRow", "AgentHubWorkspaceRow", "AGENT_HUB_DETAIL_SESSION_LIMIT",
        "HubEmptyTier", "hubEmptyTier", "employeeProfileOf",
        // team 清理后的孤儿归因函数（hub 投影里同名的局部 val 也随文件退场）
        "pendingCountByGroup",
        // 编排 P2 双流分诊：agentNode 自带同口径实现，不依赖本对象
        "CognitiveFlow",
        // 自迭代策略：定义 / 设置字段 / 写路径 / 空回调整簇
        "SelfIterationPolicy", "SelfIterationBlocker", "selfIterationPolicy",
        "updateSelfIterationPolicy", "handleUpdateSelfIterationPolicy",
        // 零实现零调用的工作站端口
        "AgentWorkstationPort", "AgentWorkstationUi", "agentWorkstationPort", "workstationOf",
        // blocked 卡死枚举（同文件的 live wire 前缀不在此列）
        "DispatchBlockedCode",
    )

    @Test
    fun noRemovedResidueSymbolRemainsInAppProductionCode() {
        assertEquals(
            emptySet(),
            filesWithSymbols(removedSymbols),
            "死概念已退场：任何符号回到 :app 生产活代码都是回归（反向验证见证据文档）",
        )
    }

    @Test
    fun liveCapabilitiesSurviveTheRemoval() {
        assertTrue(
            !File(
                GuardSourceScan.scaffoldRoot(),
                "app/src/commonMain/kotlin/com/kapp/tenon/domain/EmployeeProfileProjection.kt",
            ).isFile,
            "员工档案登记簿零生产消费者，已退场；符号复活即回归",
        )

        val identity = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/EmployeeProfile.kt"),
        )
        assertTrue(
            "fun List<EmployeeProfile>.byAgentIdentity(" in identity && "sameAgent(" in identity,
            "sameAgent 前缀归一判据必须保留（展示与写入同一把尺子）",
        )

        val wire = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/DispatchBlockedCode.kt"),
        )
        assertTrue(
            "ATTACH_TEAM_ACTION_PREFIX: String = \"attach-team:\"" in wire,
            "attach-team wire 前缀有 live 消费者，不能随死枚举一起删",
        )
        // composeApp 侧的 live 消费点与 strings 键集由上层守卫
        // com.kapp.tenon.guards.AgentResidueUpperLayerGuardTest 钉住 ——
        // :app 的测试不许反向读 UI 侧源码（GuardsLiveInTheUpperLayerTest）。
        val invokeCtl = GuardSourceScan.stripComments(
            GuardSourceScan.read(
                "app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayControllerAgentInvokeComponent.kt",
            ),
        )
        assertTrue(
            "var hostDirectoryPort: HostDirectoryPort?" in invokeCtl &&
                "var accessChannelPort: AccessChannelPort?" in invokeCtl,
            "两个刻意保持 null 的域层端口缝是扩展点，只删了无用的工位端口",
        )

        val settings = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/RelaySettings.kt"),
        )
        assertTrue(
            "val employeeProfiles:" in settings && "val groups:" in settings &&
                "selfIterationPolicy" !in settings,
            "员工档案/群设置保留，自迭代字段不再写回",
        )
    }

}
