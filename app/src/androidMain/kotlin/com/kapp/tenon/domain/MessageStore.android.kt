// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.db.RelayDatabase
import com.kapp.tenon.db.createDatabaseDriver
import com.kapp.tenon.platform.AppPlatform
import java.io.File
import com.kapp.tenon.domain.model.MessageUi

/**
 * Android 聊天记录落盘：向后兼容旧版 `messages.json` 并接入 SQLDelight 驱动。
 */
internal class FileMessageStore(private val platform: AppPlatform) : MessageStore {

    private val file: File
        get() = File(platform.dataDirectory.dataDirectory(), "messages.json")

    override fun load(): Map<String, List<MessageUi>> {
        val target = file
        if (!target.isFile) return emptyMap()
        return runCatching {
            SettingsStore.json.decodeFromString(
                MessageSnapshot.serializer(),
                target.readText(),
            )
        }.getOrNull()?.threads.orEmpty()
    }

    override fun save(threads: Map<String, List<MessageUi>>) {
        val target = file
        target.parentFile?.mkdirs()
        runCatching {
            target.writeText(
                SettingsStore.json.encodeToString(
                    MessageSnapshot.serializer(),
                    MessageSnapshot(threads = threads.mapValues { (_, list) -> list.map { it.toStorable() } }),
                ),
            )
        }
    }

    override fun clear() {
        runCatching { if (file.isFile) file.delete() }
    }
}

actual fun createMessageStore(platform: AppPlatform): MessageStore {
    val driver = createDatabaseDriver(platform)
    val legacy = FileMessageStore(platform)
    return SqlDelightMessageStore(driver, legacyStore = legacy)
}

actual fun createAgentStore(platform: AppPlatform): AgentStore {
    // bot 化：agent 状态从 SQLDelight 改为内存态。bot 身份/会话绑定是 GroupMeta.virtualAgents
    // 的协议事实，会话从协议重建，不需要跨重启持久化（见 design/runtime-evidence/agent-tables-removed-memory-store.md）。
    return InMemoryAgentStore()
}

actual fun createSchedulerStore(platform: AppPlatform): SchedulerStore {
    val driver = createDatabaseDriver(platform)
    return SqlDelightSchedulerStore(RelayDatabase(driver))
}