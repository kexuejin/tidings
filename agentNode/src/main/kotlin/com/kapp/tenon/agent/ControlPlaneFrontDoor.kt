// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

/**
 * 控制面入口处的前门接缝（机制验证用，不含业务逻辑）。
 *
 * 作用只有两个：
 *  1. 登记 whole-app 分析识别出的 6 个入口，让 Rust 前门知道它们的稳定 id；
 *  2. 在控制面每次分发前问一次裁决，作为 S1+ 接线的观测点。
 *
 * 默认没有 decider ⇒ 每次都答 `fallback-kotlin`，控制面行为与加这个接缝之前
 * 逐字一致。S1+ 可注入 JNI 实现的 decider；本类自身不做转发、不短路请求。
 */
internal object ControlPlaneFrontDoor {
    const val ENTRY_CONTROL_PLANE_HTTP: String = "control-plane-http"
    const val ENTRY_CONTROL_PLANE_META_HTTP: String = "control-plane-meta-http"
    const val ENTRY_TRANSPORT_LISTEN: String = "transport-listen"
    const val ENTRY_CLI_DRIVER_DOCTOR: String = "cli-driver-doctor"
    const val ENTRY_CLI_MAIN: String = "cli-main"
    const val ENTRY_DESKTOP_APP_MAIN: String = "desktop-app-main"

    /** 与前门路由表一一对应，顺序即 whole-app 分析给出的入口顺序。 */
    val ENTRY_IDS: List<String> = listOf(
        ENTRY_CONTROL_PLANE_HTTP,
        ENTRY_CONTROL_PLANE_META_HTTP,
        ENTRY_TRANSPORT_LISTEN,
        ENTRY_CLI_DRIVER_DOCTOR,
        ENTRY_CLI_MAIN,
        ENTRY_DESKTOP_APP_MAIN,
    )

    /** 裁决来源：null = 100% fallback；注入后才可能返回别的裁决。 */
    fun interface Decider {
        fun decide(entryId: String): String
    }

    @Volatile
    private var decider: Decider? = null

    /** S1+ 的接线点；传 null 回到 S0 默认行为。 */
    fun install(decider: Decider?) {
        this.decider = decider
    }

    /** 登记入口；不启动任何东西，不改变控制面状态。 */
    fun register(): List<String> = ENTRY_IDS

    /** 控制面分发前问一次；S0 恒为 fallback，调用方忽略返回值即可。 */
    fun beforeDispatch(entryId: String): String =
        decider?.decide(entryId) ?: "fallback-kotlin"
}
