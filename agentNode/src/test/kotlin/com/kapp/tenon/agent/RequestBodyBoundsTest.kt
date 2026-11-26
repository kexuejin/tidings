// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import com.kapp.tenon.agent.plugins.PluginTokenGate
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.agent.udpTestTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * P1-3 的请求体边界：JSON 路由（[ControlPlane.readJsonObject] 的所有调用方）与
 * port-invoke 共用 `readBoundedBody`，超限回 413。
 *
 * 为什么必须是 HTTP 级而不是只测 helper：缺陷的承重事实是「控制面绑回环 + 生产 token=""
 * 让任意本机进程都能无密钥打这条面」，只有真的 POST 过一遍才能证明 413 在场、
 * 且正常 body 没被误伤。body 用**确界**（上限 + 4 KiB）而不是真 OOM 的数 GB ——
 * 把内存安全地钉在常量级，测试机不会被这次验证打死。
 */
class RequestBodyBoundsTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = newId(), nick = "Body Bounds Host", host = "relay-host", ver = "relay-0.1.0"),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        plane = ControlPlane(
            runtime, httpPort = 0, token = "",
            loadProbe = { null },
            sessions = BotSessionRegistry(),
            pluginTokenGate = PluginTokenGate.fromExplicit("test-plugin-token"),
        )
        plane.start()
    }

    @AfterTest
    fun tearDown() {
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
    }

    private val planeBaseUrl: String get() = "http://127.0.0.1:" + plane.boundPort

    private val client: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .build()

    private fun post(path: String, body: ByteArray): Pair<Int, String> {
        val req = HttpRequest.newBuilder(URI(planeBaseUrl + path))
            .timeout(Duration.ofSeconds(30))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(body))
            .build()
        val resp = client.send(req, HttpResponse.BodyHandlers.ofString())
        return resp.statusCode() to resp.body()
    }

    private fun post(path: String, body: String): Pair<Int, String> = post(path, body.encodeToByteArray())

    /** 确界超限：上限 + 4 KiB，多一块缓冲区也不会是几 GB 的真 OOM。 */
    private val oversizedBody: ByteArray
        get() = ByteArray(MAX_JSON_BODY_BYTES + 4096) { 0x78 } // 'x'

    @Test
    fun jsonRouteReturns413ForOversizedBody() {
        val (code, body) = post("/v1/plugin/task", oversizedBody)
        assertEquals(413, code, "超限 JSON body 必须 413，不是先整段入堆再拒：" + body.take(200))
        assertTrue(body.contains("payload-too-large"), "413 的错误码与 webhook 一致：" + body.take(200))
        assertTrue(body.contains(MAX_JSON_BODY_BYTES.toString()), "错误里要给出上限，便于调用方收小：" + body.take(200))
    }

    @Test
    fun jsonRouteStillAcceptsNormalSizedBody() {
        // 正常大小的合法 JSON：走到 plugin 查找，未知插件 404 —— 证明 body 没被有界读误拒。
        val (code, body) = post("/v1/plugin/task", "{\"pluginId\":\"ghost\",\"prompt\":\"hi\"}")
        assertEquals(404, code, "正常 body 必须照常处理：" + body.take(200))
        assertTrue(body.contains("plugin-not-found"), body.take(200))
    }

    @Test
    fun portInvokeReturns413BeforeTokenCheckForOversizedBody() {
        // port-invoke 的读取刻意排在插件 token 门之前（为回显 callId），所以这一步
        // 尤其必须有界：超限必须在鉴权之前就 413，不能让无密钥调用方把 8 MiB 塞进堆。
        val (code, body) = post("/v1/plugin/port-invoke", oversizedBody)
        assertEquals(413, code, "鉴权前的读也必须有界：" + body.take(200))
        assertTrue(body.contains("payload-too-large"), body.take(200))
    }

    @Test
    fun portInvokeStillAcceptsNormalSizedBody() {
        // 没带插件 token ⇒ 401。证明正常 body 越过有界读、走到了 token 门。
        val (code, body) = post("/v1/plugin/port-invoke", "{\"callId\":\"c-1\"}")
        assertEquals(401, code, "正常 body 必须走到插件 token 门：" + body.take(200))
        assertTrue(body.contains("UNAUTHORIZED"), body.take(200))
    }
}
