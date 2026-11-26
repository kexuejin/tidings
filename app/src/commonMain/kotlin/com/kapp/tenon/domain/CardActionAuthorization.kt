// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

/**
 * 看板卡动作的**权限门**（P0-4）。判定本体复用 [canApproveAgentRequest] 的既有权限模型
 * （经 [canApproveAgentWork] 取切片），这里只把「哪个动作需要审批权」这件事收在一份。
 *
 * fail-closed：未知动作、无审批权、拿不到 decidedBy 一律不许处置；
 * 「我点了批准看板还待审批」那类静默分裂，根因就是宿主没有复校 decidedBy。
 */
object CardActionAuthorization {
    /** 需要宿主审批权的动作（转人工是其中最重的一档）。 */
    private val PRIVILEGED = setOf(InvokeBoardActions.TAKEOVER)

    fun requiresApproval(actionId: String): Boolean = actionId in PRIVILEGED

    fun mayDecide(actionId: String, canApprove: Boolean, decidedBy: String?): Boolean {
        if (actionId !in InvokeBoardActions.ALL) return false
        if (!requiresApproval(actionId)) return true
        return canApprove && !decidedBy.isNullOrBlank()
    }
}
