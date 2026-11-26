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
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Bot 化第二步的进程外真 LLM driver spike（证据见 runtime-evidence）。
 *
 * 与 [Layer3PluginGatewayLoopTest] 的区别只在**对端是不是真进程**：这里的插件是
 * `examples/plugins/llm-task-plugin` 的**真 python 子进程**，由生产 [PluginHost]
 * 用真实 ProcessBuilder 拉起；派单仍走控制面唯一的 `/v1/plugin/task`，驱动仍是
 * 生产的 ExternalPluginDriver。零平台改动 —— 只用了宿主公开的 spawner 注入口。
 *
 * LLM 一侧默认注入仓库自带的假 CLI（固定 thought/token，非 prompt 回声），走的是
 * 与真 CLI 完全相同的 argv 模板调用路径，因此 CI 零外部依赖。真实 CLI 冒烟是
 * 另一个可选用例：只有显式传 `-Dtenon.llmDriver.realCli=<命令模板>` 才跑，没传就
 * 如实打印「没验到」，绝不拿假 CLI 的结果冒充真 LLM。
 */
class LlmDriverPluginSpikeTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var dataDir: File
    private val json = Json { ignoreUnknownKeys = true }
    private var host: PluginHost? = null
    private val daemonProcesses = mutableListOf<Process>()

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("llm-driver-spike-").toFile()
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(
                nodeId = newId(), nick = "LLM Spike Host", host = "relay-host", ver = "relay-0.1.0",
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
            // 与 PluginHost 同一个数据目录：宿主把 token 注入子进程，门闸从同一份
            // 0600 文件读期望值（echo 真机冒烟的生产接线口径）。
            pluginTokenGate = PluginTokenGate.fromFile(File(dataDir, "plugins/plugin-token")),
            plugins = plugins,
        )
        plane.start()
    }

    @AfterTest
    fun tearDown() {
        daemonProcesses.forEach { runCatching { it.destroyForcibly() } }
        daemonProcesses.clear()
        runCatching { host?.stop() }
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
        deleteTreeSafely(dataDir)
    }

    @Test
    fun fakeCliSingleRoundStreamsRealCliOutputAndRecordsTheLedger() {
        startManagedPlugin()
        val prompt = "explain the spike contract"
        val (code, body) = post("/v1/plugin/task", dispatchBody(prompt))
        assertEquals(200, code, body)
        println("[spike][fake-cli] dispatch response: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("finished", dispatch["status"]?.jsonPrimitive?.content)
        val types = events.map { it["eventType"]?.jsonPrimitive?.content }
        assertTrue("thought.delta" in types, "思考事件缺失：" + types)
        assertTrue("token.delta" in types, "正文事件缺失：" + types)
        assertTrue("card" in types, "卡片事件缺失：" + types)
        assertTrue("finished" in types, "完成事件缺失：" + types)
        assertMonotonic(events)

        val tokenBodies = bodyOf(events, "token.delta")
        assertTrue(tokenBodies.any { it.contains("LLM-FAKE-") }, "token 必须是外部 CLI 的输出：" + tokenBodies)
        assertTrue(tokenBodies.none { it.contains(prompt) }, "token 不得是 prompt 回声：" + tokenBodies)

        val cardBody = bodyOf(events, "card").single()
        assertTrue(cardBody.contains("LLM-FAKE-"), "卡片必须来自 LLM 输出：" + cardBody)
        assertTrue(cardBody.contains("cardId"), "卡片身份必须在原样 JSON 里：" + cardBody)

        val sessionId = dispatch["sessionId"]!!.jsonPrimitive.content
        val ledger = ledgerOf(sessionId)
        assertEquals(1, ledger["total"]?.jsonPrimitive?.int, "会话进台账：" + ledger)
        val ledgerEvents = ledger["events"]!!.jsonArray.map { it.jsonObject }
        assertEquals(cardBody, bodyOf(ledgerEvents, "card").single(), "卡片 JSON 原样落账")
        assertMonotonic(ledgerEvents)
        val session = (ledger["sessions"] as kotlinx.serialization.json.JsonArray).first().jsonObject
        assertEquals("llm-driver", session["agentId"]?.jsonPrimitive?.content)
        assertEquals("llm-task-plugin", session["agentKind"]?.jsonPrimitive?.content)
    }

    @Test
    fun hotUnplugFlipsOfflineHostSurvivesAndDaemonReregisterComesBackOnline() {
        startManagedPlugin()
        awaitStatus("online", "初始在线")

        killManagedPlugin()
        awaitStatus("offline", "kill -9 后翻离线")
        assertEquals(200, get("/healthz").first, "主程序不崩")
        assertEquals(200, get("/v1/plugins").first, "插件管理面仍应答")
        val afterKill = post("/v1/plugin/task", dispatchBody("anyone?"))
        assertEquals(502, afterKill.first, "离线插件不得接单")
        println("[spike][hot-unplug] dispatch after kill: " + afterKill.first + " " + afterKill.second)

        // 守护进程模式重注册：不注入 token，插件从 0600 受控文件读，复用 echo 那套机制。
        startDaemonPlugin()
        awaitStatus("online", "重注册回在线")
        assertEquals(1, registeredCount(), "重注册是替换不是新增")
        println("[spike][hot-unplug] plugins after re-register: " + pluginListBody())

        daemonProcesses.last().destroyForcibly()
        awaitStatus("offline", "再次热拔后翻离线")
        assertEquals(200, get("/healthz").first, "主程序依旧不崩")
    }

    @Test
    fun slowFirstTokenEmitsHeartbeatsAndStillFinishes() {
        // The fake CLI sleeps before its first line: the plugin must keep the NDJSON
        // stream alive with thought heartbeats instead of letting the IPC read time out.
        startManagedPlugin(mapOf("FAKE_LLM_DELAY_S" to "6"))
        val (code, body) = post("/v1/plugin/task", dispatchBody("slow prompt"), timeoutMs = 30_000)
        assertEquals(200, code, body)
        println("[spike][heartbeat] dispatch response: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("finished", dispatch["status"]?.jsonPrimitive?.content)
        val hearts = bodyOf(events, "thought.delta").count { it.contains("heartbeat") }
        assertTrue(hearts >= 1, "慢首 token 必须有心跳行：" + events)
        assertTrue("card" in events.map { it["eventType"]?.jsonPrimitive?.content })
        assertMonotonic(events)
    }

    @Test
    fun llmFailureFailsClosedInLedger() {
        startManagedPlugin(mapOf("FAKE_LLM_FAIL" to "1"))
        val (code, body) = post("/v1/plugin/task", dispatchBody("please fail"))
        assertEquals(200, code, body)
        println("[spike][llm-fail] dispatch response: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("error", dispatch["status"]?.jsonPrimitive?.content)
        val types = events.map { it["eventType"]?.jsonPrimitive?.content }
        assertTrue("error" in types, "失败必须落 error 事件：" + types)
        assertFalse("card" in types, "失败不得产卡：" + types)
        assertMonotonic(events)
        val errorBody = bodyOf(events, "error").single()
        assertTrue("LLM call failed" in errorBody && "exited 3" in errorBody, errorBody)

        val sessionId = dispatch["sessionId"]!!.jsonPrimitive.content
        val ledger = ledgerOf(sessionId)
        val ledgerEvents = ledger["events"]!!.jsonArray.map { it.jsonObject }
        assertTrue("error" in ledgerEvents.map { it["eventType"]?.jsonPrimitive?.content }, "失败必须写台账")
        assertFalse("card" in ledgerEvents.map { it["eventType"]?.jsonPrimitive?.content })
        val session = (ledger["sessions"] as kotlinx.serialization.json.JsonArray).first().jsonObject
        assertEquals("error", session["state"]?.jsonPrimitive?.content, "会话状态如实为 error")
    }

    @Test
    fun malformedPluginLineFailsClosedInLedger() {
        startManagedPlugin(mapOf("TENON_LLM_FAULT" to "bad-ndjson"))
        val (code, body) = post("/v1/plugin/task", dispatchBody("send garbage"))
        assertEquals(200, code, body)
        println("[spike][bad-ndjson] dispatch response: " + body)

        val (dispatch, events) = parseDispatch(body)
        assertEquals("error", dispatch["status"]?.jsonPrimitive?.content)
        val errorBody = bodyOf(events, "error").single()
        assertTrue("plugin event is not a JSON object" in errorBody, errorBody)
        assertFalse("card" in events.map { it["eventType"]?.jsonPrimitive?.content })
        val sessionId = dispatch["sessionId"]!!.jsonPrimitive.content
        val ledgerEvents = ledgerOf(sessionId)["events"]!!.jsonArray.map { it.jsonObject }
        assertTrue("error" in ledgerEvents.map { it["eventType"]?.jsonPrimitive?.content }, "坏行必须落台账")
    }

    @Test
    fun realLlmSmokeOnlyWhenExplicitlyConfigured() {
        val realCli = System.getProperty("tenon.llmDriver.realCli")?.trim().orEmpty()
        if (realCli.isEmpty()) {
            println("[spike][real-llm] NOT VERIFIED — pass -Dtenon.llmDriver.realCli=<command template> to run")
            return
        }
        startManagedPlugin(mapOf("TENON_LLM_COMMAND" to realCli, "TENON_LLM_TIMEOUT_S" to "120"))
        val prompt = "Reply with the exact token LLM_SMOKE_OK and nothing else."
        val (code, body) = post("/v1/plugin/task", dispatchBody(prompt), timeoutMs = 180_000)
        assertEquals(200, code, body)
        println("[spike][real-llm] dispatch response: " + body)

        val (_, events) = parseDispatch(body)
        val tokenBodies = bodyOf(events, "token.delta")
        assertTrue(tokenBodies.isNotEmpty(), "真实 LLM 必须有正文输出：" + body)
        assertTrue(tokenBodies.none { it == prompt }, "真实输出不得是 prompt 回声")
        println("[spike][real-llm] observed token markers: " + tokenBodies)
    }

    // ---------------------------------------------------------------- 夹具

    private fun startManagedPlugin(extraEnv: Map<String, String> = emptyMap()) {
        val target = File(dataDir, "plugins/llm-task-plugin")
        GuardSourceScan.resolveDir("examples/plugins/llm-task-plugin").copyRecursively(target, overwrite = true)
        val fakeCli = File(target, "fake-llm-cli.py").absolutePath
        val pluginEnv = linkedMapOf(
            "TENON_LLM_COMMAND" to "python3 $fakeCli \${prompt}",
            "TENON_LLM_TIMEOUT_S" to "20",
        ).apply { putAll(extraEnv) }
        val spawner: (List<String>, File, Map<String, String>, File) -> Process =
            { command, workDir, hostEnv, logFile ->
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
            reports.any { it.started && it.pluginId == "llm-task-plugin" },
            "真 python 插件进程必须被 PluginHost 拉起：" + reports,
        )
        awaitStatus("online", "托管模式注册后在线")
    }

    /** 守护进程模式：不带 token 环境变量，插件从旁置受控文件自读；用于热拔后的重注册。 */
    private fun startDaemonPlugin() {
        val dir = File(dataDir, "plugins/llm-task-plugin")
        val tokenFile = File(dataDir, "plugins/plugin-token")
        assertTrue(tokenFile.isFile, "宿主必须先备好受控 token 文件")
        File(dir, "plugin-token").writeText(tokenFile.readText().trim())
        val fakeCli = File(dir, "fake-llm-cli.py").absolutePath
        val builder = ProcessBuilder("python3", "main.py").directory(dir).redirectErrorStream(true)
        builder.environment()["TENON_CONTROL_URL"] = planeBaseUrl
        builder.environment()["TENON_LLM_COMMAND"] = "python3 $fakeCli \${prompt}"
        builder.environment()["TENON_LLM_TIMEOUT_S"] = "20"
        val log = File(dir, "daemon.log")
        builder.redirectOutput(ProcessBuilder.Redirect.appendTo(log))
        val process = builder.start()
        daemonProcesses += process
        assertTrue(process.isAlive, "守护进程模式插件必须真的起来")
    }

    private fun killManagedPlugin() {
        val pidFile = File(dataDir, "plugins/llm-task-plugin/process.pid")
        assertTrue(pidFile.isFile, "宿主应写下插件 PID 文件")
        val pid = pidFile.readText().trim().toLong()
        val handle = ProcessHandle.of(pid).orElseThrow { AssertionError("插件进程 $pid 已不在") }
        assertTrue(handle.destroyForcibly(), "kill 插件进程应成功")
    }

    private fun dispatchBody(prompt: String): String =
        "{\"pluginId\":\"llm-task-plugin\",\"prompt\":\"" +
            prompt.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}"

    private fun parseDispatch(body: String): Pair<JsonObject, List<JsonObject>> {
        val obj = json.parseToJsonElement(body).jsonObject
        return obj to obj["events"]!!.jsonArray.map { it.jsonObject }
    }

    private fun bodyOf(events: List<JsonObject>, eventType: String): List<String> =
        events.filter { it["eventType"]?.jsonPrimitive?.content == eventType }
            .map { it["body"]?.jsonPrimitive?.content ?: "" }

    private fun assertMonotonic(events: List<JsonObject>) {
        val cursors = events.map { it["cursor"]?.jsonPrimitive?.int ?: 0 }
        assertEquals((1..cursors.size).toList(), cursors, "游标从 1 单调递增：" + cursors)
    }

    private fun ledgerOf(sessionId: String): JsonObject =
        json.parseToJsonElement(get("/v1/bot/sessions?sessionId=" + sessionId).second).jsonObject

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

    private fun registeredCount(): Int =
        json.parseToJsonElement(get("/v1/plugins").second).jsonObject["total"]?.jsonPrimitive?.int ?: -1

    private fun pluginListBody(): String = get("/v1/plugins").second

    private fun awaitStatus(expected: String, what: String) {
        Await.condition(what + "（GET /v1/plugins 状态翻 " + expected + "）", timeoutMs = 10_000) {
            val (_, body) = get("/v1/plugins")
            val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return@condition false
            val arr = obj["plugins"] as? kotlinx.serialization.json.JsonArray ?: return@condition false
            (arr.firstOrNull() as? JsonObject)?.get("status")?.jsonPrimitive?.content == expected
        }
    }

    /** Temp-dir cleanup without following symlinks (the repo's Artifacts rule). */
    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }
}
