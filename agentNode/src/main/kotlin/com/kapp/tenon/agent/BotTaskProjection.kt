// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

/**
 * 一次 bot 任务事件的 IM 投影结论 —— 派单口据此判定「消息真的写成了没」。
 *
 * 过去 `onBotTaskEvents` 是 Unit 回调：桥 fail-closed 拒绝时结论被丢弃，派单口只看
 * sessionId 就报 Ran —— 插件跑完、UI 显示"已派发"、IM 零消息、运行态还推进（下次
 * 不补跑）。这里把结论做成 typed 接缝，从宿主桥一路回传到派单口；类型只住在 agentNode，
 * 不让控制面反过来依赖 bot-im。
 */
sealed interface BotTaskProjection {
    /** 这次派单没有请求投影（无 convId / 插件不在白名单 / 没有事件）——没写成消息。 */
    data object NotRequested : BotTaskProjection

    /** 宿主桥确认写成了消息。 */
    data object Written : BotTaskProjection

    /** 宿主桥 fail-closed 拒收；理由原样带出，不许吞成泛泛的"失败"。 */
    data class Rejected(val reason: String) : BotTaskProjection
}
