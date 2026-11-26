// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 声明构造收口（`declarationFor`）的行为钉子。
 *
 * team 字段退场后，这条收口仍然存在：广播前的重建必须把**工作区白名单与员工档案引用**
 * 带回来。丢掉的症状仍是「本机落库有、发出去的帧没有」—— group 帧不拒收、不报错，
 * 两端从此各说各话（AGENTS §3 那类静默丢失的元数据版）。
 */
class DeclarationForTest {

    private val self = "a1b2c3d4-6e74-4a7c-aab1-20a1d1284cd6"

    @Test
    fun aRebuiltSeatKeepsWorkspaceAndEmployeeFieldsFromThePreviousDeclaration() {
        val previous = VirtualAgentMember(
            agentId = "dsh",
            hostNodeId = self,
            name = "dsh-teahouse-mobile",
            allowedWorkspaces = listOf(GroupWorkspaceInfo(wsId = "ws-1", title = "项目")),
            defaultWsId = "ws-1",
            employeeId = "emp-7f3a",
            employeeName = "前端小王",
        )
        val rebuilt = declarationFor(
            agentId = "dsh",
            hostNodeId = self,
            name = "dsh-teahouse-mobile",
            defaultWsId = "ws-1",
            previous = previous,
        )
        assertEquals(previous.allowedWorkspaces, rebuilt.allowedWorkspaces, "白名单必须从 previous 原样带回")
        assertEquals("emp-7f3a", rebuilt.employeeId, "员工引用必须从 previous 原样带回")
        assertEquals("前端小王", rebuilt.employeeName, "员工名快照必须从 previous 原样带回")
    }

    @Test
    fun aNewSeatStartsWithEmptyWorkspaceAndNoEmployeeProfile() {
        val seat = declarationFor(
            agentId = "dsh",
            hostNodeId = self,
            name = "dsh-teahouse-mobile",
            defaultWsId = "ws-1",
            previous = null,
        )
        assertTrue(seat.allowedWorkspaces.isEmpty())
        assertEquals(null, seat.employeeId)
        assertEquals(null, seat.employeeName)
    }

    /** 身份字段是调用方给的：declarationFor 只补默认值，不替调用方算身份。 */
    @Test
    fun identityFieldsComeFromTheArguments() {
        val seat = declarationFor("dsh", self, "名字", "ws-9", null)
        assertEquals("dsh", seat.agentId)
        assertEquals(self, seat.hostNodeId)
        assertEquals("名字", seat.name)
        assertEquals("ws-9", seat.defaultWsId)
    }
}
