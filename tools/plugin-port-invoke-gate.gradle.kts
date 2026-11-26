// SPDX-License-Identifier: GPL-3.0-only
//
// 插件→宿主 port-invoke 往返契约单一源门禁（P3-FOUNDATION 契约层）。
// 由根 build.gradle.kts 通过 apply(from = "tools/plugin-port-invoke-gate.gradle.kts") 引入：
//
//   :pluginPortInvokeGate          spec 结构/取值域 + spec↔typed 文档字段集对拍（缺输入即红）
//   :pluginPortInvokeGateSelfTest  量具自检：56 条已知坏输入必须逐条报红
//
// 真源 agent-contract/plugin-port-invoke-spec.json；实现 tools/plugin-port-invoke-gate.py。
// 与 bot-contract-gate.gradle.kts 同形态：
// 门禁只校验仓库内容，不读会话状态、不放宽断言。工作目录 = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val pluginPortInvokeRepoRoot: File = project.projectDir
val pluginPortInvokePython: String = (project.findProperty("pluginPortInvokePython") as? String) ?: "python3"

fun runPluginPortInvokeTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/plugin-port-invoke-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}（脚本与门禁必须成对提交）")
    val cmd = listOf(pluginPortInvokePython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val p = ProcessBuilder(cmd).directory(pluginPortInvokeRepoRoot).redirectErrorStream(true).start()
    p.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return p.waitFor()
}

tasks.register("pluginPortInvokeGate") {
    group = "verification"
    description = "插件→宿主 port-invoke 往返契约：spec 唯一真源结构与取值域 + 与 typed 文档字段集对拍"
    doLast {
        if (runPluginPortInvokeTool("--check", "--root", ".") != 0) {
            throw GradleException(
                "pluginPortInvokeGate 未通过：spec 结构/取值域非法，或 plugin-port-invoke-types.md 字段集与 spec 不一致。" +
                    "改契约只改 agent-contract/plugin-port-invoke-spec.json + 同步 typed 文档对拍块，" +
                    "接新插件/新只读端口只改 manifest ports，不许另立取值域。"
            )
        }
    }
}

tasks.register("pluginPortInvokeGateSelfTest") {
    group = "verification"
    description = "量具自检：缺输入 / 缺字段 / 坏 JSON / ok 非布尔 / 缺 error 分支 / 野错误码 / argv-env 夹带 / 超时非正 / callId 缺失 / 版本漂移逐条报红"
    doLast {
        if (runPluginPortInvokeTool("--self-test") != 0) {
            throw GradleException("pluginPortInvokeGateSelfTest 失败 —— 门禁本身不可信，不许放行")
        }
    }
}
