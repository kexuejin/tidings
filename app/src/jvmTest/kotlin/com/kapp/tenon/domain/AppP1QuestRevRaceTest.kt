// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.AssistantQuestNotice
import com.kapp.tenon.core.protocol.ConvId
import com.kapp.tenon.core.protocol.QuestStatus
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel

/**
 * 批4 P1-4：quest 通知的 rev 判定在锁外——`existing` 快照在 `stateLock` 内取，
 * `questRev >= notice.rev` 判定与 `handleReplaceMessage` 却在出锁之后。
 *
 * 现场：两条不同 rev 的通知并发到达，低 rev 的协程取完旧快照后被高 rev 抢先翻面，
 * 低 rev 恢复时用自己的旧判据再翻一次，把卡片**打回旧 rev**（并写回库）。
 *
 * 判据用 [installUnlockProbe] 把交错变成确定事件：解锁瞬间同步投递一条更高 rev
 * 的通知；旧实现必然倒退，新实现（判定 + 替换同处一个临界区）必然留下最高 rev。
 */
class AppP1QuestRevRaceTest {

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

    private fun notice(rev: Long) = AssistantQuestNotice(
        questId = "q-race",
        title = "Race",
        status = QuestStatus.RUNNING,
        summary = "rev-$rev",
        convId = ConvId.ASSISTANT,
        rev = rev,
    )

    private fun RelayController.questRev(): Long = stateLock.withLock {
        core.threads[ConvId.ASSISTANT].orEmpty()
            .filter { it.questId == "q-race" }
            .maxOfOrNull { it.questRev } ?: -1L
    }

    @Test
    fun concurrentHigherRevNoticeWins() {
        val scope = CoroutineScope(Job())
        try {
            val c = controller(scope)
            c.handleAssistantQuestNotice(notice(1L))
            assertEquals(1L, c.questRev(), "前置：首条卡在 rev 1")

            c.installUnlockProbe {
                // 另一 worker 在"取到 existing 快照"与"判定 + 替换"之间投来更高 rev。
                c.handleAssistantQuestNotice(notice(3L))
            }

            // 本条 rev 2 的协程取完快照后，探针先把卡翻到 rev 3。
            c.handleAssistantQuestNotice(notice(2L))

            assertEquals(
                3L,
                c.questRev(),
                "并发通知后必须停在最高 rev；旧实现会把卡打回 rev 2（低 rev 的迟到翻面）",
            )
        } finally {
            scope.cancel()
        }
    }
}
