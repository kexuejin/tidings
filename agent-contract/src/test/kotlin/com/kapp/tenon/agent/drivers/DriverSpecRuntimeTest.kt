// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 运行期真源消费的回归钉子：删掉孤儿生成物后，七家 argv/探针/网络策略仍逐项可读。 */
class DriverSpecRuntimeTest {

    @Test
    fun sevenDriversAreLoadedFromTheRuntimeResource() {
        val expected = listOf("codex", "claude", "agy", "opencode", "dsh", "codebuddy", "zcode")
        assertEquals(expected, CliDriverSpecs.keys.toList())
        assertEquals(7, CliDriverSpecs.builtins.size)
        assertEquals(expected.toSet(), CliDriverSpecs.byKey.keys)
    }

    @Test
    fun argvAndProbeDeclarationsSurviveTheGeneratedTableDeletion() {
        val codex = CliDriverSpecs.argvOf("codex-cli")
        assertNotNull(codex)
        assertEquals("exec", codex.plain.first())
        assertTrue(codex.plain.contains("\${prompt}"))
        assertEquals(CliDriverSpecs.ModelProbeKind.LIST, CliDriverSpecs.modelProbeOf("codex")?.kind)
        assertEquals("codex-json", CliDriverSpecs.modelProbeOf("codex")?.parser)

        val dsh = CliDriverSpecs.argvOf("dsh")
        assertNotNull(dsh)
        assertEquals("\${patch}", dsh.plain.first())
        assertNotNull(dsh.resumePlain, "dsh 有续跑模板")
        assertEquals(
            CliDriverSpecs.ModelMechanism.CONFIG_PATCH,
            CliDriverSpecs.byKey.getValue("dsh").effectiveModelMechanism,
        )
        assertNotNull(CliDriverSpecs.modelProbeOf("dsh")?.catalogSource)

        assertNull(CliDriverSpecs.argvOf("not-a-driver"))
        assertEquals(CliDriverSpecs.NetworkPolicy.OPEN, CliDriverSpecs.networkPolicyOf("zcode-cli"))
        assertEquals(2, CliDriverSpecs.launch.nodeExtensions.size)
        assertTrue(CliDriverSpecs.sandboxHomeLinks.contains(".dsh"))
        assertEquals(600_000L, CliDriverSpecs.probeLimits.modelCatalogTtlMs)
    }

    @Test
    fun authProbeSpecsAreReadFromTheSameSingleSource() {
        val codexAuth = CliDriverSpecs.authProbeOf("codex")
        assertNotNull(codexAuth)
        assertEquals(CliDriverSpecs.AuthProbeKind.CLI_CMD, codexAuth.kind)
        assertTrue(codexAuth.signals.isNotEmpty())
        assertTrue(codexAuth.golden.isNotEmpty())
        assertEquals(CliDriverSpecs.AuthProbeKind.NONE, CliDriverSpecs.authProbeOf("zcode")?.kind)
    }
}
