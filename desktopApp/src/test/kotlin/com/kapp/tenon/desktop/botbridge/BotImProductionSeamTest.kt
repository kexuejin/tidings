// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.botbridge

import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.BotTaskProjection
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.drivers.DriverEvent
import com.kapp.tenon.agent.schedule.ControlPlaneBotFirePort
import com.kapp.tenon.agent.schedule.JsonUserScheduleStore
import com.kapp.tenon.agent.schedule.MissedFirePolicies
import com.kapp.tenon.agent.schedule.ScheduleRunResult
import com.kapp.tenon.agent.schedule.UserSchedule
import com.kapp.tenon.agent.schedule.UserScheduleRunner
import com.kapp.tenon.agent.schedule.UserScheduleTarget
import com.kapp.tenon.agent.plugins.PluginHost
import com.kapp.tenon.agent.plugins.PluginPortRegistry
import com.kapp.tenon.agent.plugins.PluginRegistry
import com.kapp.tenon.agent.plugins.PluginTokenGate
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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.time.ZoneId
import java.util.Comparator
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * bot→IM **生产接缝**真跑：事件从 `executePluginTask` 的 `onBotTaskEvents` 出来，
 * 由桌面壳注册的桥写进真 relay.db；测试**不直接调桥的 project**。
 *
 * 与 [BotImBridgeE2ETest] 的区别：那只测桥本身（手工把 events[] 映射成 DriverEvent 再喂桥）；
 * 这一只测**接线**——真 python ping-bot → 真 ExternalPluginDriver → 新事件口 → 桥 → 真 Store，
 * 断言一个事件只产生一条 `bot-msg-` 消息、没有任何 `agent-ev-` 行（编排主体移除后，
 * 桥是唯一写入方）。
 *
 * 反向注入走同一条接缝（换插件 fault env / 重复投事件 / 空事件列），逐条要求「不写脏消息」。
 */
class BotImProductionSeamTest {

    private lateinit var scope: CoroutineScope
    private lateinit var dataDir: File
    private lateinit var runtime: NodeRuntime
    private lateinit var plane: ControlPlane
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plugins: PluginRegistry
    private lateinit var messageStore: MessageStore
    private lateinit var controller: RelayController
    private lateinit var bridge: BotMessageBridge
    private lateinit var pluginLog: File
    private var host: PluginHost? = null

    // 接缝观测点：记录 listener 真收到什么，不伪造。
    private val seenConvIds = mutableListOf<String>()
    private val seenEvents = mutableListOf<DriverEvent>()
    private val seenOutcomes = mutableListOf<BotMessageBridge.Outcome>()

    private val json = Json { ignoreUnknownKeys = true }
    private val hostNodeId = newId()
    private val conversationId = "group:" + newId()
    private val humanSenderId = newId()
    private val expectedBotSenderId = BotSenderId.of(hostNodeId, BOT_KEY, BOT_KEY)

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("bot-im-seam-").toFile()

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
        // 桥从 classpath 真源读 spec —— 同时证明 agent-contract 的资源打包在生产类路径上可见。
        bridge = BotMessageBridge(
            spec = BotMessageBridge.loadSpecFromClasspath(),
            hostNodeId = hostNodeId,
            botKey = BOT_KEY,
            controller = controller,
        )

        runtime = NodeRuntime(
            messengerTransportFactory = { _ -> UdpTransport(0, ControlPlane.LOOPBACK) },
            profile = Profile.mobile(
                nodeId = hostNodeId, nick = "Bot IM Seam Host", host = "relay-host", ver = "relay-0.1.0",
            ),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }

