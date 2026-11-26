// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions

/**
 * 插件注册的 token 门闸（方案 §2.3）：`/v1/plugin/register` **强制**校验，
 * 没有它，本机任意进程都能自我入驻并领到任务与工作区授权。
 *
 * ## token 的两个来源（按优先级）
 *
 * 1. **环境变量 `TENON_PLUGIN_TOKEN`**（托管模式）：宿主拉起插件子进程时注入，
 *    宿主自己读同一个变量比对 —— 两边天然一致。
 * 2. **数据目录下的受控文件 `plugins/plugin-token`**（守护进程模式）：宿主保证它存在
 *    （[ensureTokenFile]，缺失时生成 64 位十六进制并收紧到 0600），独立启动的插件进程
 *    读它完成注册；插件也可以用自己的配置携带 token —— 那个值同样要等于这个文件里的。
 *
 * ## fail-closed
 *
 * 两个来源都拿不到 token 时 [expectedToken] 为 null，[matches] 对一切请求返回 false、
 * 控制面回 503 —— **端点整体关闸**，绝不退化成「没配就放行」。桌面端正常路径总是
 * 配好的（[ensureTokenFile] 在启动时被调用）；关闸是给「手工起控制面又没配 token」
 * 这类状态的答案，不是日常路径。
 *
 * ## per-plugin 身份（port-invoke）
 *
 * 共享 token 只证明「是插件」，不证明「是哪个插件」，而这正是端口白名单 / 受控写 scope
 * 需要的调用方身份。方案是**注册成功时另发一把 opaque per-plugin token**（只在内存里维护
 * token→pluginId），port-invoke 用它从鉴权上下文解析真实 pluginId。请求信封字段集封闭不变，
 * `pluginId` 既不进信封也不从 args 读（args 可伪造）。只持共享 token 的旧插件仍可调用，
 * 但按兼容口径降级为 [PortCaller.LegacyShared]——不享受 per-plugin 白名单 / 受控写身份。
 *
 * 本机威胁模型的完整叙述在 SECURITY.md：回环 + 同用户进程本就是同一个信任域，
 * 这个门拦的是「无 token 的进程不能**自我入驻**」，不是「同用户的有意攻击者」。
 */
