// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.plugins

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.io.File

/**
 * 插件写范围声明的**运行期投影**：字段集 / 符号根 / 强制能力表 / 受控写端口全部从
 * `agent-contract/plugin-write-scope-spec.json`（classpath 资源，由 `:agent-contract` 打包）读取，
 * 本文件不另立第二份枚举 —— 与 `PortInvokeProtocol` / `DriverSpecRuntime` 同一纪律。
 *
 * 这是「共享 schema + 每插件配置」的宿主侧投影：spec 是唯一真源，每个插件的 manifest 只写
 * 一段 [PluginWriteScope]。高危写端口不在这里复制——按 spec 的引用从
 * [PortInvokeProtocol.forbiddenPorts] 读，受控写端口与它不得有交集（由 `:pluginWriteScopeGate` 构建期钉住）。
 */
object WriteScopeProtocol {

    private val json: Json = Json { ignoreUnknownKeys = false }

    private val spec: JsonObject by lazy {
        val stream = ClassLoader.getSystemResourceAsStream("plugin-write-scope-spec.json")
            ?: error(
                "plugin-write-scope-spec.json missing from classpath: " +
                    "the runtime single source must be packaged as a resource by :agent-contract",
            )
        val text = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        Json.parseToJsonElement(text) as? JsonObject
            ?: error("plugin-write-scope-spec.json root must be a JSON object")
    }

    private fun JsonObject.obj(name: String): JsonObject =
        this[name] as? JsonObject ?: error("spec missing object: $name")

    private fun JsonObject.array(name: String): JsonArray =
        this[name] as? JsonArray ?: error("spec missing array: $name")

    private fun JsonArray.strings(): Set<String> = mapNotNull {
        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
    }.toSet()

    val schemaVersion: Int by lazy {
        (spec["schemaVersion"] as? JsonPrimitive)?.intOrNull
            ?: error("spec missing integer: schemaVersion")
    }

    val declarationField: String by lazy { (spec.obj("declaration")["field"] as? JsonPrimitive)?.content.orEmpty() }
    val declarationFields: Set<String> by lazy { spec.obj("declaration").array("fields").strings() }
    val worktreeOnlyRequired: Boolean by lazy {
        (spec.obj("worktreeOnly")["requiredValue"] as? JsonPrimitive)?.boolean ?: false
    }
    val allowedRoots: Set<String> by lazy { spec.obj("allowedRoots").array("allowedValues").strings() }
    val pathEnforcedValue: String by lazy {
        (spec.obj("enforcement")["pathEnforcedValue"] as? JsonPrimitive)?.content.orEmpty()
    }
    val networkOnlyValue: String by lazy {
        (spec.obj("enforcement")["networkOnlyValue"] as? JsonPrimitive)?.content.orEmpty()
    }
    val controlledWritePorts: Set<String> by lazy { spec.obj("proxy").array("controlledWritePorts").strings() }
    val auditRequired: Boolean by lazy {
        (spec.obj("proxy")["auditRequired"] as? JsonPrimitive)?.boolean ?: false
    }

    /** 受控写端口与高危写端口不得有交集（fail-closed 自检，构建期 gate 也钉同一条）。 */
    fun assertNoOverlapWithForbiddenPorts() {
        val overlap = controlledWritePorts intersect PortInvokeProtocol.forbiddenPorts
        check(overlap.isEmpty()) {
            "controlled write ports overlap forbidden high-risk ports: $overlap (host must not proxy a high-risk write)"
        }
        check(auditRequired) { "spec.proxy.auditRequired must be true (host effect proxy must audit everything)" }
    }

    /**
     * 符号根 → 宿主在派单时注入的真实路径。符号名只在 spec 的 allowedValues 里；映射本身不写进
     * 仓库（不写死个人路径）。野符号返回 null，调用方 fail-closed 拒绝。
     */
    fun resolveRoot(symbol: String, worktreeRoot: File): String? = when (symbol) {
        "quest-worktree" -> worktreeRoot.canonicalPath
        "artifacts" -> File(worktreeRoot, "artifacts").canonicalPath
        else -> null
    }
}