        // 控制面会话台账：编排主体移除后没有老转发器，事件只经新接缝到桥。
        sessions = BotSessionRegistry()
        plugins = PluginRegistry(probeIntervalMs = 100, probeTimeoutMs = 1000)
        plane = ControlPlane(
            runtime, httpPort = 0, token = "",
            loadProbe = { null },
            sessions = sessions,
            pluginTokenGate = PluginTokenGate.fromFile(File(dataDir, "plugins/plugin-token")),
            plugins = plugins,
            portRegistry = PluginPortRegistry(),
        )
        // ★ 新接缝：只登记 bot 插件 + 注册 listener。listener 内部调用桥与生产 DesktopExtension 同形。
        plane.botTaskPluginIds = setOf(BOT_KEY)
        // convId 存在性判据（生产 DesktopMinimalHosting 同形）：本夹具只认这一个会话。
        plane.triggerTargetConvKnown = { it == conversationId }
        plane.onBotTaskEvents = { convId, events ->
            seenConvIds += convId
            seenEvents += events
            val outcome = bridge.project(events, convId)
            seenOutcomes += outcome
            when (outcome) {
                is BotMessageBridge.Outcome.Rejected -> BotTaskProjection.Rejected(outcome.reason)
                is BotMessageBridge.Outcome.Written -> BotTaskProjection.Written
            }
        }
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

    // ---------------------------------------------------------------- 正向：经接缝真写 relay.db

    @Test
    fun dispatchedBotCardGoesThroughSeamAndWritesExactlyOneMessage() {
        startManagedPlugin()
        val (code, body) = post("/v1/plugin/task", taskBody(messageInteraction("seam hello")))
        assertEquals(200, code, body)

        // 接缝真被触发：convId 是派单时传入的那个，事件是真 DriverEvent（含 card + finished）。
        assertEquals(listOf(conversationId), seenConvIds, "convId 必须从派单点传到事件口")
        assertTrue(seenEvents.any { it is DriverEvent.Card }, "新口必须承载 Card，不是诊断文本")
        assertTrue(seenEvents.any { it is DriverEvent.Finished }, "新口必须承载 Finished")
        val written = seenOutcomes.single() as? BotMessageBridge.Outcome.Written
        assertNotNull(written, "桥必须投影出一条消息，实际=" + seenOutcomes)

        // 从真 IM 消息 Store 读回（不是从内存 outcome 读）。
        val stored = awaitStoredMessage(written.message.id)
        assertEquals(conversationId, stored.peerId)
        assertEquals(expectedBotSenderId, stored.senderId, "senderId 走 bot 身份单一来源")
        assertEquals("echo seam hello", stored.text)
        assertFalse(stored.mine)
        assertEquals(null, stored.card, "桥落通用文本，不复用 agent 卡片")
        assertEquals(null, stored.agentSessionId)

        // 「一个事件只一条消息」的证据：整个会话只有这一条 bot-msg- 行。
        val thread = messageStore.load()[conversationId].orEmpty()
        assertEquals(1, thread.size, "一个 bot 事件只许有一条消息，实际=" + thread.map { it.id })
        assertTrue(thread.single().id.startsWith("bot-msg-"), "唯一写入方是桥")
        assertFalse(thread.any { it.id.startsWith("agent-ev-") }, "编排已移除，不得有 agent-ev- 行")
        println("[bot-seam][positive] written=" + thread.single().id + " sender=" + stored.senderId)
    }

    // ---------------------------------------------- 用户定时任务：runScheduleNow 真跑派单通道

    private fun scheduleFixture(id: String, botKey: String = BOT_KEY, cron: String = "*/15 * * * *"): UserSchedule =
        UserSchedule.create(
            id = id,
            name = "scheduled task",
            cron = cron,
            timezone = "Asia/Shanghai",
            enabled = true,
            missedFirePolicy = MissedFirePolicies.RUN_ONCE,
            target = UserScheduleTarget(
                botPluginId = botKey,
                prompt = messageInteraction("scheduled hello").toString(),
                convId = conversationId,
            ),
            now = 0L,
            zone = ZoneId.of("Asia/Shanghai"),
        )

