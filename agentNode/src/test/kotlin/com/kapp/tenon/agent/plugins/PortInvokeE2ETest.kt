// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.testutil.Await
import com.kapp.tenon.agent.udpTestTransport
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.util.Comparator
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * P3-FOUNDATION 第 3/4 步：sidecar SDK + 端到端真实往返对拍。
 *
 * 真 python 插件经生产 [PluginHost] spawner 拉起 -> 复用 `TENON_CONTROL_URL` /
 * `TENON_PLUGIN_TOKEN` -> 真发 `POST /v1/plugin/port-invoke` -> 宿主真路由 -> 真注册表
 * （ping/echo/sum）-> 真响应 -> 共享 SDK 解码 -> 插件吐 NDJSON card -> 宿主落台账 ->
 * 测试逐字段对拍 result。反向注入（野端口 / 无 token / 错 token / 超时）逐条红：断言的是
 * card 里的 spec 错误码，不是宿主直接返回值——证明错误也走完了整条链路。
 *
 * 「可复制」正向证据：第二个插件只改 manifest（pluginId + ports）与一次 call_port 调用，
 * 复用同一份 SDK 与同一份 main.py，独立拉起并拿到正确 result。
 */
class PortInvokeE2ETest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var registry: PluginPortRegistry
    private lateinit var dataDir: File
    private lateinit var pluginLog: File
    private val json = Json { ignoreUnknownKeys = true }
    private var host: PluginHost? = null

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("port-invoke-e2e-").toFile()
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(
                nodeId = newId(), nick = "PortInvoke E2E Host", host = "relay-host", ver = "relay-0.1.0",
            ),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        plugins = PluginRegistry(probeIntervalMs = 100, probeTimeoutMs = 1000)
        registry = PluginPortRegistry()
        plane = ControlPlane(
            runtime, httpPort = 0, token = "",
            loadProbe = { null },
            sessions = sessions,
            pluginTokenGate = PluginTokenGate.fromFile(File(dataDir, "plugins/plugin-token")),
            plugins = plugins,
            portRegistry = registry,
        )
        plane.start()
    }

    @AfterTest
    fun tearDown() {
        runCatching { host?.stop() }
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
        deleteTreeSafely(dataDir)
    }

    // ---------------------------------------------------------------- 夹具

    private val planeBaseUrl: String get() = "http://127.0.0.1:" + plane.boundPort

    private fun scaffoldPlugin(pluginId: String, ports: List<String>) {
        val target = File(dataDir, "plugins/$pluginId")
        GuardSourceScan.resolveDir("examples/plugins/port-invoke-e2e").copyRecursively(target, overwrite = true)
        val manifest = File(target, "manifest.json")
        val obj = json.parseToJsonElement(manifest.readText()).jsonObject.toMutableMap()
        obj["pluginId"] = JsonPrimitive(pluginId)
        obj["ports"] = buildJsonArray { ports.forEach { add(JsonPrimitive(it)) } }
        val leader = obj["leader"]!!.jsonObject.toMutableMap()
        leader["agentId"] = JsonPrimitive(pluginId)
        obj["leader"] = JsonObject(leader)
        manifest.writeText(JsonObject(obj).toString())
    }

    private fun startManagedPlugin(extraEnv: Map<String, String> = emptyMap(), secondPlugin: Boolean = false) {
        scaffoldPlugin("port-invoke-e2e", listOf("ping", "echo", "sum"))
        if (secondPlugin) scaffoldPlugin("port-invoke-e2e-2", listOf("sum"))
        val root = GuardSourceScan.scaffoldRoot()
        val pluginEnv = linkedMapOf(
            "TENON_PORT_INVOKE_SDK" to File(root, "examples/plugins/port-invoke-sdk").absolutePath,
            "TENON_PORT_INVOKE_SPEC" to File(root, "agent-contract/plugin-port-invoke-spec.json").absolutePath,
            "TENON_PORT_INVOKE_OUT" to File(dataDir, "events.ndjson").absolutePath,
        ).apply { putAll(extraEnv) }
        val spawner: (List<String>, File, Map<String, String>, File) -> Process =
            { command, workDir, hostEnv, logFile ->
                pluginLog = logFile
                val builder = ProcessBuilder(command).directory(workDir).redirectErrorStream(true)
                builder.environment().putAll(hostEnv)
                builder.environment().putAll(pluginEnv)
                logFile.parentFile?.mkdirs()
                builder.redirectOutput(ProcessBuilder.Redirect.appendTo(logFile))
                builder.start()
            }
        val launched = PluginHost(
            dataDirectory = dataDir,
            controlBaseUrl = { planeBaseUrl },
            plugins = plugins,
            spawner = spawner,
            immediateExitWindowMillis = 100,
        )
        host = launched
        val reports = launched.start()
        assertTrue(
            reports.any { it.started && it.pluginId == "port-invoke-e2e" },
            "真 python e2e 插件必须被 PluginHost 拉起：" + reports,
        )
        if (secondPlugin) {
            assertTrue(
                reports.any { it.started && it.pluginId == "port-invoke-e2e-2" },
                "第二个插件（只改 manifest）也必须被拉起：" + reports,
            )
        }
        try {
            awaitStatus("online", "托管模式注册后在线", "port-invoke-e2e")
            if (secondPlugin) awaitStatus("online", "第二个插件在线", "port-invoke-e2e-2")
        } catch (t: Throwable) {
            println("[e2e][startup-diag] pluginLog=" + runCatching { pluginLog.readText() }.getOrDefault("<none>"))
            println("[e2e][startup-diag] plugins=" + get("/v1/plugins").second)
            throw t
        }
    }

    private fun dispatch(pluginId: String, scenario: String): Pair<JsonObject, List<JsonObject>> {
        val body = buildJsonObject {
            put("pluginId", pluginId)
            put("prompt", scenario)
        }.toString()
        val (code, text) = post("/v1/plugin/task", body)
        assertEquals(200, code, text)
        val obj = json.parseToJsonElement(text).jsonObject
        assertEquals("finished", obj["status"]?.jsonPrimitive?.content, text)
        return obj to obj["events"]!!.jsonArray.map { it.jsonObject }
    }

    private fun cardsOf(events: List<JsonObject>): List<JsonObject> =
        events.filter { it["eventType"]?.jsonPrimitive?.content == "card" }
            .map { json.parseToJsonElement(it["body"]!!.jsonPrimitive.content).jsonObject }

    private fun cardByPort(cards: List<JsonObject>, port: String): JsonObject =
        cards.first { it["port"]?.jsonPrimitive?.content == port }

    private fun post(path: String, body: String, timeoutMs: Int = 15_000): Pair<Int, String> {
        val conn = URI(planeBaseUrl + path).toURL().openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.connectTimeout = 5000
        conn.readTimeout = timeoutMs
        conn.outputStream.use { it.write(body.encodeToByteArray()) }
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.use { it.readBytes().decodeToString() } ?: ""
        conn.disconnect()
        return code to text
    }

    private fun get(path: String): Pair<Int, String> {
        val conn = URI(planeBaseUrl + path).toURL().openConnection() as java.net.HttpURLConnection
        conn.connectTimeout = 5000
        conn.readTimeout = 8000
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.use { it.readBytes().decodeToString() } ?: ""
        conn.disconnect()
        return code to text
    }

    private fun awaitStatus(expected: String, what: String, pluginId: String) {
        Await.condition("$what（GET /v1/plugins 中 $pluginId 状态翻 $expected）", timeoutMs = 10_000) {
            val (_, body) = get("/v1/plugins")
            val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return@condition false
            val arr = obj["plugins"] as? kotlinx.serialization.json.JsonArray ?: return@condition false
            arr.firstOrNull { it.jsonObject["pluginId"]?.jsonPrimitive?.content == pluginId }
                ?.jsonObject?.get("status")?.jsonPrimitive?.content == expected
        }
    }

    /** Temp-dir cleanup without following symlinks (the repo's Artifacts rule). */
    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }

    // ---------------------------------------------------------------- 正向：三端口逐字段对拍

    @Test
    fun threeTestPortsRoundTripFieldByFieldThroughRealPlugin() {
        startManagedPlugin()
        val (dispatch, events) = dispatch("port-invoke-e2e", "all")
        val cards = cardsOf(events)
        assertEquals(3, cards.size, "all 场景应恰好吐三张 card：" + events)

        val ping = cardByPort(cards, "ping")
        assertEquals("port-invoke-e2e-card", ping["schema"]?.jsonPrimitive?.content)
        assertTrue(ping["ok"]!!.jsonPrimitive.boolean)
        assertEquals(true, ping["result"]!!.jsonObject["pong"]!!.jsonPrimitive.boolean)
        assertFalse("error" in ping, "成功 card 不得夹带 error")

        val echo = cardByPort(cards, "echo")
        assertTrue(echo["ok"]!!.jsonPrimitive.boolean)
        val echoed = echo["result"]!!.jsonObject["echo"]!!.jsonObject
        assertEquals("v", echoed["k"]!!.jsonPrimitive.content)
        assertEquals(7, echoed["n"]!!.jsonPrimitive.int)

        val sum = cardByPort(cards, "sum")
        assertTrue(sum["ok"]!!.jsonPrimitive.boolean)
        assertEquals(42, sum["result"]!!.jsonObject["sum"]!!.jsonPrimitive.int)

        // 三张 card 必须经 NDJSON 通道原样落台账（不是直接塞给断言的合成输入）。
        val sessionId = dispatch["sessionId"]!!.jsonPrimitive.content
        val ledger = json.parseToJsonElement(get("/v1/bot/sessions?sessionId=" + sessionId).second).jsonObject
        val ledgerCards = ledger["events"]!!.jsonArray.map { it.jsonObject }
            .filter { it["eventType"]?.jsonPrimitive?.content == "card" }
            .map { it["body"]!!.jsonPrimitive.content }
        assertEquals(
            cards.map { it.toString() }.toSet(),
            ledgerCards.map { json.parseToJsonElement(it).jsonObject.toString() }.toSet(),
            "card 必须经宿主 NDJSON 通道原样落台账",
        )
        println("[e2e][positive] cards=" + cards.map { it.toString() })
    }

    // ---------------------------------------------------------------- 反向注入：逐条红

    @Test
    fun wildPortFromPluginIsRejectedEndToEnd() {
        startManagedPlugin()
        val (_, events) = dispatch("port-invoke-e2e", "wild-port")
        val cards = cardsOf(events)
        assertEquals(1, cards.size, events.toString())
        val card = cards[0]
        assertEquals("bogusPort", card["port"]?.jsonPrimitive?.content)
        assertFalse(card["ok"]!!.jsonPrimitive.boolean)
        assertEquals(PortInvokeProtocol.PORT_NOT_DECLARED, card["error"]!!.jsonObject["code"]?.jsonPrimitive?.content)
        assertFalse("result" in card, "失败 card 不得夹带 result")
        println("[e2e][reverse][wild-port] " + card["error"])
    }

    @Test
    fun noTokenFailsClosedInSharedSdk() {
        startManagedPlugin()
        val (_, events) = dispatch("port-invoke-e2e", "no-token")
        val card = cardsOf(events).single()
        assertFalse(card["ok"]!!.jsonPrimitive.boolean)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, card["error"]!!.jsonObject["code"]?.jsonPrimitive?.content)
        println("[e2e][reverse][no-token] " + card["error"])
    }

    @Test
    fun wrongTokenIsRejectedByHostEndToEnd() {
        startManagedPlugin()
        val (_, events) = dispatch("port-invoke-e2e", "wrong-token")
        val card = cardsOf(events).single()
        assertFalse(card["ok"]!!.jsonPrimitive.boolean)
        assertEquals(PortInvokeProtocol.UNAUTHORIZED, card["error"]!!.jsonObject["code"]?.jsonPrimitive?.content)
        println("[e2e][reverse][wrong-token] " + card["error"])
    }

    @Test
    fun timeoutOverLimitFromPluginIsRejectedEndToEnd() {
        startManagedPlugin()
        val (_, events) = dispatch("port-invoke-e2e", "timeout")
        val card = cardsOf(events).single()
        assertFalse(card["ok"]!!.jsonPrimitive.boolean)
        assertEquals(PortInvokeProtocol.TIMEOUT, card["error"]!!.jsonObject["code"]?.jsonPrimitive?.content)
        println("[e2e][reverse][timeout] " + card["error"])
    }

    // ---------------------------------------------------------------- 可复制性：第二个插件只改配置

    @Test
    fun secondPluginReusesSameSdkAndOnlyChangesManifestConfig() {
        startManagedPlugin(secondPlugin = true)
        // 第二个插件的 main.py 与 SDK 与第一个逐字节相同；只有 manifest 的 pluginId/ports 不同。
        val firstMain = File(dataDir, "plugins/port-invoke-e2e/main.py").readBytes().toList()
        val secondMain = File(dataDir, "plugins/port-invoke-e2e-2/main.py").readBytes().toList()
        assertEquals(firstMain, secondMain, "可复制：第二个插件不应改一行业务代码")
        val secondManifest = json.parseToJsonElement(
            File(dataDir, "plugins/port-invoke-e2e-2/manifest.json").readText(),
        ).jsonObject
        assertEquals(
            listOf("sum"),
            secondManifest["ports"]!!.jsonArray.map { it.jsonPrimitive.content },
            "只改 manifest 的 ports 白名单",
        )

        val (_, events) = dispatch("port-invoke-e2e-2", "sum")
        val card = cardsOf(events).single()
        assertTrue(card["ok"]!!.jsonPrimitive.boolean)
        assertEquals(42, card["result"]!!.jsonObject["sum"]!!.jsonPrimitive.int)
        println("[e2e][replica][second-plugin] " + card)
    }
}
