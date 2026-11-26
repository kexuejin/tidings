// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 插件管理屏的数据端口。
 *
 * 已注册插件台账住在宿主进程的控制面，领域层与 UI 层都够不到那个进程；移动端
 * 更是根本没有本地控制面。于是不让界面猜「插件从哪来」，而是收口成这个端口：
 * 能读到就给 [PluginCatalogResult.Ready]，读不到就**如实给失败原因**，由界面
 * 翻译成有原因、有出路的文案。
 *
 * 失败绝不退化成空列表 —— 空列表表达的是「已安装 0 个」，那是另一件事，不能
 * 拿来冒充「读不到」。这条区别正是本仓「发送成功不等于对方收到」那一类静默
 * 丢失在 UI 上的对应物。
 */
interface PluginCatalog {
    suspend fun load(): PluginCatalogResult
}

/** 列表里的一行：只带控制面能证实的事实，不编描述、不编图标颜色。 */
data class PluginListEntry(
    val pluginId: String,
    val name: String,
    val version: String,
    val type: String,
    val state: PluginRunState,
    val enabled: Boolean,
)

/**
 * 运行状态。取值来自控制面的 status 字段；映射只在 [parsePluginStates] 一处
 * 发生，界面只认这里的枚举，不另立一份状态字符串。
 */
enum class PluginRunState {
    ONLINE,
    OFFLINE,
    INSTALLED,
    DISABLED,
    UNKNOWN,
}

sealed interface PluginCatalogResult {
    data class Ready(val entries: List<PluginListEntry>) : PluginCatalogResult
    data class Failed(val reason: PluginCatalogFailure) : PluginCatalogResult
}

/** 读不到的原因（机器可读；文案在资源表里，领域层不写面向用户的文字）。 */
enum class PluginCatalogFailure {
    /** 本机没有控制面（手机 / 桌面控制面未启动）。 */
    NO_LOCAL_CONTROL_PLANE,
    /** 回环请求没发出去或超时。 */
    TRANSPORT_FAILED,
    /** 控制面回了非成功状态码。 */
    HTTP_ERROR,
    /** 回了成功状态码但 body 不是预期结构。 */
    BAD_RESPONSE,
}

/**
 * 默认实现：本机没有控制面。
 *
 * 这是移动端的诚实状态，不是占位假数据。桌面壳启动时把它换成直连回环控制面的实现。
 */
object NoLocalControlPlaneCatalog : PluginCatalog {
    override suspend fun load(): PluginCatalogResult =
        PluginCatalogResult.Failed(PluginCatalogFailure.NO_LOCAL_CONTROL_PLANE)
}

private val pluginStatesJson = Json { ignoreUnknownKeys = true }

/**
 * 从插件状态端点的响应体投影出列表。
 *
 * 纯函数、零 IO：真实现与测试共用同一份取值域映射，避免「界面认识 online，
 * 解析器却写入 running」那种键对、值不对的漂移。坏结构一律给 [PluginCatalogFailure.BAD_RESPONSE]，
 * 不返回半个列表冒充成功。
 */
fun parsePluginStates(body: String): PluginCatalogResult {
    val root = runCatching { pluginStatesJson.parseToJsonElement(body).jsonObject }
        .getOrElse { return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE) }
    if (root["ok"]?.jsonPrimitive?.booleanOrNull != true) {
        return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE)
    }
    val array = root["plugins"]?.jsonArray
        ?: return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE)
    val entries = mutableListOf<PluginListEntry>()
    for (element in array) {
        val obj = element as? JsonObject ?: return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE)
        val pluginId = obj.textOf("pluginId")
            ?: return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE)
        val version = obj.textOf("version")
            ?: return PluginCatalogResult.Failed(PluginCatalogFailure.BAD_RESPONSE)
        entries += PluginListEntry(
            pluginId = pluginId,
            name = obj.textOf("name") ?: pluginId,
            version = version,
            type = obj.textOf("type") ?: "unknown",
            state = obj.textOf("status").toRunState(),
            enabled = obj["enabled"]?.jsonPrimitive?.booleanOrNull ?: false,
        )
    }
    return PluginCatalogResult.Ready(entries)
}

private fun JsonObject.textOf(key: String): String? =
    this[key]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

/** 控制面 status 到界面状态的唯一映射；未知值不猜成在线，落到 UNKNOWN 如实标注。 */
fun String?.toRunState(): PluginRunState = when (this) {
    "online" -> PluginRunState.ONLINE
    "offline" -> PluginRunState.OFFLINE
    "installed" -> PluginRunState.INSTALLED
    "disabled" -> PluginRunState.DISABLED
    else -> PluginRunState.UNKNOWN
}
