// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.platform.MdnsAdvertiser
import com.kapp.tenon.platform.MdnsBrowser
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * review 批次 1：RelayCoreState 四条并发护栏的回归用例。
 *
 * 纪律（AGENTS §4）：用**确定会发生的事件**（CountDownLatch / 回调探针）做同步点，
 * 不用固定 delay 赌时序；每条都要能把旧行为测红（反向验证读数见
 * design/runtime-evidence/relaycorestate-concurrency-fix.md）。
 */
class RelayCoreStateConcurrencyFixTest {

    // ---------------------------------------------------------------- P1-1

    /**
     * mDNS 回调来自平台线程，必须与轮询/UI 共用 state.lock。
     *
     * 旧代码在锁外 `core.mdnsServices[...] = ...` 且 `_state.update` 的 lambda 里
     * `values.toList()` —— 并发 found/lost 时一边遍历一边改结构会 CME，
     * 或者 UI 快照与实际表不一致（幽灵设备）。
     *
     * 同步点是所有 worker 同时冲过 start latch，没有 sleep。
     */
    @Test
    fun concurrentMdnsCallbacksNeverCorruptTheTable() {
        val browser = CapturingBrowser()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val controller = controller(browser = browser, scope = scope)
        try {
            // 只注册回调、不启动节点运行时：本测试压的是回调的并发安全，
            // 不是 UDP/TCP 绑定（那会让用例依赖网卡与真 socket）。
            val registerCallbacks = RelayController::class.java.getDeclaredMethod("startMdnsBrowsing")
            registerCallbacks.isAccessible = true
            registerCallbacks.invoke(controller)

            val threads = 6
            val perThread = 400
            val errors = ConcurrentLinkedQueue<Throwable>()
            val start = CountDownLatch(1)
            val done = CountDownLatch(threads)
            val workers = (0 until threads).map { t ->
                Thread {
                    try {
                        start.await()
                        repeat(perThread) { i ->
                            runCatching {
                                if (i % 3 == 0) {
                                    browser.emitLost("svc-$t-${i / 3}")
                                } else {
                                    browser.emitFound("svc-$t-$i", "10.0.$t.${i % 256}", 17878)
                                }
                            }.onFailure { errors += it }
                        }
                    } finally {
                        done.countDown()
                    }
                }
            }
            workers.forEach { it.isDaemon = true; it.start() }
            start.countDown()

            assertTrue(done.await(30, TimeUnit.SECONDS), "mDNS 回调 worker 没跑完")
            val problems = errors.toList()
            assertTrue(
                problems.isEmpty(),
                "并发 mDNS 回调抛了 ${problems.size} 次异常（首例：${problems.firstOrNull()}）",
            )
            // 所有回调都结束后，UI 快照必须与受保护表完全一致：
            // 这是"没有幽灵设备 / 没有旧快照回写"的判据，不只是"没崩"。
            val expected = controller.core.mdnsServices.values.toList().map { it.serviceName }.toSet()
            val actual = controller.state.value.mdnsServices.map { it.serviceName }.toSet()
            assertEquals(expected, actual, "UI 的 mDNS 列表与 core 表不一致")
        } finally {
            scope.cancel()
        }
    }

    // ---------------------------------------------------------------- P1-2

    /**
     * commit 的快照生成与 flow 落地必须在同一个临界区。
     *
     * 确定性探针：把"进入 transform"当作 A 已取好快照、尚未落地的信号；
     * 此时让 B 改表并提交。
     *  - 旧实现（快照锁内取、flow.update 锁外）：B 能抢先落地，A 恢复后旧快照盖掉 B；
     *  - 新实现（同一临界区）：A 持锁阻塞在 transform，B 连改表都进不去，
     *    只能等 A 落地后再提交 —— 最终状态含两者。
     *
     * `bDone.await(2s)` 只是**观测**B 是否被锁挡住（事件探针），不是用来赌时序的断言：
     * 无论它等没等到，后面都会放行 A，两种实现都走到最终断言。
     */
    @Test
    fun commitNeverLetsAnOldSnapshotOverwriteANewerOne() {
        val core = RelayCoreState()
        val flow = MutableStateFlow(RelayUiState())
        val writer = RelayStateWriter(core, flow)

        val aEntered = CountDownLatch(1)
        val releaseA = CountDownLatch(1)
        val bDone = CountDownLatch(1)

        val a = Thread {
            core.lock.withLock { core.unread["A"] = 1 }
            writer.commit {
                aEntered.countDown()
                releaseA.await()
                it
            }
        }
        a.isDaemon = true
        a.start()
        assertTrue(aEntered.await(10, TimeUnit.SECONDS), "A 没有进入 commit 的 transform")

        val b = Thread {
            core.lock.withLock { core.unread["B"] = 2 }
            writer.commit { it }
            bDone.countDown()
        }
        b.isDaemon = true
        b.start()
        bDone.await(2, TimeUnit.SECONDS) // 观测：新实现里 B 被 state.lock 挡住，等不到是正常的

        releaseA.countDown()
        a.join(10_000)
        b.join(10_000)
        assertFalse(a.isAlive, "A 线程没结束")
        assertFalse(b.isAlive, "B 线程没结束")

        val unread = flow.value.unreadByPeer
        assertEquals(1, unread["A"], "A 的变更丢了")
        assertEquals(2, unread["B"], "B 的变更被 A 的旧快照盖掉了")
    }

    // ---------------------------------------------------------------- P1-3

