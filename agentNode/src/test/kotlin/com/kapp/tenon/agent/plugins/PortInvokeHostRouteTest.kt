// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.URI
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import com.kapp.tenon.agent.plugins.PortInvokeProtocol.Outcome
import com.kapp.tenon.agent.plugins.PortInvokeProtocol.Parsed
import com.kapp.tenon.agent.udpTestTransport

/**
 * P3-FOUNDATION 第 2 步：宿主 `POST /v1/plugin/port-invoke` 路由 + 端口注册表 + 代理面。
 *
 * 覆盖三件事：**① 只注册测试端口**（echo/ping/sum）的逐字段往返；**② fail-closed 矩阵逐条红**
 * （野端口 / 超时 / 无 token / 坏信封 / 高危写端口 / callId 取消）；**③ 契约单一源**：信封字段与
 * 错误码从 spec 投影，本测试不另抄一份枚举——断言用的是 [PortInvokeProtocol] 自己的常量。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码），不进生产文案。
 */
class PortInvokeHostRouteTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var sessions: BotSessionRegistry
    private lateinit var registry: PluginPortRegistry
    private lateinit var plane: ControlPlane
    private val pluginToken = "port-invoke-plugin-token-0123456789abcdef"
    private val json = Json { ignoreUnknownKeys = true }

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = newId(), nick = "PortInvoke Host", host = "relay-host", ver = "relay-0.1.0"),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        registry = PluginPortRegistry()
        plane = newPlane(registry)
    }

    @AfterTest
    fun tearDown() {
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
    }

    private fun newPlane(reg: PluginPortRegistry): ControlPlane =
        ControlPlane(
            runtime, httpPort = 0, token = "",
            loadProbe = { null },
            sessions = sessions,
            pluginTokenGate = PluginTokenGate.fromExplicit(pluginToken),
            portRegistry = reg,
        ).also { it.start() }

    private fun baseOf(p: ControlPlane): String = "http://127.0.0.1:" + p.boundPort

    private fun post(path: String, body: String, token: String? = pluginToken, p: ControlPlane = plane): Pair<Int, String> {
        val conn = URI(baseOf(p) + path).toURL().openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.connectTimeout = 5000
        conn.readTimeout = 15000
        if (token != null) conn.setRequestProperty("Authorization", "Bearer $token")
        conn.outputStream.use { it.write(body.encodeToByteArray()) }
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.use { it.readBytes().decodeToString() } ?: ""
        conn.disconnect()
        return code to text
    }

    private fun envelope(callId: String, port: String, args: String = "{}", timeoutMs: Int = 5000): String =
        "{\"schemaVersion\":1,\"callId\":\"$callId\",\"port\":\"$port\",\"args\":$args,\"timeoutMs\":$timeoutMs}"

    private fun parsed(callId: String, port: String, args: String = "{}", timeoutMs: Int = 5000): Parsed.Request =
        PortInvokeProtocol.parse(envelope(callId, port, args, timeoutMs)) as Parsed.Request

    private fun responseOf(body: String): JsonObject = json.parseToJsonElement(body).jsonObject

    private fun errorCodeOf(body: String): String =
        responseOf(body)["error"]!!.jsonObject["code"]!!.jsonPrimitive.content

    private fun invoke(callId: String, port: String, args: String = "{}", timeoutMs: Int = 5000): Pair<Int, String> =
        post("/v1/plugin/port-invoke", envelope(callId, port, args, timeoutMs))

    // ---------------------------------------------------------------- ① 测试端口往返

    @Test
    fun onlyTestPortsAreRegisteredProductionPortsAreAbsent() {
        assertEquals(setOf("echo", "ping", "sum"), registry.declaredPorts())
        for (production in listOf("runTask", "runGateChecks", "autoMergeDecider", "ffOnlyMerge", "sqlDelightWrite")) {
            assertFalse(production in registry.declaredPorts(), "生产端口 $production 本步不得注册")
        }
        assertFailsWith<IllegalArgumentException> {
            registry.registerTestPort("ffOnlyMerge") { buildJsonObject {} }
        }
    }

    @Test
    fun pingRoundTripsFieldByField() {
        val callId = "call-ping-1"
        val (code, body) = invoke(callId, "ping")
        assertEquals(200, code, body)
        val resp = responseOf(body)
        assertEquals(PortInvokeProtocol.schemaVersion, resp["schemaVersion"]!!.jsonPrimitive.int)
        assertEquals(callId, resp["callId"]!!.jsonPrimitive.content)
        assertTrue(resp["ok"]!!.jsonPrimitive.boolean)
        assertEquals(true, resp["result"]!!.jsonObject["pong"]!!.jsonPrimitive.boolean)
        assertFalse("error" in resp, "成功信封不得夹带 error")
        assertEquals(setOf("schemaVersion", "callId", "ok", "result"), resp.keys)
    }

    @Test
    fun echoRoundTripsArgsVerbatim() {
        val callId = "call-echo-1"
        val (code, body) = invoke(callId, "echo", "{\"k\":\"v\",\"n\":7}")
        assertEquals(200, code, body)
        val resp = responseOf(body)
        assertEquals(callId, resp["callId"]!!.jsonPrimitive.content)
        assertEquals("v", resp["result"]!!.jsonObject["echo"]!!.jsonObject["k"]!!.jsonPrimitive.content)
        assertEquals(7, resp["result"]!!.jsonObject["echo"]!!.jsonObject["n"]!!.jsonPrimitive.int)
    }

    @Test
    fun sumRoundTripsComputedResult() {
        val (code, body) = invoke("call-sum-1", "sum", "{\"a\":20,\"b\":22}")
        assertEquals(200, code, body)
        val resp = responseOf(body)
        assertEquals(42, resp["result"]!!.jsonObject["sum"]!!.jsonPrimitive.int)
        assertTrue(resp["ok"]!!.jsonPrimitive.boolean)
    }

    // ---------------------------------------------------------------- ② fail-closed 矩阵

    @Test
    fun wildPortIsRejectedAsPortNotDeclared() {
        val (code, body) = invoke("call-wild-1", "bogusPort")
        assertEquals(400, code, body)
        val resp = responseOf(body)
        assertFalse(resp["ok"]!!.jsonPrimitive.boolean)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, errorCodeOf(body))
        assertEquals(setOf("schemaVersion", "callId", "ok", "error"), resp.keys)
        assertEquals(setOf("code", "message"), resp["error"]!!.jsonObject.keys)
        assertNotNull(resp["error"]!!.jsonObject["message"]!!.jsonPrimitive.content.takeIf { it.isNotBlank() })
    }

    @Test
    fun timeoutOverHardLimitIsRejectedNotClamped() {
        val (code, body) = invoke("call-timeout-1", "ping", timeoutMs = PortInvokeProtocol.timeoutMaxMs + 1)
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.TIMEOUT, errorCodeOf(body))
        assertTrue(body.contains("host hard limit"), "超限必须是拒绝且说明不静默截断: $body")
    }

    @Test
    fun executionDeadlineExceededReturnsTimeoutFailClosed() {
        // 注入单调时钟模拟端口跑超预算——不靠固定 delay 赌时序。
        var now = 0L
        val timed = PluginPortRegistry(elapsedNanos = { now })
        timed.registerTestPort("slow-echo") {
            now = 2_000_000L // 端口执行期间推进单调时钟 2ms，超过 timeoutMs=1
            buildJsonObject { put("ignored", true) }
        }
        val outcome = timed.invoke(parsed("call-timeout-2", "slow-echo", timeoutMs = 1))
        assertTrue(outcome is Outcome.Error, "超预算必须失败而不是返回成功 result")
        assertEquals(PortInvokeProtocol.TIMEOUT, outcome.code)
    }

    @Test
    fun missingTokenIsRejectedAsUnauthorized() {
        val (code, body) = post("/v1/plugin/port-invoke", envelope("call-noauth-1", "ping"), token = null)
        assertEquals(401, code, body)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, errorCodeOf(body))
        assertFalse(responseOf(body)["ok"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun wrongTokenIsRejectedAsUnauthorized() {
        val (code, body) = post("/v1/plugin/port-invoke", envelope("call-noauth-2", "ping"), token = "wrong-token")
        assertEquals(401, code, body)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, errorCodeOf(body))
    }

    @Test
    fun badEnvelopesAreRejectedOneByOne() {
        val cases = listOf(
            Triple("trailing/extra field", "{\"schemaVersion\":1,\"callId\":\"c\",\"port\":\"ping\",\"args\":{},\"timeoutMs\":5,\"ghost\":1}", "c"),
            Triple("missing callId", "{\"schemaVersion\":1,\"port\":\"ping\",\"args\":{},\"timeoutMs\":5}", ""),
            Triple("empty callId", "{\"schemaVersion\":1,\"callId\":\"\",\"port\":\"ping\",\"args\":{},\"timeoutMs\":5}", ""),
            Triple("schema drift", "{\"schemaVersion\":99,\"callId\":\"c\",\"port\":\"ping\",\"args\":{},\"timeoutMs\":5}", "c"),
            Triple("args not object", "{\"schemaVersion\":1,\"callId\":\"c\",\"port\":\"ping\",\"args\":\"x\",\"timeoutMs\":5}", "c"),
            Triple("timeout zero", "{\"schemaVersion\":1,\"callId\":\"c\",\"port\":\"ping\",\"args\":{},\"timeoutMs\":0}", "c"),
            Triple("timeout not integer", "{\"schemaVersion\":1,\"callId\":\"c\",\"port\":\"ping\",\"args\":{},\"timeoutMs\":\"5\"}", "c"),
            Triple("body not json", "{this is not json", ""),
            Triple("body is array", "[]", ""),
        )
        cases.forEach { (name, raw, expectedCallId) ->
            val (code, body) = post("/v1/plugin/port-invoke", raw)
            assertEquals(400, code, "$name: $body")
            assertEquals(PortInvokeProtocol.BAD_REQUEST, errorCodeOf(body), "$name: $body")
            assertEquals(expectedCallId, responseOf(body)["callId"]!!.jsonPrimitive.content, "$name 回显 callId: $body")
        }
    }

    @Test
    fun highRiskWritePortIsRejectedEvenIfDeclaredInRequest() {
        for (forbidden in PortInvokeProtocol.forbiddenPorts) {
            val (code, body) = invoke("call-forbidden-1", forbidden)
            assertEquals(400, code, "$forbidden: $body")
            assertEquals(PortInvokeProtocol.BAD_REQUEST, errorCodeOf(body), "$forbidden: $body")
            assertTrue(
                body.contains("FORBIDDEN_DIRECT_PLUGIN_INVOKE"),
                "$forbidden 必须按 spec 的 forbidden 语义拒，不是普通的 PORT_NOT_DECLARED: $body",
            )
            assertFalse(
                errorCodeOf(body) == PortInvokeProtocol.PORT_NOT_DECLARED,
                "$forbidden 必须显式 forbidden 拒绝，不能靠未注册蒙混过关: $body",
            )
        }
    }

    @Test
    fun portExecutionFailureIsNotDisguisedAsSuccess() {
        val (code, body) = invoke("call-execfail-1", "sum", "{\"a\":1}")
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.PORT_EXECUTION_FAILED, errorCodeOf(body))
        assertFalse("result" in responseOf(body))
    }

    // ---------------------------------------------------------------- ③ callId 关联 / 环境

    @Test
    fun callIdIsRecordedInFlightAndCancellationReturnsCancelled() {
        val callId = "call-cancel-1"
        var observedInFlight = false
        registry.registerTestPort("self-cancel") {
            observedInFlight = registry.isInFlight(callId)
            registry.cancel(callId)
            buildJsonObject { put("ignored", true) }
        }
        val outcome = registry.invoke(parsed(callId, "self-cancel"))
        assertTrue(observedInFlight, "callId 必须在端口执行期间登记在在途表")
        assertTrue(outcome is Outcome.Error, "取消必须 fail-closed 返回错误")
        assertEquals(PortInvokeProtocol.CANCELLED, (outcome as Outcome.Error).code)
        assertFalse(registry.isInFlight(callId), "在途表条目执行完必须清掉")
    }

    @Test
    fun preCancelledCallIdReturnsCancelledOverHttp() {
        val callId = "call-cancel-2"
        assertTrue(registry.cancel(callId))
        val (code, body) = invoke(callId, "ping")
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.CANCELLED, errorCodeOf(body))
        assertEquals(callId, responseOf(body)["callId"]!!.jsonPrimitive.content)
    }

    @Test
    fun duplicateInFlightCallIdIsRejected() {
        registry.registerTestPort("self-dup") {
            val duplicate = registry.invoke(parsed("call-dup-1", "ping"))
            buildJsonObject { put("duplicateCode", (duplicate as? Outcome.Error)?.code ?: "none") }
        }
        val outcome = registry.invoke(parsed("call-dup-1", "self-dup"))
        assertTrue(outcome is Outcome.Ok)
        // 嵌套调用撞上同一个在途 callId：BAD_REQUEST，不静默重入。
        assertEquals(
            PortInvokeProtocol.BAD_REQUEST,
            outcome.result["duplicateCode"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun defaultRouteIsReachableAndOldTaskRouteIsUntouched() {
        // 默认关闭的底座：路由在，但不接任何生产任务流；/v1/plugin/task 行为不变（仍按 pluginId 解析）。
        val (code, body) = post("/v1/plugin/task", "{\"pluginId\":\"none\",\"prompt\":\"x\"}")
        assertEquals(404, code, body)
        assertTrue(body.contains("plugin-not-found"), "原派单路由行为不变: $body")
    }
}
