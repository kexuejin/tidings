// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * protocol 随机差分的 Kotlin 权威侧记录器：只读 tools/protocol-random-diff.py 固定 seed
 * 生成的未录制输入，真调生产 Codec（decode/decodeTcp），把每条 verdict 写进 golden.jsonl，
 * 供 tools/protocol-random-diff.py 与 Rust tenon-protocol 的 decode_verdict oracle 逐条比对。
 *
 * 本测试不改生产结果：decode/decodeTcp 是生产入口，裁决开关开发阶段默认采信 Rust，
 * 记录的是同一份线上的 Kotlin 口径。golden 行只往原始输入行尾追加 expected 字段，
 * json 字段字节原样保留，保证 Rust oracle 重放的是同一批字节。
 */
class ProtocolRandomDiffOracleTest {
    private val root = File("..")
    private val inputsFile = File(root, "crates/protocol/cases/protocol-random-inputs.jsonl")
    private val goldenName = "protocol-random-golden.jsonl"
    private val json = Json { ignoreUnknownKeys = true }

    private fun verdict(result: DecodeResult): String = when (result) {
        is DecodeResult.Ok -> if (result.known) "ok:known" else "ok:unknown"
        is DecodeResult.Rejected -> "reject:${result.reason}"
    }

    @Test
    fun recordProtocolRandomGolden() {
        assertTrue(inputsFile.isFile, "随机差分输入缺失：${inputsFile.path}")
        val lines = inputsFile.readLines().filter { it.isNotBlank() }

        // 系统属性可覆盖输出目录（--rerecord 对账写暂存区）；默认写 build/ 下，
        // 不污染入库的 golden。走系统属性而非环境变量，测试结论不依赖这台机器。
        val outDir = System.getProperty("tenon.protocol.random.out")?.let { File(it) }
            ?: File(root, "build/protocol-random-diff")
        outDir.mkdirs()
        val out = File(outDir, goldenName)

        val recorded = StringBuilder()
        for ((index, line) in lines.withIndex()) {
            val row = json.parseToJsonElement(line) as JsonObject
            val id = row["id"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val path = row["path"]!!.jsonPrimitive.content
            val result = if (path == "tcp") Codec.decodeTcp(text) else Codec.decode(text)
            val v = verdict(result)

            // verdict 只含 ASCII 安全字符（ok:known / reject:bad-payload:msg 一类），
            // 才能安全地作为 JSON 字符串字面量拼进行尾，不破坏 json 字段字节。
            assertTrue(v.none { c -> c == '"' || c == '\\' || c.isISOControl() },
                "verdict 含非法字符：$id -> $v")
            assertTrue(line.endsWith("}"), "输入行不是 JSON 对象（无法追加 expected）：$id")
            assertTrue(index + 1 == lines.size || line != lines[index + 1], "输入行重复：$id")

            val goldenLine = line.dropLast(1) + ",\"expected\":\"$v\"}"
            recorded.append(goldenLine).append('\n')
        }
        out.writeText(recorded.toString())
        println("[KOTLIN-RANDOM] ${out.path} rows=${lines.size}")
        assertTrue(lines.isNotEmpty(), "录制条数为 0")
    }
}
