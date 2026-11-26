// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream

/**
 * 插件安装结果。
 */
sealed interface PluginInstallResult {
    data class Success(val pluginId: String, val pluginDir: File, val manifest: PluginManifest) : PluginInstallResult
    data class Failure(val error: String, val message: String) : PluginInstallResult
}

/**
 * 插件安装与卸载器（P2-Step4 插件管理）：
 * 负责从 ZIP 包或目录中安全导入插件，实施 Zip Slip 防路径穿透校验，并放置到 plugins 目录。
 *
 * ## 安全红线
 * 1. 严格防御 Zip Slip 漏洞：解压文件规范化绝对路径必须受限于临时解压根目录内部；
 * 2. 严格校验 manifest.json：必须存在且 pluginId 必须符合字符集白名单；
 * 3. 目标目录强制以 pluginId 命名，避免目录名与清单身份不符导致的对账问题。
 */
object PluginInstaller {

    private const val MANIFEST_FILE_NAME = "manifest.json"

    fun installFromZip(zipFile: File, pluginsDir: File): PluginInstallResult {
        if (!zipFile.isFile) {
            return PluginInstallResult.Failure("file-not-found", "Zip file does not exist: ${zipFile.absolutePath}")
        }
        val tempExtractDir = File.createTempFile("tenon-plugin-extract-", "").let { f ->
            f.delete()
            f.mkdirs()
            f
        }

        try {
            // 1. 安全解压并拦截 Zip Slip
            safeExtractZip(zipFile, tempExtractDir)

            // 2. 定位并解析 manifest.json
            val sourcePluginDir = findPluginSourceDir(tempExtractDir)
                ?: return PluginInstallResult.Failure("missing-manifest", "No $MANIFEST_FILE_NAME found in plugin archive")

            val manifestFile = File(sourcePluginDir, MANIFEST_FILE_NAME)
            val manifest = try {
                PluginManifestJson.parse(manifestFile.readText())
            } catch (t: Throwable) {
                return PluginInstallResult.Failure("bad-manifest", "Failed to parse $MANIFEST_FILE_NAME: ${t.message}")
            }

            // 3. 清单与字符集校验
            val validationError = PluginRegistration.validate(manifest)
            if (validationError != null) {
                return PluginInstallResult.Failure(validationError.error, validationError.message)
            }

            // 4. 移动至目标插件目录 plugins/<pluginId>/
            if (!pluginsDir.exists()) {
                pluginsDir.mkdirs()
            }
            val targetDir = File(pluginsDir, manifest.pluginId)
            // 重装删旧目录：旧目录来自不可信插件，可能含指向宿主 HOME 的软链。
            // 不先看 exists()：断链软链 exists() 为 false，但 copyRecursively 仍会撞上它；
            // deleteSafely 自己用 NOFOLLOW 判存并删断链本体。
            deleteSafely(targetDir)

            val moved = copyRecursively(sourcePluginDir, targetDir)
            if (!moved) {
                return PluginInstallResult.Failure("install-failed", "Failed to copy plugin into ${targetDir.absolutePath}")
            }

            return PluginInstallResult.Success(manifest.pluginId, targetDir, manifest)
        } catch (s: SecurityException) {
            return PluginInstallResult.Failure("security-violation", s.message ?: "Security violation")
        } catch (e: Exception) {
            return PluginInstallResult.Failure("io-error", e.message ?: "Extraction failed")
        } finally {
            // 临时解压目录同样按禁令清理：它虽由本方法创建，内容却来自不可信 ZIP。
            // 不寄希望于「这里不会有软链」——递归删除一律不跟随链接，三处同一个范式。
            deleteSafely(tempExtractDir)
        }
    }

    fun uninstallPlugin(pluginId: String, pluginsDir: File): Boolean {
        if (!PluginRegistration.PLUGIN_ID_PATTERN.matches(pluginId)) {
            return false
        }
        val targetDir = File(pluginsDir, pluginId)
        if (!targetDir.isDirectory) {
            return false
        }
        return deleteSafely(targetDir)
    }

