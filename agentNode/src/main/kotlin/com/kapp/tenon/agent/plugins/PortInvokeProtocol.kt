// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * 插件 → 宿主 port-invoke 的**运行期投影**：字段集、错误码、超时上限与高危端口名都从
 * `agent-contract/plugin-port-invoke-spec.json`（classpath 资源，由 `:agent-contract` 直接打包
 * 模块根那一份）读取，本文件不另立第二份枚举 —— 与 `DriverSpecRuntime` 同一纪律。
 *
 * 这是协议层，不是新 IPC：只复用现有已鉴权 HTTP 回环上的 `POST /v1/plugin/port-invoke`
 * 一条路由，NDJSON 任务事件流不动。信封字段集的封闭性由 [parse] 逐项校验（多一个键即
 * BAD_REQUEST），`ok` 两态响应由 [okResponse] / [errorResponse] 分别构造，错误不伪装成成功。
 */
object PortInvokeProtocol {

    internal val json: Json = Json { ignoreUnknownKeys = false }

    private val spec: JsonObject by lazy {
        val stream = ClassLoader.getSystemResourceAsStream("plugin-port-invoke-spec.json")
            ?: error(
                "plugin-port-invoke-spec.json missing from classpath: " +
                    "the runtime single source must be packaged as a resource by :agent-contract",
            )
        val text = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        Json.parseToJsonElement(text) as? JsonObject
            ?: error("plugin-port-invoke-spec.json root must be a JSON object")
    }

    private fun JsonObject.obj(name: String): JsonObject =
        this[name] as? JsonObject ?: error("spec missing object: $name")

    private fun JsonObject.array(name: String): JsonArray =
        this[name] as? JsonArray ?: error("spec missing array: $name")

    private fun JsonObject.integer(name: String): Int =
        (this[name] as? JsonPrimitive)?.intOrNull ?: error("spec missing integer: $name")

    private fun JsonArray.strings(): Set<String> = mapNotNull {
        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
    }.toSet()

    val schemaVersion: Int by lazy { spec.integer("schemaVersion") }

    val requestFields: Set<String> by lazy { spec.obj("requestEnvelope").array("fields").strings() }

    private val responseOkFields: Set<String> by lazy { spec.obj("responseEnvelope").obj("okTrue").array("fields").strings() }
    private val responseErrorFields: Set<String> by lazy { spec.obj("responseEnvelope").obj("okFalse").array("fields").strings() }
    private val errorShapeFields: Set<String> by lazy { spec.obj("errorShape").array("fields").strings() }

    val errorCodes: Set<String> by lazy { spec.obj("errorCodes").array("values").strings() }
    val timeoutMaxMs: Int by lazy { spec.obj("timeout").integer("maxMs") }
    val forbiddenPorts: Set<String> by lazy {
        spec.obj("portKinds").obj("highRiskWrite").array("forbiddenPortNames").strings()
    }
    val route: String by lazy { (spec.obj("transport")["route"] as? JsonPrimitive)?.content.orEmpty() }

    private fun errorCode(name: String): String {
        require(name in errorCodes) { "spec errorCodes is missing $name (gate must have caught this)" }
        return name
    }

    val CANCELLED: String by lazy { errorCode("CANCELLED") }
    val TIMEOUT: String by lazy { errorCode("TIMEOUT") }
    val PORT_NOT_DECLARED: String by lazy { errorCode("PORT_NOT_DECLARED") }
    val UNAUTHORIZED: String by lazy { errorCode("UNAUTHORIZED") }
    val BAD_REQUEST: String by lazy { errorCode("BAD_REQUEST") }
    val PORT_EXECUTION_FAILED: String by lazy { errorCode("PORT_EXECUTION_FAILED") }

    /** 解析结果：合法请求，或带 spec 错误码的拒绝。 */
    sealed interface Parsed {
        data class Request(val callId: String, val port: String, val args: JsonObject, val timeoutMs: Int) : Parsed
        data class Rejection(val code: String, val message: String, val callIdForEcho: String = "") : Parsed
    }

    /** 端口处理结果：成功 result 或 spec 错误码；[PortInvokeProtocol] 不伪造任何成功值。 */
    sealed interface Outcome {
        data class Ok(val result: JsonObject) : Outcome
        data class Error(val code: String, val message: String) : Outcome
    }

