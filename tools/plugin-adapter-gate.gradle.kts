// SPDX-License-Identifier: GPL-3.0-only
//
// 「任意 CLI → 插件」可复制模板门禁（Plugin-First P1）。
// 由根 build.gradle.kts 通过 apply(from = "tools/plugin-adapter-gate.gradle.kts") 引入：
//
//   :pluginAdapterGate          模板齐备 + 配置 schema + driver 引用 + manifest 一致 +
//                               adapter 活代码无工具专属硬编码 + 至少两份不同工具配置
//   :pluginAdapterGateSelfTest  量具自检：野 driver / 缺字段 / 硬编码工具名 /
//                               第二份配置指向不存在的工具 / 缺模板 / 缺配置 逐条报红
//
// 真源：examples/plugins/adapter-template/config.schema.json（配置 schema）、
//       agent-contract/driver-specs.json（driver key 集）。
// 实现 tools/plugin-adapter-gate.py；缺配置/缺模板 = 红，不 SKIP。
// 工作目录 = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val adapterGateRepoRoot: File = project.projectDir
val adapterGatePython: String = (project.findProperty("adapterGatePython") as? String) ?: "python3"

fun runPluginAdapterTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/plugin-adapter-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}（脚本与门禁必须成对提交）")
    val cmd = listOf(adapterGatePython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val proc = ProcessBuilder(cmd).directory(adapterGateRepoRoot).redirectErrorStream(true).start()
    proc.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return proc.waitFor()
}

tasks.register("pluginAdapterGate") {
    group = "verification"
    description = "CLI→插件模板门禁：模板齐备 + 配置 schema + driver 引用 + adapter 无工具硬编码"
    doLast {
        if (runPluginAdapterTool("--check", "--root", ".") != 0) {
            throw GradleException(
                "pluginAdapterGate 未通过：模板缺文件 / 配置非法 / provider.driver 不是真源引用 / " +
                    "adapter 夹带工具名硬编码 / 少于两份不同工具配置。详见上方逐条输出。"
            )
        }
    }
}

tasks.register("pluginAdapterGateSelfTest") {
    group = "verification"
    description = "量具自检：野 driver / 缺字段 / 硬编码工具名 / 野 CLI / 缺模板 / 缺配置逐条报红"
    doLast {
        if (runPluginAdapterTool("--self-test") != 0) {
            throw GradleException("pluginAdapterGateSelfTest 失败 —— 门禁本身不可信，不许放行")
        }
    }
}
