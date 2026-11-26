// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import java.io.File
import java.util.concurrent.TimeUnit

/**
 * OS 级轻量沙箱的守卫与包装（触发式编排提案 §9 阶段三）。
 *
 * **opt-in，不默认开启**——嵌套环境（本仓自己的沙箱 / CI 容器）里
 * `sandbox-exec: sandbox_apply: Operation not permitted` 会让每条命令被拒
 * （CliSubprocessDriver 的既有注释记录了这个决定）；因此：
 * - 只在 `TENON_OS_SANDBOX=strict` 显式要求时启用；
 * - 启用前**探活**，探不过就大声失败（D-024：不静默回退到裸跑——
 *   「要求了隔离却拿到裸跑」比「明确失败」危险得多）；
 * - 当前覆盖 **WorktreeSandboxExecutor**（写路径的沙箱执行体）。只读触发通道
 *   （`wsPath = null` 的裸驱动）不套 OS 沙箱：只读任务需要网络（读邮件/查资料），
 *   全网隔离会打断它的正当工作——那一路的约束是工具白名单 + 只读前导。
 *
 * **网络策略的如实边界**：本档落地的是「OS 级网络隔离基建 + 可选 IP 白名单」。
 * per-plugin 的域名白名单（提案 §4 的 `permissions.network`）需要清单支持
 * `permissions` 字段才能成为数据源——该字段仍是声明式审计标记（严格解析拒绝），
 * 域名→IP 的注册期解析与缓存属后续演进（见提案文档 §0 矩阵沙箱行）。
 */
object OsSandboxGuard {

    const val ENV_OS_SANDBOX: String = "TENON_OS_SANDBOX"
    const val STRICT_VALUE: String = "strict"

    /** Linux 侧用 unshare -n；不可用（无 userns/CAP_SYS_ADMIN）即大声失败。 */
    private const val LINUX_UNSHARE: String = "unshare"

    fun isStrictRequested(env: Map<String, String>): Boolean =
        env[ENV_OS_SANDBOX]?.trim()?.equals(STRICT_VALUE, ignoreCase = true) == true

    /** 命令执行结果（探活用；注入以避免测试依赖真机环境）。 */
    data class CommandResult(val exitCode: Int, val stdout: String, val stderr: String)

    sealed interface ProbeResult {
        /** 可用，附包装所需的 runner 形状描述（macOS = seatbelt，Linux = unshare）。 */
        data class Available(val kind: Kind) : ProbeResult

        data class Unavailable(val reason: String) : ProbeResult
    }

    enum class Kind { SEATBELT, UNSHARE }

    /**
     * 插件写范围在 seatbelt profile 上的**路径参数**（P3-FOUNDATION 第 4 步）。
     *
     * 这里只放真实路径，不放插件清单的符号名——符号名 → 真实路径由宿主在派单时注入
     * （`WriteScopeProtocol.resolveRoot`，不写死个人路径）。**null = 不写任何文件写限制**，
     * 旧调用方（只做网络隔离）传默认即可，行为与改动前逐字一致。
     *
     * 路径先做 fail-closed 校验再落 profile：不许出现引号 / 换行（profile 注入面）、不许相对
     * 路径或 `..` 穿越（越权把主仓 / 家目录塞进可写白名单）。野路径直接抛，不静默放宽。
     */
    data class WriteScopePaths(val worktreeRoot: String, val extraRoots: List<String> = emptyList()) {
        init {
            listOf(worktreeRoot).plus(extraRoots).forEach { validatePath(it) }
        }

        companion object {
            fun validatePath(path: String) {
                require(path.isNotBlank()) { "write-scope path must not be blank" }
                require(path.startsWith("/")) { "write-scope path must be absolute (got '$path')" }
                require('"' !in path && '\n' !in path && '\r' !in path) {
                    "write-scope path contains a profile-injection character (quote/newline): '$path'"
                }
                require(path.split('/').none { it == ".." }) {
                    "write-scope path must not contain parent traversal (got '$path')"
                }
            }
        }
    }