    private fun fieldDiff(actual: Set<String>, expected: Set<String>): String {
        val missing = expected - actual
        val extra = actual - expected
        return "missing=" + missing.sorted() + " extra=" + extra.sorted()
    }

    /**
     * 尽力回显 callId：用于**解析之前**就发生的拒绝（如 token 鉴权失败），让调用方仍能把
     * 拒绝和自己的请求对上号（幂等 / 取消关联）。与 [parse] 的 `echoId` 同一口径：只认字符串
     * callId，取不到就给空串；不做字段集校验（那是 [parse] 的职责，不在这里重复）。
     */
    fun echoCallId(raw: String): String = runCatching {
        (json.parseToJsonElement(raw) as? JsonObject)?.get("callId") as? JsonPrimitive
    }.getOrNull()?.takeIf { it.isString }?.content?.trim().orEmpty()

    /**
     * 原始请求体的唯一解析入口：坏 JSON / 非对象 / 字段集漂移 / schemaVersion 漂移 / callId 空 /
     * args 非对象 / timeoutMs 非正或超上限 / 高危写端口，一律 fail-closed 拒绝。
     */
    fun parse(raw: String): Parsed {
        val element = runCatching { json.parseToJsonElement(raw) }.getOrNull()
        if (element !is JsonObject) {
            return Parsed.Rejection(BAD_REQUEST, "body must be a JSON object")
        }
        // 尽力回显 callId：坏信封也要让调用方把拒绝和自己的请求对上号（幂等/取消关联）。
        val echoId = (element["callId"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()
        if (element.keys != requestFields) {
            return Parsed.Rejection(
                BAD_REQUEST, "request envelope field-set mismatch: " + fieldDiff(element.keys, requestFields), echoId,
            )
        }
        val schema = (element["schemaVersion"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        if (schema != schemaVersion) {
            return Parsed.Rejection(BAD_REQUEST, "schemaVersion mismatch: expected $schemaVersion got $schema", echoId)
        }
        val callId = echoId
        if (callId.isEmpty()) {
            return Parsed.Rejection(BAD_REQUEST, "callId must be a non-empty string (idempotency + cancellation)", echoId)
        }
        val port = (element["port"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()
        if (port.isEmpty()) {
            return Parsed.Rejection(BAD_REQUEST, "port must be a non-empty string", callId)
        }
        val args = element["args"] as? JsonObject
            ?: return Parsed.Rejection(BAD_REQUEST, "args must be a JSON object", callId)
        val timeoutMs = (element["timeoutMs"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
            ?: return Parsed.Rejection(BAD_REQUEST, "timeoutMs must be a positive integer", callId)
        if (timeoutMs <= 0) {
            return Parsed.Rejection(BAD_REQUEST, "timeoutMs must be a positive integer", callId)
        }
        if (timeoutMs > timeoutMaxMs) {
            return Parsed.Rejection(TIMEOUT, "timeoutMs=$timeoutMs exceeds host hard limit $timeoutMaxMs (fail-closed, not clamped)", callId)
        }
        if (port in forbiddenPorts) {
            return Parsed.Rejection(
                BAD_REQUEST,
                "FORBIDDEN_DIRECT_PLUGIN_INVOKE: port=$port is a high-risk write port; plugins may not invoke it directly",
                callId,
            )
        }
        return Parsed.Request(callId, port, args, timeoutMs)
    }

    /** 成功响应：字段集恰好 `schemaVersion / callId / ok / result`，不得夹带 error。 */
    fun okResponse(callId: String, result: JsonObject): JsonObject {
        check(responseOkFields == setOf("schemaVersion", "callId", "ok", "result")) { "spec ok response drifted" }
        return buildJsonObject {
            put("schemaVersion", schemaVersion)
            put("callId", callId)
            put("ok", true)
            put("result", result)
        }
    }

    /** 失败响应：字段集恰好 `schemaVersion / callId / ok / error{code,message}`，不得夹带 result。 */
    fun errorResponse(callId: String, code: String, message: String): JsonObject {
        check(responseErrorFields == setOf("schemaVersion", "callId", "ok", "error")) { "spec error response drifted" }
        check(errorShapeFields == setOf("code", "message")) { "spec error shape drifted" }
        check(code in errorCodes) { "out-of-domain error code: $code" }
        return buildJsonObject {
            put("schemaVersion", schemaVersion)
            put("callId", callId)
            put("ok", false)
            putJsonObject("error") {
                put("code", code)
                put("message", message)
            }
        }
    }
}
