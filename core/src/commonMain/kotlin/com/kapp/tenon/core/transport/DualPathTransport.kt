// SPDX-License-Identifier: GPL-3.0-only
package com.kapp.tenon.core.transport

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlin.concurrent.Volatile
import kotlinx.coroutines.launch

/**
 * 两条承载并联：**跨网流在前，局域网在后**，任一条通就能收发。
 *
 * ## 为什么必须有这一层
 *
 * `NodeRuntime` 全节点只有**一条**数据面（`NodeRuntime.kt` 的 `transport` 字段）：
 * 装配时问一次工厂，之后整条生命周期都用它。跨网承载（WAN）是**阻塞会合**的，
 * 拨号期间不可能同步交出一条流 —— 于是它只能"先装配、后台拨号"。
 *
 * 如果那时工厂直接返回 WAN，局域网这条就被**整条替换**掉了：WAN 拨不通时
 * `send()` 全部返回 false，同一个房间里的另一部手机也发不出去。这正是本仓 §3 第 2 类
 * 静默丢失（「过一会儿才到」）的形状，只是一次都不到了。
 *
 * 所以装配层返回的是这个包装：局域网照旧在，跨网通了就优先走它。
 *
 * ## 判据
 *
 * - [send] 先问 [canReach]：能交出一帧就走 primary，交不出去（或 primary 当场返回 false）
 *   立刻落到 fallback。**不许因为跨网没通就把局域网也停掉。**
 * - [canReach] 是「或」：心跳用判"传输泵停摆"的判据必须与 [send] 的成功条件**同宽**，
 *   否则会数出一批永远发不出去的目标（本仓线上翻过：targets 恒定、sent 恒 0）。
 * - [boundPort] 取 fallback 的：那是真的绑在本机网卡上的端口，跨网流没有本地绑定端口。
 * - [pairingResults] 只有局域网加密信道有；跨网流没有这个读数（返回 null 而不是编一个）。
 *
 * ## 入站合并
 *
 * 两条承载的 `incoming` 都并进同一个 [incoming]。**先起泵、再 start 两条承载**：
 * `MutableSharedFlow` 在没有订阅者时直接丢弃发射，顺序反了会把开头的自证帧丢掉。
 */
class DualPathTransport(
    private val primary: DatagramTransport,
    private val fallback: DatagramTransport,
    private val scope: CoroutineScope,
) : DatagramTransport {

    private val merged = MutableSharedFlow<ReceivedDatagram>(
        replay = 0,
        extraBufferCapacity = MERGED_INBOUND,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    override val incoming: SharedFlow<ReceivedDatagram> = merged.asSharedFlow()

    /** 真的绑了本机端口的只有局域网那条（跨网流是外拨）。 */
    override val boundPort: Int get() = fallback.boundPort

    /** 只有局域网加密信道提供配对结果；跨网流没有这个读数。 */
    override val pairingResults: SharedFlow<PairingResult>?
        get() = fallback.pairingResults ?: primary.pairingResults

    @Volatile
    private var running = false

    /** 泵协程。只在 [start]/[stop] 里整体替换，故不需要并发容器。 */
    @Volatile
    private var pumps: List<Job> = emptyList()

    override suspend fun start() {
        if (running) return
        running = true
        // 顺序是刻意的：**先订阅两条承载、再 start 它们**。反过来会出现「已经 bind 完成、
        // 对端第一帧已到、而合并流还没有订阅者」的窗口，那一帧就被丢掉了。
        //
        // `UNDISPATCHED` 不是随手写的：普通 `launch` 只是把协程排进队列，`collect` 还没有
        // 真的订阅 `incoming` 就返回了 —— 紧接着 `start()` 里同步到达的第一帧仍然会丢
        // （那正是配对的自证帧）。`UNDISPATCHED` 让协程跑到第一个挂起点（订阅已完成）才返回。
        pumps = listOf(
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                primary.incoming.collect { merged.emit(it) }
            },
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                fallback.incoming.collect { merged.emit(it) }
            },
        )
        // 局域网这条**不吞异常**：它绑不上端口（例如 17878 被占）说明节点根本没有可用数据面，
        // 上一版（单条 LAN 传输）在这里同样会抛。吞掉只会换成「节点起来了一帧都发不出去」。
        fallback.start()
        // primary 的 start 不阻塞（它只排一次后台拨号），这里不必 try/catch 它的失败：
        // 拨不通时 canReach 恒 false，send 自动落到 fallback。
        primary.start()
    }

    override fun stop() {
        running = false
        pumps.forEach { it.cancel() }
        pumps = emptyList()
        // 两条都要停：跨网流的读循环与重拨循环也要跟着节点一起收，否则节点停掉之后
        // 后台还在拨号、还在往一个已经没人订阅的合并流里投帧。
        runCatching { primary.stop() }
        runCatching { fallback.stop() }
    }

    override suspend fun restart() {
        primary.restart()
        fallback.restart()
    }

    override suspend fun send(bytes: ByteArray, host: String, port: Int): Boolean {
        if (primary.canReach(host, port) && primary.send(bytes, host, port)) return true
        return fallback.send(bytes, host, port)
    }

    override fun canReach(host: String, port: Int): Boolean =
        primary.canReach(host, port) || fallback.canReach(host, port)

    private companion object {
        /** 合并流的缓冲：与两条承载各自的入站缓冲同量级，不为它单独放大。 */
        const val MERGED_INBOUND = 1024
    }
}
