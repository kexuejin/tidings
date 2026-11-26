// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent.source

import kotlinx.serialization.Serializable

/** 必填字段归一化：Kotlin 权威，规则与剥离前逐字相同。 */
private fun checkedField(raw: String?, field: String): String {
    require(!raw.isNullOrBlank()) { "$field must not be blank" }
    return raw.trim()
}

/**
 * Standardized 6-field event model for external ingress sources (§3.3).
 */
@Serializable
data class StandardSourceEvent(
    val id: String,
    val type: String,
    val subject: String,
    val summary: String,
    val detail: String,
    val link: String? = null,
) {
    companion object {
        const val MAX_SUMMARY_CHARS: Int = 200
        const val MAX_DETAIL_CHARS: Int = 4000

        fun create(
            id: String,
            type: String,
            subject: String,
            summary: String,
            detail: String,
            link: String? = null,
        ): StandardSourceEvent {
            val cleanId = checkedField(id, "id")
            val cleanType = checkedField(type, "type")
            val cleanSubject = checkedField(subject, "subject")

            return StandardSourceEvent(
                id = cleanId,
                type = cleanType,
                subject = cleanSubject,
                summary = summary.trim().take(MAX_SUMMARY_CHARS),
                detail = detail.trim().take(MAX_DETAIL_CHARS),
                link = link?.trim()?.ifBlank { null },
            )
        }
    }
}
