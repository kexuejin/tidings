// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.session

/** iOS：群标题的 Rust native verdict 通道已随 seam 剥离，装 null（Kotlin 算法为准）。 */
actual fun installPlatformSessionGroupTitleVerdict() {
    SessionGroupTitleSupport.install(null)
}