    /**
     * 并发设置写不许互相覆盖：两个协程族各改一个字段，最终两份都在。
     *
     * 旧实现把 `state.value.settings.copy(...)` 放在 handlePersist 之外，
     * 后落的整份 settings 会把先落的字段盖掉；新实现的读-改-落盘在 settingsLock 内。
     */
    @Test
    fun concurrentSettingsWritesKeepBothFields() {
        val store = RecordingSettingsStore()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val controller = RelayController(
            platform = InMemoryAppPlatform(),
            store = store,
            scope = scope,
            version = "test",
        )
        try {
            val writers = 8
            // 控制器构造时可能自己落一次盘（设置迁移/能力对齐），只统计本用例发起的增量。
            val savedBefore = store.saved.size
            val start = CountDownLatch(1)
            val done = CountDownLatch(writers)
            val workers = (0 until writers).map { t ->
                Thread {
                    try {
                        start.await()
                        if (t % 2 == 0) {
                            controller.handlePersist { it.copy(nick = "nick-$t") }
                        } else {
                            controller.handlePersist { it.copy(themeMode = "theme-$t") }
                        }
                    } finally {
                        done.countDown()
                    }
                }
            }
            workers.forEach { it.isDaemon = true; it.start() }
            start.countDown()

            assertTrue(done.await(30, TimeUnit.SECONDS), "设置写 worker 没跑完")
            val settings = controller.state.value.settings
            assertTrue(
                settings.nick.startsWith("nick-"),
                "nick 被并发写覆盖了：${settings.nick}",
            )
            assertTrue(
                settings.themeMode.startsWith("theme-"),
                "themeMode 被并发写覆盖了：${settings.themeMode}",
            )
            assertEquals(writers, store.saved.size - savedBefore, "每次原子写都要落盘一次")
            // 落盘的最后一份必须与 UI 状态一致，不能出现"界面改了、盘上没改"。
            assertEquals(settings, store.saved.last())
        } finally {
            scope.cancel()
        }
    }

    // ---------------------------------------------------------------- P1-4

    /**
     * 并发生成乐观消息 id 不许重复。
     *
     * 旧实现 `localSeq++` 在 Dispatchers.Default 多 worker 下不是原子读改写：
     * 两个协程拿到同一个 seq、同一毫秒，就产出同一个 `local-N-<ms>`，
     * 落库 INSERT OR REPLACE 按 id 覆盖 —— 一条消息静默消失。
     */
    @Test
    fun concurrentLocalMessageIdsAreUnique() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val controller = RelayController(
            platform = InMemoryAppPlatform(),
            store = RecordingSettingsStore(),
            scope = scope,
            version = "test",
        )
        try {
            val threads = 8
            val perThread = 2_000
            val total = threads * perThread
            val ids = ConcurrentLinkedQueue<String>()
            val start = CountDownLatch(1)
            val done = CountDownLatch(threads)
            val workers = (0 until threads).map {
                Thread {
                    try {
                        start.await()
                        repeat(perThread) { ids += controller.localMessageId() }
                    } finally {
                        done.countDown()
                    }
                }
            }
            workers.forEach { it.isDaemon = true; it.start() }
            start.countDown()

            assertTrue(done.await(30, TimeUnit.SECONDS), "id 生成 worker 没跑完")
            assertEquals(total, ids.size, "少生成了 id")
            val duplicates = ids.groupingBy { it }.eachCount().filter { it.value > 1 }
            assertTrue(
                duplicates.isEmpty(),
                "生成了重复的 local id（${duplicates.size} 种，首例：${duplicates.entries.firstOrNull()}）",
            )
            assertEquals(total, controller.localSeq, "序号有丢失（非原子 ++）")
        } finally {
            scope.cancel()
        }
    }

    // ---------------------------------------------------------------- fixtures

    private fun controller(
        browser: MdnsBrowser,
        scope: CoroutineScope,
    ): RelayController = RelayController(
        platform = InMemoryAppPlatform(
            mdnsAdvertiser = object : MdnsAdvertiser {
                override suspend fun start(serviceName: String, port: Int): Boolean = true
                override fun stop() = Unit
            },
            mdnsBrowser = browser,
        ),
        store = RecordingSettingsStore(),
        scope = scope,
        version = "test",
    )

    /** 假浏览器：把平台回调留住，测试自己从并发线程决定"网络上发现了什么"。 */
    private class CapturingBrowser : MdnsBrowser {
        @Volatile
        private var onFound: ((String, String, Int) -> Unit)? = null

        @Volatile
        private var onLost: ((String) -> Unit)? = null

        override fun startBrowsing(
            onServiceFound: (String, String, Int) -> Unit,
            onServiceLost: (String) -> Unit,
        ) {
            onFound = onServiceFound
            onLost = onServiceLost
        }

        override fun stopBrowsing() {
            onFound = null
            onLost = null
        }

        fun emitFound(name: String, host: String, port: Int) = onFound?.invoke(name, host, port)

        fun emitLost(name: String) = onLost?.invoke(name)
    }

    /** 记录每次落盘的设置；原子写保证 saved 的写入也被 settingsLock 串行化。 */
    private class RecordingSettingsStore : SettingsStore {
        private var current: RelaySettings? = RelaySettings(
            nodeId = "abc12345-0000-4000-8000-000000000000",
            nick = "我的手机",
            udpPort = 0,
            tcpPort = 0,
        )
        val saved = mutableListOf<RelaySettings>()

        override fun load(): RelaySettings? = current

        override fun save(settings: RelaySettings) {
            current = settings
            saved += settings
        }
    }
}
