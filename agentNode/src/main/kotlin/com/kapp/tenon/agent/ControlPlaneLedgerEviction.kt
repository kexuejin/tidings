// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * P1-5：控制面进程内台账的有界化助手。
 *
 * 为什么单独成文件：`ControlPlane.kt` 有 800 行硬门禁（[ControlPlaneRouteSplitTest]），
 * 而这里只放**装配文件调用的纯助手**，不声明任何属于路由的私有状态 —— 状态仍在装配文件
 * 的字段里，助手只针对那些字段做淘汰（不违反 `routeFilesDeclareNoState`）。
 *
 * 三类台账的取舍不同，别混为一谈：
 *  - 游标（`pluginEventCursors` / `hookCardCursors`）：会话级，跟随会话台账的 200 上限。
 *    只淘汰「会话行已不在」的键，再以 200 做硬上限兜底；在途会话的游标绝不动。
 *  - 注入池（`hookInjectPool`）：按空闲时间淘汰。客户端崩溃不会发 SessionStop，键会永久留着；
 *    但**满池不等于活跃**，所以按最后一次 feed/pull 的单调时刻算空闲。
 *  - 幂等账（`ChannelOrchestrator.handled`）：故意永久保留，见该类 KDoc —— 本文件不碰它。
 */
internal object LedgerBounds {
    /** 与 `BotSessionRegistry.maxSessions` 同量级：会话级游标超这个数就已经是孤儿。 */
    const val MAX_SESSION_KEYED_LEDGER = 200

    /** 注入池键上限（防大量 conversationId 把池撑爆；与空闲淘汰双保险）。 */
    const val MAX_HOOK_INJECT_KEYS = 200

    /** 注入池空闲 TTL：30 分钟。远长于一次 hook 调用的生命周期，又不会长跑宿主永久留键。 */
    const val HOOK_INJECT_IDLE_TTL_NANOS = 30L * 60L * 1_000_000_000L
}

/**
 * 注入池里一个键的内容。把「最后触碰时刻」和消息列表放同一个对象里，避免两张 map 各写各的、
 * 淘汰时读到过期时刻 —— 这是 `BotSessionRegistry.evictIfNeeded` 用 `updatedAt` 做唯一淘汰
 * 依据的同一条纪律。
 */
internal class HookInjectBucket {
    val messages: MutableList<String> = mutableListOf()

    @Volatile
    var lastTouchNanos: Long = System.nanoTime()
}

/**
 * 淘汰空闲过久 / 超过上限的注入池键；调用方**必须持有** `hookInjectPool` 的同一把锁，
 * 否则「查空闲 → 删键」之间又是一次 check-then-act。
 */
internal fun ControlPlane.evictIdleInjectPoolsLocked(nowNanos: Long = System.nanoTime()) {
    if (hookInjectPool.size > LedgerBounds.MAX_HOOK_INJECT_KEYS) {
        // 超上限时先按最后触碰时刻排， oldest 先走；不在途（空闲）的优先。
        hookInjectPool.entries
            .sortedBy { it.value.lastTouchNanos }
            .take(hookInjectPool.size - LedgerBounds.MAX_HOOK_INJECT_KEYS)
            .forEach { hookInjectPool.remove(it.key, it.value) }
    }
    hookInjectPool.entries.removeIf { entry ->
        val idle = nowNanos - entry.value.lastTouchNanos > LedgerBounds.HOOK_INJECT_IDLE_TTL_NANOS
        if (idle) hookInjectPool.remove(entry.key, entry.value) else false
    }
    // 别名与池是两张独立的表：别名指向的是**会话**，不是「有没有待注入消息」，所以不能按池
    // 成员清。按会话台账是否还有这行清——SessionStop 之外崩溃的客户端也会留下死别名。
    hookWsAlias.entries.removeIf { (_, sessionId) -> sessions.sessionOrNull(runtime.nodeId, sessionId) == null }
}

/**
 * 会话级游标的淘汰：先清会话台账里已经没有对应行的键（它们早已不产生事件），
 * 再以 [LedgerBounds.MAX_SESSION_KEYED_LEDGER] 兜底。**在途会话的游标绝不动** ——
 * 清掉游标会让同会话下一张卡从 0 重数、就地覆盖已有事件（AGENTS §3 的静默丢失）。
 */
internal fun ControlPlane.evictStaleSessionCursor(cursor: ConcurrentHashMap<String, AtomicLong>) {
    if (cursor.size <= LedgerBounds.MAX_SESSION_KEYED_LEDGER) return
    cursor.entries.removeIf { (key, _) -> sessions.sessionOrNull(runtime.nodeId, key) == null }
    if (cursor.size <= LedgerBounds.MAX_SESSION_KEYED_LEDGER) return
    // 极端情况：超过上限的键都还活着（几乎不会发生，会话台账自身也是 200 上限）。
    // 按游标值小的先走——越小的游标说明越久没推进，和「最近在写」相反。
    cursor.entries
        .sortedBy { it.value.get() }
        .take(cursor.size - LedgerBounds.MAX_SESSION_KEYED_LEDGER)
        .forEach { (key, value) -> cursor.remove(key, value) }
}
