// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * ARCH-B：Kotlin 栈与语言无关真源 `agent-contract/entity-spec.json` 的对拍守卫。
 *
 * 移动端技术栈不动（用户裁决），所以 Kotlin 只是三栈投影之一：这里守它确实投影的
 * MessageUi 字段与 `messageAgentState` 取值域。Python 侧 `entitySpecParityGate` 的
 * `--self-test` 负责反向注入验证（改真源/改 Rust/改 TS/改 CodecMsg 都必须红）；
 * 本测试负责让 JVM 测试链也咬住同一份真源，不让 Kotlin 成为无人看守的第三份真相。
 */
class EntitySpecParityGuardTest {

    private fun spec(): kotlinx.serialization.json.JsonObject {
        val file = File(GuardSourceScan.scaffoldRoot(), "agent-contract/entity-spec.json")
        assertTrue(file.isFile, "entity-spec.json 缺失（缺输入=没验到，不是通过）")
        return Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun domainValues(spec: kotlinx.serialization.json.JsonObject, name: String): List<String> =
        (spec.getValue("domains").jsonObject.getValue(name).jsonObject.getValue("values") as JsonArray)
            .map { it.jsonPrimitive.content }

    @Test
    fun messageAgentStateDomainMatchesSpec() {
        val expected = domainValues(spec(), "messageAgentState")
        val codec = GuardSourceScan.read(
            "core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecMsg.kt"
        )
        // 取值域已提升为公共 GroupAgentStates（校验端与生产端共引用），锚点随之迁到常量声明。
        val block = GuardSourceScan.stripComments(codec)
        val actual = Regex("""const val (?:ACCEPT|BLOCKED|COMPLETED|FAILED)\s*=\s*"([a-z]+)"""")
            .findAll(block).map { it.groupValues[1] }.toList()
        assertEquals(expected, actual, "群文本 agentState 四态必须与 entity-spec.json 逐项相等（Kotlin 单一源）")
    }

    @Test
    fun messageUiProjectsEverySpecFieldDeclaredForKotlin() {
        val spec = spec()
        val fields = spec.getValue("entities").jsonObject
            .getValue("Message").jsonObject.getValue("fields").jsonObject
        val source = GuardSourceScan.stripComments(
            GuardSourceScan.read("app/src/commonMain/kotlin/com/kapp/tenon/domain/model/MessageUi.kt")
        )
        val checked = mutableListOf<String>()
        for ((canonical, meta) in fields) {
            val alias = meta.jsonObject.getValue("aliases").jsonObject["kotlin"] ?: continue
            if (alias is kotlinx.serialization.json.JsonNull) continue
            val name = alias.jsonPrimitive.content
            assertTrue(
                Regex("\\bval\\s+${Regex.escape(name)}\\s*:").containsMatchIn(source),
                "MessageUi 必须投影规范字段 `$canonical` 的 Kotlin 别名 `$name`（真源：entity-spec.json）",
            )
            checked += canonical
        }
        assertTrue(checked.containsAll(listOf("id", "conversationId", "senderId", "at", "text", "replyTo", "agentState")),
            "Kotlin 投影字段集合变窄了：实际 $checked")
    }

    @Test
    fun taskCardStatusSpecHasFiveColumnsIncludingApproval() {
        val values = domainValues(spec(), "taskCardStatus")
        assertEquals(listOf("open", "doing", "approval", "done", "blocked"), values,
            "看板 5 列必须以 spec 为真源；approval 缺失会让该列结构性恒 0")
    }
}
