// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.testing

import java.net.ServerSocket

/**
 * 真引擎用例的**端口纪律**（TCP）。
 *
 * 一组用例反复踩同一个坑：`ServerSocket(0)` 选一个临时端口，交给引擎去**异步**监听，
 * 然后立刻拨号。中间没有任何"监听真的起来了"的判据 —— 于是谁先谁后全看调度：
 * 冷 JVM 轮里表现为「拨号 9ms 就被 RST」（`PullException: socket-error … tls 9ms`）
 * 或「握手一直不成立」，而每轮红的用例都不一样。
 *
 * 判据是**反证**：能重新 `bind` ⇒ 没人在听；`bind` 抛 "address already in use" ⇒ 占住了。
 * 为什么不去 `connect` 探活：那会在被测会话上留一条半开连接，把测量对象弄脏。
 *
 * **UDP 用不了这套判据**：发现类引擎按多播惯例开 `SO_REUSEPORT`，我们的探测 socket
 * 照样能绑上同一个端口 ⇒ 反证恒假。UDP 侧的"对端为什么没出现"只能靠引擎自己的
 * 诊断输出（见 `LuciolaDiscoveryEngineTest` 里关于 `freeUdpPort` 的说明）。
 *
 * 用法：
 * ```kotlin
 * val port = TestPorts.freeTcp()
 * transport.start()
 * assertTrue(TestPorts.awaitTcpHeld(port), "监听没起来")
 * ```
 */
internal object TestPorts {

    /** 选一个空闲 TCP 端口（注意：**选到 ≠ 引擎听上了**，起完监听要 [awaitTcpHeld]）。 */
    fun freeTcp(): Int = ServerSocket(0).use { it.localPort }

    /** 等到 TCP 端口真的被占住；[budgetMs] 用尽仍没人占 ⇒ false（= 监听没起来）。 */
    fun awaitTcpHeld(port: Int, budgetMs: Long = DEFAULT_BUDGET_MS): Boolean {
        val deadline = System.nanoTime() + budgetMs * 1_000_000
        while (System.nanoTime() < deadline) {
            if (!canBind(port)) return true
            Thread.sleep(POLL_MS)
        }
        return false
    }

    /**
     * 选端口 + 起监听 + 反证；不成换一个端口重来。
     *
     * [bind] 收到的端口必须是它真正要监听的端口（不要在里面再选一次）。
     * 返回真正可用的端口；全部失败抛 [AssertionError] 并列出试过的端口 ——
     * 「5 个端口都没起来」和「引擎起不来」是两件事，不能混成一句"超时"。
     */
    fun reserveTcp(
        attempts: Int = DEFAULT_ATTEMPTS,
        budgetMs: Long = DEFAULT_BUDGET_MS,
        bind: (Int) -> Unit,
    ): Int {
        val tried = mutableListOf<Int>()
        repeat(attempts) {
            val port = freeTcp()
            tried += port
            runCatching { bind(port) }
            if (awaitTcpHeld(port, budgetMs)) return port
        }
        throw AssertionError("连续 $attempts 个端口都没监听起来：tried=$tried（不是超时，是没人占住端口）")
    }

    private fun canBind(port: Int): Boolean = runCatching { ServerSocket(port).use { } }.isSuccess

    /** 引擎 bind 是异步的：给一小段轮询窗口再判"没被占住"。 */
    private const val DEFAULT_BUDGET_MS: Long = 3_000

    private const val DEFAULT_ATTEMPTS: Int = 5

    private const val POLL_MS: Long = 20
}
