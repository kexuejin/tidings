// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 对拍门禁的 Kotlin 权威侧记录器：只读仓库夹具、真调生产 Codec 与取值域对象，
 * 把每一条输入的结论写成 TSV，供 tools/protocol-parity-gate.py 与 Rust 实现逐条比对。
 *
 * 本测试不改生产结果：decode/encode/取值域全部是生产入口，记录的是同一份线上的 Kotlin 口径。
 * 夹具里的 expect 是 Kotlin 权威结论的落盘副本；这里逐条回验，防止夹具腐坏后门禁还在拿旧结论对拍。
 */
class ProtocolParityOracleTest {
    private val root = File("..")
    private val out = File(root, "build/protocol-parity/kotlin.tsv")
    private val json = Json { ignoreUnknownKeys = true }

    // 与 AgentFramesTest 的确定性信封常量同口径：agent-p1 合法帧从生产 Codec 真跑导出。
    private val id = "33333333-3333-4333-8333-333333333333"
    private val peer = "11111111-1111-4111-8111-111111111111"
    private val ts = 1_700_000_000_000L

    private fun obj(line: String): JsonObject = json.parseToJsonElement(line) as JsonObject

    private fun rows(rel: String): List<JsonObject> {
        val file = File(root, rel)
        assertTrue(file.isFile, "夹具缺失：${file.path}")
        return file.readLines().filter { it.isNotBlank() }.map(::obj)
    }

    private fun verdict(result: DecodeResult): String = when (result) {
        is DecodeResult.Ok -> if (result.known) "ok:known" else "ok:unknown"
        is DecodeResult.Rejected -> "reject:${result.reason}"
    }

    /** 录制夹具里的非字符串参数（rust-anything 的 $undefined 等）统一按 Kotlin 的 null 处理。 */
    private fun argStrings(arr: kotlinx.serialization.json.JsonArray): List<String?> =
        arr.map { if (it is kotlinx.serialization.json.JsonPrimitive && it.isString) it.content else null }

    private fun ackVerdict(fn: String, args: List<String?>): Boolean = when (fn) {
        "isKnownAckKind" -> AgentAckKinds.isKnown(args.getOrNull(0) ?: "")
        "validateAgentAck" -> {
            val id = args.getOrNull(0)
            val kind = args.getOrNull(1) ?: ""
            id != null && id.isNotEmpty() && id.length <= Limits.ID && AgentAckKinds.isKnown(kind)
        }
        else -> throw AssertionError("未知 ack 录制函数：$fn")
    }

