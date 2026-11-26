// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import com.kapp.tenon.agent.drivers.DriverEvent
import com.kapp.tenon.agent.drivers.DriverLineLimits
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * 派单路径上两份事件表的**条数闸**（P1-4 的另一半，与驱动的字符总量预算互补）。
 *
 * 驱动侧 `DriverLineLimits.MAX_TOTAL_CHARS` 把流的总字符数钉在 4 MiB，但「每行几十字节」
 * 仍能拼出十几万条 —— `taskEvents`（bot 桥的输入）与 `collected`（HTTP 响应的 events 数组）
 * 各自都是 `mutableListOf`，没有条数上限就还是能撑爆宿主。这里按台账 `maxEventsPerSession`
 * 同量级给两者各一道闸：**不静默丢**，越界时追加一条明确的错误行/Error 事件再停收，
 * 后续事件不再进内存。完整流仍在会话台账里，调用方可以按 sessionId 查。
 *
 * 之所以独立成文件而不是继续塞进网关文件：那个文件被 `ControlPlaneRouteSplitTest` 的
 * 800 行预算钉着，而这份纪律与「驱动总量预算」是同一件事的两侧，放一起更容易对拍。
 */

/** HTTP 响应的事件数组：到上限后只收一条明确错误行，其余不再进内存。 */
internal class BoundedResponseEvents(
    private val limit: Int = DriverLineLimits.MAX_TASK_EVENTS,
) {
    val events = mutableListOf<JsonObject>()
    private var overflowReported = false

    fun accept(eventType: String, cursor: Long, summary: String?, body: String?) {
        if (events.size >= limit) {
            if (!overflowReported) {
                overflowReported = true
                events += buildJsonObject {
                    put("cursor", cursor)
                    put("eventType", "error")
                    put(
                        "summary",
                        "response event budget exceeded (" + limit + "); full stream is in the session ledger",
                    )
                }
            }
            return
        }
        events += buildJsonObject {
            put("cursor", cursor)
            put("eventType", eventType)
            summary?.let { put("summary", it) }
            body?.let { put("body", it) }
        }
    }
}

/**
 * bot 桥输入事件表：到上限后以一条 `DriverEvent.Error` 收口，只报一次。
 *
 * [accept] 返回 false 表示这条事件被挡在闸外；调用方应立刻 [consumeOverflow] 取走
 * 那条收口 Error（记台账 + 转发 onEvent，让桥与响应都看见原因）。返回 null 说明
 * 收口 Error 已经被取过，后面被挡的事件只需跳过，不再重复报错。
 */
internal class BoundedTaskEvents(
    private val limit: Int = DriverLineLimits.MAX_TASK_EVENTS,
) {
    val events = mutableListOf<DriverEvent>()
    private var overflow: DriverEvent.Error? = null

    /** @return true = 事件已接纳，调用方继续映射；false = 已到上限，事件未进内存。 */
    fun accept(event: DriverEvent): Boolean {
        if (events.size < limit) {
            events += event
            return true
        }
        if (overflow == null) {
            overflow = DriverEvent.Error(
                "plugin task exceeded " + limit + " events; host truncated the stream " +
                    "(full detail in the session ledger)",
            )
            events += overflow!!
        }
        return false
    }

    /** 取走（并清空）那条收口 Error，保证只记一次台账。 */
    fun consumeOverflow(): DriverEvent.Error? {
        val taken = overflow
        overflow = null
        return taken
    }
}
