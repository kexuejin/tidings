// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.botbridge

import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.plugins.PluginHost
import com.kapp.tenon.agent.plugins.PluginPortRegistry
import com.kapp.tenon.agent.plugins.PluginRegistry
import com.kapp.tenon.agent.plugins.PluginTokenGate
import com.kapp.tenon.agent.drivers.DriverEvent
import com.kapp.tenon.core.protocol.BotSenderId
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.transport.UdpTransport
import com.kapp.tenon.desktop.testutil.RepoSource
import com.kapp.tenon.domain.MessageStore
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.createMessageStore
import com.kapp.tenon.domain.createSettingsStore
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.botbridge.BotMessageBridge
import com.kapp.tenon.platform.AppPlatform
import com.kapp.tenon.platform.DataDirectoryProvider
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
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
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * bot 插件输出 → IM 消息流的**端到端真跑**（不是 replay、不是同进程合成信封）。
 *
 * 链路：真 `PluginHost` 拉起 `examples/plugins/ping-bot` → 经唯一的 `/v1/plugin/task`
 * 派一条 `message` 交互（最小触发方式，不做完整 @bot UI）→ 插件经生产 `ExternalPluginDriver`
 * 的 NDJSON 解析吐 card → 测试把真事件映射成 [DriverEvent] → [BotMessageBridge] 投影 →
 * 真写进 [RelayController] 的 domain 消息 Store（JVM 上是 SQLDelight `relay.db`）→
 * 从 Store 读回逐字段断言：消息在、senderId 是 bot 身份、正文对、形态是通用文本消息。
 *
 * 反向注入逐条断言 fail-closed：插件 error / 版本不符 / 交互类型域外 / response 缺字段 /
 * 缺幂等载荷 / 预算内无响应 —— 每条都要求"不写脏消息 + 带原因"。
 *
 * 与 [PortInvokeE2ETest] 同一套装配范式；这里只多了 domain 层消息 Store 这一端。
 */
class BotImBridgeE2ETest {

    private lateinit var scope: CoroutineScope
    private lateinit var dataDir: File
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var registry: PluginPortRegistry
    private lateinit var messageStore: MessageStore
    private lateinit var controller: RelayController
    private lateinit var bridge: BotMessageBridge
    private lateinit var pluginLog: File
    private var host: PluginHost? = null

    private val json = Json { ignoreUnknownKeys = true }
    private val hostNodeId = newId()
    private val conversationId = "group:" + newId()
    private val humanSenderId = newId()
    private val expectedBotSenderId = BotSenderId.of(hostNodeId, BOT_KEY, BOT_KEY)

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("bot-im-bridge-").toFile()

        // —— domain 端：真 IM 消息 Store（SQLDelight relay.db，不是内存替身）——
        val platform: AppPlatform = InMemoryAppPlatform(
            dataDirectory = object : DataDirectoryProvider {
                override fun dataDirectory(): String = File(dataDir, "im").absolutePath
                override fun cacheDirectory(): String = File(dataDir, "im/cache").absolutePath
            },
        )
        messageStore = createMessageStore(platform)
        controller = RelayController(
            platform = platform,
            store = createSettingsStore(platform),
            scope = scope,
            messageStore = messageStore,
        )
        bridge = BotMessageBridge(
            spec = json.parseToJsonElement(RepoSource.file("agent-contract/bot-contract-spec.json").readText()).jsonObject,
            hostNodeId = hostNodeId,
            botKey = BOT_KEY,
            controller = controller,
        )