    fun listInstalled(pluginsDir: File): List<PluginManifest> {
        if (!pluginsDir.isDirectory) return emptyList()
        return pluginsDir.listFiles { f -> f.isDirectory }
            ?.mapNotNull { dir ->
                val manifestFile = File(dir, MANIFEST_FILE_NAME)
                if (manifestFile.isFile) {
                    runCatching { PluginManifestJson.parse(manifestFile.readText()) }.getOrNull()
                } else null
            }
            ?.sortedBy { it.pluginId }
            ?: emptyList()
    }

    /**
     * AGENTS §2.8 血泪禁令的同款安全删除：插件目录与临时目录都来自不可信产物，
     * 标准库 deleteRecursively() 会沿目录软链下钻、逐个 unlink 宿主真实 HOME 的文件。
     *
     * 范式与 WorktreeSandboxExecutor.deleteArtifactsSafely() 一致：
     * - 不传 FOLLOW_LINKS 的 walkFileTree 扫**整棵树**（不是只摘顶层软链的白名单）；
     * - 链接本体当文件在 visitFile 里 deleteIfExists，遍历不下钻；
     * - visitFileFailed 尽力删、不中断；postVisitDirectory 逐层删空目录；
     * - 末尾只对**根**再做一次 deleteIfExists，绝不退回递归删除。
     *
     * 为什么就地复用而不是提共享工具：范式住在 WorktreeSandboxExecutor 的
     * companion object 里，绑定沙箱语境且由它自己的反向测试直接调用；提到公共 util
     * 要同时改沙箱生产码与那两条反向钉，波及面大于本次修复。这里三处清理共用
     * 同一个 helper，反向测试直接打这个 helper，等于三处同钉。
     */
    internal fun deleteSafely(target: File): Boolean {
        val root = target.toPath()
        if (!Files.exists(root, LinkOption.NOFOLLOW_LINKS)) return false
        try {
            Files.walkFileTree(
                root,
                object : SimpleFileVisitor<Path>() {
                    override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                        runCatching { Files.deleteIfExists(file) }
                        return FileVisitResult.CONTINUE
                    }

                    override fun visitFileFailed(file: Path, exc: IOException): FileVisitResult {
                        // 读不了（权限/竞态）也要尽力删；删不掉继续，不中断整棵树。
                        runCatching { Files.deleteIfExists(file) }
                        return FileVisitResult.CONTINUE
                    }

                    override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                        runCatching { Files.deleteIfExists(dir) }
                        return FileVisitResult.CONTINUE
                    }
                },
            )
        } catch (_: IOException) {
            // 遍历半途失败：下面只对根做一次 NOFOLLOW 删除，不重试递归。
        }
        runCatching { Files.deleteIfExists(root) }
        // 删干净才算成功；根仍在（有删不掉的残留）就如实报失败，不假绿。
        return !Files.exists(root, LinkOption.NOFOLLOW_LINKS)
    }

    private fun safeExtractZip(zipFile: File, destinationDir: File) {
        val destCanonicalPath = destinationDir.canonicalPath
        ZipInputStream(FileInputStream(zipFile)).use { zis ->
            var entry: ZipEntry? = zis.nextEntry
            while (entry != null) {
                val outFile = File(destinationDir, entry.name)
                val outCanonicalPath = outFile.canonicalPath

                // 防 Zip Slip 核心守卫
                if (!outCanonicalPath.startsWith(destCanonicalPath + File.separator) && outCanonicalPath != destCanonicalPath) {
                    throw SecurityException("Zip Slip path traversal blocked: ${entry.name}")
                }

                if (entry.isDirectory) {
                    outFile.mkdirs()
                } else {
                    outFile.parentFile?.mkdirs()
                    FileOutputStream(outFile).use { fos ->
                        zis.copyTo(fos)
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
    }

    private fun findPluginSourceDir(rootDir: File): File? {
        val directManifest = File(rootDir, MANIFEST_FILE_NAME)
        if (directManifest.isFile) return rootDir

        val subDirs = rootDir.listFiles { f -> f.isDirectory } ?: return null
        for (sub in subDirs) {
            val nestedManifest = File(sub, MANIFEST_FILE_NAME)
            if (nestedManifest.isFile) return sub
        }
        return null
    }

    private fun copyRecursively(src: File, dst: File): Boolean {
        return try {
            src.copyRecursively(dst, overwrite = true)
        } catch (_: IOException) {
            false
        }
    }
}
