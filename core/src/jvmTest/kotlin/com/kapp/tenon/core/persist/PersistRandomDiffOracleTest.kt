// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.persist

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * persist 随机差分的 Kotlin 权威侧记录器：只读 tools/persist-random-diff.py 固定 seed
 * 生成的未录制输入，真调**迁移前的纯 Kotlin 权威函数**，把每条 verdict 写进 golden.jsonl，
 * 供 Rust `persist-random-oracle` bin 重放逐条比对。
 *
 * 为什么不用 Rust 参与产期望：golden 必须与 oracle 不同源。这里调用的是：
 *  - [escapeFieldRaw] / [unescapeFieldRaw]：FileStores 的纯 Kotlin 转义/反转义（不经裁决层）；
 *  - [PeerTagRouter.resolveKotlin]：标签路由的纯 Kotlin 选择（[ChannelTags] 单一源谓词）；
 *  - [encodeHeaderKotlin]：定长大端头的纯 Kotlin 编码；
 *  - decodeHeader 权威串语义：与 PersistCutoverTest 录制 357 条 wire 夹具同一口径（Kotlin 真算，
 *    不是手写期望；该原语没有独立的 Kotlin 生产入口，如实标注）。
 * 同时断言 escape/unescape/tag 的**生产入口**在 native 强制缺席时逐字节等于纯 Kotlin 权威值，
 * 证明记的是权威值而不是 Rust 回显（persist 裁决开关虽已做，录制必须在 Kotlin 口径下）。
 *
 * 输出目录默认 build/ 下，不污染入库 golden；--rerecord 用系统属性指向暂存目录逐字节对账。
 * 不用环境变量，避免「测试结论依赖这台机器」。
 */
class PersistRandomDiffOracleTest {
    private val root = File("..")
    private val inputsFile = File(root, "core/src/jvmTest/resources/rust-strip-golden/persist/persist-random-inputs.jsonl")
    private val goldenName = "persist-random-golden.jsonl"
    private val json = Json { ignoreUnknownKeys = true }

    @BeforeTest
    fun setUp() {
        // 完整剥离后生产入口已是 Kotlin 权威，无需再强制 native 缺席。
    }

    /** 与 Rust decode_header 的 `as u8` 取低 8 位同口径；缺 7 字节按录制夹具的 error 文本。 */
    private fun decodeHeaderAuthority(args: JsonArray): JsonElement {
        val b = args[0].jsonArray.map { it.jsonPrimitive.content.toLong().toInt() and 0xff }
        if (b.size != 7) return JsonPrimitive("err:IllegalArgumentException: truncated header")
        val u8 = b[0]
        val u16 = (b[1] shl 8) or b[2]
        var u32 = 0L
        for (v in b.subList(3, 7)) u32 = (u32 shl 8) or v.toLong()
        return JsonPrimitive("ok:$u8,$u16,$u32")
    }

    private fun verdict(fn: String, args: JsonArray): JsonElement = when (fn) {
        "escapeField" -> {
            val raw = args[0].jsonPrimitive.content
            val authority = escapeFieldRaw(raw)
            assertEquals(authority, escapeField(raw), "escapeField 生产路径偏离 Kotlin 纯函数权威")
            JsonPrimitive(authority)
        }
        "unescapeField" -> {
            val raw = args[0].jsonPrimitive.content
            val authority = unescapeFieldRaw(raw)
            assertEquals(authority, unescapeField(raw), "unescapeField 生产路径偏离 Kotlin 纯函数权威")
            JsonPrimitive(authority)
        }
        "resolveTag" -> {
            val tag = args[0].jsonPrimitive.content
            val candidates = args[1].jsonArray.map { it.jsonPrimitive.content }
            val online = args[2].jsonArray.map { it.jsonPrimitive.content == "true" }
            // Rust resolve_tag 对 online 缺项当离线；生产入口 PeerTagRouter.resolve 先把
            // isOnline 对 candidates 取齐（无回调缺项），所以 resolveKotlin 收到的是等长数组。
            // 直接把不定长 online 喂给 resolveKotlin 会因 zip 截断而不同源，必须先补齐。
            val onlineFull = candidates.mapIndexed { i, _ -> online.getOrNull(i) ?: false }
            val authority = PeerTagRouter.resolveKotlin(tag, candidates, onlineFull)
            var at = -1
            val production = PeerTagRouter.resolve(tag, candidates) { _ ->
                at += 1
                onlineFull.getOrNull(at) ?: false
            }
            assertEquals(authority, production, "resolveTag 生产路径偏离 Kotlin 纯函数权威")
            if (authority == null) JsonNull else JsonPrimitive(authority)
        }
        "encodeHeader" -> {
            val a = args[0].jsonPrimitive.content.toLong().toInt()
            val b = args[1].jsonPrimitive.content.toLong().toInt()
            val c = args[2].jsonPrimitive.content.toLong().toInt()
            // 与录制 357 条 wire 夹具同一口径：i64 输入先截到 i32，再按 Kotlin u8/u16/u32 编码。
            JsonPrimitive(encodeHeaderKotlin(a, b, c))
        }
        "decodeHeader" -> decodeHeaderAuthority(args)
        else -> throw AssertionError("未知 fn：$fn")
    }

    @Test
    fun recordPersistRandomGolden() {
        assertTrue(inputsFile.isFile, "随机差分输入缺失：${inputsFile.path}")
        val lines = inputsFile.readLines().filter { it.isNotBlank() }

        // 显式系统属性覆盖（--rerecord 写暂存区）；默认写 build/ 下，不污染入库 golden。
        val outDir = System.getProperty("tenon.persist.random.out")?.let { File(it) }
            ?: File(root, "build/persist-random-diff")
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
        println("[KOTLIN-PERSIST-RANDOM] ${out.path} rows=${lines.size}")
        assertTrue(lines.isNotEmpty(), "录制条数为 0")
    }
}
