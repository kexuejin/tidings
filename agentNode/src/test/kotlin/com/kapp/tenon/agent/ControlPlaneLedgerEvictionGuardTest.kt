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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * P1-5 反向钉：会话级游标有界、注入池键空闲淘汰；ChannelOrchestrator 的锁固定条带、
 * 幂等账故意永久（不淘汰）。用注入时钟/合成表判，不靠固定 delay（envDependentTestGate）。
 *
 * 测试里的中文只是断言消息（CJK 门禁只扫生产源码）。
 */
class ControlPlaneLedgerEvictionGuardTest {

    private lateinit var scope: CoroutineScope
    private lateinit var runtime: NodeRuntime
    private lateinit var sessions: BotSessionRegistry
    private lateinit var plane: ControlPlane

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        runtime = NodeRuntime(
            messengerTransportFactory = udpTestTransport(),
            profile = Profile.mobile(nodeId = newId(), nick = "ledger-eviction", host = "relay-host", ver = "relay-0.1.0"),
            udpPort = 0, bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        sessions = BotSessionRegistry()
        plane = ControlPlane(runtime, httpPort = 0, token = "", loadProbe = { null }, sessions = sessions)
    }

    @AfterTest
    fun tearDown() {
        if (plane.boundPort > 0) plane.stop()
        runBlocking { runtime.stop() }
        scope.cancel()
    }

    @Test
    fun idleInjectPoolKeysAreEvictedWithoutWaitingInRealTime() {
        val base = System.nanoTime()
        val ttl = LedgerBounds.HOOK_INJECT_IDLE_TTL_NANOS
        plane.hookInjectPool["agy-idle"] = HookInjectBucket().also { it.lastTouchNanos = base }
        plane.hookInjectPool["agy-active"] = HookInjectBucket().also { it.lastTouchNanos = base + ttl }
        plane.evictIdleInjectPoolsLocked(base + ttl + 1)
        assertFalse(plane.hookInjectPool.containsKey("agy-idle"), "超过空闲 TTL 的键必须淘汰")
        assertTrue(plane.hookInjectPool.containsKey("agy-active"), "刚触碰的键不能被误淘汰")
        // 时间继续往前走，直到它也越过 TTL 才被淘汰——不是「清一次就把全池清光」。
        plane.evictIdleInjectPoolsLocked(base + 2 * ttl + 2)
        assertFalse(plane.hookInjectPool.containsKey("agy-active"), "持续空闲的键最终也要淘汰")
    }

    @Test
    fun injectPoolKeyCountIsHardCapped() {
        repeat(LedgerBounds.MAX_HOOK_INJECT_KEYS + 25) { i ->
            plane.hookInjectPool["agy-$i"] = HookInjectBucket()
        }
        plane.evictIdleInjectPoolsLocked()
        assertEquals(
            LedgerBounds.MAX_HOOK_INJECT_KEYS,
            plane.hookInjectPool.size,
            "大量 conversationId 不得把池撑成无界表",
        )
    }

    @Test
    fun staleSessionCursorsAreEvictedButLiveSessionCursorStays() {
        val cursors = ConcurrentHashMap<String, AtomicLong>()
        // 会话台账里真实存在的会话：游标必须留住，否则下一张卡从 0 重数会覆盖已有事件。
        sessions.recordSession(
            nodeId = runtime.nodeId, sessionId = "agy-live", agentKind = "antigravity",
            agentId = null, state = com.kapp.tenon.core.protocol.AgentSessionStates.BUSY,
            title = "live", wsPath = null, outbound = true,
        )
        repeat(LedgerBounds.MAX_SESSION_KEYED_LEDGER + 10) { i ->
            cursors["agy-gone-$i"] = AtomicLong(i.toLong())
        }
        cursors["agy-live"] = AtomicLong(3)
        plane.evictStaleSessionCursor(cursors)
        assertTrue(cursors.size <= LedgerBounds.MAX_SESSION_KEYED_LEDGER, "孤儿游标必须有上限")
        assertEquals(3L, cursors["agy-live"]?.get(), "在途会话的游标不能被淘汰")
        assertEquals(setOf("agy-live"), cursors.keys, "会话台账里已无对应行的游标必须清干净")
    }

    @Test
    fun channelLocksAreFixedStripesAndIdempotencyLedgerIsIntentionallyPermanent() {
        val source = GuardSourceScan.resolve(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ChannelOrchestrator.kt",
        ).readText()
        val live = GuardSourceScan.stripComments(source)
        assertTrue(live.contains("private val lockStripes = Array(LOCK_STRIPES)"), "资源锁必须固定条带（O(1)、无淘汰竞态）")
        assertFalse(live.contains("ConcurrentHashMap<String, Mutex>"), "不能再回到每资源一把、永不回收的锁表")
        assertTrue(live.contains("private val handled = ConcurrentHashMap<String, Long>()"), "幂等账还在")
        val handledBody = live.substring(live.indexOf("private val handled"))
        assertFalse(
            handledBody.contains("handled.remove"),
            "同 channelId 永远幂等 —— 一旦清掉 handled，迟到重投会被当新任务再跑一遍",
        )
        // 三个游标表都在写入点接了淘汰助手，不能只改装配文件却没人调用。
        for (file in listOf(
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlaneHookRoutes.kt",
            "agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePluginGateway.kt",
        )) {
            val body = GuardSourceScan.stripComments(GuardSourceScan.resolve(file).readText())
            assertTrue(body.contains("evictStaleSessionCursor("), "$file 的游标写入点没接淘汰助手")
        }
    }
}
