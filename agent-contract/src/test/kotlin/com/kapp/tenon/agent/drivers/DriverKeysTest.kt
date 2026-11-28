// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 驱动键归一化的取值域（与抽取前的两份实现逐条对表）。
 *
 * 这些用例的存在理由是「搬模块零行为变更」：别名规则从
 * ControlPlane.resolveCliDriver 与 BotProfiles.normalizeKey 两处收敛到这里，
 * 收敛本身若改了任何一条匹配，都会在这里的某一格上显形。
 */
class DriverKeysTest {

    @Test
    fun canonicalKeyLowercasesTrimsAndFoldsTheAntigravityAlias() {
        assertEquals("agy", DriverKeys.canonicalKey("antigravity"))
        assertEquals("agy", DriverKeys.canonicalKey("  Antigravity  "))
        assertEquals("agy", DriverKeys.canonicalKey("agy"))
        assertEquals("codex", DriverKeys.canonicalKey(" CODEX "))
        // 去 `-cli` 后缀不在这里做：那是 stripCliSuffix 的职责，canonicalKey 保持单一语义。
        assertEquals("codex-cli", DriverKeys.canonicalKey("codex-cli"))
        assertNull(DriverKeys.canonicalKey(null))
        assertNull(DriverKeys.canonicalKey(""))
        assertNull(DriverKeys.canonicalKey("   "))
    }

    @Test
    fun stripCliSuffixIsIdempotent() {
        assertEquals("codex", DriverKeys.stripCliSuffix("codex-cli"))
        assertEquals("codex", DriverKeys.stripCliSuffix("codex"))
        assertEquals("agy", DriverKeys.stripCliSuffix("agy"))
        assertEquals("", DriverKeys.stripCliSuffix("-cli"))
        // 只去**一个**后缀：`codex-cli-cli` 不是约定形态，别在这里做清洗。
        assertEquals("codex-cli", DriverKeys.stripCliSuffix("codex-cli-cli"))
    }

    @Test
    fun profileKeyStripsTheSuffixBeforeFoldingTheAlias() {
        // 档案键的唯一出口：先剥 `-cli` 再映射别名，两条规则叠加写法才不会各停一半。
        assertEquals("agy", DriverKeys.profileKey("antigravity-cli"))
        assertEquals("agy", DriverKeys.profileKey(" Antigravity-CLI "))
        assertEquals("agy", DriverKeys.profileKey("antigravity"))
        assertEquals("agy", DriverKeys.profileKey("agy"))
        assertEquals("agy", DriverKeys.profileKey("agy-cli"))
        assertEquals("codex", DriverKeys.profileKey("codex-cli"))
        assertEquals("codex", DriverKeys.profileKey(" CODEX "))
        assertNull(DriverKeys.profileKey(null))
        assertNull(DriverKeys.profileKey(""))
        assertNull(DriverKeys.profileKey("   "))
        // 幂等：已经归一过的键再走一遍不变。
        val once = DriverKeys.profileKey("antigravity-cli")
        assertEquals(once, DriverKeys.profileKey(once))
    }

    @Test
    fun cliDriverIdFoldsTheAliasAfterStrippingTheSuffix() {
        // `antigravity-cli` 是「别名 + 后缀」叠加写法：先剥后缀再归一，否则两步各做一半
        // 会得到 `antigravity-cli`（别名没生效）或 `antigravity`（后缀没回到 agy）。
        assertEquals("agy-cli", DriverKeys.cliDriverId("antigravity-cli"))
        assertEquals("agy-cli", DriverKeys.cliDriverId("  Antigravity-CLI  "))
        assertEquals("agy-cli", DriverKeys.cliDriverId("antigravity"))
        assertEquals("agy-cli", DriverKeys.cliDriverId("agy"))
        assertEquals("codex-cli", DriverKeys.cliDriverId("codex-cli"))
        assertEquals("codex-cli", DriverKeys.cliDriverId("codex"))
    }

