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
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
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
 * P0 bot 契约端到端 spike：真 python ping-bot 插件经生产 PluginHost spawner 拉起，
 * command `/ping` 与 inline 按钮点击触发的 callback 都走控制面唯一的 `/v1/plugin/task`
 * + 生产 ExternalPluginDriver 的 NDJSON 通道；产出的 typed bot 信封原样落台账，再由
 * bot-contract-gate 用 spec 校验。
 *
 * 这是 IM 内插件↔宿主协议（插件层 NDJSON），不是 Telegram 平台 Bot API；不引入外部平台库。
 * 零生产改动：只用宿主公开的 spawner 注入口与仓库自带的示例插件；CI 无外部依赖。
 * 反注入（野类型 / 缺字段 / 版本不匹配 / 幂等键漏成分 / 野控件 / 按钮无数据）逐条必须被 gate 拒。
 * 诚实边界见 design/runtime-evidence/p0-bot-contract.md。
 */
class PingBotContractSpikeTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var dataDir: File
    private lateinit var pluginLog: File
    private val json = Json { ignoreUnknownKeys = true }
    private var host: PluginHost? = null

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("ping-bot-spike-").toFile()
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(
                nodeId = newId(), nick = "Bot Spike Host", host = "relay-host", ver = "relay-0.1.0",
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
    fun commandToPongToInlineCallbackClosesLoopThroughTaskRoute() {
        startManagedPlugin()
        val (cmdCode, cmdBody) = post("/v1/plugin/task", dispatchBody(commandInteraction()))
        assertEquals(200, cmdCode, cmdBody)

        val (cmdDispatch, cmdEvents) = parseDispatch(cmdBody)
        assertEquals("finished", cmdDispatch["status"]?.jsonPrimitive?.content)
        val cmdCards = bodyOf(cmdEvents, "card")
        assertEquals(1, cmdCards.size, "command 应产出恰好一张 typed 信封卡：" + cmdBody)
        val cmdEnv = parseObj(cmdCards[0])
        assertEquals("bot-interaction-envelope", cmdEnv["schema"]?.jsonPrimitive?.content)
        assertEquals(1, cmdEnv["hostContractVersion"]?.jsonPrimitive?.int)
        val cmdResponse = cmdEnv["interaction"]!!.jsonObject["response"]!!.jsonObject
        assertEquals("pong x", cmdResponse["text"]?.jsonPrimitive?.content)
        val controls = cmdResponse["inlineControls"]!!.jsonArray
        assertEquals("button", controls[0].jsonObject["kind"]?.jsonPrimitive?.content)
        val callbackData = controls[0].jsonObject["callbackData"]!!.jsonPrimitive.content
        assertEquals("ping:hi", callbackData)
        println("[bot][command] envelope: " + cmdCards[0])

        val (cbCode, cbBody) = post("/v1/plugin/task", dispatchBody(callbackInteraction(callbackData)))
        assertEquals(200, cbCode, cbBody)
        val (cbDispatch, cbEvents) = parseDispatch(cbBody)
        assertEquals("finished", cbDispatch["status"]?.jsonPrimitive?.content)
        val cbCards = bodyOf(cbEvents, "card")
        assertEquals(1, cbCards.size, "callback 应产出恰好一张 typed 信封卡：" + cbBody)
        val cbEnv = parseObj(cbCards[0])
        val cbResponse = cbEnv["interaction"]!!.jsonObject["response"]!!.jsonObject
        assertEquals("callback $callbackData", cbResponse["text"]?.jsonPrimitive?.content)
        println("[bot][callback] envelope: " + cbCards[0])

        // 两张卡都必须经驱动 NDJSON 通道原样落台账（不是直接塞给 gate 的合成输入）。
        val cmdSession = cmdDispatch["sessionId"]!!.jsonPrimitive.content
        val cbSession = cbDispatch["sessionId"]!!.jsonPrimitive.content
        assertEquals(cmdCards, bodyOf(ledgerOf(cmdSession)["events"]!!.jsonArray.map { it.jsonObject }, "card"))
        assertEquals(cbCards, bodyOf(ledgerOf(cbSession)["events"]!!.jsonArray.map { it.jsonObject }, "card"))

        val gate = runGate(cmdCards + cbCards)
        assertEquals(0, gate.first, "契约 gate 必须放行合法交互：" + gate.second)
        assertTrue("2 个 typed 交互信封" in gate.second, gate.second)
        println("[bot][gate] " + gate.second.trim())
    }

    @Test
    fun wildInteractionTypeIsRejectedByContractGate() {
        assertRejectedByGate("wild-type", "野交互类型")
    }

    @Test
    fun missingResponseFieldIsRejectedByContractGate() {
        assertRejectedByGate("missing-field", "字段集不一致")
    }

    @Test
    fun hostContractVersionMismatchIsRejectedByContractGate() {
        assertRejectedByGate("version-mismatch", "hostContractVersion 不匹配")
    }

    @Test
    fun idempotencyMissingComponentIsRejectedByContractGate() {
        assertRejectedByGate("idem-missing-component", "幂等键")
    }

    @Test
    fun wildInlineControlKindIsRejectedByContractGate() {
        assertRejectedByGate("control-kind-wild", "inlineControls[0].kind")
    }

    @Test
    fun buttonWithoutCallbackDataIsRejectedByContractGate() {
        assertRejectedByGate("button-no-data", "缺非空 callbackData")
    }

    @Test
    fun botManifestVersionMismatchRefusesToInstall() {
        // bot-manifest.json 的 spec 引用改成字面量错版本：插件必须在握手期拒装，不注册、不产信封。
        startManagedPlugin(expectOnline = false, manifestVersion = 99)
        val (code, response) = post("/v1/plugin/task", dispatchBody(commandInteraction()))
        assertTrue(code in setOf(404, 502), "版本不匹配的 bot 不得接单（未注册=404 / 离线=502）：$code $response")
        Await.condition("版本不匹配 bot 在握手期拒装", timeoutMs = 10_000) {
            pluginLog.isFile && "REFUSING TO INSTALL" in pluginLog.readText()
        }
        assertTrue("hostContractVersion mismatch" in pluginLog.readText(), "拒因必须是版本不匹配")
        println("[bot][manifest-mismatch] " + pluginLog.readText().lines().first { "REFUSING TO INSTALL" in it })
    }

    // ---------------------------------------------------------------- 夹具

    private fun commandInteraction(): String = buildJsonObject {
        put("interactionId", "int-cmd-1")
        put("type", "command")
        put("command", "ping")
        put("args", buildJsonArray { add(JsonPrimitive("x")) })
        put("conversationId", "conv-7")
        put("messageId", "msg-1")
        put("senderId", "user-1")
        put("ts", 123)
    }.toString()

    private fun callbackInteraction(callbackData: String): String = buildJsonObject {
        put("interactionId", "int-cb-1")
        put("type", "callback")
        put("conversationId", "conv-7")
        put("callbackId", "cb-1")
        put("callbackData", callbackData)
        put("messageId", "msg-1")
        put("senderId", "user-1")
        put("ts", 124)
    }.toString()

    private fun assertRejectedByGate(fault: String, expectedReason: String) {
        startManagedPlugin(mapOf("TENON_BOT_FAULT" to fault))
        val (code, body) = post("/v1/plugin/task", dispatchBody(commandInteraction()))
        assertEquals(200, code, body)
        val (_, events) = parseDispatch(body)
        val cards = bodyOf(events, "card")
        assertEquals(1, cards.size, " fault=$fault 仍应产出一张卡供 gate 判：" + body)
        val gate = runGate(cards)
        assertFalse(gate.first == 0, "故障 $fault 的输出不得被 gate 放行：" + gate.second)
        assertTrue(expectedReason in gate.second, "拒因应命中 $expectedReason：" + gate.second)
        println("[bot][reverse][$fault] rejected: " + gate.second.trim().lines().last())
    }

    private fun startManagedPlugin(
        extraEnv: Map<String, String> = emptyMap(),
        expectOnline: Boolean = true,
        manifestVersion: Int? = null,
    ) {
        val root = GuardSourceScan.scaffoldRoot()
        val target = File(dataDir, "plugins/ping-bot")
        GuardSourceScan.resolveDir("examples/plugins/ping-bot").copyRecursively(target, overwrite = true)
        if (manifestVersion != null) {
            val botManifest = File(target, "bot-manifest.json")
            val obj = json.parseToJsonElement(botManifest.readText()).jsonObject.toMutableMap()
            obj["hostContractVersion"] = buildJsonObject { put("version", manifestVersion) }["version"]!!
            botManifest.writeText(JsonObject(obj).toString())
        }
        val spec = File(root, "agent-contract/bot-contract-spec.json").absolutePath
        val pluginEnv = linkedMapOf(
            "TENON_BOT_SPEC" to spec,
            "TENON_BOT_ROOT" to root.absolutePath,
            "TENON_BOT_OUT" to File(dataDir, "events.ndjson").absolutePath,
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
            reports.any { it.started && it.pluginId == "ping-bot" },
            "真 python bot 插件必须被 PluginHost 拉起：" + reports,
        )
        if (expectOnline) awaitStatus("online", "托管模式注册后在线")
    }

    private fun dispatchBody(interaction: String): String = buildJsonObject {
        put("pluginId", "ping-bot")
        put("prompt", interaction)
    }.toString()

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

    private fun runGate(cards: List<String>): Pair<Int, String> {
        val root = GuardSourceScan.scaffoldRoot()
        val input = File(dataDir, "gate-input.ndjson")
        input.writeText(cards.joinToString("\n") + "\n")
        val cmd = listOf(
            "python3", File(root, "tools/bot-contract-gate.py").absolutePath,
            "--check-events", input.absolutePath, "--root", root.absolutePath,
        )
        val process = ProcessBuilder(cmd).directory(root).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        return process.waitFor() to output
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

    private fun awaitStatus(expected: String, what: String) {
        Await.condition(what + "（GET /v1/plugins 状态翻 " + expected + "）", timeoutMs = 10_000) {
            val (_, body) = get("/v1/plugins")
            val obj = runCatching { parseObj(body) }.getOrNull() ?: return@condition false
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
