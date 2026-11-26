// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

/**
 * JVM/Android：群标题的 Rust native verdict 通道已随 seam 剥离，装 null。
 * [SessionGroupTitleSupport] 的 Kotlin 原生算法为准，缺 hook 走正常返回路径。
 */
actual fun installPlatformSessionGroupTitleVerdict() {
    SessionGroupTitleSupport.install(null)
}
