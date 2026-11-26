// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.drivers

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 运行期读取 `driver-specs.json` 真源，派生出 `CliDriverSpecs` 的全部声明表。
 *
 * 这是 S8 边界裁决里留给 S1 的另一半：S8 把工具链侧改成"只校验 JSON"，
 * 这里把 Kotlin 消费侧从孤儿生成物切到真源本身。JSON 加一家驱动无需改任何 Kotlin。
 * 用 JsonElement 直接取值而不是 @Serializable DTO：JSON 里带 `note` 这类说明字段，
 * 逐字段读取可以让说明字段自由增删，不让真源与 DTO 形状绑死。
 */
internal object DriverSpecRuntime {

    /**
     * 保留 `driverSpecRows` 这个名字是为了让既有的源码守卫继续钉住"builtins 不许手写清单"。
     * 但它的真身已经从孤儿生成物换成运行期读取的 JSON 行 —— 单一真源仍是 driver-specs.json。
     */
    val driverSpecRows: List<CliDriverSpecs.Spec> get() = builtins

    private val spec: JsonObject by lazy {
        val stream = ClassLoader.getSystemResourceAsStream("driver-specs.json")
            ?: error("driver-specs.json missing from classpath: the runtime single source must be packaged as a resource")
        val text = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        Json.parseToJsonElement(text) as JsonObject
    }

    private fun JsonObject.str(name: String): String? =
        (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.bool(name: String): Boolean? =
        (this[name] as? JsonPrimitive)?.content?.toBooleanStrictOrNull()

    private fun JsonObject.integer(name: String): Int? =
        (this[name] as? JsonPrimitive)?.content?.toIntOrNull()

    private fun JsonObject.longInteger(name: String): Long? =
        (this[name] as? JsonPrimitive)?.content?.toLongOrNull()

    private fun JsonObject.obj(name: String): JsonObject? = this[name] as? JsonObject

    private fun JsonObject.array(name: String): List<JsonElement> =
        (this[name] as? JsonArray)?.toList().orEmpty()

    private fun strings(element: JsonElement): List<String> =
        (element as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

    private fun JsonObject.strings(name: String): List<String> = strings(this[name] ?: JsonArray(emptyList()))

    val builtins: List<CliDriverSpecs.Spec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            CliDriverSpecs.Spec(
                key = key,
                displayName = o.str("displayName") ?: key,
                vendor = o.str("vendor") ?: "",
                role = enumValueOf(o.str("role") ?: "WORKER"),
                supportsPerTaskModel = o.bool("supportsPerTaskModel") ?: false,
                modelFlag = o.str("modelFlag"),
                modelMechanism = o.str("modelMechanism")?.let { enumValueOf(it) },
                shortName = o.str("shortName"),
            )
        }
    }

