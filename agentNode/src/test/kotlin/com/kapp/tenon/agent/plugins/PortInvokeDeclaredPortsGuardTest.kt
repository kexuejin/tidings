// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.udpTestTransport
import com.kapp.tenon.testsupport.GuardSourceScan
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URI
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 反向钉：spec `manifestPorts.undeclaredPolicy = REJECT_FAIL_CLOSED` 的运行期执行。
 *
 * 身份来自注册签发的 per-plugin token（经鉴权上下文解析），不是请求 args 自报。这里用真
 * ControlPlane + 真 HTTP 路由证明：持有身份时，未声明端口即便 handler 已注册也走
 * PORT_NOT_DECLARED；args 里伪造 pluginId 改变不了身份；无/无效/已注销 token 一律 401。
 * 只持共享 token 的旧插件仍走兼容降级（既有行为不回退）。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class PortInvokeDeclaredPortsGuardTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var registry: PluginPortRegistry
    private lateinit var gate: PluginTokenGate
    private lateinit var plane: ControlPlane
    private val token = "declared-ports-plugin-token-0123456789abcdef"
    private val json = Json { ignoreUnknownKeys = true }

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = newId(), nick = "declared-ports", host = "relay-host", ver = "relay-0.1.0"),
            udpPort = 0, bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        plugins = PluginRegistry(probeIntervalMs = 100)
        registry = PluginPortRegistry()
        gate = PluginTokenGate.fromExplicit(token)
        // 只声明 ping 的插件：echo handler 已注册但不在它的 manifest 白名单里。
        plugins.register(
            PluginManifest(
                pluginId = "identity-plugin", name = "Identity Plugin",
                leader = PluginAgentRef("identity-plugin", "Identity Plugin", "bot"),
                ports = listOf("ping"),
            ),
            baseUrl = "http://127.0.0.1:1", httpPort = 1, agentSenderIds = emptyList(),
        )
    }

    @AfterTest
    fun tearDown() {
        if (::plane.isInitialized) plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
    }

    private fun startPlane(resolveDeclared: Boolean) {
        plane = ControlPlane(
            runtime, httpPort = 0, token = "", loadProbe = { null },
            sessions = sessions,
            pluginTokenGate = gate,
            plugins = plugins,
            portRegistry = registry,
            // 旧接缝只用于兼容路径的对拍；生产默认 null，身份由 token 解析（见最后的源码钉）。
            portCallerDeclaredPortsOf = { exchange ->
                if (resolveDeclared && exchange.requestHeaders.getFirst("X-Test-Declared") != null) setOf("ping")
                else null
            },
        ).also { it.start() }
    }

    private fun envelope(callId: String, port: String, args: String = "{}") =
        "{\"schemaVersion\":1,\"callId\":\"$callId\",\"port\":\"$port\",\"args\":$args,\"timeoutMs\":5000}"

    private fun post(
        body: String,
        withDeclaredHeader: Boolean = false,
        bearer: String? = token,
    ): Pair<Int, String> {
        val conn = URI("http://127.0.0.1:" + plane.boundPort + "/v1/plugin/port-invoke").toURL().openConnection()
            as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.connectTimeout = 5000
        conn.readTimeout = 15_000
        if (bearer != null) conn.setRequestProperty("Authorization", "Bearer $bearer")
        if (withDeclaredHeader) conn.setRequestProperty("X-Test-Declared", "1")
        conn.outputStream.use { it.write(body.encodeToByteArray()) }
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.use { it.readBytes().decodeToString() } ?: ""
        conn.disconnect()
        return code to text
    }

    private fun errorCodeOf(body: String): String =
        json.parseToJsonElement(body).jsonObject["error"]!!.jsonObject["code"]!!.jsonPrimitive.content

    @Test
    fun undeclaredButRegisteredPortIsRejectedWhenCallerPortsAreKnown() {
        val parsed = PortInvokeProtocol.parse(envelope("c-decl-1", "echo")) as PortInvokeProtocol.Parsed.Request
        // echo handler 已注册——但调用方 manifest 只声明 ping ⇒ 必须拒，不能执行。
        val denied = registry.invoke(parsed, setOf("ping"))
        assertTrue(denied is PortInvokeProtocol.Outcome.Error)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, denied.code)
        // 声明集内照常执行；未接身份（null）时保持既有行为（只按注册收口），既有测试不回退。
        assertTrue(registry.invoke(parsed, setOf("echo", "ping")) is PortInvokeProtocol.Outcome.Ok)
        assertTrue(registry.invoke(parsed, null) is PortInvokeProtocol.Outcome.Ok)
    }

    @Test
    fun hostRouteEnforcesCallerDeclaredPortsThroughTheSeam() {
        startPlane(resolveDeclared = true)
        // 兼容路径：显式接缝接上声明集的旧装配照旧生效（不破坏既有插件/测试）。
        val (code, body) = post(envelope("c-decl-2", "echo"), withDeclaredHeader = true)
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, errorCodeOf(body))
        val (okCode, okBody) = post(envelope("c-decl-3", "echo"), withDeclaredHeader = false)
        assertEquals(200, okCode, okBody)
        val (pingCode, pingBody) = post(envelope("c-decl-4", "ping"), withDeclaredHeader = true)
        assertEquals(200, pingCode, pingBody)
    }

    @Test
    fun perPluginTokenEnforcesDeclaredPortsThroughRealRoute() {
        startPlane(resolveDeclared = false)
        val issued = gate.issuePerPluginToken("identity-plugin")
        // 真实鉴权身份：manifest 只声明 ping，调用已注册的 echo ⇒ PORT_NOT_DECLARED，handler 不执行。
        val (code, body) = post(envelope("c-id-1", "echo"), bearer = issued)
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, errorCodeOf(body))
        // 声明集内的 ping 照常成功——证明不是「把 echo 删了」蒙混。
        val (okCode, okBody) = post(envelope("c-id-2", "ping"), bearer = issued)
        assertEquals(200, okCode, okBody)
        // 同一插件用共享 token 仍走兼容降级：echo 不受白名单约束（既有行为不回退）。
        val (legacyCode, _) = post(envelope("c-id-3", "echo"), bearer = token)
        assertEquals(200, legacyCode)
    }

    @Test
    fun argsSpoofedPluginIdCannotChangeAuthenticatedIdentity() {
        startPlane(resolveDeclared = false)
        val issued = gate.issuePerPluginToken("identity-plugin")
        // args 自报别的插件 id、暗示自己有 echo 权限：身份仍从 token 解析，白名单照拒。
        val (code, body) = post(
            envelope("c-id-4", "echo", args = "{\"pluginId\":\"wide-plugin\",\"targetRoot\":\"artifacts\"}"),
            bearer = issued,
        )
        assertEquals(400, code, body)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, errorCodeOf(body))
    }

    @Test
    fun missingInvalidAndRevokedTokensAreRejected() {
        startPlane(resolveDeclared = false)
        val issued = gate.issuePerPluginToken("identity-plugin")
        assertEquals(401, post(envelope("c-id-5", "ping"), bearer = null).first)
        assertEquals(401, post(envelope("c-id-6", "ping"), bearer = "deliberately-wrong").first)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, errorCodeOf(
            post(envelope("c-id-7", "ping"), bearer = "deliberately-wrong").second,
        ))
        // token 指向一个已经不在台账里的插件 ⇒ 401（不靠 args 或猜测补身份）。
        val orphan = gate.issuePerPluginToken("not-registered")
        assertEquals(401, post(envelope("c-id-8", "ping"), bearer = orphan).first)
        // 注销即吊销：同一个 token 立刻失效。
        gate.revokePerPluginToken("identity-plugin")
        assertEquals(401, post(envelope("c-id-9", "ping"), bearer = issued).first)
    }

    @Test
    fun productionRouteDerivesIdentityFromAuthContextNotArgs() {
        val route = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePortInvokeRoutes.kt",
        ).readText()
        val routeLive = GuardSourceScan.stripComments(route)
        assertTrue(routeLive.contains("pluginTokenGate.resolvePortCaller("), "身份必须来自鉴权门")
        assertTrue(routeLive.contains("plugins.get(caller.pluginId)"), "白名单必须按真实 pluginId 取台账")
        assertTrue(routeLive.contains("entry.manifest.ports.toSet()"), "白名单来自该插件 manifest")
        assertTrue(routeLive.contains("portRegistry.invoke(parsed, declared, callerPluginId)"), "身份必须传到执行点")
        assertFalse(routeLive.contains("args[\"pluginId\"]"), "生产代码绝不从 args 读身份")

        // 显式接缝仍是默认 null——不是伪造一个身份来源冒充已接线；真实身份来自 token 门。
        val planeSource = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane.kt",
        ).readText()
        val planeLive = GuardSourceScan.stripComments(planeSource)
        assertTrue(
            planeLive.contains("portCallerDeclaredPortsOf: ((exchange: HttpExchange) -> Set<String>?)? = null"),
            "覆盖接缝默认 null，身份来源只有 per-plugin token",
        )
    }
}
