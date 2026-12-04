// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

/**
 * 真引擎验收用例的**观测预算**（不是断言）。
 *
 * 为什么集中成一份：这些用例断言的是「对端真的收到了什么」（字节一个不少、状态翻到
 * connected、首帧到达），而 `withTimeout` 只回答「等不到时什么时候放弃」。两者性质不同 ——
 * 预算偏紧会把负载噪声报成功能退化，预算偏松只会在真死锁时多等一会儿。散在各文件里的
 * 魔数（25s/30s/60s/120s）正是"同一件事四个数"的老毛病。
 *
 * 实测依据（`:testStabilityGate` = 三轮 `--rerun-tasks --max-workers=1`，每轮重编译整个
 * Kotlin 图，再串行跑 1135 条含真引擎/并发的用例）：
 * - 冷 JVM 的**第 1 轮**握手普遍比后续轮慢一个量级；30s 档偶发超窗，60s 档也复现过
 *   （`LinkK1Test` 的拨号 await、`LuciolaChannelThroughputSpikeTest` 的 isConnected 等待）。
 * - 负载回落后 `:core:jvmTest` 连跑 3 次全绿 —— 说明超窗是等待预算而不是功能缺陷。
 *
 * 调这里之前先问一句：**这次失败断言了什么**？如果断言是「字节一个不少」，
 * 该动的是预算；如果断言本身就写错了，改这里等于把缺陷藏起来。
 */
internal object LuciolaTestBudgets {
    /** 建链 / 握手 / 首次配对：按「冷 JVM + 满载串行」的最坏观测值给。 */
    const val CONNECT_MS: Long = 90_000

    /** 建链之后的数据到达（帧、字节数、ACK 回流）：比握手多留一档。 */
    const val SETTLE_MS: Long = 180_000

    /** 「等对端状态自己变」的观察窗口（发现、下线、断链回收）。 */
    const val OBSERVE_MS: Long = 60_000
}