    /**
     * 沙箱任务的**网络策略**三档（实测裁决：本机 seatbelt 无法按
     * IP/端口过滤出网——地址过滤器带端口只认 * 与 localhost、裸 IP 报
     * "port missing"、tcp-port 关键字不存在——逐 IP 白名单不可表达）。
     *
     * - [AIR_GAPPED]：纯 `deny network*`。适用于不需要网络的纯本地任务。
     * - [LOOPBACK]：deny + 仅 loopback bind/in/out。适用于要走宿主回环子服务
     *   的任务（claude 的 Tenon MCP 脚本连 127.0.0.1:8788）。
     * - [OPEN]：不写网络 deny。适用于必须连云后端的 CLI（agy 的 CodeAssist、
     *   claude/codex/dsh 的模型 API）——quest 场景的全集，air-gapped 下必死。
     *
     * 已知边界（SECURITY.md 记录）：LOOPBACK/OPEN 档下子进程可达宿主回环上的
     * 控制面 HTTP——控制面 token 加固是后续项。
     */
    enum class NetworkPolicy { AIR_GAPPED, LOOPBACK, OPEN }

    /**
     * 声明面（`driver-specs.json` 的 `networkPolicy`）→ 执行面枚举。
     *
     * 两个枚举**刻意独立**：[CliDriverSpecs] 住在 `:agent-contract`，不许依赖 OS 沙箱的实现
     * 细节，所以转换只在这里发生一次。`when` 不写 `else`：新增档位时编译期就红，不会静默
     * 落进某个已有档——那会把「断网」悄悄变成「全网」，或反过来。
     *
     * 查不到该驱动 = 投影漏了/传了野键，[CliDriverSpecs.networkPolicyOf] 直接抛（不兜底）。
     */
    fun declaredPolicyOf(driverId: String): NetworkPolicy = of(CliDriverSpecs.networkPolicyOf(driverId))

    /** 三档直译。单独成函数是为了能对**每一档**做断言（经驱动查表只能验到在册的那一档）。 */
    fun of(declared: CliDriverSpecs.NetworkPolicy): NetworkPolicy = when (declared) {
        CliDriverSpecs.NetworkPolicy.OPEN -> NetworkPolicy.OPEN
        CliDriverSpecs.NetworkPolicy.LOOPBACK -> NetworkPolicy.LOOPBACK
        CliDriverSpecs.NetworkPolicy.AIR_GAPPED -> NetworkPolicy.AIR_GAPPED
    }

    /**
     * 探活当前环境能否拉起 OS 沙箱。探测本身跑一条真实命令（毫秒级）：
     * macOS 用 `sandbox-exec` 跑一条最小 profile；Linux 用 `unshare -n true`。
     */
    fun probe(
        osName: String = System.getProperty("os.name", ""),
        runCommand: (List<String>, File) -> CommandResult = { cmd, dir -> execForProbe(cmd, dir) },
        tempDir: File = File(System.getProperty("java.io.tmpdir", "/tmp")),
    ): ProbeResult {
        val os = osName.lowercase()
        return when {
            os.contains("mac") || os.contains("darwin") -> {
                val profile = File(tempDir, "tenon-os-sandbox-probe.sb")
                runCatching { profile.writeText(seatbeltProfile(NetworkPolicy.AIR_GAPPED)) }
                    .onFailure { return ProbeResult.Unavailable("cannot write probe profile: " + it.message) }
                try {
                    val result = runCommand(
                        listOf("sandbox-exec", "-f", profile.absolutePath, "/bin/echo", "tenon-probe-ok"),
                        tempDir,
                    )
                    if (result.exitCode == 0 && result.stdout.contains("tenon-probe-ok")) {
                        ProbeResult.Available(Kind.SEATBELT)
                    } else {
                        ProbeResult.Unavailable(
                            "sandbox-exec probe failed (exit " + result.exitCode + "): " +
                                result.stderr.trim().take(200).ifEmpty { result.stdout.trim().take(200) } +
                                " — nested environments commonly reject seatbelt (Operation not permitted)",
                        )
                    }
                } catch (t: Throwable) {
                    ProbeResult.Unavailable("sandbox-exec not runnable: " + (t.message ?: t.javaClass.name))
                } finally {
                    runCatching { profile.delete() }
                }
            }

            os.contains("linux") -> {
                try {
                    val result = runCommand(listOf(LINUX_UNSHARE, "-n", "true"), tempDir)
                    if (result.exitCode == 0) {
                        ProbeResult.Available(Kind.UNSHARE)
                    } else {
                        ProbeResult.Unavailable(
                            "unshare -n probe failed (exit " + result.exitCode + "): " +
                                result.stderr.trim().take(200) +
                                " — needs user namespaces or CAP_SYS_ADMIN",
                        )
                    }
                } catch (t: Throwable) {
                    ProbeResult.Unavailable("unshare not runnable: " + (t.message ?: t.javaClass.name))
                }
            }

            else -> ProbeResult.Unavailable("OS \"" + os + "\" has no sandbox wrapper (macOS seatbelt / Linux unshare only)")
        }
    }