    val envKeysByKey: Map<String, List<String>> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            o.str("key")?.let { it to o.strings("envKeys") }
        }.toMap()
    }

    val networkPolicyByKey: Map<String, CliDriverSpecs.NetworkPolicy> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val policy = o.str("networkPolicy")?.let { enumValueOf<CliDriverSpecs.NetworkPolicy>(it) }
                ?: return@mapNotNull null
            key to policy
        }.toMap()
    }

    val sandboxModeByKey: Map<String, CliDriverSpecs.SandboxModeSpec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val mode = o.obj("sandboxMode") ?: return@mapNotNull null
            key to CliDriverSpecs.SandboxModeSpec(
                envVar = mode.str("envVar") ?: "",
                allowed = mode.strings("allowed"),
                default = mode.str("default") ?: "",
            )
        }.toMap()
    }

    val discoveryByKey: Map<String, CliDriverSpecs.DiscoverySpec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val d = o.obj("discovery") ?: return@mapNotNull null
            key to CliDriverSpecs.DiscoverySpec(
                envVar = d.str("envVar") ?: "",
                bin = d.str("bin") ?: "",
                extraBinRelative = d.str("extraBinRelative"),
                extraPathDirs = d.strings("extraPathDirs"),
            )
        }.toMap()
    }

    val argvByKey: Map<String, CliDriverSpecs.ArgvSpec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val a = o.obj("argv") ?: return@mapNotNull null
            key to CliDriverSpecs.ArgvSpec(
                plain = a.strings("plain"),
                sandbox = a.strings("sandbox").takeIf { it.isNotEmpty() },
                resumePlain = a.strings("resumePlain").takeIf { it.isNotEmpty() },
                resumeSandbox = a.strings("resumeSandbox").takeIf { it.isNotEmpty() },
            )
        }.toMap()
    }

    val launch: CliDriverSpecs.LaunchSpec by lazy {
        val l = spec.obj("launch") ?: error("driver-specs.json has no launch declaration")
        CliDriverSpecs.LaunchSpec(nodeExtensions = l.strings("nodeExtensions"))
    }

    val modelProbeByKey: Map<String, CliDriverSpecs.ModelProbeSpec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val p = o.obj("modelProbe") ?: return@mapNotNull null
            val source = p.obj("catalogSource")
            key to CliDriverSpecs.ModelProbeSpec(
                kind = enumValueOf(p.str("kind") ?: "NONE"),
                argv = p.strings("argv"),
                parser = p.str("parser"),
                catalogSource = source?.let {
                    CliDriverSpecs.CatalogSource(
                        provider = it.str("provider") ?: "",
                        driver = it.str("driver") ?: "",
                        prefix = it.str("prefix") ?: "",
                    )
                },
            )
        }.toMap()
    }

    val probeLimits: CliDriverSpecs.ProbeLimits by lazy {
        val p = spec.obj("probeLimits") ?: error("driver-specs.json has no probeLimits declaration")
        CliDriverSpecs.ProbeLimits(
            modelCatalogTtlMs = p.longInteger("modelCatalogTtlMs") ?: 600_000L,
            modelProbeTimeoutMs = p.longInteger("modelProbeTimeoutMs") ?: 20_000L,
        )
    }

    val authProbeByKey: Map<String, CliDriverSpecs.AuthProbeSpec> by lazy {
        spec.array("drivers").mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val key = o.str("key") ?: return@mapNotNull null
            val a = o.obj("authProbe") ?: return@mapNotNull null
            val signals = a.array("signals").mapNotNull { s ->
                (s as? JsonObject)?.let {
                    CliDriverSpecs.AuthSignal(
                        verdict = enumValueOf(it.str("verdict") ?: "UNKNOWN"),
                        regex = it.str("regex"),
                        ignoreCase = it.bool("ignoreCase") ?: false,
                        blank = it.bool("blank") ?: false,
                    )
                }
            }
            val golden = a.array("golden").mapNotNull { g ->
                (g as? JsonObject)?.let {
                    CliDriverSpecs.AuthGolden(
                        exitCode = it.integer("exitCode") ?: 0,
                        text = it.str("text") ?: "",
                        verdict = enumValueOf(it.str("verdict") ?: "UNKNOWN"),
                    )
                }
            }
            key to CliDriverSpecs.AuthProbeSpec(
                kind = enumValueOf(a.str("kind") ?: "NONE"),
                argv = a.strings("argv"),
                signals = signals,
                authenticatedOnExitZero = a.bool("authenticatedOnExitZero")
                    ?: (a.str("authenticatedOn") == "EXIT_ZERO"),
                notAuthenticatedMarker = a.str("notAuthenticatedMarker"),
                markerIgnoreCase = a.bool("markerIgnoreCase") ?: false,
                credentialKeys = a.strings("credentialKeys"),
                credentialFile = a.str("credentialFile"),
                authenticatedIsHint = a.bool("authenticatedIsHint") ?: false,
                golden = golden,
            )
        }.toMap()
    }

    val sandboxHomeLinks: List<String> by lazy {
        spec.array("sandboxHomeLinks").mapNotNull { element ->
            (element as? JsonObject)?.str("path")
        }
    }

    private inline fun <reified T : Enum<T>> enumValueOf(name: String): T = kotlin.enumValueOf<T>(name)
}
