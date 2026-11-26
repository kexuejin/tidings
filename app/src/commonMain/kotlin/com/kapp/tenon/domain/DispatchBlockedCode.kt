// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

/**
 * blocked 卡「把这支队伍加进本群」主行动的 id 前缀（`attach-team:<teamId>`）。
 *
 * 发送端（宿主拼卡面按钮）与接收端（宿主处理动作）必须是**同一个字面量** ——
 * 分开写两份时，「按钮发的是 attach-team:tm-1、分支认的是 attach-team」这类漂移
 * 只在真机点下去那一刻暴露，且表现为「点了没反应」。UI 侧（`composeApp`）也读这条。
 */
public const val ATTACH_TEAM_ACTION_PREFIX: String = "attach-team:"
