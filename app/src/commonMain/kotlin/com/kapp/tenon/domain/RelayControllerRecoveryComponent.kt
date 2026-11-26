// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.domain.recovery.RecoveryPendingPeers
import com.kapp.tenon.core.protocol.Envelope
import com.kapp.tenon.domain.model.MessageUi
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject

/**
 * 恢复方合并：`recovery-data` 批次按消息 id 幂等合入（[handleAppendMessage] 自带
 * id 去重与按 `at` 插序），不进去重表以外的任何队列。
 *
 * 成套性防线：批次里每条消息的 `peerId` 必须等于请求方会话键（`envelope.from`）——
 * 桌面端只服务这一段会话，对不上的条目按坏批丢弃，不合入。
 * `mine` 翻转：桌面副本里的 `mine` 是**桌面视角**（它发的 = true），恢复方视角
 * 恰好相反；不翻转会让"谁说的"在恢复后整体颠倒。
 */
internal fun RelayControllerMessagesComponent.handleOnRecoveryData(envelope: Envelope) {
    // 批4 P1-2③：坏批曾被 `?: return` 静默丢掉，而拉回请求侧 ACK 即清待拉集合 ——
    // 数据没到、集合又空，下次启动永远不会重拉（§3 的静默丢失）。现在任何「这批
    // 读不出来」的情况都留诊断 + 可见横幅，并把该对端重新挂回待拉集合。
    fun rejectBatch(reason: String) {
        host.diagnosticLogSink?.invoke("RELAY-RECOVERY", "recovery data read failed: $reason from ${envelope.from}")
        host.warn(BannerMessage.RestoreReadFailed)
        host.markRecoveryPullPending(listOf(envelope.from))
    }
    val payload = envelope.payload as? JsonObject
    if (payload == null) {
        rejectBatch("payload is not a JSON object")
        return
    }
    val messagesElement = payload["messages"]
    if (messagesElement == null) {
        rejectBatch("messages field missing")
        return
    }
    val decodeResult = runCatching {
        Codec.wireJson.decodeFromJsonElement(ListSerializer(MessageUi.serializer()), messagesElement)
    }
    val messages = decodeResult.getOrNull()
    if (messages == null) {
        rejectBatch("decode failed: ${decodeResult.exceptionOrNull()?.message ?: "unknown error"}")
        return
    }
    for (message in messages) {
        if (message.peerId != envelope.from) continue
        host.handleAppendMessage(message.copy(mine = !message.mine), incoming = false)
    }
    host.publish()
}

/** L2 触发（Q5）：逐个对端发 `recovery-req`；ACK 不到（旧版/离线）就保留待下次。 */
internal suspend fun RelayController.drainRecoveryPull() {
    val peers = pendingRecoveryPeers.value.toList()
    for (peer in peers) {
        val acked = activeRuntime()?.sendRecoveryReq(peer) == true
        if (acked) {
            // ACK 只说明请求送达（Q5）；数据是 fire-and-forget，丢了不追（Q11）——
            // 所以 ACK 即完成，从待拉集合移除并落盘。
            val next = pendingRecoveryPeers.updateAndGet { it - peer }
            RecoveryPendingPeers.save(dataDirectory, next)
        }
    }
}

internal fun RelayController.markRecoveryPullPending(peerIds: Collection<String>) {
    if (peerIds.isEmpty()) return
    val next = pendingRecoveryPeers.updateAndGet { it + peerIds }
    RecoveryPendingPeers.save(dataDirectory, next)
}

/**
 * L1 全量恢复的**批量合入**：按会话逐条以消息 id 幂等插入（已有 id 跳过），按 `at`
 * 插到该在的位置 —— 插序逻辑与 [RelayController.handleAppendMessage] 同一条（一条消息
 * 的位置不该取决于它经历过几次重启）。与逐条 append 的差别：锁一次、`refreshPeers` 与
 * `handlePersistThreads` 只各一次 —— 恢复几千条时逐条 publish/persist 是平方级。
 * `mine` 不翻转：这是本机自己的备份（L2 的对端副本才需要翻转）。
 */
internal fun RelayController.mergeRecoveredThreads(threads: Map<String, List<com.kapp.tenon.domain.model.MessageUi>>) {
    stateLock.withLock {
        for ((convId, incoming) in threads) {
            val thread = core.threads.getOrPut(convId) { mutableListOf() }
            val existingIds = thread.mapTo(mutableSetOf()) { it.id }
            for (message in incoming) {
                if (!existingIds.add(message.id)) continue
                var index = thread.size
                while (index > 0 && thread[index - 1].at > message.at) index--
                thread.add(index, message)
            }
        }
    }
    refreshPeers()
    handlePersistThreads()
}