    @Test
    fun scheduledRunNowDispatchesThroughTheRealBotSeamAndWritesOneMessage() {
        startManagedPlugin()
        val store = JsonUserScheduleStore(File(dataDir, "user-schedules.json"), nowMillis = { 0L })
        val runner = UserScheduleRunner(store, ControlPlaneBotFirePort(plane), nowMillis = { 0L })
        store.add(scheduleFixture("scheduled-1"))

        runBlocking {
            val result = runner.runScheduleNow("scheduled-1")
            assertEquals("scheduled-1", assertIs<ScheduleRunResult.Ran>(result).scheduleId)
        }

        // 真的经过 ControlPlane.executePluginTask → onBotTaskEvents → 桥 → relay.db，
        // 不是 fake fire port 的假绿。
        assertEquals(listOf(conversationId), seenConvIds)
        assertTrue(seenEvents.any { it is DriverEvent.Card })
        assertTrue(seenEvents.any { it is DriverEvent.Finished })
        val written = seenOutcomes.single() as? BotMessageBridge.Outcome.Written
        assertNotNull(written, "schedule 派单必须投影出一条消息，实际=" + seenOutcomes)
        val stored = awaitStoredMessage(written.message.id)
        assertEquals("echo scheduled hello", stored.text, "prompt 里的 message 交互文本必须真的到达 bot 并回投")
        assertEquals(expectedBotSenderId, stored.senderId)

        val thread = messageStore.load()[conversationId].orEmpty()
        assertEquals(1, thread.size, "一次定时派单只允许一条 bot 消息，实际=" + thread.map { it.id })
        assertTrue(thread.single().id.startsWith("bot-msg-"))
        assertFalse(thread.any { it.id.startsWith("agent-ev-") })
        println("[bot-seam][schedule][positive] runNow wrote=" + thread.single().id)
    }

