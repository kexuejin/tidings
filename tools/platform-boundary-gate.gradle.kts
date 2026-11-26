// SPDX-License-Identifier: GPL-3.0-only
//
// 能力边界门禁（FINAL-PLAN §1 用户裁决 / §5 明确不做第一条）。
//
// 由根 build.gradle.kts 通过 `apply(from = "tools/platform-boundary-gate.gradle.kts")` 引入：
//
//   :platformBoundaryGate        扫 Rust 核心与基础能力层，出现 orchestration 概念即红
//   :platformBoundaryGateSelfTest 量具自检：注入假依赖变红、移除变绿、注释与良性词不误拒
//
// 判据单一来源 tools/platform-boundary-whitelist.json：baseCapabilities 写清允许进核心的
// 七类基础能力，deniedMarkers 写清禁止越界的标识。测试源码允许引用 orchestration 做装配守卫，
// 明确排除在扫描之外。缺判据 / 扫描根不存在 / 根目录 0 个源码文件一律 error（空集不是通过）。
//
// 工作目录 = project.projectDir = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val boundaryRepoRoot: File = project.projectDir
val boundaryPython: String = (project.findProperty("boundaryPython") as? String) ?: "python3"

fun runBoundaryTool(script: String, vararg args: String): Int {
    val scriptFile = File(project.projectDir, "tools/$script")
    if (!scriptFile.isFile) {
        throw GradleException("门禁工具不存在：${scriptFile.path}（门禁脚本与判据必须成对提交）")
    }
    val cmd = listOf(boundaryPython, scriptFile.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}  (cwd=${boundaryRepoRoot.path})")
    val proc = ProcessBuilder(cmd)
        .directory(boundaryRepoRoot)
        .redirectErrorStream(true)
        .start()
    val output = proc.inputStream.bufferedReader().readText()
    if (output.isNotBlank()) {
        output.trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    }
    return proc.waitFor()
}

tasks.register("platformBoundaryGate") {
    group = "verification"
    description = "能力边界：基础能力层不许出现工单编排/责任链/自愈循环/台账治理/规划推理"
    doLast {
        logger.lifecycle("能力边界门禁 · 基础能力 vs super-agent 插件")
        val code = runBoundaryTool("platform-boundary-gate.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "platformBoundaryGate 未通过（退出码 $code）：Rust 核心或基础能力层出现 " +
                    "orchestration 越界。智能体方案一律做插件；逐条位置见上方输出。"
            )
        }
    }
}

tasks.register("platformBoundaryGateSelfTest") {
    group = "verification"
    description = "能力边界量具自检：注入 orchestration 依赖必须红、移除必须绿、良性词不误拒"
    doLast {
        logger.lifecycle("能力边界 · 量具自检")
        val code = runBoundaryTool("platform-boundary-gate.py", "--self-test", "--root", ".")
        if (code != 0) throw GradleException("能力边界量具自检失败 $code —— 门禁本身不可信")
    }
}
