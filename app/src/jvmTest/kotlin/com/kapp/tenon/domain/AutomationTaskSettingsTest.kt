// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 自动化任务与私人助理设置持久化闭环测试。
 */
class AutomationTaskSettingsTest {

    @Test
    fun testAutomationTaskSerialization() {
        val original = RelaySettings(
            nodeId = "self-node",
            assistantEnabled = true,
            assistantCustomName = "My AI Assistant",
            assistantRoleKey = "architect",
            allowedOperators = listOf("node-alpha", "node-beta"),
            automationTasks = listOf(
                AutomationTask(
                    id = "auto-1",
                    name = "Daily Gatekeeper",
                    cron = "0 9 * * *",
                    workspacePath = "/repo",
                    prompt = "Run testStabilityGate and report",
                    assignedPersona = "tester",
                    autoMerge = true,
                    enabled = true,
                    createdAt = 1000L,
                    updatedAt = 1000L,
                ),
            ),
        )

        val json = SettingsStore.json.encodeToString(RelaySettings.serializer(), original)
        val decoded = SettingsStore.json.decodeFromString(RelaySettings.serializer(), json)

        assertEquals("My AI Assistant", decoded.assistantCustomName)
        assertEquals("architect", decoded.assistantRoleKey)
        assertEquals(listOf("node-alpha", "node-beta"), decoded.allowedOperators)
        assertEquals(1, decoded.automationTasks.size)

        val task = decoded.automationTasks.first()
        assertEquals("auto-1", task.id)
        assertEquals("Daily Gatekeeper", task.name)
        assertEquals("0 9 * * *", task.cron)
        assertEquals("/repo", task.workspacePath)
        assertTrue(task.autoMerge)
        assertTrue(task.enabled)
    }

    @Test
    fun testLegacySettingsCompatDefaults() {
        // 模拟旧版本 settings.json 中没有新字段
        val legacyJson = """{"nodeId": "old-node", "nick": "old-nick"}"""
        val decoded = SettingsStore.json.decodeFromString(RelaySettings.serializer(), legacyJson)

        // assistantEnabled 的默认已翻为 true（产品裁决：默认可见，opt-out 关闭）——
        // 旧 JSON 缺字段即取新默认，这里断言的就是「缺省即默认」这条链。
        assertTrue(decoded.assistantEnabled)
        assertFalse(decoded.allowExternalPrivateChat)
        assertNull(decoded.assistantCustomName)
        assertNull(decoded.assistantRoleKey)
        assertTrue(decoded.allowedOperators.isEmpty())
        assertTrue(decoded.automationTasks.isEmpty())
        assertTrue(decoded.discoverySuggestions.isEmpty())
    }

    @Test
    fun testDiscoverySuggestionSerializationAndTaskFingerprint() {
        val original = RelaySettings(
            nodeId = "self-node",
            automationTasks = listOf(
                AutomationTask(
                    id = "auto-1",
                    name = "draft",
                    prompt = "fix it",
                    enabled = false,
                    sourceFingerprint = "blocked|login",
                ),
            ),
            discoverySuggestions = listOf(
                DiscoverySuggestion(
                    id = "sug-1",
                    fingerprint = "blocked|login",
                    source = "blindspot",
                    kind = "blocked",
                    title = "login",
                    count = 3,
                    firstSeenAt = 100L,
                    lastSeenAt = 300L,
                    state = DiscoverySuggestionState.PROMOTED,
                    createdAt = 300L,
                ),
            ),
        )

        val json = SettingsStore.json.encodeToString(RelaySettings.serializer(), original)
        val decoded = SettingsStore.json.decodeFromString(RelaySettings.serializer(), json)

        assertEquals("blocked|login", decoded.automationTasks.single().sourceFingerprint)
        val suggestion = decoded.discoverySuggestions.single()
        assertEquals(DiscoverySuggestionState.PROMOTED, suggestion.state)
        assertEquals(3, suggestion.count)
        assertEquals("blocked|login", suggestion.fingerprint)
    }
}
