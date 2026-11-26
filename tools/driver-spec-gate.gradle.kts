// SPDX-License-Identifier: GPL-3.0-only
//
// 驱动规格门禁（driver-spec gates）+ 插件清单 driver 引用门禁。
//
// 由根 build.gradle.kts 通过 `apply(from = "tools/driver-spec-gate.gradle.kts")` 引入：
//
//   :driverSpecDrift              driver-specs.json 单一真源校验（JSON 不合法即红）
//   :driverSpecSelfTest           真源校验器量具自检（已知坏规格逐条报红）
//   :pluginManifestDriverRefGate  provider.driver 必须是真源里的 key，manifest 不得夹带驱动字段
//   :pluginManifestSelfTest       升级后的量具自检：真源校验 + manifest 反向注入都报红
//
// 方向（S8 后）：JSON 是驱动行为的运行期唯一真源。加一家驱动只改 JSON，零 Kotlin 改动、
// 零投影步骤。编译期投影任务 :driverSpecProject 与本脚本里的 generate/render 一起删除；
// 遗留的 DriverSpecTable.generated.kt 已是孤儿，由 S1 迁 agents-contract/drivers 时删除。
//
// 工作目录 = project.projectDir = 仓库根。

import org.gradle.api.GradleException
import java.io.File

val driverSpecRepoRoot: File = project.projectDir
val driverSpecPython: String = (project.findProperty("driverSpecPython") as? String) ?: "python3"

fun runDriverSpecTool(script: String, vararg args: String): Int {
    val scriptFile = File(project.projectDir, "tools/$script")
    if (!scriptFile.isFile) {
        throw GradleException("门禁工具不存在：${scriptFile.path}（门禁脚本与工具必须成对提交）")
    }
    val cmd = listOf(driverSpecPython, scriptFile.path) + args
    logger.lifecycle("  \$ ${cmd.joinToString(" ")}  (cwd=${driverSpecRepoRoot.path})")
    val proc = ProcessBuilder(cmd)
        .directory(driverSpecRepoRoot)
        .redirectErrorStream(true)
        .start()
    val output = proc.inputStream.bufferedReader().readText()
    if (output.isNotBlank()) {
        output.trimEnd().lineSequence().forEach { logger.lifecycle("  | $it") }
    }
    return proc.waitFor()
}

tasks.register("driverSpecDrift") {
    group = "verification"
    description = "驱动规格门禁：driver-specs.json 单一真源结构与取值域校验（无编译期生成物可漂移）"
    doLast {
        logger.lifecycle("驱动规格门禁 · JSON 单一真源校验")
        val code = runDriverSpecTool("driver-spec-project.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "driver-specs.json 单一真源校验失败（退出码 $code）。加一家驱动只改 JSON；" +
                    "本门禁已不再比对编译期生成物，改坏 JSON 即红。"
            )
        }
    }
}

tasks.register("driverSpecSelfTest") {
    group = "verification"
    description = "驱动规格：真源校验器量具自检（已知坏规格逐条报红，挡『门禁在跑其实全放行』）"
    doLast {
        logger.lifecycle("驱动规格 · 量具自检")
        val code = runDriverSpecTool("driver-spec-project.py", "--self-test")
        if (code != 0) throw GradleException("真源校验器量具自检失败 $code —— 门禁本身不可信")
    }
}

tasks.register("pluginManifestDriverRefGate") {
    group = "verification"
    description = "插件清单门禁：provider.driver 必须引用真源 key；manifest 不得出现 argv/env/sandbox"
    doLast {
        logger.lifecycle("插件清单门禁 · driver 引用单一权威源")
        val code = runDriverSpecTool("plugin-manifest-gate.py", "--check", "--root", ".")
        if (code != 0) {
            throw GradleException(
                "pluginManifestDriverRefGate 未通过（退出码 $code）：provider.driver 必须是 " +
                    "driver-specs.json 的 key，且 manifest 不得重复定义 argv/env/sandbox。详见上方逐条输出。"
            )
        }
    }
}

tasks.register("pluginManifestSelfTest") {
    group = "verification"
    description = "升级量具自检：真源坏规格 + manifest 野 driver 引用/夹带驱动字段，必须逐条报红"
    doLast {
        logger.lifecycle("插件清单 · 量具自检（driverSpecSelfTest 的升级入口）")
        var failures = 0
        if (runDriverSpecTool("driver-spec-project.py", "--self-test") != 0) failures++
        if (runDriverSpecTool("plugin-manifest-gate.py", "--self-test") != 0) failures++
        if (failures > 0) throw GradleException("量具自检失败 $failures 项 —— 门禁本身不可信")
    }
}