    private fun execForProbe(cmd: List<String>, dir: File): CommandResult {
        val proc = ProcessBuilder(cmd).directory(dir).start()
        val done = proc.waitFor(5, TimeUnit.SECONDS)
        if (!done) {
            proc.destroyForcibly()
            return CommandResult(-1, "", "probe timed out")
        }
        return CommandResult(
            proc.exitValue(),
            proc.inputStream.bufferedReader().use { it.readText() },
            proc.errorStream.bufferedReader().use { it.readText() },
        )
    }

    /**
     * macOS seatbelt profile：默认放行、**单点收紧网络**。
     * `(allow default)` + `(deny network*)` 是刻意的最小侵入——任务要能写 worktree、
     * 读工具链、起子进程；被收走的只有出网。白名单 IP 显式放行出站。
     */
    /**
     * seatbelt 策略生成。两种网络形态（实测裁决）：
     *
     * 三档语义见 [NetworkPolicy]（实测裁决与本机 filter 语法限制都记录在枚举
     * KDoc 上）。*/
    fun seatbeltProfile(policy: NetworkPolicy, writeScope: WriteScopePaths? = null): String = buildString {
        appendLine("(version 1)")
        appendLine("(allow default)")
        if (writeScope != null) {
            // 路径级写限制：默认拒绝一切文件写，只放行声明的 worktree 子路径（以及显式附加根）。
            // 主仓路径不在放行列表里 ⇒ 插件进程写不到宿主主仓 .git / SQLDelight 库。
            // 顺序刻意是 deny 在前、subpath allow 在后：具体子路径规则覆盖通用 deny。
            appendLine("(deny file-write*)")
            (listOf(writeScope.worktreeRoot) + writeScope.extraRoots).forEach { root ->
                appendLine("(allow file-write* (subpath \"$root\"))")
            }
        }
        when (policy) {
            NetworkPolicy.OPEN -> appendLine("(allow network*)")
            NetworkPolicy.LOOPBACK -> {
                appendLine("(deny network*)")
                appendLine("(allow system-socket)")
                appendLine("(allow network-bind)")
                appendLine("(allow network-outbound (remote ip \"localhost:*\"))")
                appendLine("(allow network-inbound (local ip \"localhost:*\"))")
            }
            NetworkPolicy.AIR_GAPPED -> {
                appendLine("(deny network*)")
                appendLine("(allow system-socket)")
            }
        }
    }

    /**
     * 包装命令。macOS：`sandbox-exec -f <profile> <cmd...>`；Linux：
     * `unshare -n <cmd...>`（新 netns 内回环也不通——本地 dev server 类任务在 strict
     * 下会失败，这是隔离的代价，如实告知）。
     *
     * **[profileDir] 必须是 worktree 之外**的目录。旧实现写的是
     * `File(worktree, ".tenon-sandbox.sb")`：任务结束后 harvest 用 `git add -A`
     * 收集改动，于是这份**沙箱策略文件本身**被当成用户的改动收进 `patch.diff`，
     * 一个纯读任务也会产出「新增 .tenon-sandbox.sb」的假补丁。调用方传产物目录
     * （随任务清理），策略文件就既不进补丁也不残留。
     */
    fun wrap(
        command: List<String>,
        kind: Kind,
        policy: NetworkPolicy = NetworkPolicy.AIR_GAPPED,
        profileDir: File = File(System.getProperty("java.io.tmpdir", "/tmp")),
        writeScope: WriteScopePaths? = null,
    ): List<String> = when (kind) {
        Kind.SEATBELT -> {
            val profile = File(profileDir, PROFILE_FILE_NAME)
            profileDir.mkdirs()
            profile.writeText(seatbeltProfile(policy, writeScope))
            listOf("sandbox-exec", "-f", profile.absolutePath) + command
        }

        Kind.UNSHARE -> listOf(LINUX_UNSHARE, "-n") + command
    }

    /** 策略文件名（落在调用方给的 profileDir 里，**不是** worktree）。 */
    const val PROFILE_FILE_NAME: String = "tenon-sandbox.sb"
}