class PluginTokenGate private constructor(
    private val envToken: String?,
    private val tokenFile: File?,
) {

    /** 期望的 token；null = 未配置（fail-closed，见类 KDoc）。env 优先，每次现读文件。 */
    fun expectedToken(): String? {
        envToken?.let { return it }
        val file = tokenFile ?: return null
        if (!file.isFile) return null
        return runCatching { file.readText().trim().takeIf { it.isNotEmpty() } }.getOrNull()
    }

    /** 端点是否有可用的期望 token。 */
    fun isConfigured(): Boolean = !expectedToken().isNullOrBlank()

    /** 常时比较：不泄漏「匹配了多长前缀」。缺 token 的请求直接不匹配。 */
    fun matches(presented: String?): Boolean {
        val expected = expectedToken() ?: return false
        if (presented.isNullOrEmpty()) return false
        return MessageDigest.isEqual(
            expected.encodeToByteArray(),
            presented.encodeToByteArray(),
        )
    }

    // ---------------------------------------------------------------- per-plugin 身份
    //
    // 共享 TENON_PLUGIN_TOKEN 只回答「是不是插件」，不回答「是哪个插件」。port-invoke 的
    // 端口白名单 / 受控写 scope 都需要真实调用方 id，所以在**注册成功时**另发一把 opaque
    // per-plugin token，并在内存里维护 token → pluginId。绝不把 pluginId 塞进请求信封
    // （那是第二处定义协议，三栈 parity 会被破坏），也绝不从 args 读（args 可伪造）。
    //
    // 这把 token 只活在内存：不写盘、不入库、不进日志、不进 git；宿主重启后旧 token 自然
    // 失效，插件重注册即可拿到新的。0600 口径只约束**共享 token 文件**（那把 token 要跨
    // 进程），per-plugin token 没有文件，因此没有落盘泄漏面。

    private val identityLock = Any()
    private val pluginIdByToken = HashMap<String, String>()
    private val tokenByPluginId = HashMap<String, String>()

    /** port-invoke 鉴权结果：[Identified] 才有真实调用方 id；其余都不能拿去取 scope。 */
    sealed interface PortCaller {
        /** 持有注册时签发的 per-plugin token：插件 id 来自宿主映射，非请求自报。 */
        data class Identified(val pluginId: String) : PortCaller
        /** 只持有共享 token 的既有插件：身份不可用，按兼容口径降级（不享受 per-plugin 检查）。 */
        data object LegacyShared : PortCaller
        /** 无 token / 无效 token / 已注销插件的 token：fail-closed。 */
        data object Rejected : PortCaller
    }

    /**
     * 注册成功后签发一把 per-plugin token；同一 pluginId 重注册会替换旧 token，
     * 旧 token 立即失效（升级/重启的自然路径，不留第二把有效凭据）。
     */
    fun issuePerPluginToken(pluginId: String): String {
        require(pluginId.isNotBlank()) { "pluginId must not be blank" }
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        val token = bytes.joinToString("") { "%02x".format(it) }
        synchronized(identityLock) {
            tokenByPluginId.put(pluginId, token)?.let { pluginIdByToken.remove(it) }
            pluginIdByToken[token] = pluginId
        }
        return token
    }

    /** 注销时吊销：旧 token 不再解析出身份（台账里查不到同一插件时路由也会再拒一次）。 */
    fun revokePerPluginToken(pluginId: String) {
        synchronized(identityLock) {
            tokenByPluginId.remove(pluginId)?.let { pluginIdByToken.remove(it) }
        }
    }

    /**
     * port-invoke 的唯一身份入口：先看共享 token（兼容路径），再看内存映射。
     * 逐条常时比较，不短路、不泄漏「匹配了哪一把 / 匹配了多长前缀」。
     */
    fun resolvePortCaller(presented: String?): PortCaller {
        if (presented.isNullOrBlank()) return PortCaller.Rejected
        if (matches(presented)) return PortCaller.LegacyShared
        val presentedBytes = presented.encodeToByteArray()
        var found: String? = null
        synchronized(identityLock) {
            for ((token, id) in pluginIdByToken) {
                if (MessageDigest.isEqual(token.encodeToByteArray(), presentedBytes)) found = id
            }
        }
        return found?.let { PortCaller.Identified(it) } ?: PortCaller.Rejected
    }

    /** 测试与诚实边界核对用：当前签发的 per-plugin token 数量（只计内存映射）。 */
    fun issuedPerPluginTokenCount(): Int = synchronized(identityLock) { pluginIdByToken.size }

    companion object {
        const val ENV_VAR: String = "TENON_PLUGIN_TOKEN"
        const val TOKEN_FILE_NAME: String = "plugin-token"

        /** 测试与显式装配用：直接给一个 token（null/空 = 未配置）。 */
        fun fromExplicit(token: String?): PluginTokenGate =
            PluginTokenGate(envToken = token?.takeIf { it.isNotBlank() }, tokenFile = null)

        /** 测试与显式装配用：从指定文件读（文件不存在 = 未配置）。 */
        fun fromFile(file: File): PluginTokenGate = PluginTokenGate(envToken = null, tokenFile = file)

        /** 生产默认：环境变量优先，其次默认数据目录下的受控文件。 */
        fun fromEnvironment(
            env: String? = System.getenv(ENV_VAR),
            tokenFile: File = defaultTokenFile(),
        ): PluginTokenGate = PluginTokenGate(envToken = env?.takeIf { it.isNotBlank() }, tokenFile = tokenFile)

        /** 宿主数据目录下的受控文件默认路径（与 agent-grants.json 同一个数据目录）。 */
        fun defaultTokenFile(): File = File(File(HostDirs.default(), "plugins"), TOKEN_FILE_NAME)

        /**
         * 确保 `<dataDir>/plugins/plugin-token` 存在（0600）并返回它。
         *
         * 桌面托管模式在启动时调用：同一个 token 既注入子进程（env），也留在文件里
         * 给守护进程读。已存在则**不重写**（重写会让所有已配好的插件一夜之间全部
         * 注册失败）。权限收紧是尽力而为：非 POSIX 文件系统上静默跳过（回环 + 同用户
         * 的既有信任域不因此改变）。
         */
        fun ensureTokenFile(dataDir: File): File {
            val dir = File(dataDir, "plugins").apply { mkdirs() }
            val file = File(dir, TOKEN_FILE_NAME)
            if (!file.isFile) {
                val bytes = ByteArray(32)
                SecureRandom().nextBytes(bytes)
                val hex = bytes.joinToString("") { "%02x".format(it) }
                file.writeText(hex)
            }
            runCatching {
                Files.setPosixFilePermissions(
                    file.toPath(),
                    PosixFilePermissions.fromString("rw-------"),
                )
            }
            return file
        }
    }
}

/**
 * 本机宿主数据目录（桌面端 `~/Library/Application Support/榫卯 Tenon/`、Linux 走
 * XDG）。抽出来是因为它原来只有 ControlPlane.defaultGrantFile 一个消费者，插件
 * token 文件需要**同一个目录** —— 数据目录的判据只能有一份，抄第二份迟早漂。
 */
internal object HostDirs {
    fun default(): File {
        val home = System.getProperty("user.home") ?: "."
        val os = System.getProperty("os.name").orEmpty()
        val base = if (os.contains("Mac")) {
            "$home/Library/Application Support"
        } else {
            System.getenv("XDG_DATA_HOME") ?: "$home/.local/share"
        }
        return File(base, "榫卯 Tenon")
    }
}
