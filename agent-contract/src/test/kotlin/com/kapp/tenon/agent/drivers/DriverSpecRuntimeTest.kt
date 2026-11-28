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
    fun suffixedAliasReadsTheSameDeclarationsAsTheBareKey() {
        // 运行期表按档案键索引：别名 + `-cli` 的写法必须与裸键读到同一份声明，
        // 否则 DriverModelFlags 认得出、行为面却落空（同模块两套结论）。
        val bareArgv = CliDriverSpecs.argvOf("agy")
        assertNotNull(bareArgv, "agy 的 argv 声明不能为空，否则这条是空对空")
        assertEquals(bareArgv, CliDriverSpecs.argvOf("agy-cli"))
        assertEquals(bareArgv, CliDriverSpecs.argvOf("antigravity-cli"))

        val codexEnv = CliDriverSpecs.envKeysOf("codex")
        assertTrue(codexEnv.isNotEmpty(), "codex 的凭证白名单不能为空，否则这条是空对空")
        assertEquals(codexEnv, CliDriverSpecs.envKeysOf("codex-cli"))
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
