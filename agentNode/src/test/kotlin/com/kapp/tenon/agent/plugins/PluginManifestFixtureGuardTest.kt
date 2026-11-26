// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.agent.drivers.CliDriverSpecs
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.testsupport.GuardSourceScan
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 构建期门禁 ↔ 运行期注册的反向守卫（bot 化第一步）。
 *
 * Python `tools/plugin-manifest-gate.py` 在构建期认可一批 manifest；本测试用**同一批
 * 真实文件**喂给 Kotlin 的 [PluginRegistration.parse]，断言 `Accepted`。任何「门禁绿、
 * 注册红」的清单漂移都会在这里变红 —— 而不是等真插件注册时才以 400 的形式暴露。
 *
 * 覆盖两处扫描根，与 Python 门禁的 `SCAN_GLOBS` 对齐：
 *  - `tools/fixtures/plugin-manifest-gate/` 下每个 `valid-<name>/manifest.json`（声明 provider 的 bot 样例）；
 *  - `examples/plugins/**/manifest.json`（不写 provider 的旧清单，向后兼容）。
 *
 * 空集合一律判红：遍历不存在的目录 / 0 份夹具得到「没有 offender」是假绿。
 */
class PluginManifestFixtureGuardTest {

    private val json = Json { ignoreUnknownKeys = false }

    private fun validFixtures(): List<File> {
        val root = GuardSourceScan.resolveDir("tools/fixtures/plugin-manifest-gate")
        val files = root.listFiles().orEmpty()
            .filter { it.isDirectory && it.name.startsWith("valid-") }
            .map { File(it, "manifest.json") }
            .filter { it.isFile }
        assertTrue(files.isNotEmpty(), "valid-* manifest 夹具 0 份：空集合通过是假绿")
        return files.sortedBy { it.path }
    }

    private fun exampleManifests(): List<File> {
        val root = GuardSourceScan.resolveDir("examples/plugins")
        val files = root.walkTopDown().filter { it.isFile && it.name == "manifest.json" }.toList()
        assertTrue(files.isNotEmpty(), "examples/plugins 下 0 份 manifest：空集合通过是假绿")
        return files.sortedBy { it.path }
    }

    private fun assertAccepted(file: File) {
        val element = json.parseToJsonElement(file.readText())
        val verdict = PluginRegistration.parse(element, hostNodeId = newId())
        assertTrue(
            verdict is PluginRegistration.Verdict.Accepted,
            "构建期门禁认可的清单必须能被 Kotlin 运行时注册；${file.path} 被拒：" +
                if (verdict is PluginRegistration.Verdict.Rejected) "${verdict.error}: ${verdict.message}" else "unknown verdict",
        )
    }

    @Test
    fun gateApprovedValidFixturesAreAcceptedByKotlinRegistration() {
        val files = validFixtures()
        files.forEach(::assertAccepted)
        // 保证 provider 这条路真的被走到：全是「无 provider 的旧清单」的话，本测试
        // 对 provider.driver 的漂移就是假绿。
        val withProvider = files.count { f ->
            json.parseToJsonElement(f.readText()).toString().contains("\"provider\"")
        }
        assertTrue(withProvider > 0, "valid-* 夹具里没有任何 provider 声明：driver 引用路径没被覆盖")
    }

    @Test
    fun legacyManifestsWithoutProviderStayBackwardCompatible() {
        val files = exampleManifests()
        files.forEach(::assertAccepted)
        val withoutProvider = files.count { f ->
            !json.parseToJsonElement(f.readText()).toString().contains("\"provider\"")
        }
        assertTrue(withoutProvider > 0, "examples/plugins 里没有无 provider 的旧清单：向后兼容没被覆盖")
    }

    @Test
    fun providerDriverOutsideDriverSpecsIsRejectedAtRegistration() {
        val manifest = buildJsonObject {
            put("pluginId", "ghost-driver-bot")
            put("name", "Ghost Driver Bot")
            put("type", "single")
            put("leader", buildJsonObject {
                put("agentId", "ghost-driver-bot")
                put("name", "Ghost Driver Bot")
                put("role", "bot")
            })
            put("provider", buildJsonObject { put("driver", "ghost-driver-key") })
        }
        val verdict = PluginRegistration.parse(manifest, hostNodeId = newId())
        val rejected = verdict as? PluginRegistration.Verdict.Rejected
            ?: error("野 driver key 必须被拒，实际：$verdict")
        assertEquals("unknown-driver", rejected.error)
        CliDriverSpecs.keys.forEach { key -> assertTrue(key in rejected.message, "错误信息应列出真源 key $key") }
    }

    @Test
    fun providerDeclaredWithoutDriverIsRejectedAtRegistration() {
        val manifest = buildJsonObject {
            put("pluginId", "no-driver-bot")
            put("name", "No Driver Bot")
            put("leader", buildJsonObject {
                put("agentId", "no-driver-bot")
                put("name", "No Driver Bot")
                put("role", "bot")
            })
            put("provider", buildJsonObject { put("model", "opus") })
        }
        val verdict = PluginRegistration.parse(manifest, hostNodeId = newId())
        val rejected = verdict as? PluginRegistration.Verdict.Rejected
            ?: error("provider 存在但 driver 缺失必须被拒，实际：$verdict")
        assertEquals("missing-driver", rejected.error)
    }

    @Test
    fun providerDriverDomainComesFromDriverSpecsSingleSource() {
        val live = GuardSourceScan.stripComments(
            GuardSourceScan.read("agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginManifest.kt"),
        )
        assertTrue(
            "CliDriverSpecs.keys" in live,
            "provider.driver 的取值域必须来自 driver-specs.json 的运行期投影 CliDriverSpecs.keys，" +
                "不许在 Kotlin 另写一份 key 集",
        )
        assertFalse(
            "setOf(\"codex\"" in live,
            "生产源码里出现硬编码 driver key 集 = 第二份真相",
        )
    }
}
