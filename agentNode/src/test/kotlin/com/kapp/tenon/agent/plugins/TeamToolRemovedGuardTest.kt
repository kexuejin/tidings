// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * team 工具面与 employee.update 工具面的退场反向钉 + bot 身份存活钉。
 *
 * 两代「改编制」工具都已没有生产实现（只有测试假端口）：批 2 清 team 三动作，
 * 批 5 清 employee.update 目录/路由/端口。清单里的 `leader` / `members` 是 bot 的 @
 * 身份来源，**不能**跟着 team 一起删。这里把「工具面全清」和「身份保留」分开钉住。
 *
 * 扫描面：只扫 JVM/Kotlin 生产源根；`crates/` 是待退役的历史 Rust 栈，不强制纳入本守卫。
 * 那三条已删 `/v1/bot/tools*` 路由由 Rust 自己的 ROUTES↔Kotlin 对拍测试钉住（批6 P1-6），
 * 不在这里重复扫描，也不因它缺席而假绿。
 */
class TeamToolRemovedGuardTest {

    /** 工具面曾经的全部活代码落点；现在都应不存在。 */
    private val removedFiles = listOf(
        "agentNode/src/main/kotlin/com/kapp/tenon/agent/RosterTools.kt",
        "agentNode/src/main/kotlin/com/kapp/tenon/agent/RosterWritePort.kt",
        "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlaneToolRoutes.kt",
        "agentNode/src/test/kotlin/com/kapp/tenon/agent/RosterToolRouteTest.kt",
    )

    @Test
    fun theToolSurfaceIsGoneFromLiveCode() {
        val root = GuardSourceScan.scaffoldRoot()
        for (path in removedFiles) {
            assertTrue(!File(root, path).isFile, "工具面文件残留：$path")
        }
        // 写档位开关已退场：写路径（RosterTools/RosterWritePort/路由）删除后，
        // tier() 只剩设置界面读回显示，是个「按下去没反应」的空转入口，不得复活。
        assertTrue(
            !File(root, "agentNode/src/main/kotlin/com/kapp/tenon/agent/RosterWritePolicy.kt").isFile,
            "RosterWritePolicy 空转档位已退场，不得随工具面清理复活",
        )
        // 员工档案登记簿已退场：全仓零生产消费者，守卫不得把「符号存在」当 live 钉住。
        assertTrue(
            !File(root, "app/src/commonMain/kotlin/com/kapp/tenon/domain/EmployeeProfileProjection.kt").isFile,
            "EmployeeProfileProjection 登记簿空链已退场，不得随工具面清理复活",
        )

        val files = GuardSourceScan.kotlinFiles(
            "agentNode/src/main", "desktopApp/src/main", "composeApp/src/commonMain", "app/src/commonMain",
        )
        assertTrue(files.isNotEmpty(), "工具面退场守卫一个 .kt 都没扫到 —— 空清单会让本用例恒真")
        val live = files.joinToString("\n") { GuardSourceScan.stripComments(GuardSourceScan.read(it)) }
        for (forbidden in listOf(
            "RosterTools", "RosterWritePort", "RosterEmployeeSnapshot", "RosterWriteResult", "RosterDenial",
            "listTools", "invokeTool", "listToolEmployees", "rosterWriter", "rosterApprovalTtlMs",
            "/v1/bot/tools", "employee.update", "team.create", "team.update", "team.roster.read",
        )) {
            assertTrue(
                !live.contains(forbidden),
                "工具面零件复活：$forbidden（控制面已不提供任何改编制/改档案的 agent 工具路由）",
            )
        }
    }

    @Test
    fun botIdentityFromTheManifestStillRegisters() {
        val host = newId()
        val manifest = buildJsonObject {
            put("pluginId", "p-bot")
            put("name", "P Bot")
            // 存量清单的 legacy 形态标签：它是 bot 身份兼容性，不是 team folder 能力。
            put("type", "team")
            put("leader", buildJsonObject {
                put("agentId", "lead")
                put("name", "Lead")
                put("role", "bot")
            })
            put("members", kotlinx.serialization.json.buildJsonArray {
                add(buildJsonObject {
                    put("agentId", "worker")
                    put("name", "Worker")
                    put("role", "worker")
                })
            })
        }
        val verdict = PluginRegistration.parse(Json.parseToJsonElement(manifest.toString()), host)
        val accepted = verdict as? PluginRegistration.Verdict.Accepted ?: error("bot 清单必须仍能注册：$verdict")
        assertEquals(
            listOf(BotSenderId.of(host, "lead"), BotSenderId.of(host, "worker")),
            accepted.agentSenderIds,
            "leader + members 的 senderId 是 @ 与台账身份的唯一来源，不能随 team 删除",
        )
    }
}
