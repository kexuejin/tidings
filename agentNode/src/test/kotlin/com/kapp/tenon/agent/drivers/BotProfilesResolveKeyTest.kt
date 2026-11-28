// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * D18：群里点名的 token（席位全名）→ 在位档案键的**唯一解析口**。
 *
 * 触发判据按 `virtualAgents[].name` 认人，执行侧按档案键找驱动；这中间少一层归位，
 * 症状是「@ 了、帧到了、零工单卡」——两侧各自都"看起来对"。
 */
class BotProfilesResolveKeyTest {

    private val roster = setOf("dsh", "codex", "opencode")

    @Test
    fun plainKeysAndCaseVariantsResolveExactly() {
        assertEquals("dsh", BotProfiles.resolveKey("dsh", roster))
        assertEquals("dsh", BotProfiles.resolveKey("DSH", roster))
        assertEquals("codex", BotProfiles.resolveKey("codex-cli", roster))
    }

    @Test
    fun seatStyleNamesResolveToTheirLongestInRosterPrefix() {
        assertEquals("dsh", BotProfiles.resolveKey("dsh-a030882e", roster))
        assertEquals("dsh", BotProfiles.resolveKey("dsh-a030882e-default-workspace", roster))
        assertEquals("codex", BotProfiles.resolveKey("codex-7f-teahouse", roster))
    }

    @Test
    fun unknownKeysNeverGuess() {
        assertNull(BotProfiles.resolveKey("zygote-123", roster))
        assertNull(BotProfiles.resolveKey("dsh_extra", roster))
        assertNull(BotProfiles.resolveKey("dshx", roster))
        assertNull(BotProfiles.resolveKey("", roster))
        assertNull(BotProfiles.resolveKey(null, roster))
        assertNull(BotProfiles.resolveKey("dsh", emptySet()), "不在位就不许解析出来")
    }

    @Test
    fun antigravityCliNamesTheSameProfileAsAgy() {
        // 真实现场：`antigravity` 派单能跑、查档案却查不到；`antigravity-cli` 更彻底，
        // 两条归一规则各做一步，最终停在 `antigravity`（档案表里只有 `agy`）。
        assertEquals("agy", BotProfiles.normalizeKey("antigravity-cli"))
        assertEquals("agy", BotProfiles.normalizeKey(" Antigravity-CLI "))
        val agy = BotProfiles.profileOf("agy")
        assertNotNull(agy, "agy 必须是内置档案")
        assertEquals(agy, BotProfiles.profileOf("antigravity-cli"))
        assertEquals("agy", BotProfiles.resolveKey("antigravity-cli", setOf("agy")))
        // 席位全名（`@<档案键>-<host>-<workspace>`）不是档案键：仍然返回 null。
        assertNull(BotProfiles.normalizeKey("antigravity-cli-a030882e"))
    }

    @Test
    fun dynamicRegisteredProfilesResolveAndProvideVendor() {
        val customProfile = BotProfiles.Profile(
            key = "my-custom-agent",
            vendor = "custom-vendor",
            displayName = "Custom AI",
        )
        BotProfiles.registerProfile(customProfile)
        try {
            assertEquals("my-custom-agent", BotProfiles.normalizeKey("my-custom-agent"))
            assertEquals("custom-vendor", BotProfiles.vendorOf("my-custom-agent"))
            assertEquals("my-custom-agent", BotProfiles.resolveKey("my-custom-agent", setOf("my-custom-agent")))
        } finally {
            BotProfiles.unregisterProfile("my-custom-agent")
        }
        assertNull(BotProfiles.normalizeKey("my-custom-agent"))
    }
}
