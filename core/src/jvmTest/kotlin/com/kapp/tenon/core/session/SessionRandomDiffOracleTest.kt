// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

import com.kapp.tenon.core.protocol.AgentRunStates
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.Protocol
import com.kapp.tenon.core.protocol.canTransitionAgentRun
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * session 随机差分的 Kotlin 权威侧记录器：只读 tools/session-random-diff.py 固定 seed
 * 生成的未录制输入，真调**迁移前的纯 Kotlin 权威函数**（[clampUtf8Kotlin] 与
 * [AgentRunStates] 的纯谓词），把每条 verdict 写进 golden.jsonl，供 Rust
 * `session-random-oracle` bin 重放逐条比对。
 *
 * 为什么不用 Rust 参与产期望：golden 必须与 oracle 不同源。[clampUtf8] / [canTransitionAgentRun]
 * 是生产入口（切裁决后一致分支可能采信 Rust verdict），所以每条还额外断言生产路径在
 * 默认开关关闭下返回的就是纯 Kotlin 权威值本身——golden 记的是权威值，不是 Rust 回显。
 *
 * 输出目录默认 build/ 下，不污染入库 golden；--rerecord 用系统属性指向暂存目录逐字节对账。
 * 不用环境变量，避免「测试结论依赖这台机器」。
 */
class SessionRandomDiffOracleTest {
    private val root = File("..")
    private val inputsFile = File(root, "core/src/jvmTest/resources/rust-strip-golden/session/session-random-inputs.jsonl")
    private val goldenName = "session-random-golden.jsonl"
    private val json = Json { ignoreUnknownKeys = true }

    @BeforeTest
    fun setUp() {
        // 完整剥离后生产入口已是 Kotlin 权威，无需再关闭灰度开关。
    }

    private fun arg0(args: kotlinx.serialization.json.JsonArray): String? {
        val v = args[0]
        return if (v is JsonNull) null else v.jsonPrimitive.content
    }

    private fun verdict(fn: String, args: kotlinx.serialization.json.JsonArray): JsonElement = when (fn) {
        "clampUtf8" -> {
            val text = arg0(args)
            val limit = args[1].jsonPrimitive.int
            val authority = if (text == null) null else clampUtf8Kotlin(text, limit)
            // 生产入口在开关关闭下必须逐字节等于纯 Kotlin 权威（含 null）。
            assertEquals(authority, clampUtf8(text, limit), "clampUtf8 生产路径偏离 Kotlin 权威")
            if (authority == null) JsonNull else JsonPrimitive(authority)
        }
        "clampGroupText" -> {
            val text = arg0(args)!!
            val authority = clampUtf8Kotlin(text, Limits.GROUP_TEXT_TCP_LIMIT)
            assertEquals(authority, clampGroupText(text), "clampGroupText 生产路径偏离 Kotlin 权威")
            JsonPrimitive(authority)
        }
        "clampDirectText" -> {
            val text = arg0(args)!!
            val authority = clampUtf8Kotlin(text, Protocol.TEXT_TCP_LIMIT)
            assertEquals(authority, clampDirectText(text), "clampDirectText 生产路径偏离 Kotlin 权威")
            JsonPrimitive(authority)
        }
        "canTransition" -> {
            val from = args[0].jsonPrimitive.content
            val to = args[1].jsonPrimitive.content
            val pure = from == AgentRunStates.RUNNING && to in AgentRunStates.TERMINAL
            assertEquals(pure, canTransitionAgentRun(from, to), "状态转移生产路径偏离 Kotlin 单一源谓词")
            JsonPrimitive(pure)
        }
        else -> throw AssertionError("未知 fn：$fn")
    }

    @Test
    fun recordSessionRandomGolden() {
        assertTrue(inputsFile.isFile, "随机差分输入缺失：${inputsFile.path}")
        val lines = inputsFile.readLines().filter { it.isNotBlank() }

        // 显式系统属性覆盖（--rerecord 写暂存区）；默认写 build/ 下，不污染入库 golden。
        val outDir = System.getProperty("tenon.session.random.out")?.let { File(it) }
            ?: File(root, "build/session-random-diff")
        outDir.mkdirs()
        val out = File(outDir, goldenName)

        val recorded = StringBuilder()
        for ((index, line) in lines.withIndex()) {
            val row = json.parseToJsonElement(line) as JsonObject
            val id = row["id"]!!.jsonPrimitive.content
            val fn = row["fn"]!!.jsonPrimitive.content
            val value = verdict(fn, row["args"]!!.jsonArray)

            // 只往原始输入行尾追加 expected，json 字段字节原样保留：oracle 重放的是同一批字节。
            assertTrue(line.endsWith("}"), "输入行不是 JSON 对象（无法追加 expected）：$id")
            assertTrue(index + 1 == lines.size || line != lines[index + 1], "输入行重复：$id")
            val encoded = json.encodeToString(JsonElement.serializer(), value)
            recorded.append(line.dropLast(1)).append(",\"expected\":").append(encoded).append("}\n")
        }
        out.writeText(recorded.toString())
        println("[KOTLIN-SESSION-RANDOM] ${out.path} rows=${lines.size}")
        assertTrue(lines.isNotEmpty(), "录制条数为 0")
    }
}
