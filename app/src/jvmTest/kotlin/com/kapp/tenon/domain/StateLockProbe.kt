// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock

/**
 * 测试专用的**确定性锁探针**：把 [RelayCoreState.lock] 换成一把等价的可重入锁，
 * 在「锁完全释放」那一瞬触发回调。
 *
 * 为什么需要它：refreshPeers / quest rev 这两处缺陷都发生在
 * `withLock { 取快照 }` 与随后的写回**之间**。那是一个没有 suspend 点的窄窗口，用
 * 固定 `delay` 去赌两个协程的交错只会得到「单跑恒绿、全量偶红」的假信号
 * （AGENTS §4 / §2.7-6）。这里把「另一个 worker 恰好在窗口里完成一次提交」
 * 变成**确定事件**：回调在 `unlock()` 里同步执行，早于调用方的下一行代码，
 * 于是旧实现必然闪回旧值、新实现必然留下新值。
 *
 * 只用于 jvmTest；生产源码与 commonTest 不受影响，也不放宽任何断言。
 */
internal fun RelayController.installUnlockProbe(probe: () -> Unit) {
    val field = RelayCoreState::class.java.getDeclaredField("lock")
    field.isAccessible = true
    val real = ReentrantLock()
    val fired = AtomicBoolean(false)
    field.set(
        core,
        object : StateLock {
            override fun lock() {
                real.lock()
            }

            override fun unlock() {
                real.unlock()
                // holdCount==0：嵌套的可重入调用（commit / replaceMessage / refreshPeers）
                // 全部完成后才触发，恰好落在"快照已取、尚未写回"的那个窗口。
                if (real.holdCount == 0 && fired.compareAndSet(false, true)) probe()
            }
        },
    )
}