    @Test
    fun recordKotlinAuthorityForProtocolParity() {
        val recorded = mutableListOf<Pair<String, String>>()
        val expectations = mutableListOf<Pair<String, String>>()

        fun put(id: String, actual: String, expected: String) {
            assertTrue(actual.isNotEmpty() && '\t' !in actual && '\n' !in actual, "结论含非法分隔符：$id")
            recorded += id to actual
            expectations += id to expected
        }

        for (row in rows("crates/protocol/cases/golden.jsonl")) {
            val name = row["name"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val result = Codec.decode(text)
            // 两条 *-old-node 记录的是老节点视角；本端按 GoldenVectorTest 已拒收这些松散形状。
            val want = if (name.endsWith("-old-node")) {
                val type = (obj(text) as JsonObject)["type"]!!.jsonPrimitive.content
                "reject:bad-payload:$type"
            } else {
                verdict(result)
            }
            put(name, want, want)
            val decodes = row["decodes"]!!.jsonPrimitive.content.toBoolean()
            if (decodes && !name.endsWith("-old-node")) {
                val reencoded = Codec.encode((result as DecodeResult.Ok).env)
                put("$name:reencode", reencoded, row["json"]!!.jsonPrimitive.content)
            }
        }

        for ((index, row) in rows("crates/protocol/cases/ack.jsonl").withIndex()) {
            val fn = row["fn"]!!.jsonPrimitive.content
            val args = argStrings(row["args"] as kotlinx.serialization.json.JsonArray)
            val actual = ackVerdict(fn, args).toString()
            put("ack:$index", actual, row["ok"]!!.jsonPrimitive.content.toString())
        }

        for (row in rows("crates/protocol/cases/boundary.jsonl")) {
            val id = row["id"]!!.jsonPrimitive.content
            val expected = row["expect"]!!.jsonPrimitive.content
            val actual = if (row["kind"]!!.jsonPrimitive.content == "ack") {
                val args = argStrings(row["args"] as kotlinx.serialization.json.JsonArray)
                ackVerdict(row["fn"]!!.jsonPrimitive.content, args).toString()
            } else {
                val text = row["json"]!!.jsonPrimitive.content
                val result = if (row["path"]!!.jsonPrimitive.content == "tcp") Codec.decodeTcp(text) else Codec.decode(text)
                verdict(result)
            }
            put("bd:$id", actual, expected)
        }

        for (row in rows("crates/protocol/cases/agent-p1.jsonl")) {
            val apId = row["id"]!!.jsonPrimitive.content
            val expected = row["expect"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val result = Codec.decode(text)
            put("ap1:$apId", verdict(result), expected)
            if (row["reencode"]?.jsonPrimitive?.content == "true") {
                put("ap1:$apId:reencode", Codec.encode((result as DecodeResult.Ok).env), text)
            }
        }

        for (row in rows("crates/protocol/cases/agent-attachment-limits.jsonl")) {
            val aalId = row["id"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val result = Codec.decode(text)
            put("aal:$aalId", verdict(result), row["expect"]!!.jsonPrimitive.content)
            if (row["reencode"]?.jsonPrimitive?.content == "true") {
                put("aal:$aalId:reencode", Codec.encode((result as DecodeResult.Ok).env), text)
            }
        }

        for (row in rows("crates/protocol/cases/protocol-validator-top3.jsonl")) {
            val pvId = row["id"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            // 25–32 KiB 的 stream-chunk 走 TCP：decode() 的 UDP 4096 字节硬闸会先拒，
            // 与 payload validator 无关；decodeTcp 才走到 STREAM_CHUNK_BODY 判据。
            val result = if (row["path"]!!.jsonPrimitive.content == "tcp") Codec.decodeTcp(text) else Codec.decode(text)
            put("pv:$pvId", verdict(result), row["expect"]!!.jsonPrimitive.content)
            if (row["reencode"]?.jsonPrimitive?.content == "true") {
                put("pv:$pvId:reencode", Codec.encode((result as DecodeResult.Ok).env), text)
            }
        }

        for (row in rows("crates/protocol/cases/protocol-b-group-final.jsonl")) {
            val bgId = row["id"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val result = Codec.decode(text)
            put("bg:$bgId", verdict(result), row["expect"]!!.jsonPrimitive.content)
            if (row["reencode"]?.jsonPrimitive?.content == "true") {
                put("bg:$bgId:reencode", Codec.encode((result as DecodeResult.Ok).env), text)
            }
        }

        out.parentFile.mkdirs()
        out.writeText(recorded.joinToString("\n") { "${it.first}\t${it.second}" } + "\n")
        println("[KOTLIN-ORACLE] ${out.path} rows=${recorded.size}")

        for ((id, expected) in expectations) {
            val actual = recorded.first { it.first == id }.second
            assertEquals(expected, actual, "Kotlin 权威结论与夹具不符：$id（先查夹具是否被手改，不要改实现）")
        }
        assertTrue(recorded.size == expectations.size && recorded.map { it.first }.toSet().size == recorded.size)
    }

    /** agent-p1 合法帧的字节来源：生产 Codec 构造器真跑导出，不是手写 JSON 自我印证。 */
    private fun agentP1ProductionWire(export: String): String = when (export) {
        "queue-full" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_QUEUE, peer, Codec.agentQueuePayload("t-1", "s-1", "enqueue", "do refactor", ts), id, ts))
        "queue-min" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_QUEUE, peer, Codec.agentQueuePayload("t-2", op = "dequeue"), id, ts))
        "run-full" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_RUN, peer, Codec.agentRunPayload("s-1", "r-1", "running", ts, "note"), id, ts))
        "run-min" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_RUN, peer, Codec.agentRunPayload("s-1", "r-2", "succeeded"), id, ts))
        "approval-full" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_APPROVAL, peer,
            Codec.agentApprovalPayload("a-1", "s-1", "bash", "execute rm", ts + 60000, "allow,deny"), id, ts))
        "approval-risk" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_APPROVAL, peer,
            Codec.agentApprovalPayload("a-2", "s-1", expiresAt = ts + 60000, riskLevel = "L2"), id, ts))
        "cancel-full" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_CANCEL, peer, Codec.agentCancelPayload("s-1", "r-1", "user stopped"), id, ts))
        "cancel-min" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_CANCEL, peer, Codec.agentCancelPayload("s-1"), id, ts))
        else -> throw AssertionError("未知的 agent-p1 导出名：$export")
    }

    /** 附件限界帧的附件对象：边界合法 + 各字段 +1 负例，全部走生产 data class。 */
    private fun attachmentForExport(export: String): AgentEventAttachment = when (export) {
        "legal-all-boundary" -> AgentEventAttachment(
            attachmentId = "a".repeat(Limits.AGENT_ATTACHMENT_ID),
            mediaType = "m".repeat(Limits.AGENT_MEDIA_TYPE),
            width = Limits.AGENT_ATTACHMENT_DIMENSION_MAX,
            height = Limits.AGENT_ATTACHMENT_DIMENSION_MAX,
            bytes = Limits.AGENT_ATTACHMENT_BYTES_MAX,
            name = "n".repeat(Limits.AGENT_ATTACHMENT_NAME),
        )
        "legal-minimal" -> AgentEventAttachment(attachmentId = "att-1", mediaType = "image/png")
        "over-id" -> AgentEventAttachment(
            attachmentId = "a".repeat(Limits.AGENT_ATTACHMENT_ID + 1), mediaType = "m")
        "over-media" -> AgentEventAttachment(
            attachmentId = "a", mediaType = "m".repeat(Limits.AGENT_MEDIA_TYPE + 1))
        "over-name" -> AgentEventAttachment(
            attachmentId = "a", mediaType = "m", name = "n".repeat(Limits.AGENT_ATTACHMENT_NAME + 1))
        "over-width" -> AgentEventAttachment(
            attachmentId = "a", mediaType = "m", width = Limits.AGENT_ATTACHMENT_DIMENSION_MAX + 1)
        "over-height" -> AgentEventAttachment(
            attachmentId = "a", mediaType = "m", height = Limits.AGENT_ATTACHMENT_DIMENSION_MAX + 1)
        "over-bytes" -> AgentEventAttachment(
            attachmentId = "a", mediaType = "m", bytes = Limits.AGENT_ATTACHMENT_BYTES_MAX + 1)
        else -> throw AssertionError("未知的附件限界导出名：$export")
    }

    /** 生产 Codec 真跑导出：附件帧的权威字节，不是手写 JSON 自我印证。 */
    private fun agentAttachmentProductionWire(export: String): String = Codec.encode(makeEnvelope(
        MsgTypes.AGENT_EVENT, peer,
        Codec.agentEventPayload("s-1", 1L, "e", attachment = attachmentForExport(export)),
        id, ts))

    /**
     * 附件限界夹具的 8 条帧必须逐字节等于生产 Codec 导出，且结论与 Kotlin 权威一致。
     * 手改夹具（键序/空格/边界值）或 Kotlin 侧放宽校验即红；录证据时靠它证明字节来源。
     */
    @Test
    fun agentAttachmentLimitFramesComeFromProductionCodec() {
        val rows = rows("crates/protocol/cases/agent-attachment-limits.jsonl")
        assertTrue(rows.size == 8, "附件限界向量应为 8 条，实到 ${rows.size}")
        for (row in rows) {
            val export = row["export"]!!.jsonPrimitive.content
            val expected = row["json"]!!.jsonPrimitive.content
            val wire = agentAttachmentProductionWire(export)
            assertEquals(expected, wire, "附件限界帧必须逐字节等于生产 Codec 导出：$export")
            val decoded = Codec.decode(wire)
            assertEquals(row["expect"]!!.jsonPrimitive.content, verdict(decoded),
                "附件限界帧的 Kotlin 权威结论与夹具不符：$export")
            println("[AAL-EXPORT] $export\t$wire")
        }
    }

    /** validator top-3 合法帧的权威字节来源：生产 Codec 构造器真跑导出。 */
    private fun top3ProductionWire(export: String): String = when (export) {
        "profile-full" -> Codec.encode(makeEnvelope(
            MsgTypes.PROFILE, peer, Codec.profilePayload(Profile(
                nodeId = peer, nick = "电脑", company = "", dept = "", team = "",
                avatar = AVATAR_INITIAL_COLOR_MAX, avatarHash = "a".repeat(64),
                profileRev = 3, host = "MacBook-Pro", platform = Platforms.LINUX,
                tcpPort = 65535, tlsPin = "t".repeat(128), addresses = listOf("10.0.0.1"),
                ver = "0.61.1", caps = listOf("fd1", "mrec1"),
                luciolaPort = 1, screenPort = 65535,
            )), id, ts))
        "profile-min" -> Codec.encode(makeEnvelope(
            MsgTypes.PROFILE, peer, Codec.profilePayload(Profile(
                nodeId = peer, nick = "电脑", company = "", dept = "", team = "",
                avatar = 5, profileRev = 3, host = "MacBook-Pro", platform = Platforms.MAC,
                tcpPort = 17879, ver = "0.61.1", caps = listOf("fd1", "mrec1"),
            )), id, ts))
        "profile-probe" -> Codec.encode(makeEnvelope(
            MsgTypes.ALIVE, peer, Codec.profilePayload(Profile(
                nodeId = peer, nick = "电脑", company = "", dept = "", team = "",
                avatar = 5, profileRev = 3, host = "MacBook-Pro", platform = Platforms.MAC,
                tcpPort = 17879, ver = "0.61.1", caps = listOf("fd1", "mrec1"),
            ), probeId = id), id, ts))
        "ack-full" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_ACK, peer, Codec.agentAckPayload("a-1", "approved", ts, "电脑"), id, ts))
        "ack-min" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_ACK, peer, Codec.agentAckPayload("a-1", "queued"), id, ts))
        "stream-short" -> Codec.encode(makeEnvelope(
            MsgTypes.STREAM_CHUNK, peer, Codec.streamChunkPayload("q-1", 1, "build ok"), id, ts))
        "stream-25k" -> Codec.encode(makeEnvelope(
            MsgTypes.STREAM_CHUNK, peer, Codec.streamChunkPayload("q-1", 1, "x".repeat(25 * 1024)), id, ts))
        "stream-32k" -> Codec.encode(makeEnvelope(
            MsgTypes.STREAM_CHUNK, peer, Codec.streamChunkPayload("q-1", 1, "x".repeat(32 * 1024)), id, ts))
        else -> throw AssertionError("未知的 validator-top3 导出名：$export")
    }

    /**
     * validator top-3 的 8 条合法帧必须逐字节等于生产 Codec 导出，且真的过线。
     * 手改夹具（键序/空格/边界值）或 Kotlin 侧放宽校验即红。
     */
    @Test
    fun top3LegalFramesComeFromProductionCodec() {
        val legal = rows("crates/protocol/cases/protocol-validator-top3.jsonl")
            .filter { it.containsKey("export") }
        assertTrue(legal.size == 8, "validator-top3 合法帧导出数应为 8，实到 ${legal.size}")
        for (row in legal) {
            val export = row["export"]!!.jsonPrimitive.content
            val expected = row["json"]!!.jsonPrimitive.content
            val actual = top3ProductionWire(export)
            assertEquals(expected, actual, "validator-top3 合法帧必须逐字节等于生产 Codec 导出：$export")
            val decoded = Codec.decodeTcp(actual)
            assertTrue(decoded is DecodeResult.Ok && decoded.known, "生产导出的合法帧必须过线：$export")
            println("[PV-EXPORT]\t$export\t$actual")
        }
    }

    /** B 组合法帧的权威字节来源：pk / group-text(topic) / agent-channel(tools) 生产构造器真跑导出。 */
    private fun bGroupProductionWire(export: String): String = when (export) {
        "pk-rps-min" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.pkPayload("rps", "rock"), id, ts))
        "pk-rps-full" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.pkPayload("rps", "paper", "grp-1", 3), id, ts))
        "pk-rps-scissors" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.pkPayload("rps", "scissors"), id, ts))
        "pk-dice-min" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.pkPayload("dice", "1"), id, ts))
        "pk-dice-max" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.pkPayload("dice", "6", "grp-1", 0), id, ts))
        "topic-string" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.groupTextPayload("hello", "grp-1", 1, topic = "release"), id, ts))
        "topic-boundary32" -> Codec.encode(makeEnvelope(
            MsgTypes.MSG, peer, Codec.groupTextPayload("hello", "grp-1", 1, topic = "t".repeat(32)), id, ts))
        "channel-tools-assign" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_CHANNEL, peer, Codec.channelPayload(
                channelId = "ch-1", op = "assign", fromAgent = "agent:a", task = "do the job",
                toAgent = "agent:b", tools = listOf("bash", "read_file"), deadlineMs = 60000L), id, ts))
        "channel-no-tools-assign" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_CHANNEL, peer, Codec.channelPayload(
                channelId = "ch-2", op = "assign", fromAgent = "agent:a", task = "do the job",
                toAgent = "agent:b", deadlineMs = 60000L), id, ts))
        "channel-tools-transfer" -> Codec.encode(makeEnvelope(
            MsgTypes.AGENT_CHANNEL, peer, Codec.channelPayload(
                channelId = "ch-3", op = "transfer", fromAgent = "agent:a", task = "hand over",
                toAgent = "agent:b", tools = listOf("bash")), id, ts))
        else -> throw AssertionError("未知的 B 组导出名：$export")
    }

    /**
     * B 组的 10 条生产导出合法帧必须逐字节等于生产 Codec 构造器输出，且真的过线；
     * 另 5 条 wire 合法帧（数字/布尔/null topic、字符串 dice value、未整形 tools）构造器产不出，
     * 只要求生产 Codec 解码确实收下（见 recordKotlinAuthorityForProtocolParity 的逐条权威结论）。
     */
    @Test
    fun bGroupLegalFramesComeFromProductionCodec() {
        val legal = rows("crates/protocol/cases/protocol-b-group-final.jsonl")
            .filter { it["origin"]!!.jsonPrimitive.content == "codec" }
        assertTrue(legal.size == 10, "B 组生产导出合法帧应为 10，实到 ${legal.size}")
        for (row in legal) {
            val export = row["export"]!!.jsonPrimitive.content
            val expected = row["json"]!!.jsonPrimitive.content
            val actual = bGroupProductionWire(export)
            assertEquals(expected, actual, "B 组合法帧必须逐字节等于生产 Codec 导出：$export")
            val decoded = Codec.decode(actual)
            assertTrue(decoded is DecodeResult.Ok && decoded.known, "生产导出的 B 组合法帧必须过线：$export")
            println("[BG-EXPORT]\t$export\t$actual")
        }
    }

    /**
     * 夹具里的合法帧必须逐字节等于生产 Codec 导出，且真的过线。
     * 手改这类夹具（键序、空格、取值域）即红；录证据时也靠这里打印权威字节。
     */
    @Test
    fun agentP1LegalFramesComeFromProductionCodec() {
        val legal = rows("crates/protocol/cases/agent-p1.jsonl").filter { it.containsKey("export") }
        assertTrue(legal.size == 8, "agent-p1 合法帧导出数应为 8，实到 ${legal.size}")
        for (row in legal) {
            val export = row["export"]!!.jsonPrimitive.content
            val expected = row["json"]!!.jsonPrimitive.content
            val actual = agentP1ProductionWire(export)
            assertEquals(expected, actual, "agent-p1 合法帧必须逐字节等于生产 Codec 导出：$export")
            val decoded = Codec.decode(actual)
            assertTrue(decoded is DecodeResult.Ok && decoded.known, "生产导出的合法帧必须过线：$export")
            println("[AGENT-P1-EXPORT] $export\t$actual")
        }
    }

    /**
     * A 组 fail-closed 观测：同一批帧真跑 Kotlin 生产 Codec，记录 Kotlin 侧读数。
     * 夹具里的 rust 字段是 Rust 侧真跑读数；divergence=true 的行是「Rust 尚未镜像」
     * 的诚实分歧（Kotlin 收、Rust 拒），不是两侧一致。本测试只钉 Kotlin 侧不漂移。
     */
    @Test
    fun failclosedUnsupportedObservation() {
        val rows = rows("crates/protocol/cases/protocol-failclosed-unsupported.jsonl")
        assertTrue(rows.size == 70, "failclosed 观测夹具应为 70 条，实到 ${rows.size}")
        for (row in rows) {
            val rid = row["id"]!!.jsonPrimitive.content
            val text = row["json"]!!.jsonPrimitive.content
            val actual = verdict(Codec.decode(text))
            assertEquals(row["kotlin"]!!.jsonPrimitive.content, actual, "Kotlin 观测读数与夹具不符：$rid")
            println("[FAILCLOSED-OBS] $rid\ttype=${row["type"]!!.jsonPrimitive.content}\tkotlin=$actual\trust=${row["rust"]!!.jsonPrimitive.content}\tdivergence=${row["divergence"]?.jsonPrimitive?.content ?: "false"}")
        }
    }
}