    @Test
    fun aliasesReproduceTheFourHistoricMatchRules() {
        // 规则 1/2：键本身、键 + `-cli`（去后缀再拼与前者同形时自然去重）。
        assertEquals(linkedSetOf("codex", "codex-cli"), DriverKeys.driverIdAliases("codex"))
        // 规则 3：`antigravity` 额外映射 `agy-cli`。
        assertEquals(
            linkedSetOf("antigravity", "antigravity-cli", "agy-cli"),
            DriverKeys.driverIdAliases("antigravity"),
        )
        // 规则 4：已经带后缀的写法，去后缀再拼会回到自身；`key + "-cli"` 仍按原样展开。
        assertEquals(linkedSetOf("codex-cli", "codex-cli-cli"), DriverKeys.driverIdAliases("codex-cli"))
        // 空键 = 空集（调用方据此提前返回 null，而不是拿空串去撞第一个驱动）。
        assertTrue(DriverKeys.driverIdAliases(null).isEmpty())
        assertTrue(DriverKeys.driverIdAliases("  ").isEmpty())
    }

    @Test
    fun profileKeyFoldsAliasAndSuffixInEitherOrder() {
        // 两条规则叠加：带 `-cli` 的别名写法必须与裸别名落到同一个档案键。
        assertEquals("agy", DriverKeys.profileKey("antigravity"))
        assertEquals("agy", DriverKeys.profileKey("  Antigravity  "))
        assertEquals("agy", DriverKeys.profileKey("antigravity-cli"))
        assertEquals("agy", DriverKeys.profileKey(" Antigravity-CLI "))
        assertEquals("agy", DriverKeys.profileKey("agy-cli"))
        assertEquals("agy", DriverKeys.profileKey("agy"))
        assertEquals("codex", DriverKeys.profileKey("codex-cli"))
        assertEquals("codex", DriverKeys.profileKey(" CODEX "))
        assertNull(DriverKeys.profileKey(null))
        assertNull(DriverKeys.profileKey(""))
        assertNull(DriverKeys.profileKey("   "))
    }

    @Test
    fun profileKeyIsIdempotent() {
        listOf("antigravity", "antigravity-cli", "agy", "agy-cli", "codex-cli", "claude").forEach { raw ->
            val once = DriverKeys.profileKey(raw)
            assertEquals(once, DriverKeys.profileKey(once), "档案键再归一一次必须不变：$raw")
        }
    }

    @Test
    fun cliDriverIdNormalizesTheAliasBeforeAppendingTheSuffix() {
        assertEquals("agy-cli", DriverKeys.cliDriverId("antigravity-cli"))
        assertEquals("agy-cli", DriverKeys.cliDriverId(" Antigravity-cli "))
        assertEquals("agy-cli", DriverKeys.cliDriverId("agy"))
        assertEquals("codex-cli", DriverKeys.cliDriverId("codex-cli"))
        assertEquals("codex-cli", DriverKeys.cliDriverId("codex"))
    }

    @Test
    fun registeredDriverIdIsAlwaysAddressableByTheSameRawKey() {
        // 「两种写法必须是同一个驱动」的可执行判据：注册 id 与可寻址集合不许可自相矛盾。
        listOf(
            "antigravity", "antigravity-cli", "agy", "agy-cli",
            "codex", "codex-cli", "claude", "claude-cli",
        ).forEach { raw ->
            assertTrue(
                DriverKeys.driverIdAliases(raw).contains(DriverKeys.cliDriverId(raw)),
                "注册 id 不在可寻址集合里：$raw → ${DriverKeys.cliDriverId(raw)}",
            )
        }
        assertTrue(DriverKeys.matchesDriverId("antigravity-cli", "agy-cli"))
    }

    @Test
    fun matchesDriverIdUsesTheAliasSetOnly() {
        assertTrue(DriverKeys.matchesDriverId("codex", "codex"))
        assertTrue(DriverKeys.matchesDriverId("codex", "codex-cli"))
        assertTrue(DriverKeys.matchesDriverId("antigravity", "agy-cli"))
        assertTrue(DriverKeys.matchesDriverId("agy", "agy-cli"))
        assertFalse(DriverKeys.matchesDriverId("codex", "claude-cli"))
        assertFalse(DriverKeys.matchesDriverId("codex", "native"))
        assertFalse(DriverKeys.matchesDriverId("", "native"))
        // 驱动 id 不做二次归一：注入一个不合约定的大写 id 必须判不匹配（否则约定永远不被发现）。
        assertFalse(DriverKeys.matchesDriverId("codex", "CODEX-CLI"))
    }
}
