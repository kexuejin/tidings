// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import kotlinx.serialization.Serializable

/** 一条发现建议的终局状态。已处理的簇永久不再产出，避免反复打扰机主。 */
@Serializable
enum class DiscoverySuggestionState { NEW, DISMISSED, PROMOTED }

/**
 * 由发现器产出、机主在自动化控制台处理的建议。
 *
 * 它只是「证据 + 下一步」，不含可执行动作：真正开工必须由机主生成草稿并确认。
 * [fingerprint] 是归一化的聚类键，也是与自动化任务去重、状态抑制的唯一身份。
 */
@Serializable
data class DiscoverySuggestion(
    val id: String,
    val fingerprint: String,
    val source: String,
    val kind: String,
    val title: String,
    val count: Int,
    val firstSeenAt: Long,
    val lastSeenAt: Long,
    val state: DiscoverySuggestionState = DiscoverySuggestionState.NEW,
    val createdAt: Long = 0L,
)
