// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * B0 最小装配的**形状守卫**：编译绿不等于装配对 —— 少一行桥接线时桌面壳照常编译，
 * 症状是「bot 任务照派、会话里一条消息都没有」。这里钉住三件编译期表达不了的事：
 *
 * 1. 桥已经离开编排，且落点不反向依赖编排或桌面壳（否则 Gradle 成环）；
 * 2. 最小装配确实装了控制面跟随 / 驱动 / 插件宿主 / 桥接线 / 授权直连；
 * 3. 编排大脑没有偷偷混进最小装配（那就不叫最小，B1 也删不干净）。
 *
 * 剥注释再匹配（[GuardSourceScan] 的纪律），免得解释这件事的注释把守卫自己绊红。
 */
class DesktopMinimalHostingAssemblyTest {

    private val hosting: String by lazy {
        GuardSourceScan.stripComments(
            GuardSourceScan.read("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt"),
        )
    }

    @Test
    fun `桥已离开编排且落点不反向依赖编排或桌面壳`() {
        val bridge = GuardSourceScan.stripComments(
            GuardSourceScan.read("bot-im/src/main/kotlin/com/kapp/tenon/botbridge/BotMessageBridge.kt"),
        )
        assertTrue(bridge.contains("package com.kapp.tenon.botbridge"), "桥必须住在独立的 bot-im 模块")
        assertFalse(
            bridge.contains("com.kapp.tenon.orchestration"),
            "桥不得反向依赖编排：编排仍持有桥接线，成环会让两边都编不过",
        )
        assertFalse(
            bridge.contains("com.kapp.tenon.desktop"),
            "桥不得依赖桌面壳：删编排后桌面壳仍要单向依赖桥",
        )
    }

    @Test
    fun `最小装配装了控制面跟随驱动插件宿主与桥接线`() {
        assertTrue(hosting.contains("controller.activeRuntime()"), "必须跟随运行时挂/摘控制面")
        assertTrue(hosting.contains("ControlPlane("), "必须自己挂控制面，不是从编排借一个")
        assertTrue(hosting.contains("DriverRegistry.withCliDrivers("), "CLI 驱动注册表必须在装配里")
        assertTrue(hosting.contains("PluginStateManager("), "插件状态管理器必须在装配里")
        assertTrue(hosting.contains("PluginHost("), "插件宿主必须在装配里")
        assertTrue(hosting.contains("BotMessageBridge("), "bot→IM 桥必须在装配里")
        assertTrue(hosting.contains("botTaskPluginIds"), "bot 白名单必须接上")
        assertTrue(hosting.contains("onBotTaskEvents"), "事件口必须接上")
        assertTrue(hosting.contains("sendGrantReply("), "授权帧必须直连控制面")
        assertTrue(hosting.contains("BotMessageBridge.loadSpecFromClasspath()"), "spec 必须从 classpath 真源读")
    }

    @Test
    fun `编排大脑没有混进最小装配`() {
        // 台账治理的标记必须指向编排自己的类，不能用裸子串 "Ledger"：agentNode 的
        // SessionConversationLedger 是控制面本就持有的 session→conv 绑定表，不是编排台账，
        // Debug 隔离修复要显式构造它（否则静默落 Release 目录）。下面列的是删除前 orchestration
        // 模块里真实存在的台账类——从 1 个宽泛子串换成 8 个具名类，只会更严不会更松。
        for (brain in listOf(
            "StageChain", "WorkerOrchestrator", "TriggerEventDrain",
            "DesktopHostScheduler", "AgentEventForwarder",
            "GroupForwardLedger", "AgentHealthLedger", "AutoMergeRiskShadowLedger",
            "BotShadowLedger", "PitfallLedger", "SessionExemptLedger",
            "TicketPatchLedger", "TicketShadowLedger",
        )) {
            assertFalse(hosting.contains(brain), "最小装配不得包含编排能力：$brain")
        }
        assertFalse(
            hosting.contains("com.kapp.tenon.orchestration"),
            "最小装配不得 import 编排：它必须只依赖 IM 底座 + bot + 插件运行时",
        )
    }
}
