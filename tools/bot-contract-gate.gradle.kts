// SPDX-License-Identifier: GPL-3.0-only
//
// IM bot 插件↔宿主 typed 契约单一源门禁。
// 由根 build.gradle.kts 通过 apply(from = "tools/bot-contract-gate.gradle.kts") 引入：
//
//   :botContractGate          spec 结构/取值域 + spec↔typed 文档字段集对拍（缺输入即红）
//   :botContractGateSelfTest  量具自检：缺字段 / 重复 id / 空交互 / 未知交互类型 / schema 缺失 /
//                             manifest 夹带宿主字段等坏输入必须逐条报红（50 条反向注入）
//
// 真源 agent-contract/bot-contract-spec.json；实现 tools/bot-contract-gate.py。
// 门禁只校验仓库内容，不读会话状态、不放宽断言。
// 这是 IM 内插件层的 NDJSON 协议（/v1/plugin/task），不是 Telegram 平台 Bot API。
// 工作目录 = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val botContractRepoRoot: File = project.projectDir
val botContractPython: String = (project.findProperty("botContractPython") as? String) ?: "python3"

fun runBotContractTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/bot-contract-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}（脚本与门禁必须成对提交）")
    val cmd = listOf(botContractPython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val p = ProcessBuilder(cmd).directory(botContractRepoRoot).redirectErrorStream(true).start()
    p.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return p.waitFor()
}

tasks.register("botContractGate") {
    group = "verification"
    description = "IM bot 插件↔宿主 typed 契约：spec 唯一真源结构与取值域 + 与 typed 文档字段集对拍"
    doLast {
        if (runBotContractTool("--check", "--root", ".") != 0) {
            throw GradleException(
                "botContractGate 未通过：spec 结构/取值域非法，或 bot-contract-types.md 字段集与 spec 不一致。" +
                    "改契约只改 agent-contract/bot-contract-spec.json + 同步 typed 文档对拍块，不许另立取值域。"
            )
        }
    }
}

tasks.register("botContractGateSelfTest") {
    group = "verification"
    description = "量具自检：缺输入 / 缺字段 / 空交互 / 重复 id / 未知交互 / schema 缺失 / manifest 夹带宿主字段逐条报红"
    doLast {
        if (runBotContractTool("--self-test") != 0) {
            throw GradleException("botContractGateSelfTest 失败 —— 门禁本身不可信，不许放行")
        }
    }
}
