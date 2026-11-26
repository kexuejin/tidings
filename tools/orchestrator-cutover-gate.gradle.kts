// SPDX-License-Identifier: GPL-3.0-only
//
// 状态协调层切换门禁（阶段2）。由根 build.gradle.kts apply 引入：
//   :orchestratorCutoverGate       生产接缝的源码守卫（5 项，缺输入=没验到=红）
//   :orchestratorCutoverGateSelfTest 量具自检：坏输入逐条报红（挡"门禁在跑其实全放行"）
//
// 工作目录 = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val cutoverTool = File(project.projectDir, "tools/orchestrator-cutover-gate.py")

fun runCutoverTool(mode: String): Int {
    if (!cutoverTool.isFile) throw GradleException("门禁工具不存在：${cutoverTool.path}")
    val cmd = listOf("python3", cutoverTool.path, mode)
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val proc = ProcessBuilder(cmd)
        .directory(project.projectDir)
        .redirectErrorStream(true)
        .start()
    val output = proc.inputStream.bufferedReader().readText()
    output.trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return proc.waitFor()
}

tasks.register("orchestratorCutoverGate") {
    group = "verification"
    description = "状态协调层切换门禁：无 generation 兼容层/幂等键两处一致/文件 store 0600/LIVE 默认不可达/effect 有 receipt"
    doLast {
        when (val code = runCutoverTool("--check")) {
            0 -> logger.lifecycle("orchestratorCutoverGate: 生产接缝源码守卫 PASS")
            2 -> logger.lifecycle("orchestratorCutoverGate: SKIP — 守卫对象已消失，这不是通过（需用户签字决定退役或改指向）")
            else -> throw GradleException("orchestratorCutoverGate 失败（退出码 $code）")
        }
    }
}

tasks.register("orchestratorCutoverGateSelfTest") {
    group = "verification"
    description = "orchestratorCutoverGate 量具自检：坏输入逐条报红"
    doLast {
        val code = runCutoverTool("--self-test")
        if (code != 0) throw GradleException("orchestratorCutoverGateSelfTest 失败 —— 量具钝了（退出码 $code）")
    }
}
