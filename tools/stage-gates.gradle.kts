// SPDX-License-Identifier: GPL-3.0-only
//
// 三个防假绿门禁（stage-gates §6.2 / FINAL-PLAN §4 S8）。
//
// 由根 build.gradle.kts 通过 `apply(from = "tools/stage-gates.gradle.kts")` 引入：
//
//   :receivePersistenceGate  真机落库：messages.log 的 at 列 + 同一 id + 取值域全遍历
//   :wcagContrastGate        按 token×字号×背景算 WCAG 比值，小字 <4.5:1 判红
//   :inputCompletenessGate   声明过的输入 count=0 必须 error（不是「0 张互异」空过）
//   :stageGateSelfTest       三把量具的反向用例自检（坏注入必须逐条报红）
//
// 共同纪律（stage-gates §1 五道闸）：每把门都带反向用例；缺输入 = 没验到，不是通过；
// 量具读不到就先修量具，不许把「没验到」写成绿。证据在 design/runtime-evidence/（文字入库）。

import org.gradle.api.GradleException
import java.io.File

val stageGateRepoRoot: File = project.projectDir
val stageGatePython: String = (project.findProperty("stageGatePython") as? String) ?: "python3"

fun runStageGateTool(script: String, vararg args: String): Int {
    val scriptFile = File(project.projectDir, "tools/$script")
    if (!scriptFile.isFile) {
        throw GradleException("门禁工具不存在：${scriptFile.path}（门禁脚本与工具必须成对提交）")
    }
    val cmd = listOf(stageGatePython, scriptFile.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}  (cwd=${stageGateRepoRoot.path})")
    val proc = ProcessBuilder(cmd)
        .directory(stageGateRepoRoot)
        .redirectErrorStream(true)
        .start()
    val output = proc.inputStream.bufferedReader().readText()
    if (output.isNotBlank()) {
        output.trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    }
    return proc.waitFor()
}

tasks.register("receivePersistenceGate") {
    group = "verification"
    description = "接收侧落库门：真机 at 列 + 同一 id 双向命中 + 协议取值域全遍历"
    doLast {
        logger.lifecycle("防假绿门禁 · 接收侧落库")
        val code = runStageGateTool("receive-persistence-gate.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "receivePersistenceGate 未通过（退出码 $code）：at 缺失 / 同 id 只有一侧 / " +
                    "取值域漏遍历或出现域外值。逐条原因见上方输出；先修被测对象，不要放宽断言。"
            )
        }
    }
}

tasks.register("wcagContrastGate") {
    group = "verification"
    description = "WCAG 对比度门：token×字号×背景算比值，小字 <4.5:1 判红，3.41:1 回归用例常驻"
    doLast {
        logger.lifecycle("防假绿门禁 · WCAG 文字对比度")
        val code = runStageGateTool("wcag-contrast-gate.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "wcagContrastGate 未通过（退出码 $code）：小字对比度 <4.5:1，或回归用例不再判红" +
                    "（量具变钝）。颜色只在 design/design-spec.json 定义一次，改那里不要改账本里的字面量。"
            )
        }
    }
}

tasks.register("inputCompletenessGate") {
    group = "verification"
    description = "0 即失败输入完备门：声明过的截图/设计稿/台账输入为空即 error"
    doLast {
        logger.lifecycle("防假绿门禁 · 输入完备（0 即失败）")
        val code = runStageGateTool("input-completeness-gate.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "inputCompletenessGate 未通过（退出码 $code）：输入为 0 不是『0 项互异』通过。" +
                    "补齐前置输入；确属本次豁免要显式传 --allow-empty，由人担责。"
            )
        }
    }
}

tasks.register("stageGateSelfTest") {
    group = "verification"
    description = "三把防假绿量具自检：at/同 id/值域、3.41:1 回归、0 输入，坏注入必须逐条报红"
    doLast {
        logger.lifecycle("防假绿门禁 · 量具自检")
        var failures = 0
        for (script in listOf("receive-persistence-gate.py", "wcag-contrast-gate.py",
                              "input-completeness-gate.py")) {
            if (runStageGateTool(script, "--self-test") != 0) failures++
        }
        if (failures > 0) throw GradleException("防假绿量具自检失败 $failures 项 —— 门禁本身不可信")
    }
}
