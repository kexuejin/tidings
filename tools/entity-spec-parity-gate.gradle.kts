// SPDX-License-Identifier: GPL-3.0-only
//
// ARCH-B：三栈实体/取值域单一源门禁（agent-contract/entity-spec.json）。
// 由根 build.gradle.kts 通过 apply(from = "tools/entity-spec-parity-gate.gradle.kts") 引入：
//
//   :entitySpecParityGate  真源与三栈投影逐项对拍（任一栈漂移即红）
//   :entitySpecSelfTest    量具自检：注入 spec 少值/重复 + Rust/TS/Kotlin 漂移必须报红
//
// 工作目录 = project.projectDir = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val entitySpecRepoRoot: File = project.projectDir
val entitySpecPython: String = (project.findProperty("entitySpecPython") as? String) ?: "python3"

fun runEntitySpecTool(vararg args: String): Int {
    val script = File(project.projectDir, "tools/entity-spec-parity-gate.py")
    if (!script.isFile) throw GradleException("门禁脚本缺失：${script.path}（脚本与门禁必须成对提交）")
    val cmd = listOf(entitySpecPython, script.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}")
    val p = ProcessBuilder(cmd).directory(entitySpecRepoRoot).redirectErrorStream(true).start()
    p.inputStream.bufferedReader().readText().trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    return p.waitFor()
}

tasks.register("entitySpecParityGate") {
    group = "verification"
    description = "实体单一源门禁：Rust/TS/Kotlin 投影必须与 entity-spec.json 逐项一致"
    doLast {
        if (runEntitySpecTool("--check", "--root", ".") != 0) {
            throw GradleException(
                "entitySpecParityGate 未通过：某栈实体字段/取值域已漂移。" +
                    "先改 agent-contract/entity-spec.json（真源），再同步三栈投影；不许各写一份。"
            )
        }
    }
}

tasks.register("entitySpecSelfTest") {
    group = "verification"
    description = "量具自检：spec 少值/重复 + Rust/TS/Kotlin 投影漂移逐条报红"
    doLast {
        if (runEntitySpecTool("--self-test", "--root", ".") != 0) {
            throw GradleException("entitySpecSelfTest 失败 —— 门禁本身不可信，不许放行")
        }
    }
}
