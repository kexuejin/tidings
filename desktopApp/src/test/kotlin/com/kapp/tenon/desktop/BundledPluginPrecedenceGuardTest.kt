// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop

import com.kapp.tenon.desktop.testutil.RepoSource
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * 「内置插件脚本随包发布、且启动时优先于数据目录旧副本」的源码守卫。
 *
 * 真机现场（2026-11-29）：重建桌面宿主后，bot-host 只从数据目录 `plugins/` 找到
 * 08:37 的旧脚本，仓库里已修的 TeamBot 代码没生效，但界面上插件仍显示 online ——
 * 这正是「发送侧/界面一切正常、实际跑的是旧代码」的静默失配，等于用旧代码验新修复。
 *
 * 两件事都要守：
 * 1. 构建脚本把仓库根 `plugins/` 复制进 `Contents/app/plugins`；
 * 2. 运行时 searchDirs 里内置目录在数据目录**之前**（`discoverManifests` 是先到先得）。
 *
 * 任何一处被删，这条守卫都必须红 —— 不是"文件里出现过某标识符"那种假守卫。
 */
class BundledPluginPrecedenceGuardTest {

    private val buildScript: String by lazy {
        RepoSource.read("desktopApp/build.gradle.kts")
    }

    private val hosting: String by lazy {
        RepoSource.read("desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt")
    }

    @Test
    fun buildCopiesRepositoryPluginsIntoBundle() {
        assertTrue(
            "Contents/app/plugins" in buildScript,
            "构建脚本必须把仓库 plugins/ 复制进 Contents/app/plugins，" +
                "否则装包后只有数据目录里的旧副本可用",
        )
        assertTrue(
            "dir(\"plugins\")" in buildScript,
            "复制源必须是仓库根 plugins/（权威源），不能是数据目录",
        )
    }

    @Test
    fun buildCopiesSharedPackagesPluginsDependOn() {
        assertTrue(
            "Contents/app/packages" in buildScript,
            "agent-cli-mcp 以相对路径引用 packages/agent-cli-sdk，构建脚本必须把仓库 packages/ " +
                "复制进 Contents/app/packages，否则内置插件启动即 ERR_MODULE_NOT_FOUND",
        )
        assertTrue(
            "dir(\"packages\")" in buildScript,
            "共享包的复制源必须是仓库根 packages/",
        )
    }

    @Test
    fun bundledPluginsPrecedeDataDirectoryAtRuntime() {
        // 锚定到实际 add 语句，而不是变量名首次出现的位置 —— 否则调换 add 顺序后
        // 守卫仍绿，就成了永远为真的假守卫。
        val bundledAdd = hosting.indexOf("add(bundledPlugins.toPath())")
        val dataDirAdd = hosting.indexOf("add(botHostDataDir.resolve(\"plugins\"))")
        assertTrue(bundledAdd >= 0, "运行时必须把内置插件目录加入 searchDirs")
        assertTrue(dataDirAdd >= 0, "运行时仍须保留数据目录（通过 UI 安装的插件在这里）")
        assertTrue(
            bundledAdd < dataDirAdd,
            "内置插件目录的 add 必须排在数据目录之前：discoverManifests 是先到先得，" +
                "顺序反了会让重建后的宿主继续跑数据目录里的旧脚本",
        )
    }
}
