// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel

/**
 * 批4 P1-1：`refreshPeers()` 在 `stateLock` 内取快照、却在锁外 `_state.update`。
 *
 * 现场：取完快照后、写回前，另一 worker 上的 `commit()` 推了一版新快照并先落地；
 * 轮询协程恢复时用**旧快照**把新值盖掉，界面闪回（与已修的 `RelayStateWriter.commit`
 * P1-2 同类，只是漏在这条写路径）。
 *
 * 判据用 [installUnlockProbe] 把交错变成确定事件：回调在解锁瞬间同步完成一次
 * commit，旧实现必然把新值冲掉，新实现（写回也进临界区）必然留下新值。
 */
class AppP1RefreshPeersLockTest {

    private fun controller(scope: CoroutineScope): RelayController = RelayController(
        platform = InMemoryAppPlatform(),
        store = InMemorySettingsStore(
            RelaySettings.firstRun().copy(
                udpPort = 0,
                tcpPort = 0,
                persistMessages = false,
                persistMessagesDecided = true,
            ),
        ),
        scope = scope,
        version = "relay-test",
    )

    @Test
    fun refreshPeersDoesNotOverwriteAConcurrentCommit() {
        val scope = CoroutineScope(Job())
        try {
            val c = controller(scope)
            val peer = "peer-race"
            c.core.threads[peer] = mutableListOf(
                MessageUi(id = "old", peerId = peer, mine = false, text = "old", at = 1L),
            )
            c.writer.publish()
            assertEquals(listOf("old"), c.state.value.messages[peer].orEmpty().map { it.id })

            c.installUnlockProbe {
                // 模拟另一个 worker：在 refreshPeers 取完快照、写回之前完成一次 commit。
                // 用同一把锁改表 + 推 UI，形状与 appendMessage → publish 完全一致。
                c.stateLock.withLock {
                    c.core.threads.getOrPut(peer) { mutableListOf() } += MessageUi(
                        id = "new", peerId = peer, mine = false, text = "new", at = 2L,
                    )
                }
                c.writer.publish()
            }

            c.refreshPeers()

            val ids = c.state.value.messages[peer].orEmpty().map { it.id }
            assertTrue(
                "new" in ids,
                "refreshPeers 用旧快照盖掉了并发 commit 的新值（UI 会闪回旧消息），实际=$ids",
            )
        } finally {
            scope.cancel()
        }
    }
}