    /**
     * P0-1 对拍：桥拒绝 ⇒ 派单口必须拿到结论并返回非 Ran。
     *
     * 真 ping-bot 注入 `missing-field`：插件照旧 emit finished、HTTP 照旧 200，
     * 只有桥在 fail-closed。旧实现把这个 Rejected 丢在 Unit 回调里 ⇒ UI"已派发"、
     * IM 零消息、运行态还推进（下次不补跑）。本钉同时断言三件事：非 Ran、运行态
     * 不推进、桥理由原样传到派单口（不是吞成一句泛泛的"失败"）。
     */
    @Test
    fun bridgeRejectedCardMakesRunScheduleNowFireFailedWithoutAdvancingRunState() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "missing-field"))
        val store = JsonUserScheduleStore(File(dataDir, "user-schedules.json"), nowMillis = { 0L })
        val runner = UserScheduleRunner(store, ControlPlaneBotFirePort(plane), nowMillis = { 0L })
        store.add(scheduleFixture("rejected-1"))
        val before = store.get("rejected-1")!!

        runBlocking {
            val result = runner.runScheduleNow("rejected-1")
            val failed = assertIs<ScheduleRunResult.FireFailed>(result)
            assertTrue(
                failed.reason.contains("missing spec fields"),
                "桥拒绝理由必须传到派单口，实际=" + failed.reason,
            )
        }

        // 静默推进的回归钉：拒收后 lastRunAt / nextRunAt 必须停在原处，下次还能补跑。
        val after = store.get("rejected-1")!!
        assertEquals(before.lastRunAt, after.lastRunAt, "桥拒收不许推进 lastRunAt")
        assertEquals(before.nextRunAt, after.nextRunAt, "桥拒收不许推进 nextRunAt")
        assertEquals(0, after.missedRuns)

        // 对拍另一半：桥真的拒了，IM 一条都没写。
        assertNothingStored()
        val rejected = seenOutcomes.single() as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "桥本身必须真的拒绝，实际=" + seenOutcomes)
        assertTrue(rejected.reason.contains("missing spec fields"), rejected.reason)
        println("[bot-seam][schedule][reverse][bridge-rejected] " + rejected.reason)
    }

    /** convId 纯手填：不存在的目标必须在派单前拒掉，绝不在 IM 里造幽灵会话。 */
    @Test
    fun unknownConvIdMakesRunScheduleNowTargetMissingWithoutFiring() {
        startManagedPlugin()
        val store = JsonUserScheduleStore(File(dataDir, "user-schedules.json"), nowMillis = { 0L })
        val runner = UserScheduleRunner(store, ControlPlaneBotFirePort(plane), nowMillis = { 0L })
        val ghostConv = "group:" + newId()
        val ghost = scheduleFixture("ghost-1")
        store.add(ghost.copy(target = ghost.target.copy(convId = ghostConv)))
        val before = store.get("ghost-1")!!

        runBlocking {
            val result = runner.runScheduleNow("ghost-1")
            val missing = assertIs<ScheduleRunResult.TargetMissing>(result)
            assertTrue(missing.reason.contains("does not exist"), missing.reason)
        }

        assertTrue(seenConvIds.isEmpty(), "目标会话不存在 ⇒ 根本不许走派单接缝")
        assertTrue(seenOutcomes.isEmpty())
        val after = store.get("ghost-1")!!
        assertEquals(before.lastRunAt, after.lastRunAt, "目标不存在不许推进运行态")
        assertTrue(messageStore.load()[ghostConv].isNullOrEmpty(), "幽灵会话里不许有任何消息")
        println("[bot-seam][schedule][reverse][unknown-conv] refused before fire")
    }

    @Test
    fun scheduledRunNowIsFailClosedOnDisabledMissingTargetBadCronAndDuplicateId() {
        startManagedPlugin()
        val store = JsonUserScheduleStore(File(dataDir, "user-schedules.json"), nowMillis = { 0L })
        val runner = UserScheduleRunner(store, ControlPlaneBotFirePort(plane), nowMillis = { 0L })
        val good = scheduleFixture("scheduled-1")
        store.add(good)

        // 停用的任务：立即运行也拒，接缝一次都不许走。
        store.setEnabled("scheduled-1", false)
        runBlocking { assertIs<ScheduleRunResult.Disabled>(runner.runScheduleNow("scheduled-1")) }
        assertTrue(seenConvIds.isEmpty(), "停用任务不得触发派单接缝")
        assertNothingStored()

        // 目标不存在：换一个没注册的 bot id，runner 在派单前就拒。
        val badTarget = good.copy(id = "bad-target", enabled = true, target = good.target.copy(botPluginId = "no-such-bot"))
        store.add(badTarget)
        runBlocking { assertIs<ScheduleRunResult.TargetMissing>(runner.runScheduleNow("bad-target")) }
        assertTrue(seenConvIds.isEmpty())
        assertNothingStored()

        // 反向注入：坏 cron 与重复 id 都在写入边界被拒，不留下半条能被触发的记录。
        assertFailsWith<IllegalArgumentException> { store.add(good.copy(id = "bad-cron", cron = "not a cron")) }
        assertFailsWith<IllegalArgumentException> { store.add(good) }
        assertEquals(2, store.all().size)
        println("[bot-seam][schedule][reverse] disabled / target-missing / bad-cron / duplicate all refused")
    }

    // ---------------------------------------------------------------- 反向注入：逐条 fail-closed

    @Test
    fun reentrantDeliveryOfSameEventDoesNotWriteSecondMessage() {
        startManagedPlugin()
        val (code, body) = post("/v1/plugin/task", taskBody(messageInteraction("reentrant hello")))
        assertEquals(200, code, body)
        val first = messageStore.load()[conversationId].orEmpty()
        assertEquals(1, first.size)

        // 同一事件经同一接缝再投一次（模拟重复投递/重入）——幂等键相同 ⇒ appendMessage 去重。
        plane.onBotTaskEvents(conversationId, seenEvents.toList())
        Thread.sleep(400)
        val after = messageStore.load()[conversationId].orEmpty()
        assertEquals(1, after.size, "重入不许写第二条，实际=" + after.map { it.id })
        assertEquals(first.single().id, after.single().id)
        assertEquals(2, seenConvIds.size, "两次都确实走了接缝")
        println("[bot-seam][reverse][reentrant] id=" + after.single().id)
    }

    @Test
    fun noResponseThroughSeamWritesNothing() {
        startManagedPlugin()
        // 预算内没有任何 card：经接缝投空事件列（与桥 onTimeout 同一 fail-closed 语义）。
        plane.onBotTaskEvents(conversationId, emptyList())
        assertNothingStored()
        val rejected = seenOutcomes.single() as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected)
        assertTrue(rejected.reason.contains("exactly one card"), rejected.reason)
        println("[bot-seam][reverse][no-response] " + rejected.reason)
    }

    @Test
    fun badCardThroughSeamWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "version-mismatch"))
        val (code, body) = post("/v1/plugin/task", taskBody(messageInteraction("ignored")))
        assertEquals(200, code, body)
        assertEquals(listOf(conversationId), seenConvIds, "坏 card 也必须走同一接缝")
        assertNothingStored()
        val rejected = seenOutcomes.single() as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected)
        assertTrue(rejected.reason.contains("mismatch"), rejected.reason)
        println("[bot-seam][reverse][bad-card] " + rejected.reason)
    }

    @Test
    fun missingFieldsThroughSeamWritesNothing() {
        startManagedPlugin(extraEnv = mapOf("TENON_BOT_FAULT" to "missing-field"))
        val (code, body) = post("/v1/plugin/task", taskBody(messageInteraction("ignored")))
        assertEquals(200, code, body)
        assertNothingStored()
        val rejected = seenOutcomes.single() as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected)
        assertTrue(rejected.reason.contains("missing spec fields"), rejected.reason)
        println("[bot-seam][reverse][missing-fields] " + rejected.reason)
    }

    /**
     * `response.text` 必须是**字符串**：`JsonNull` 也是 JsonPrimitive（content 为 "null"、
     * isString 为 false），旧实现会把它当正文写进会话；对象/数组则直接把类型异常抛出来。
     * 三条用例都要求「经接缝得到 Rejected + 一条消息都不写」，不是 assertFailsWith。
     */
    @Test
    fun nullTextThroughSeamWritesNothing() {
        deliverCard(messageCard(JsonNull))
        assertRejectedThroughSeam("response text is empty")
        println("[bot-seam][reverse][null-text] " + seenOutcomes.single())
    }

    @Test
    fun objectTextThroughSeamWritesNothing() {
        deliverCard(messageCard(buildJsonObject { put("a", 1) }))
        assertRejectedThroughSeam("response text is empty")
        println("[bot-seam][reverse][object-text] " + seenOutcomes.single())
    }

    @Test
    fun blankTextThroughSeamWritesNothing() {
        deliverCard(messageCard(JsonPrimitive("   ")))
        assertRejectedThroughSeam("response text is empty")
        println("[bot-seam][reverse][blank-text] " + seenOutcomes.single())
    }

    /** 同一形状的幂等键：旧实现取 `.content`，对象会抛异常而不是按契约拒绝。 */
    @Test
    fun nonStringIdempotencyKeyWritesNothing() {
        deliverCard(
            messageCard(
                text = JsonPrimitive("seam text"),
                idempotencyKey = buildJsonObject { put("a", 1) },
            ),
        )
        assertRejectedThroughSeam("card has no idempotencyKey")
        println("[bot-seam][reverse][object-idem] " + seenOutcomes.single())
    }

    @Test
    fun unregisteredPluginDoesNotFireSeam() {
        startManagedPlugin()
        // 白名单收窄成别的插件：同一个 ping-bot 派单不再触发事件口 ⇒ 桥零调用、会话零消息。
        plane.botTaskPluginIds = setOf("some-other-bot")
        val (code, body) = post("/v1/plugin/task", taskBody(messageInteraction("ignored")))
        assertEquals(200, code, body)
        assertTrue(seenConvIds.isEmpty(), "未登记的插件不许触发 bot 事件口")
        assertNothingStored()
        println("[bot-seam][reverse][not-registered] seam silent")
    }

    // ---------------------------------------------------------------- 夹具

    private val planeBaseUrl: String get() = "http://127.0.0.1:" + plane.boundPort

    private fun taskBody(interaction: JsonObject): String = buildJsonObject {
        put("pluginId", BOT_KEY)
        put("prompt", interaction.toString())
        // ★ 派单点带 convId：这是 convId 传到事件口的唯一来源。
        put("convId", conversationId)
    }.toString()

    private fun startManagedPlugin(extraEnv: Map<String, String> = emptyMap()) {
        val target = File(dataDir, "plugins/$BOT_KEY")
        File(RepoSource.root(), "examples/plugins/ping-bot").copyRecursively(target, overwrite = true)
        val root = RepoSource.root()
        val pluginEnv = linkedMapOf(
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
            "真 ping-bot 必须被拉起：" + reports + " log=" + runCatching { pluginLog.readText() }.getOrDefault(""),
        )
        val deadline = System.nanoTime() + 10_000L * 1_000_000
        while (System.nanoTime() < deadline) {
            val arr = runCatching {
                json.parseToJsonElement(get("/v1/plugins").second).jsonObject["plugins"]?.jsonArray
            }.getOrNull()
            val online = arr?.firstOrNull {
                it.jsonObject["pluginId"]?.jsonPrimitive?.content == BOT_KEY
            }?.jsonObject?.get("status")?.jsonPrimitive?.content == "online"
            if (online) return
            Thread.sleep(50)
        }
        throw AssertionError("10s 内 ping-bot 没有在线")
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

    /**
     * 构造一张**合法**的 bot card，只把 `response.text` 换成给定原始 JSON 值，
     * 用于经接缝注入「类型不对」的形状。版本号取自 spec 真源，不写第二份字面量。
     */
    private fun messageCard(
        text: JsonElement,
        idempotencyKey: JsonElement = JsonPrimitive("idem-seam-" + System.nanoTime()),
    ): String = buildJsonObject {
        put("hostContractVersion", contractVersion())
        put("interaction", buildJsonObject {
            put("type", "message")
            put("response", buildJsonObject {
                put("interactionId", "it-seam")
                put("status", "ok")
                put("text", text)
                put("inlineControls", buildJsonArray { })
            })
        })
        put("payload", buildJsonObject { put("bot", BOT_KEY) })
        put("idempotencyKey", idempotencyKey)
    }.toString()

    private fun contractVersion(): Int =
        BotMessageBridge.loadSpecFromClasspath()["hostContractVersion"]?.jsonPrimitive?.intOrNull
            ?: error("bot contract spec has no hostContractVersion")

    /** 经生产接缝投一张 card：ControlPlane.onBotTaskEvents → 桥 → 真 IM 消息 Store。 */
    private fun deliverCard(cardJson: String) {
        plane.onBotTaskEvents(
            conversationId,
            listOf(DriverEvent.Card(cardJson), DriverEvent.Finished("stop")),
        )
    }

    /** 断言这次注入**经桥**得到 Rejected（不是 Written、不是抛异常），且会话零消息。 */
    private fun assertRejectedThroughSeam(reasonFragment: String) {
        assertNothingStored()
        val rejected = seenOutcomes.single() as? BotMessageBridge.Outcome.Rejected
        assertNotNull(rejected, "桥必须拒绝而不是抛异常或写消息，实际=" + seenOutcomes)
        assertTrue(rejected.reason.contains(reasonFragment), rejected.reason)
    }

    private fun post(path: String, body: String, timeoutMs: Int = 20_000): Pair<Int, String> {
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
        Thread.sleep(400)
        assertTrue(
            messageStore.load()[conversationId].isNullOrEmpty(),
            "fail-closed：被拒绝的任务不许往会话里写任何消息",
        )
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
