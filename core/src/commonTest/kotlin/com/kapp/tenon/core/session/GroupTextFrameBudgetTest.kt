// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.DecodeResult
import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.makeEnvelope
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 群文本的**帧预算**：发送侧只按原始 UTF-8 字节截到 32 KiB 是不够的。
 *
 * JSON 转义不守恒 —— `"` → `\"`、`\` → `\\`、换行 → `\n` 每个字符翻倍，控制字符
 * → `\u00XX` 是 6 倍。于是「32 KiB 以内」的引号密集正文（代码、diff、CLI 日志）
 * 可以编出 > 64 KiB 的整帧：本端 `SendOutcome.SENT` 且入队，对端 framing 层判
 * `len > Limits.MAX_FRAME_BYTES` 按 peer-closed 拆整条链，队列重放还会循环重发
 * 这条毒帧。这正是 AGENTS §3「发送成功 ≠ 对方收到」。
 *
 * 判据因此写成「真编码器量出来的整帧长度」，并且 plain / attributed 两个变体都要量 ——
 * 只量其中一个，另一个仍可能是毒帧。解码断言走真实 `Codec.decodeTcp`：只有「字节数
 * 达标」不足以证明对端能收下。
 */
class GroupTextFrameBudgetTest {

    private fun variants(text: String, card: JsonObject? = null): GroupTextVariants =
        groupTextVariants(
            from = "self",
            // 调用方在真实链路上先做第一刀（原始字节），这里保持同口径。
            text = clampGroupText(text),
            groupId = "grp-1",
            groupRev = 1,
            senderId = "self",
            card = card,
            id = "fixed-id",
            ts = 1_700_000_000_000L,
        )

    /** 真编码器量出来的整帧字节数 —— 不复刻转义规则，避免量具与被测物各说一套。 */
    private fun frameBytes(env: Envelope): Int = Codec.encodeToBytes(env).size

    private fun assertFrameFits(env: Envelope, label: String): JsonObject {
        val bytes = Codec.encodeToBytes(env)
        assertTrue(
            bytes.size <= Limits.MAX_FRAME_BYTES,
            "$label 编码后 ${bytes.size} 字节，超过整帧硬上限 ${Limits.MAX_FRAME_BYTES} —— 对端会按 peer-closed 断链",
        )
        val decoded = Codec.decodeTcp(bytes)
        assertTrue(decoded is DecodeResult.Ok, "$label 必须过得了接收侧 TCP 解码，实际 $decoded")
        val ok = decoded as DecodeResult.Ok
        assertEquals(MsgTypes.MSG, ok.env.type, "$label 必须仍是一条群文本帧")
        val payload = ok.env.payload.jsonObject
        assertEquals("grp-1", payload["groupId"]?.jsonPrimitive?.content, "$label 的 groupId 不许在收缩中丢失")
        return payload
    }

    private fun assertBothVariantsFit(text: String, card: JsonObject? = null): Pair<JsonObject, JsonObject> {
        val built = variants(text, card)
        val plain = assertFrameFits(built.plain, "plain")
        val attributed = assertFrameFits(built.attributed, "attributed")
        return plain to attributed
    }

    private fun assertNoLoneSurrogate(text: String) {
        var i = 0
        while (i < text.length) {
            val high = text[i].isHighSurrogate()
            val low = text[i].isLowSurrogate()
            assertTrue(!low || (i > 0 && text[i - 1].isHighSurrogate()), "第 $i 位出现孤立低位代理：截断切坏了 emoji")
            if (high) {
                assertTrue(
                    i + 1 < text.length && text[i + 1].isLowSurrogate(),
                    "第 $i 位出现孤立高位代理：截断切坏了 emoji",
                )
                i += 2
            } else {
                i += 1
            }
        }
    }

    /** 正常长度的正文一个字都不许动（别为了「反正要截」而无条件截）。 */
    @Test
    fun ordinaryGroupTextIsReturnedVerbatim() {
        val built = variants("## 六项修复\n\n引号 \" 与反斜杠 \\ 都在")
        val payload = assertFrameFits(built.plain, "plain")
        assertEquals("## 六项修复\n\n引号 \" 与反斜杠 \\ 都在", payload["text"]?.jsonPrimitive?.content)
    }

    /**
     * **本命**：32 KiB 的纯引号正文。
     *
     * 原始字节恰好卡在 `GROUP_TEXT_TCP_LIMIT`，第一刀原样放行；转义后整帧约 65.7 KiB，
     * 旧实现会直接发出去。这里钉住：两个变体都必须落进整帧硬上限，且解码回来仍是
     * 一条合法群文本帧。
     */
    @Test
    fun groupTextAtByteLimitWithEscapingStillFitsFrameCap() {
        val text = "\"".repeat(Limits.GROUP_TEXT_TCP_LIMIT)
        assertEquals(Limits.GROUP_TEXT_TCP_LIMIT, Codec.utf8ByteLength(text), "夹具前提：原始字节正好卡在第一刀上限")

        // 夹具前提：不收敛的话这一帧确实超限（旧行为）。
        val naive = makeEnvelope(
            MsgTypes.MSG,
            "self",
            Codec.groupTextPayload(text, "grp-1", 1, senderId = "self"),
            id = "fixed-id",
            ts = 1_700_000_000_000L,
        )
        assertTrue(
            frameBytes(naive) > Limits.MAX_FRAME_BYTES,
            "夹具前提：转义后的整帧确实超限（实际 ${frameBytes(naive)} 字节）",
        )

        val (plain, attributed) = assertBothVariantsFit(text)
        for ((label, payload) in listOf("plain" to plain, "attributed" to attributed)) {
            val kept = payload["text"]?.jsonPrimitive?.content ?: error("$label 必须有 text")
            assertTrue(kept.length < text.length, "$label 必须真的被收缩，否则就是把毒帧发出去")
            assertTrue(kept.endsWith("…"), "$label 的截断处必须留下省略号")
            assertNoLoneSurrogate(kept)
        }
    }

    /**
     * 满额卡片（[Limits.CARD_BYTES]）+ 接近上限的转义正文：卡片不许被截断，正文必须让路。
     *
     * 这一条同时钉住「剩给正文的空间被压到很小时仍产出合法帧」：卡片占掉 24 KiB 后，
     * 引号正文只能留下约一半，但两个变体都还要能过接收侧解码。
     */
    @Test
    fun groupTextPlusFullCardAfterEscapingFitsFrameCap() {
        // `{"body":"..."}` 的信封开销是 11 字节，padding 取整到上限以内。
        val card = buildJsonObject {
            put("body", "x".repeat(Limits.CARD_BYTES - 11))
        }
        assertTrue(Codec.utf8ByteLength(card.toString()) <= Limits.CARD_BYTES, "夹具前提：卡片本身在预算内")

        val text = "\\".repeat(Limits.GROUP_TEXT_TCP_LIMIT)
        val (plain, attributed) = assertBothVariantsFit(text, card)
        for ((label, payload) in listOf("plain" to plain, "attributed" to attributed)) {
            val kept = payload["text"]?.jsonPrimitive?.content ?: error("$label 必须有 text")
            assertTrue(kept.length < text.length, "$label 的正文必须为卡片让路")
            val cardText = payload["card"]?.jsonObject?.get("body")?.jsonPrimitive?.content
            if (label == "attributed") {
                assertEquals(Limits.CARD_BYTES - 11, cardText?.length, "卡片必须原样保留，绝不截断")
            } else {
                assertTrue(cardText == null, "plain 变体不带卡片")
            }
        }
    }

    /** 收缩点落在码点边界：emoji 不许被切成半个代理对，解码回来仍是完整字符。 */
    @Test
    fun clampedGroupTextNeverSplitsSurrogatePairs() {
        // 控制字符在帧里是 `\u0001`（6 倍），保证第一刀之后整帧仍然超限 ——
        // 于是这一条也真的走到按帧长收缩的那一刀，而不是只测了第一刀。
        val text = "\u0001\u0001😀".repeat(20_000)
        assertTrue(
            frameBytes(
                makeEnvelope(
                    MsgTypes.MSG,
                    "self",
                    Codec.groupTextPayload(text, "grp-1", 1, senderId = "self"),
                    id = "fixed-id",
                    ts = 1_700_000_000_000L,
                ),
            ) > Limits.MAX_FRAME_BYTES,
            "夹具前提：这一份确实超帧",
        )
        assertTrue(
            frameBytes(
                makeEnvelope(
                    MsgTypes.MSG,
                    "self",
                    Codec.groupTextPayload(clampGroupText(text), "grp-1", 1, senderId = "self"),
                    id = "fixed-id",
                    ts = 1_700_000_000_000L,
                ),
            ) > Limits.MAX_FRAME_BYTES,
            "夹具前提：第一刀之后整帧仍超限（否则这条测不到第二刀）",
        )

        val (plain, attributed) = assertBothVariantsFit(text)
        for ((label, payload) in listOf("plain" to plain, "attributed" to attributed)) {
            val kept = payload["text"]?.jsonPrimitive?.content ?: error("$label 必须有 text")
            assertNoLoneSurrogate(kept)
            assertTrue(kept.contains("😀"), "$label 至少保留一个完整 emoji（截断不许切碎全部内容）")
        }
    }
}
