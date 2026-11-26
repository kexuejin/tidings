// SPDX-License-Identifier: GPL-3.0-only
//
// P0-1：topic 进 GROUP_TEXT_KEYS 的协议门禁。协议改动要求两端同版本发布，
// 本门把「白名单 + 校验 + 两端对拍测试」钉成构建期判据，带反向自检。

import org.gradle.api.GradleException
import java.io.File

val topicRepoRoot: File = project.projectDir
val topicPython: String = (project.findProperty("topicPython") as? String) ?: "python3"

fun runTopicTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/topic-wire-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}")
    val cmd = listOf(topicPython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val p = ProcessBuilder(cmd).directory(topicRepoRoot).redirectErrorStream(true).start()
    p.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return p.waitFor()
}

tasks.register("topicWireGate") {
    group = "verification"
    description = "协议门禁：topic 必须在 GROUP_TEXT_KEYS，且有两端对拍测试"
    doLast {
        if (runTopicTool("--check", "--root", ".") != 0) {
            throw GradleException("topicWireGate 未通过：带 topic 的帧会被对端整帧拒收（两端需同版本）")
        }
    }
}

tasks.register("topicWireGateSelfTest") {
    group = "verification"
    description = "量具自检：删白名单 topic / 去 # 校验 / 缺对拍测试必须报红"
    doLast {
        if (runTopicTool("--self-test") != 0) throw GradleException("topicWireGate 量具自检失败")
    }
}
