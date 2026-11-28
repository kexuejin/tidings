// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.botbridge

import com.kapp.tenon.agent.drivers.DriverEvent
import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.model.MessageUi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 把**进程外 bot 插件的输出**投影成 IM 会话里一条**普通文本消息**的桥（生产组件）。
 *
 * ## 它在生产路径的位置
 *
 * agentNode 的 `ControlPlane.executePluginTask` 在一次任务收齐 `List<DriverEvent>` 后，
 * 经注入口 `onBotTaskEvents(convId, events)` 把事件交给桌面壳；壳在这里把桥注册上去。
 * 事件真出口是 `DriverEvent.Card / Finished / Error`（card JSON 在 `Card.cardJson`），
 * **不是** `liveEventSink` —— 后者只收 thought/token 诊断文本。
 *
 * ## 为什么是通用 text 消息，而不是 agent 专用卡片
 *
 * 六个 agent 卡片模型是 IM 消息渲染底座，不能删也不能复用成 bot 的载体。bot 的回复按
 * 契约就是一段 `response.text`，这里直接落成 [MessageUi] 的纯文本行（无 `card` / 无
 * `agentSessionId`），走普通人文本消息同一条 `appendMessage` 写路径与同一张 messages 表。
 *
 * ## fail-closed
 *
 * 任何一步对不上（插件报 error、终态是 error、card 不是对象、版本不符、交互类型域外、
 * response 缺字段、状态非 ok、正文空、幂等键/载荷缺失）都返回 [Outcome.Rejected]，
 * **一条消息都不写**；原因原样带出来给调用方与测试断言，不伪造成功。
 *
 * 纯函数式：输入事件 + convId + 注入的 controller，输出 [Outcome]；不持有线程、不读环境，
 * 因此既能被桌面壳直接用，也能在测试里被真跑断言。
 */
