// SPDX-License-Identifier: GPL-3.0-only
//
// 插件写范围声明单一源门禁（P3-FOUNDATION 第 4 步）。
// 由根 build.gradle.kts 通过 apply(from = "tools/plugin-write-scope-gate.gradle.kts") 引入：
//
//   :pluginWriteScopeGate          spec 结构/取值域 + spec↔typed 文档对拍 + 每插件 writeScope 声明
//   :pluginWriteScopeGateSelfTest  量具自检：缺声明 / 野路径 / 越权根等坏输入必须逐条报红
//
// 真源 agent-contract/plugin-write-scope-spec.json；实现 tools/plugin-write-scope-gate.py。
// 与 plugin-port-invoke 同纪律：门禁只校验仓库内容，不读会话状态、不放宽断言。工作目录 = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val pluginWriteScopeRepoRoot: File = project.projectDir
val pluginWriteScopePython: String = (project.findProperty("pluginWriteScopePython") as? String) ?: "python3"

fun runPluginWriteScopeTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/plugin-write-scope-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}（脚本与门禁必须成对提交）")
    val cmd = listOf(pluginWriteScopePython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val p = ProcessBuilder(cmd).directory(pluginWriteScopeRepoRoot).redirectErrorStream(true).start()
    p.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return p.waitFor()
}

tasks.register("pluginWriteScopeGate") {
    group = "verification"
    description = "插件写范围声明：spec 唯一真源结构与取值域 + typed 文档对拍 + 每插件 writeScope 声明（缺声明即红）"
    doLast {
        if (runPluginWriteScopeTool("--check", "--root", ".") != 0) {
            throw GradleException(
                "pluginWriteScopeGate 未通过：spec 结构/取值域非法，typed 文档字段集漂移，或某份 manifest 缺 writeScope / " +
                    "声明了野路径 / 越权 allowedRoots。改契约只改 agent-contract/plugin-write-scope-spec.json + " +
                    "同步 typed 文档对拍块，接新插件只改它自己的 manifest writeScope，不许另立取值域。"
            )
        }
    }
}

tasks.register("pluginWriteScopeGateSelfTest") {
    group = "verification"
    description = "量具自检：缺声明 / 野路径 / 父目录穿越 / 通配符 / 越权根 / 能力表假绿等坏输入逐条报红"
    doLast {
        if (runPluginWriteScopeTool("--self-test") != 0) {
            throw GradleException("pluginWriteScopeGateSelfTest 失败 —— 门禁本身不可信，不许放行")
        }
    }
}