        // —— 控制面端：与 PortInvokeE2ETest 同一套真实装配 ——
        runtime = NodeRuntime(
            messengerTransportFactory = { _ -> UdpTransport(0, ControlPlane.LOOPBACK) },
            profile = Profile.mobile(
                nodeId = hostNodeId, nick = "Bot IM Bridge Host", host = "relay-host", ver = "relay-0.1.0",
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

    // ---------------------------------------------------------------- 正向：真写进 IM 消息流

    @Test
    fun botReplyIsPersistedInImStoreWithBotSenderAndPlainTextShape() {
        startManagedPlugin()
        val (_, events) = dispatch(messageInteraction("hello from the bridge"))
        val outcome = bridge.project(toDriverEvents(events), conversationId)
        val written = outcome as? BotMessageBridge.Outcome.Written
        assertNotNull(written, "正向必须投影出一条消息，实际 outcome=" + outcome)

        // 从**真 IM 消息 Store**读回（不是从内存 outcome 读），证明"真写进会话"。
        val stored = awaitStoredMessage(written.message.id)
        assertEquals(conversationId, stored.peerId)
        assertEquals(expectedBotSenderId, stored.senderId, "senderId 必须走 bot 身份单一来源")
        assertEquals("echo hello from the bridge", stored.text, "正文取插件契约的 response.text")
        assertFalse(stored.mine, "bot 的话不是本机用户发的")
        // 通用消息形态：不复用 agent 专用卡片，也不带 agent 会话字段。
        assertEquals(null, stored.card)
        assertEquals(null, stored.agentSessionId)
        println("[bot-im][positive] stored=" + stored.id + " sender=" + stored.senderId + " text=" + stored.text)
    }

    // ---------------------------------------------------------------- 反向注入：逐条 fail-closed

    @Test
    fun pluginErrorEventWritesNothing() {
        startManagedPlugin()
        // 宿主发一条字段集不符的交互：插件按契约报 error，不吐 card。
        val broken = buildJsonObject {
            put("interactionId", "it-broken")
            put("type", "message")
            put("text", "missing required fields on purpose")
        }
        val (_, events) = dispatch(broken)
        val outcome = bridge.project(toDriverEvents(events), conversationId)
        val rejected = outcome as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "插件 error 必须被拒绝，实际=" + outcome)
        assertTrue(rejected.reason.contains("error"), "拒绝原因要说清是插件报错：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][plugin-error] " + rejected.reason)
    }

    @Test
    fun wildInteractionTypeCardWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "wild-type"))
        val (_, events) = dispatch(messageInteraction("ignored"))
        val rejected = bridge.project(toDriverEvents(events), conversationId) as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "域外交互类型必须被拒绝")
        assertTrue(rejected.reason.contains("wild interaction type"), "原因点明域外类型：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][wild-type] " + rejected.reason)
    }

    @Test
    fun versionMismatchCardWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "version-mismatch"))
        val (_, events) = dispatch(messageInteraction("ignored"))
        val rejected = bridge.project(toDriverEvents(events), conversationId) as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "版本不符必须被拒绝")
        assertTrue(rejected.reason.contains("mismatch"), "原因点明版本不符：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][version] " + rejected.reason)
    }

    @Test
    fun missingSpecFieldCardWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "missing-field"))
        val (_, events) = dispatch(messageInteraction("ignored"))
        val rejected = bridge.project(toDriverEvents(events), conversationId) as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "response 缺 spec 字段必须被拒绝")
        assertTrue(rejected.reason.contains("missing spec fields"), "原因点明缺字段：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][missing-field] " + rejected.reason)
    }

    @Test
    fun missingIdempotencyPayloadCardWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "idem-missing-component"))
        val (_, events) = dispatch(messageInteraction("ignored"))
        val rejected = bridge.project(toDriverEvents(events), conversationId) as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "缺幂等键成分（payload）必须被拒绝")
        assertTrue(rejected.reason.contains("payload"), "原因点明缺幂等成分：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][idem] " + rejected.reason)
    }

    @Test
    fun taskTimeoutWritesNothing() {
        startManagedPlugin()
        // 预算内无响应走桥的独立拒绝入口；不跑满宿主硬上限（那是观测预算，不是断言）。
        val rejected = bridge.onTimeout(conversationId, 60_000L) as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "超时必须被拒绝")
        assertTrue(rejected.reason.contains("no response"), "原因点明超时：" + rejected.reason)
        assertNothingStored()
        println("[bot-im][reverse][timeout] " + rejected.reason)
    }

    // ---------------------------------------------------------------- 夹具

    private val planeBaseUrl: String get() = "http://127.0.0.1:" + plane.boundPort

    private fun startManagedPlugin(extraEnv: Map<String, String> = emptyMap()) {
        val target = File(dataDir, "plugins/$BOT_KEY")
        File(RepoSource.root(), "examples/plugins/ping-bot").copyRecursively(target, overwrite = true)
        val root = RepoSource.root()
        val pluginEnv = linkedMapOf(
            // ping-bot 从 spec 单源读版本/字段集，给它指到仓库真源而不是复制一份。
            "TENON_BOT_ROOT" to root.absolutePath,
            "TENON_BOT_SPEC" to File(root, "agent-contract/bot-contract-spec.json").absolutePath,
            "TENON_BOT_MANIFEST" to File(target, "bot-manifest.json").absolutePath,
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
            reports.any { it.started && it.pluginId == BOT_KEY },
            "真 python ping-bot 必须被 PluginHost 拉起：" + reports +
                " pluginLog=" + runCatching { pluginLog.readText() }.getOrDefault("<none>"),
        )
        try {
            awaitOnline()
        } catch (t: Throwable) {
            println("[bot-im][startup-diag] pluginLog=" + runCatching { pluginLog.readText() }.getOrDefault("<none>"))
            println("[bot-im][startup-diag] plugins=" + get("/v1/plugins").second)
            throw t
        }
    }

    private fun messageInteraction(text: String): JsonObject = buildJsonObject {
        put("interactionId", "it-" + System.nanoTime())
        put("type", "message")
        put("conversationId", conversationId)
        put("messageId", "m-" + System.nanoTime())
        put("senderId", humanSenderId)
        put("text", text)
        put("ts", System.currentTimeMillis())
    }

    private fun dispatch(interaction: JsonObject): Pair<JsonObject, List<JsonObject>> {
        val body = buildJsonObject {
            put("pluginId", BOT_KEY)
            put("prompt", interaction.toString())
        }.toString()
        val (code, text) = post("/v1/plugin/task", body, timeoutMs = 20_000)
        assertEquals(200, code, text)
        val obj = json.parseToJsonElement(text).jsonObject
        return obj to obj["events"]!!.jsonArray.map { it.jsonObject }
    }

    /**
     * 宿主 NDJSON 事件 → [DriverEvent] 的映射，镜像生产 `ExternalPluginDriver.parseEventLine`
     * 对 card / error / finished 的翻译。事件体本身来自**真插件真跑**，不是合成输入。
     */
    private fun toDriverEvents(events: List<JsonObject>): List<DriverEvent> = events.mapNotNull { ev ->
        when (ev["eventType"]?.jsonPrimitive?.content) {
            "card" -> DriverEvent.Card(ev["body"]!!.jsonPrimitive.content)
            "error" -> DriverEvent.Error(ev["body"]?.jsonPrimitive?.content ?: "plugin error")
            "finished" -> DriverEvent.Finished(ev["summary"]?.jsonPrimitive?.content ?: "stop")
            else -> null
        }
    }

    private fun awaitStoredMessage(id: String): MessageUi {
        val deadline = System.nanoTime() + 8_000L * 1_000_000
        while (System.nanoTime() < deadline) {
            val found = messageStore.load()[conversationId]?.firstOrNull { it.id == id }
            if (found != null) return found
            Thread.sleep(50)
        }
        throw AssertionError("8s 内没有在 IM 消息 Store 里等到 bot 消息 id=" + id)
    }

    private fun assertNothingStored() {
        Thread.sleep(400) // 给异步落盘一个明确的窗口：这段时间里**不该**出现任何该会话消息
        assertTrue(
            messageStore.load()[conversationId].isNullOrEmpty(),
            "fail-closed：被拒绝的任务不许往会话里写任何消息",
        )
    }

    private fun awaitOnline() {
        val deadline = System.nanoTime() + 10_000L * 1_000_000
        while (System.nanoTime() < deadline) {
            val body = get("/v1/plugins").second
            val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
            val arr = obj?.get("plugins")?.jsonArray
            val online = arr?.firstOrNull {
                it.jsonObject["pluginId"]?.jsonPrimitive?.content == BOT_KEY
            }?.jsonObject?.get("status")?.jsonPrimitive?.content == "online"
            if (online) return
            Thread.sleep(50)
        }
        throw AssertionError("10s 内 ping-bot 没有在线")
    }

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

    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }

    companion object {
        private const val BOT_KEY = "ping-bot"
    }
}