class BotMessageBridge(
    /** 机器真源 `bot-contract-spec.json` 的解析结果；字段集/取值域只从这里读，不另立第二份。 */
    spec: JsonObject,
    /** 托管这个 bot 的设备 nodeId —— bot 身份里的 host 段。 */
    private val hostNodeId: String,
    /** bot 在宿主侧的键（对应 manifest 的 pluginId），走 core 唯一身份源归一化。 */
    private val botKey: String,
    /** domain 层消息写入口；`appendMessage` 会把消息插进会话并异步落盘到 IM 消息 Store。 */
    private val controller: RelayController,
) {
    /** 一次投影的结论：要么真的写了一条消息，要么带着原因拒绝。 */
    sealed interface Outcome {
        data class Written(val message: MessageUi) : Outcome
        data class Rejected(val reason: String) : Outcome
    }

    private val expectedVersion: Int = spec["hostContractVersion"]?.jsonPrimitive?.intOrNull
        ?: error("bot contract spec has no hostContractVersion")
    private val allowedInteractionTypes: Set<String> = spec
        .stringSet("domains", "interactionType")
    private val allowedStatuses: Set<String> = spec
        .stringSet("domains", "responseStatus")
    private val messageResponseFields: Set<String> = spec["interactionTypes"]
        ?.jsonArray
        ?.firstOrNull { it.jsonObject["id"]?.jsonPrimitive?.content == PROJECTED_INTERACTION }
        ?.jsonObject?.get("response")
        ?.jsonArray?.map { it.jsonPrimitive.content }?.toSet()
        ?: error("bot contract spec has no response field set for $PROJECTED_INTERACTION")

    /**
     * 把一次任务收齐的 driver 事件投影成至多一条消息。
     *
     * @param conversationId 写入哪个会话 —— 用 Tenon 会话键；bot 以群成员身份出现时用
     *   `group:<id>`。这个值成为 [MessageUi.peerId]，与真人消息共用同一张会话表。
     */
    fun project(events: List<DriverEvent>, conversationId: String): Outcome {
        val errors = events.filterIsInstance<DriverEvent.Error>()
        if (errors.isNotEmpty()) {
            return reject("plugin reported error: " + errors.joinToString(" | ") { it.message })
        }
        val finished = events.filterIsInstance<DriverEvent.Finished>()
        if (finished.any { it.finishReason == FINISH_ERROR }) {
            return reject("plugin finished with error")
        }
        val cards = events.filterIsInstance<DriverEvent.Card>()
        if (cards.size != 1) {
            return reject("expected exactly one card from bot task, got " + cards.size)
        }
        return projectCard(cards.single().cardJson, conversationId)
    }

    /**
     * 任务在预算内没有拿到任何响应 —— 宿主 fail-closed 的超时分支。
     *
     * 与 [project] 分开成独立入口：真实 IPC 超时是**观测预算**而不是测试断言
     * （跑满宿主硬上限会让测试慢且 irritating）；这里给调用方一个确定的拒绝入口，
     * 让它对"没响应"也只输出原因、不写脏消息。
     */
    fun onTimeout(conversationId: String, budgetMs: Long): Outcome =
        reject("bot task produced no response within " + budgetMs + "ms (conv=" + conversationId + ")")

    private fun projectCard(cardJson: String, conversationId: String): Outcome {
        val card = runCatching { json.parseToJsonElement(cardJson).jsonObject }.getOrNull()
            ?: return reject("card is not a JSON object")
        val version = card.strictInt("hostContractVersion")
            ?: return reject("card has no hostContractVersion")
        if (version != expectedVersion) {
            return reject("hostContractVersion mismatch: card=" + version + " spec=" + expectedVersion)
        }
        val interaction = card["interaction"]?.jsonObject
            ?: return reject("card has no interaction object")
        val type = interaction.strictString("type")
            ?: return reject("interaction has no type")
        if (type !in allowedInteractionTypes) {
            return reject("wild interaction type: " + type)
        }
        // 本桥只投影 message 交互（触发方式最小：宿主给 bot 发一条 message）；
        // command / callback / proactive 走各自的宿主处置，不在这里冒充消息写进会话。
        if (type != PROJECTED_INTERACTION) {
            return reject("interaction type is not projected to IM text: " + type)
        }
        val response = interaction["response"]?.jsonObject
            ?: return reject("interaction has no response object")
        val status = response.strictString("status")
            ?: return reject("response has no status")
        if (status !in allowedStatuses) {
            return reject("wild response status: " + status)
        }
        if (status != STATUS_OK) {
            return reject("bot response status is not ok: " + status)
        }
        val missing = messageResponseFields - response.keys
        if (missing.isNotEmpty()) {
            return reject("response is missing spec fields: " + missing.sorted())
        }
        val text = response.strictString("text")?.trim()
            ?: return reject("response text is empty")
        // 幂等键四成分之一；插件缺 payload 时 envelope 会少这一段，这里按 spec 拒绝。
        if (card["payload"] == null) {
            return reject("card has no payload (idempotency key component missing)")
        }
        val idem = card.strictString("idempotencyKey")
            ?: return reject("card has no idempotencyKey")
        return write(conversationId, text, IDEM_PREFIX + idem)
    }

    private fun write(conversationId: String, text: String, messageId: String): Outcome {
        // bot 身份的**唯一来源**是 core 的 BotSenderId.of —— 产出
        // `bot:<hostNodeId>:<botKey>`，不做第二种前缀拼接。
        val botSenderId = BotSenderId.of(hostNodeId, botKey, botKey)
        val message = MessageUi(
            id = messageId,
            peerId = conversationId,
            mine = false,
            text = text,
            at = System.currentTimeMillis(),
            senderId = botSenderId,
        )
        controller.appendMessage(message, incoming = true)
        return Outcome.Written(message)
    }

    private fun reject(reason: String): Outcome.Rejected = Outcome.Rejected(reason)

    /**
     * 只接受**非空白字符串**原始值。
     *
     * `JsonNull` 也是 [JsonPrimitive]（`content == "null"`、`isString == false`），
     * 对象/数组则根本无法转成 [JsonPrimitive]。这两类都必须返回 null 交给 reject 分支，
     * 既不能把 null 写成正文，也不能让类型异常穿出 [projectCard]（违反 fail-closed 契约）。
     */
    private fun JsonObject.strictString(key: String): String? =
        (this[key] as? JsonPrimitive)
            ?.takeIf { it.isString && it.content.isNotBlank() }
            ?.content

    /** 只接受**整数原始值**；字符串、布尔、null、对象/数组一律返回 null。 */
    private fun JsonObject.strictInt(key: String): Int? =
        (this[key] as? JsonPrimitive)
            ?.takeIf { !it.isString }
            ?.intOrNull

    private fun JsonObject.stringSet(vararg path: String): Set<String> {
        var node: JsonObject = this
        path.dropLast(1).forEach { node = node[it]?.jsonObject ?: error("spec path missing: $it") }
        return node[path.last()]?.jsonArray?.map { it.jsonPrimitive.content }?.toSet()
            ?: error("spec path missing: " + path.joinToString("."))
    }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }
        private const val PROJECTED_INTERACTION = "message"
        private const val STATUS_OK = "ok"
        private const val FINISH_ERROR = "error"
        /** 稳定 id 前缀：幂等键相同 ⇒ 同一条消息，`appendMessage` 的去重会挡住重复写入。 */
        private const val IDEM_PREFIX = "bot-msg-"
        private const val SPEC_RESOURCE = "bot-contract-spec.json"

        /**
         * 从 classpath 读 spec 真源（agent-contract 的 processResources 原样打包）。
         *
         * 缺资源 = 大声失败，绝不用内置副本兜底 —— 那会让字段集与取值域出现第二个来源，
         * 门禁改了 spec、桥却还在按旧副本判，是典型的「测试绿、真机拒收」。
         */
        fun loadSpecFromClasspath(loader: ClassLoader = BotMessageBridge::class.java.classLoader): JsonObject {
            val stream = loader.getResourceAsStream(SPEC_RESOURCE)
                ?: error("bot contract spec missing on classpath: $SPEC_RESOURCE (agent-contract must package it)")
            return stream.use { json.parseToJsonElement(it.readBytes().decodeToString()).jsonObject }
        }
    }
}
