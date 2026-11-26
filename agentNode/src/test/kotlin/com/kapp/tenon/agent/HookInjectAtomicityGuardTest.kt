// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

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
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * P1-6 反向钉：PreInvocation 拉取注入池必须**一次同步取走并清空**。
 *
 * 两条互补的钉子：
 *  1. 源码守卫（确定性）：旧写法「先 `toList()`、释放锁、再另起 `synchronized` `clear()`」
 *     会被逐字判红 —— 那条缝正是 feed add 拿到 202 后被抹掉的窗口。
 *  2. 并发对拍（行为）：feed 与 pull 对撞，断言每条拿到 202 的消息要么被某次 inject 取走、
 *     要么仍留在池里，**绝不被静默抹掉**。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class HookInjectAtomicityGuardTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plane: ControlPlane

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = newId(), nick = "hook-atomicity", host = "relay-host", ver = "relay-0.1.0"),
            udpPort = 0, bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        plane = ControlPlane(runtime, httpPort = 0, token = "", loadProbe = { null }, sessions = sessions)
        plane.start()
    }

    @AfterTest
    fun tearDown() {
        plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
    }

    private fun post(path: String, body: String): Pair<Int, String> {
        val conn = URI("http://127.0.0.1:" + plane.boundPort + path).toURL().openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.connectTimeout = 5000
        conn.readTimeout = 15_000
        conn.outputStream.use { it.write(body.encodeToByteArray()) }
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.use { it.readBytes().decodeToString() } ?: ""
        conn.disconnect()
        return code to text
    }

    /** 源码守卫：取走与清空必须在同一个 `synchronized(hookInjectPool)` 块里，且只出现一次。 */
    @Test
    fun injectPullTakesAndClearsUnderOneLock() {
        val source = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlaneHookRoutes.kt",
        ).readText()
        val live = GuardSourceScan.stripComments(source)
        val start = live.indexOf("fun ControlPlane.agentHookInject(exchange: HttpExchange)")
        assertTrue(start >= 0, "agentHookInject 处理器不见了")
        val end = live.indexOf("fun ControlPlane.agentHookInjectFeed", start)
        assertTrue(end > start, "agentHookInjectFeed 不见了（区间无法界定）")
        val body = live.substring(start, end)
        val marker = "synchronized(hookInjectPool)"
        val first = body.indexOf(marker)
        assertTrue(first >= 0, "注入池的取走必须在 synchronized(hookInjectPool) 里")
        val second = body.indexOf(marker, first + marker.length)
        assertEquals(
            -1, second,
            "注入池的取走与清空之间出现了第二个同步块 —— 就是把 feed add 抹掉的 check-then-act 缝",
        )
        val open = body.indexOf('{', first + marker.length)
        assertTrue(open >= 0, "同步块缺少左花括号")
        var depth = 0
        var close = -1
        for (i in open until body.length) {
            when (body[i]) {
                '{' -> depth++
                '}' -> { depth--; if (depth == 0) { close = i; break } }
            }
        }
        assertTrue(close > open, "同步块缺少右花括号")
        val block = body.substring(open, close)
        assertTrue(block.contains("toList()") || block.contains("snapshot"), "同步块内必须完成拷贝/取走")
        assertTrue(block.contains("clear()"), "拷贝必须在同一个同步块内 clear —— 否则晚到的 add 会被下一次外部 clear 抹掉")
    }

    /** 行为对拍：拿到 202 的 feed 消息不得在 pull 的拷贝/清空缝里静默消失。 */
    @Test
    fun concurrentFeedAndPullNeverLoseAnAcknowledgedMessage() {
        // inject / inject-feed 按 conversationId 直接归集，不需要 SessionStart 宣告，
        // 也就不需要在线手机对端（那条路由在无对端时会 503，与本次对拍无关）。
        val total = 400
        val fed = ConcurrentHashMap.newKeySet<String>()
        val delivered = ConcurrentHashMap.newKeySet<String>()
        val failures = CopyOnWriteArrayList<String>()
        val done = AtomicBoolean(false)
        val json = Json { ignoreUnknownKeys = true }

        val feeders = (0 until 4).map { t ->
            Thread {
                for (i in 0 until total / 4) {
                    val message = "race-$t-$i"
                    val (code, body) = post(
                        "/v1/bot/hook/inject-feed",
                        """{"conversationId":"c-race","message":"$message"}""",
                    )
                    if (code == 202) fed.add(message) else failures.add("feed $code $body")
                }
            }.also { it.start() }
        }
        val drainer = Thread {
            while (!done.get() || fed.size < total) {
                val (code, body) = post("/v1/bot/hook/inject", """{"conversationId":"c-race"}""")
                if (code != 200) {
                    failures.add("pull $code $body")
                    return@Thread
                }
                val steps = json.parseToJsonElement(body).jsonObject["injectSteps"]?.jsonArray.orEmpty()
                steps.forEach { step ->
                    val msg = step.jsonObject["userMessage"]?.jsonPrimitive?.content
                    if (msg != null) delivered.add(msg)
                }
            }
            // 收尾：feed 全部结束后再取一次，把池里剩下的都收走。
            val (_, body) = post("/v1/bot/hook/inject", """{"conversationId":"c-race"}""")
            val steps = json.parseToJsonElement(body).jsonObject["injectSteps"]?.jsonArray.orEmpty()
            steps.forEach { step ->
                val msg = step.jsonObject["userMessage"]?.jsonPrimitive?.content
                if (msg != null) delivered.add(msg)
            }
        }.also { it.start() }

        feeders.forEach { it.join() }
        done.set(true)
        drainer.join()

        assertTrue(failures.isEmpty(), "feed/pull 不该有非 202/200：$failures")
        assertEquals(total, fed.size, "所有 feed 都该拿到 202")
        assertEquals(fed.size, delivered.size, "每条拿到 202 的消息都必须被取走一次（不丢、不重）：缺=" + (fed - delivered))
    }
}
