// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class PluginInstallerTest {

    private fun tempDir(): File {
        val dir = File.createTempFile("installer-test-", "").let { f ->
            f.delete()
            f.mkdirs()
            f
        }
        return dir
    }

    private fun createZip(zipFile: File, entries: Map<String, String>) {
        ZipOutputStream(FileOutputStream(zipFile)).use { zos ->
            for ((path, content) in entries) {
                zos.putNextEntry(ZipEntry(path))
                zos.write(content.toByteArray())
                zos.closeEntry()
            }
        }
    }

    @Test
    fun installValidZipWithRootManifest() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "my-tool.zip")
        try {
            val manifestJson = """
                {
                    "pluginId": "my-tool",
                    "name": "My Custom Tool",
                    "version": "1.0.0",
                    "type": "single",
                    "entrypoint": "python3 main.py",
                    "leader": {
                        "agentId": "my-tool",
                        "name": "My Tool",
                        "role": "worker"
                    }
                }
            """.trimIndent()

            createZip(zipFile, mapOf(
                "manifest.json" to manifestJson,
                "main.py" to "print('hello')",
            ))

            val result = PluginInstaller.installFromZip(zipFile, pluginsDir)
            val success = assertIs<PluginInstallResult.Success>(
                result,
                (result as? PluginInstallResult.Failure)?.let { "${it.error}: ${it.message}" },
            )
            assertEquals("my-tool", success.pluginId)

            val targetDir = File(pluginsDir, "my-tool")
            assertTrue(targetDir.isDirectory)
            assertTrue(File(targetDir, "manifest.json").isFile)
            assertTrue(File(targetDir, "main.py").isFile)
            assertEquals("print('hello')", File(targetDir, "main.py").readText())
        } finally {
            workDir.deleteRecursively()
        }
    }

    @Test
    fun installValidZipWithSubfolderManifest() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "archive.zip")
        try {
            val manifestJson = """
                {
                    "pluginId": "nested-tool",
                    "name": "Nested Tool",
                    "version": "2.0.0",
                    "leader": {
                        "agentId": "nested-tool",
                        "name": "Nested Tool",
                        "role": "worker"
                    }
                }
            """.trimIndent()

            createZip(zipFile, mapOf(
                "nested-tool/manifest.json" to manifestJson,
                "nested-tool/run.sh" to "echo 42",
            ))

            val result = PluginInstaller.installFromZip(zipFile, pluginsDir)
            val success = assertIs<PluginInstallResult.Success>(
                result,
                (result as? PluginInstallResult.Failure)?.let { "${it.error}: ${it.message}" },
            )
            assertEquals("nested-tool", success.pluginId)

            val targetDir = File(pluginsDir, "nested-tool")
            assertTrue(targetDir.isDirectory)
            assertTrue(File(targetDir, "manifest.json").isFile)
            assertTrue(File(targetDir, "run.sh").isFile)
        } finally {
            workDir.deleteRecursively()
        }
    }

    @Test
    fun zipSlipAttackIsBlocked() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "malicious.zip")
        try {
            createZip(zipFile, mapOf(
                "manifest.json" to """{"pluginId":"attack","name":"Attack"}""",
                "../../evil.sh" to "rm -rf /",
            ))

            val result = PluginInstaller.installFromZip(zipFile, pluginsDir)
            val failure = assertIs<PluginInstallResult.Failure>(result)
            assertEquals("security-violation", failure.error)
            assertTrue(failure.message.contains("Zip Slip"))

            // Verify nothing was written to plugins directory
            assertFalse(File(pluginsDir, "attack").exists())
        } finally {
            workDir.deleteRecursively()
        }
    }

    @Test
    fun invalidPluginIdInManifestIsRejected() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "invalid-id.zip")
        try {
            createZip(zipFile, mapOf(
                "manifest.json" to """{"pluginId":"Invalid_ID!","name":"Bad ID"}""",
            ))

            val result = PluginInstaller.installFromZip(zipFile, pluginsDir)
            val failure = assertIs<PluginInstallResult.Failure>(result)
            assertEquals("bad-plugin-id", failure.error)
            assertFalse(File(pluginsDir, "Invalid_ID!").exists())
        } finally {
            workDir.deleteRecursively()
        }
    }

    /** 严格解析（C4）：zip 里声明未知键的清单按 bad-manifest 拒装，不静默入库。 */
    @Test
    fun manifestWithUnknownKeyFailsInstall() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "unknown-key.zip")
        try {
            createZip(zipFile, mapOf(
                // permissions 自始至终不是本仓的合法键（triggers 自 C9 起已是合法键）。
                "manifest.json" to
                    """{"pluginId":"strict-plugin","name":"Strict","entrypoint":"python3 main.py","permissions":{"network":[]}}""",
            ))

            val result = PluginInstaller.installFromZip(zipFile, pluginsDir)
            val failure = assertIs<PluginInstallResult.Failure>(result)
            assertEquals("bad-manifest", failure.error)
            assertTrue(failure.message.contains("permissions"), "失败信息应点名未知键：" + failure.message)
            assertFalse(File(pluginsDir, "strict-plugin").exists(), "拒装的插件不许落盘")
        } finally {
            workDir.deleteRecursively()
        }
    }

    @Test
    fun uninstallRemovesDirectory() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        try {
            val installed = File(pluginsDir, "to-remove")
            installed.mkdirs()
            File(installed, "manifest.json").writeText("{}")

            assertTrue(installed.isDirectory)
            val removed = PluginInstaller.uninstallPlugin("to-remove", pluginsDir)
            assertTrue(removed)
            assertFalse(installed.exists())

            // Second uninstall returns false
            assertFalse(PluginInstaller.uninstallPlugin("to-remove", pluginsDir))
        } finally {
            workDir.deleteRecursively()
        }
    }

    @Test
    fun listInstalledReturnsValidManifests() {
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        try {
            assertTrue(PluginInstaller.listInstalled(pluginsDir).isEmpty())

            val p1 = File(pluginsDir, "p1")
            p1.mkdirs()
            File(p1, "manifest.json").writeText("""
                {
                    "pluginId": "p1",
                    "name": "Plugin One",
                    "version": "1.0.0",
                    "type": "single",
                    "leader": {"agentId": "p1", "name": "P1", "role": "worker"}
                }
            """.trimIndent())

            val p2 = File(pluginsDir, "p2")
            p2.mkdirs()
            File(p2, "manifest.json").writeText("invalid json")

            val list = PluginInstaller.listInstalled(pluginsDir)
            assertEquals(1, list.size)
            assertEquals("p1", list[0].pluginId)
            assertEquals("Plugin One", list[0].name)
        } finally {
            workDir.deleteRecursively()
        }
    }

    private fun fakeHostSecret(): Pair<File, File> {
        val host = tempDir()
        val secret = File(host, "host-secret.txt").apply { writeText("live_key") }
        return host to secret
    }

    /**
     * AGENTS §2.8 反向钉（卸载）：插件目录里的人造软链（顶层 + 二级目录）指向外部
     * host-secret 目录，卸载只许删软链本体，绝不下钻删宿主文件。
     * 旧实现 targetDir.deleteRecursively() 会沿这两条链接删掉 host-secret.txt。
     */
    @Test
    fun uninstallDoesNotFollowSymlinksIntoHostSecretDir() {
        val (fakeHost, secret) = fakeHostSecret()
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val installed = File(pluginsDir, "to-remove").apply { mkdirs() }
        val topLink = File(installed, "evil-top")
        val nestedLink = File(File(installed, "config").apply { mkdirs() }, "evil-nested")
        try {
            File(installed, "manifest.json").writeText("{}")
            Files.createSymbolicLink(topLink.toPath(), fakeHost.toPath())
            Files.createSymbolicLink(nestedLink.toPath(), fakeHost.toPath())

            assertTrue(PluginInstaller.uninstallPlugin("to-remove", pluginsDir))
            assertFalse(installed.exists(), "插件目录本身必须被清掉")
            assertFalse(Files.exists(topLink.toPath(), LinkOption.NOFOLLOW_LINKS), "顶层软链本体必须被删")
            assertFalse(Files.exists(nestedLink.toPath(), LinkOption.NOFOLLOW_LINKS), "二级目录软链本体也必须被删")
            assertTrue(fakeHost.exists(), "宿主目录必须存在")
            assertTrue(secret.isFile, "host-secret.txt 绝不能被软链下钻删除")
            assertEquals("live_key", secret.readText())
        } finally {
            // 夹具清理也要 NOFOLLOW：生产代码若回退成递归删除，这里不能替它把宿主文件删掉，
            // 否则反向钉会假绿。
            runCatching { Files.deleteIfExists(topLink.toPath()) }
            runCatching { Files.deleteIfExists(nestedLink.toPath()) }
            workDir.deleteRecursively()
            fakeHost.deleteRecursively()
        }
    }

    /**
     * AGENTS §2.8 反向钉（重装）：重装先删旧插件目录，旧目录里的软链不许下钻到
     * 外部 host-secret；软链本体被删、宿主文件存活、新包内容正常落盘。
     */
    @Test
    fun reinstallDoesNotFollowSymlinkIntoHostSecretDir() {
        val (fakeHost, secret) = fakeHostSecret()
        val workDir = tempDir()
        val pluginsDir = File(workDir, "plugins")
        val zipFile = File(workDir, "reinstall.zip")
        val targetDir = File(pluginsDir, "my-tool")
        val link = File(targetDir, "evil")
        val manifestJson = """
            {
                "pluginId": "my-tool",
                "name": "My Custom Tool",
                "version": "1.0.0",
                "type": "single",
                "entrypoint": "python3 main.py",
                "leader": {
                    "agentId": "my-tool",
                    "name": "My Tool",
                    "role": "worker"
                }
            }
        """.trimIndent()
        try {
            createZip(zipFile, mapOf("manifest.json" to manifestJson, "main.py" to "print('old')"))
            val first = PluginInstaller.installFromZip(zipFile, pluginsDir)
            assertIs<PluginInstallResult.Success>(first)
            Files.createSymbolicLink(link.toPath(), fakeHost.toPath())

            createZip(zipFile, mapOf("manifest.json" to manifestJson, "main.py" to "print('new')"))
            val again = PluginInstaller.installFromZip(zipFile, pluginsDir)
            assertIs<PluginInstallResult.Success>(again)

            assertFalse(Files.exists(link.toPath(), LinkOption.NOFOLLOW_LINKS), "旧目录软链本体必须被删")
            assertTrue(fakeHost.exists(), "宿主目录必须存在")
            assertTrue(secret.isFile, "host-secret.txt 绝不能被下钻删除")
            assertEquals("live_key", secret.readText())
            assertEquals("print('new')", File(targetDir, "main.py").readText(), "新包必须正常落盘")
        } finally {
            runCatching { Files.deleteIfExists(link.toPath()) }
            workDir.deleteRecursively()
            fakeHost.deleteRecursively()
        }
    }

    /**
     * AGENTS §2.8 反向钉（临时解压目录 / finally 清理）：finally 的临时路径由
     * File.createTempFile 在系统临时目录随机生成、测试无法注入软链，因此直接钉
     * 同一个 deleteSafely helper：把夹具伪装成临时解压目录，里面放顶层 + 嵌套软链。
     * 三处清理共用该 helper，源码守卫再钉住调用点，合起来覆盖 finally 那一处。
     */
    @Test
    fun tempCleanupHelperDoesNotFollowSymlinksIntoHostSecretDir() {
        val (fakeHost, secret) = fakeHostSecret()
        val fakeTempExtract = tempDir()
        val topLink = File(fakeTempExtract, "evil-top")
        val nestedLink = File(File(fakeTempExtract, "nested").apply { mkdirs() }, "evil-nested")
        try {
            File(fakeTempExtract, "payload.bin").writeText("untrusted")
            Files.createSymbolicLink(topLink.toPath(), fakeHost.toPath())
            Files.createSymbolicLink(nestedLink.toPath(), fakeHost.toPath())

            assertTrue(PluginInstaller.deleteSafely(fakeTempExtract), "临时目录必须被安全清空")
            assertFalse(fakeTempExtract.exists(), "临时目录本身必须被删")
            assertFalse(Files.exists(topLink.toPath(), LinkOption.NOFOLLOW_LINKS), "顶层软链本体必须被删")
            assertFalse(Files.exists(nestedLink.toPath(), LinkOption.NOFOLLOW_LINKS), "嵌套软链本体必须被删")
            assertTrue(secret.isFile, "host-secret.txt 绝不能被下钻删除")
            assertEquals("live_key", secret.readText())
        } finally {
            runCatching { Files.deleteIfExists(topLink.toPath()) }
            runCatching { Files.deleteIfExists(nestedLink.toPath()) }
            fakeTempExtract.deleteRecursively()
            fakeHost.deleteRecursively()
        }
    }

    /** 源码守卫：三处清理点全部走 deleteSafely，活代码里不许再出现递归删除。 */
    @Test
    fun installerHasNoRecursiveDeleteInLiveCode() {
        val live = GuardSourceScan.stripComments(
            GuardSourceScan.read("agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginInstaller.kt"),
        )
        assertFalse(
            "deleteRecursively" in live,
            "PluginInstaller 活代码里出现 deleteRecursively —— AGENTS §2.8 血泪禁令",
        )
        val calls = Regex("deleteSafely\\(").findAll(live).count() - 1 // 减掉 helper 定义那一次
        assertEquals(3, calls, "必须恰好三个清理点调用 deleteSafely（重装删旧 / finally 清临时 / 卸载删目标）")
        assertEquals(2, Regex("deleteSafely\\(targetDir\\)").findAll(live).count())
        assertEquals(1, Regex("deleteSafely\\(tempExtractDir\\)").findAll(live).count())
    }
}
