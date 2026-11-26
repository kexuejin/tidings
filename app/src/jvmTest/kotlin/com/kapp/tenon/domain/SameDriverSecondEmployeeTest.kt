// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel

/**
 * 洞 E 探针：同一底座必须能建第二个员工（三层正交模型，方案 §2②）。
 *
 * 终案：身份锚是 `employeeId`（本机分配、天然唯一），`agentId` 只是路由线索。
 * 所以撞名检查必须按 `employeeId`，不能按 `agentId` 的 [sameAgent] 前缀归一 ——
 * 后者把同底座的第二个人判成 `EMPLOYEE_EXISTS`。
 *
 * 这条**用现有 API 构造、编译通过，只红在断言**：现状 `createEmployee` 撞名检查用
 * `sameAgent(档案.agentId, agentId)`，第二个 `dsh` 撞第一个 ⇒ Rejected；
 * 按 `employeeId` 精确匹配后转绿。
 *
 * 曾经另有一条从 hub 卡投影出发的同名判据探针，随该死概念一并移除；写路径的这条
 * 判据仍由下面这条活测试钉着。
 */
class SameDriverSecondEmployeeTest {

    private val scope = CoroutineScope(Job())

    @AfterTest
    fun tearDown() {
        scope.cancel()
    }

    private val self = "abc12345-0000-4000-8000-000000000000"

    private fun controller(): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = MemorySettingsStore(self),
        scope = scope,
        version = "relay-test",
        agentStore = InMemoryAgentStore(),
    )

    private class MemorySettingsStore(private val nodeId: String) : SettingsStore {
        private var current: RelaySettings? = RelaySettings(
            nodeId = nodeId,
            nick = "我的桌面",
            udpPort = 0,
            tcpPort = 0,
        )

        override fun load(): RelaySettings? = current

        override fun save(settings: RelaySettings) {
            current = settings
        }
    }

    private fun create(employeeId: String, name: String, token: String) = EmployeeProfileCommand.Create(
        name = name,
        agentId = "dsh", // 同一个底座 —— 这是本探针的全部要点
        token = token,
        employeeId = employeeId,
        groupIds = emptyList(),
        actor = DeclarationActor.Human(self),
    )

    @Test
    fun aSecondEmployeeOnTheSameDriverCanBeCreated() {
        val controller = controller()
        val first = controller.applyEmployeeProfile(create("emp-a", "老王", "wang"))
        val second = controller.applyEmployeeProfile(create("emp-b", "老李", "li"))

        assertTrue(first is EmployeeProfileResult.Applied, "第一个员工应建成：$first")
        assertTrue(
            second is EmployeeProfileResult.Applied,
            "同底座 dsh 建第二个员工必须成功；现状撞名检查用 sameAgent 抹平 head，会回 EMPLOYEE_EXISTS：$second",
        )
        assertEquals(2, controller.state.value.settings.employeeProfiles.size, "两个员工是两份独立档案")
    }
}
