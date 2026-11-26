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
import kotlinx.serialization.json.int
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
import kotlin.test.assertTrue

/**
 * Plugin-First P1 端到端：模板自带的本地 fake CLI 经共享 adapter → /v1/plugin/task →
 * 生产 ExternalPluginDriver 的 NDJSON 通道 → 流式事件 → card artifact → 完成，
 * 全部走宿主既有路由，零生产源码改动（对比 P0 PingBotContractSpikeTest 的形态）。
 *
 * 第二份配置（不同 CLI + 不同 driver 引用）在同一 adapter 上再跑一遍闭环，证明
 * "接第二个工具只换配置"。故障注入证明失败如实报 error，不伪造成功。
 * 诚实边界见 design/runtime-evidence/p1-cli-adapter-template.md。
 */
class CliAdapterTemplateSpikeTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var dataDir: File
    private lateinit var templateDir: File
    private val json = Json { ignoreUnknownKeys = true }
    private var host: PluginHost? = null

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("cli-adapter-spike-").toFile()
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(
                nodeId = newId(), nick = "Adapter Spike Host", host = "relay-host", ver = "relay-0.1.0",
            ),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        plugins = PluginRegistry(probeIntervalMs = 100, probeTimeoutMs = 1000)
        plane = ControlPlane(
            runtime, httpPort = 0, token = "",
            loadProbe = { null },
            sessions = sessions,
            pluginTokenGate = PluginTokenGate.fromFile(File(dataDir, "plugins/plugin-token")),
            plugins = plugins,
        )
        plane.start()
        templateDir = File(dataDir, "adapter-template-src")
        templateDir.mkdirs()
        for (name in listOf("adapter.py", "config_loader.py", "config.schema.json", "fake-cli.py", "alt-cli.py")) {
            GuardSourceScan.resolveDir("examples/plugins/adapter-template").resolve(name)
                .copyTo(File(templateDir, name), overwrite = true)
        }
    }

    @AfterTest
    fun tearDown() {
        runCatching { host?.stop() }
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
        deleteTreeSafely(dataDir)
    }

    @Test
    fun plainCliConfigClosesLoopThroughTaskRouteWithRealCliOutput() {
        startManagedPlugin("cli-adapter-fake")
        val prompt = "explain the adapter contract"
        val (code, body) = post("/v1/plugin/task", dispatchBody("cli-adapter-fake", prompt))
        assertEquals(200, code, body)
        println("[adapter][plain] dispatch: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("finished", dispatch["status"]?.jsonPrimitive?.content)
        val types = events.map { it["eventType"]?.jsonPrimitive?.content }
        assertTrue("thought.delta" in types, "progress 事件缺失：" + types)
        assertTrue("token.delta" in types, "stream 事件缺失：" + types)
        assertTrue("card" in types, "artifact 事件缺失：" + types)
        assertTrue("finished" in types, "done 事件缺失：" + types)
        assertMonotonic(events)

        val tokenBodies = bodyOf(events, "token.delta")
        assertTrue(tokenBodies.any { it.contains("CLI-PLAIN-") }, "token 必须是外部 CLI 输出：" + tokenBodies)
        assertTrue(tokenBodies.none { it.contains(prompt) }, "token 不得是 prompt 回声：" + tokenBodies)

        val cardBody = bodyOf(events, "card").single()
        val card = parseObj(cardBody)
        assertEquals("cli-adapter-artifact", card["schema"]?.jsonPrimitive?.content, cardBody)
        assertEquals("cli-adapter-fake", card["pluginId"]?.jsonPrimitive?.content, cardBody)
        assertEquals("codex", card["driver"]?.jsonPrimitive?.content, cardBody)
        assertTrue(cardBody.contains("CLI-PLAIN-"), "card 必须来自 CLI 输出：" + cardBody)
        println("[adapter][plain] card: " + cardBody)

        val sessionId = dispatch["sessionId"]!!.jsonPrimitive.content
        val ledgerEvents = ledgerOf(sessionId)["events"]!!.jsonArray.map { it.jsonObject }
        assertEquals(cardBody, bodyOf(ledgerEvents, "card").single(), "card 必须原样落账")
        assertMonotonic(ledgerEvents)
    }

    @Test
    fun secondConfigWithDifferentCliAndDriverAlsoClosesLoop() {
        // 两个插件同时在线；第二个只换了 plugin.yaml/manifest.json，adapter.py 字节不变。
        startManagedPlugin("cli-adapter-fake")
        startManagedPlugin("cli-adapter-alt")

        val prompt = "verify the second tool"
        val (code, body) = post("/v1/plugin/task", dispatchBody("cli-adapter-alt", prompt))
        assertEquals(200, code, body)
        println("[adapter][alt] dispatch: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("finished", dispatch["status"]?.jsonPrimitive?.content)
        val tokenBodies = bodyOf(events, "token.delta")
        assertTrue(tokenBodies.any { it.contains("ALT-CLI-") }, "第二个工具必须产出自己的 CLI 输出：" + tokenBodies)
        assertTrue(tokenBodies.none { it.contains("CLI-PLAIN-") }, "第二个工具不得串到第一个 CLI：" + tokenBodies)

        val card = parseObj(bodyOf(events, "card").single())
        assertEquals("cli-adapter-alt", card["pluginId"]?.jsonPrimitive?.content)
        assertEquals("claude", card["driver"]?.jsonPrimitive?.content)
        println("[adapter][alt] proven: same adapter, config-only swap")
    }

    @Test
    fun failingCliReportsErrorAndFailedStatusWithoutFakingSuccess() {
        startManagedPlugin("cli-adapter-fake", extraEnv = mapOf("FAKE_CLI_FAIL" to "1"))
        val (code, body) = post("/v1/plugin/task", dispatchBody("cli-adapter-fake", "please fail"))
        assertEquals(200, code, body)
        val (dispatch, events) = parseDispatch(body)
        assertEquals("error", dispatch["status"]?.jsonPrimitive?.content)
        assertTrue(bodyOf(events, "error").any { it.contains("CLI adapter failed") }, "失败必须如实上报：" + body)
        assertTrue("card" !in events.map { it["eventType"]?.jsonPrimitive?.content }, "失败不得伪造 artifact 卡")
        println("[adapter][fault] rejected honestly: " + bodyOf(events, "error").first())
    }

    // ---------------------------------------------------------------- 夹具

    private fun startManagedPlugin(pluginId: String, extraEnv: Map<String, String> = emptyMap()) {
        val root = GuardSourceScan.scaffoldRoot()
        val target = File(dataDir, "plugins/$pluginId")
        GuardSourceScan.resolveDir("examples/plugins/adapter-configs/$pluginId").copyRecursively(target, overwrite = true)

        // 把 manifest 的 entrypoint 改成真实临时路径（不写死任何个人/绝对路径入库）。
        val manifest = File(target, "manifest.json")
        val obj = parseObj(manifest.readText()).toMutableMap()
        val adapter = File(templateDir, "adapter.py").absolutePath
        val config = File(target, "plugin.yaml").absolutePath
        obj["entrypoint"] = kotlinx.serialization.json.JsonPrimitive("python3 $adapter --config $config")
        manifest.writeText(kotlinx.serialization.json.JsonObject(obj).toString())

        val pluginEnv = linkedMapOf<String, String>().apply { putAll(extraEnv) }
        val spawner: (List<String>, File, Map<String, String>, File) -> Process =
            { command, workDir, hostEnv, logFile ->
                val builder = ProcessBuilder(command).directory(workDir).redirectErrorStream(true)
                builder.environment().putAll(hostEnv)
                builder.environment().putAll(pluginEnv)
                logFile.parentFile?.mkdirs()
                builder.redirectOutput(ProcessBuilder.Redirect.appendTo(logFile))
                builder.start()
            }
        if (host == null) {
            host = PluginHost(
                dataDirectory = dataDir,
                controlBaseUrl = { planeBaseUrl },
                plugins = plugins,
                spawner = spawner,
                immediateExitWindowMillis = 100,
            )
        }
        val reports = host!!.start()
        assertTrue(
            reports.any { it.started && it.pluginId == pluginId },
            "真 python adapter 插件必须被 PluginHost 拉起：$pluginId / $reports",
        )
        awaitOnline(pluginId)
    }

    private fun dispatchBody(pluginId: String, prompt: String): String =
        "{\"pluginId\":\"$pluginId\",\"prompt\":\"" +
            prompt.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}"

    private fun parseDispatch(body: String): Pair<JsonObject, List<JsonObject>> {
        val obj = parseObj(body)
        return obj to obj["events"]!!.jsonArray.map { it.jsonObject }
    }

    private fun parseObj(text: String): JsonObject = json.parseToJsonElement(text).jsonObject

    private fun bodyOf(events: List<JsonObject>, eventType: String): List<String> =
        events.filter { it["eventType"]?.jsonPrimitive?.content == eventType }
            .map { it["body"]?.jsonPrimitive?.content ?: "" }

    private fun ledgerOf(sessionId: String): JsonObject =
        parseObj(get("/v1/bot/sessions?sessionId=" + sessionId).second)

    private fun assertMonotonic(events: List<JsonObject>) {
        val cursors = events.map { it["cursor"]?.jsonPrimitive?.int ?: -1 }
        assertTrue(cursors == cursors.sorted(), "游标必须单调递增：" + cursors)
    }

    private val planeBaseUrl: String get() = "http://127.0.0.1:" + plane.boundPort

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

    private fun awaitOnline(pluginId: String) {
        Await.condition("adapter 插件在线（GET /v1/plugins）", timeoutMs = 10_000) {
            val (_, body) = get("/v1/plugins")
            val arr = runCatching { parseObj(body)["plugins"]?.jsonArray }.getOrNull() ?: return@condition false
            arr.any { item ->
                val obj = item.jsonObject
                obj["pluginId"]?.jsonPrimitive?.content == pluginId &&
                    obj["status"]?.jsonPrimitive?.content == "online"
            }
        }
    }

    /** Temp-dir cleanup without following symlinks (the repo's Artifacts rule). */
    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }
}
