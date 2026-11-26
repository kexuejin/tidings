// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.transport

import com.kapp.tenon.core.crypto.sha256Hex
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.io.File
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertTrue

/**
 * IM 传输编解码双实现对拍的 **Kotlin 权威侧记录器**。
 *
 * 只调用生产实现（[FileChunkFrame] / [FileChunkAck] 的 encode/decode 与 [sha256Hex]），
 * 把每条 verdict 真跑导出成 golden.jsonl，供 Rust `transport-parity-oracle` bin 重放逐条比对。
 * golden 的期望值不是手写的、也不由生成器同源自产 —— 它就是生产代码此刻的真实输出。
 *
 * 输入行原样保留，只在行尾追加 `expected` 字段，oracle 重放的是同一批字节。
 * 输入/输出路径由系统属性指定（--generate/--rerecord 传暂存目录），默认写 build/ 下，
 * 不污染入库 golden；不用环境变量，避免"测试结论依赖这台机器"。
 *
 * 覆盖边界说明：Rust 的 key_to_hex / key_from_hex 在 Kotlin 生产里没有对应函数
 * （hex 序列化只在测试夹具里），所以不纳入本对拍、不硬凑；fingerprint 对应
 * 生产 [sha256Hex]（与 Rust sha2::Sha256 同口径，均无前缀）。
 */
class TransportParityOracleTest {
    private val root = File("..")
    private val json = Json { ignoreUnknownKeys = true }

    private fun hexEncode(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            sb.append(HEX[v ushr 4]).append(HEX[v and 0x0F])
        }
        return sb.toString()
    }

    private fun hexDecode(s: String): ByteArray {
        require(s.length % 2 == 0) { "odd hex length" }
        val out = ByteArray(s.length / 2)
        var i = 0
        while (i < out.size) {
            out[i] = ((Character.digit(s[i * 2], 16) shl 4) or Character.digit(s[i * 2 + 1], 16)).toByte()
            i++
        }
        return out
    }

    /** verdict 与 Rust oracle 逐字节同口径：成功 hex / 拒绝 "err" / decode 的 null 或字符串数组。 */
    private fun verdict(fn: String, args: JsonArray): JsonElement = when (fn) {
        "encodeChunk" -> {
            val tid = args[0].jsonPrimitive.content
            val offset = args[1].jsonPrimitive.long
            val payload = hexDecode(args[2].jsonPrimitive.content)
            val v = try {
                "ok:" + hexEncode(FileChunkFrame.encode(tid, offset, payload))
            } catch (e: IllegalArgumentException) {
                "err"
            }
            JsonPrimitive(v)
        }
        "decodeChunk" -> {
            val raw = hexDecode(args[0].jsonPrimitive.content)
            val decoded = FileChunkFrame.decode(raw)
            if (decoded == null) JsonNull else JsonArray(
                listOf(
                    JsonPrimitive(decoded.transferId),
                    JsonPrimitive(decoded.offset.toString()),
                    JsonPrimitive(hexEncode(decoded.payload)),
                )
            )
        }
        "encodeAck" -> {
            val tid = args[0].jsonPrimitive.content
            val upTo = args[1].jsonPrimitive.long
            val v = try {
                "ok:" + hexEncode(FileChunkAck.encode(tid, upTo))
            } catch (e: IllegalArgumentException) {
                "err"
            }
            JsonPrimitive(v)
        }
        "decodeAck" -> {
            val raw = hexDecode(args[0].jsonPrimitive.content)
            val decoded = FileChunkAck.decode(raw)
            if (decoded == null) JsonNull else JsonArray(
                listOf(
                    JsonPrimitive(decoded.transferId),
                    JsonPrimitive(decoded.ackedUpTo.toString()),
                )
            )
        }
        "fingerprint" -> {
            val key = hexDecode(args[0].jsonPrimitive.content)
            JsonPrimitive(sha256Hex(key))
        }
        else -> throw AssertionError("未知 fn：$fn")
    }

    @Test
    fun recordTransportParityGolden() {
        val inputRel = System.getProperty("tenon.transport.parity.input")
            ?: "crates/transport/cases/transport-random-inputs.jsonl"
        val inputsFile = File(root, inputRel)
        assertTrue(inputsFile.isFile, "对拍输入缺失：${inputsFile.path}（先跑 tools/transport-parity.py --generate）")

        val outDir = System.getProperty("tenon.transport.parity.out")?.let { File(it) }
            ?: File(root, "build/transport-parity")
        val goldenName = System.getProperty("tenon.transport.parity.golden")
            ?: "transport-random-golden.jsonl"
        outDir.mkdirs()
        val out = File(outDir, goldenName)

        val lines = inputsFile.readLines().filter { it.isNotBlank() }
        val recorded = StringBuilder()
        val ids = HashSet<String>()
        for (line in lines) {
            val row = json.parseToJsonElement(line) as JsonObject
            val id = row["id"]!!.jsonPrimitive.content
            assertTrue(ids.add(id), "输入行 id 重复：$id")
            val fn = row["fn"]!!.jsonPrimitive.content
            val value = verdict(fn, row["args"]!!.jsonArray)
            assertTrue(line.endsWith("}"), "输入行不是 JSON 对象（无法追加 expected）：$id")
            val encoded = json.encodeToString(JsonElement.serializer(), value)
            recorded.append(line.dropLast(1)).append(",\"expected\":").append(encoded).append("}\n")
        }
        out.writeText(recorded.toString())
        // 生产路径自检：解码合法帧再编码必须逐字节回到原帧（证明我们真的调用了编解码，而不是拼字符串）。
        val probe = FileChunkFrame.encode("transport-parity-probe", 7, byteArrayOf(0, 1, -1, 127, -128))
        val back = FileChunkFrame.decode(probe)!!
        assertContentEquals(probe, FileChunkFrame.encode(back.transferId, back.offset, back.payload))
        println("[KOTLIN-TRANSPORT-PARITY] ${out.path} rows=${lines.size}")
        assertTrue(lines.isNotEmpty(), "录制条数为 0")
    }

    private companion object {
        const val HEX = "0123456789abcdef"
    }
}
