// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.guards

import com.kapp.tenon.testsupport.GuardSourceScan
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * `tools/unused-imports.py` 自身的守卫。
 *
 * 真身：本仓工作树住在 `.agents/worktrees/<branch>` 下，工具原先拿 `path.parts`
 * （绝对路径的每一段）做「点开头目录跳过」判断，于是整棵树一个 `.kt` 都不扫，
 * `--check` 永远返回 OK —— 门禁在跑、其实什么都放行。改成只看相对 root 的路径段后，
 * 工作树里也能真判红。这里同时钉住「仍然跳过 build / luciola-src / 嵌套点目录」。
 *
 * 批6 补行为探针：上面两条是文本钉（只看工具源码里有没有那几个串），工具若被改成
 * 「永远返回 OK」文本钉照样绿。第三条真的往临时 .kt 注入一条未用 import，要求
 * `--check` 判红；删掉那条后要求判绿 —— 这条才区分「门禁在跑」与「门禁在放行」。
 */
class UnusedImportsGateGuardTest {

    @Test
    fun `skip decision uses path relative to root not absolute parts`() {
        val src = GuardSourceScan.read("tools/unused-imports.py")
        assertTrue(
            src.contains("rel = path.relative_to(root)") && src.contains("parts = rel.parts"),
            "工具不能用绝对路径分段做跳过判据：工作树在 .agents/ 下会被整棵跳过，假绿",
        )
    }

    @Test
    fun `nested build and dot directories are still skipped`() {
        val src = GuardSourceScan.read("tools/unused-imports.py")
        assertTrue(src.contains("p.startswith(\".\")"))
        assertTrue(src.contains("\"build\"") && src.contains("\"luciola-src\""))
    }

    private data class CheckResult(val exit: Int, val output: String)

    /** 调用真正的工具，不 import 它的 Python 函数 —— 要验的是 CI 跑的那条命令行。 */
    private fun runChecker(tool: File, root: File): CheckResult {
        val process = ProcessBuilder("python3", tool.absolutePath, "--check", "--root", root.absolutePath)
            .redirectErrorStream(true)
            .start()
        val output = process.inputStream.bufferedReader().use { it.readText() }
        return CheckResult(process.waitFor(), output)
    }

    @Test
    fun `an injected unused import turns the real checker red and removal turns it green`() {
        val scaffold = GuardSourceScan.scaffoldRoot()
        val tool = File(scaffold, "tools/unused-imports.py")
        assertTrue(tool.isFile, "行为探针要跑的门禁脚本不存在：${tool.absolutePath}")
        // 临时根放在仓库外，既不会被本仓的 --check 顺带扫到，也不会污染工作树。
        val probeRoot = Files.createTempDirectory("unused-imports-probe").toFile()
        val probe = File(probeRoot, "Injected.kt")
        try {
            probe.writeText("import com.example.NeverUsedProbe\n\nclass Injected\n")
            val red = runChecker(tool, probeRoot)
            assertTrue(
                red.exit != 0,
                "注入一条未用 import 后 --check 必须判红；实得 exit=${red.exit}，输出：${red.output}",
            )
            assertTrue(
                "NeverUsedProbe" in red.output,
                "判红必须点名那条未用 import，不能只是随便非零：${red.output}",
            )

            probe.writeText("class Injected\n")
            val green = runChecker(tool, probeRoot)
            assertEquals(0, green.exit, "删掉未用 import 后必须判绿；输出：${green.output}")
        } finally {
            // 只删自己造的一个普通文件与空目录，不用 deleteRecursively（AGENTS §2.8）。
            probe.delete()
            probeRoot.delete()
        }
    }
}
