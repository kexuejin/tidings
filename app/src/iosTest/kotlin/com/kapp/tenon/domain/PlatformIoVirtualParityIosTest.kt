// SPDX-License-Identifier: GPL-3.0-only
@file:OptIn(ExperimentalForeignApi::class)

package com.kapp.tenon.domain

import com.kapp.tenon.rust.platformio.platform_io_free
import com.kapp.tenon.rust.platformio.platform_io_is_virtual_interface_name
import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.ULongVar
import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.readBytes
import kotlinx.cinterop.toKString
import kotlinx.cinterop.value
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * 真正的双端对拍：把 Kotlin 生产函数 [isVirtualInterfaceName] 真跑出来的裁决，
 * 与同一 iOS 模拟器二进制里经 cinterop 真调的 Rust C ABI 逐条比。
 *
 * 期望值**不是手抄常量**：每条都现场调用 Kotlin 生产函数。Rust 侧与桌面 core
 * 共用同一份 `is_virtual_interface_name`（见 crates/platform-io/src/c_abi.rs）。
 */
class PlatformIoVirtualParityIosTest {
    private fun takeOut(ptr: CPointer<ByteVar>?, len: ULong): String? {
        if (ptr == null) return null
        return try {
            ptr.readBytes(len.toInt()).toKString()
        } finally {
            platform_io_free(ptr, len)
        }
    }

    private fun rustVerdict(name: String): String? = memScoped {
        val out = alloc<ULongVar>()
        val utf8Len = name.encodeToByteArray().size.toULong()
        takeOut(platform_io_is_virtual_interface_name(name, utf8Len, out.ptr), out.value)
    }

    @Test
    fun kotlinAuthorityMatchesRustCAbiAcrossNameShapes() {
        val cases = listOf(
            "utun5", "feth2730", "tailscale0", "tun0", "UTUN5", "  Tun9 ",
            "en1", "wlan0", "eth0", "", "bridge0", "awdl0", "llw0",
            "  tailScale-2  ", "TUN", "feth", "not-a-tunnel",
        )
        for (name in cases) {
            val kotlinVerdict = isVirtualInterfaceName(name).toString()
            val rust = rustVerdict(name)
            assertNotNull(rust, "$name: C ABI returned NULL — native did not run")
            assertEquals(kotlinVerdict, rust, "$name: Kotlin authority vs Rust C ABI")
        }
    }
}
