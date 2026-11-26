// SPDX-License-Identifier: GPL-3.0-only
@file:OptIn(ExperimentalForeignApi::class)

package com.kapp.tenon.core.controlplane

import com.kapp.tenon.core.protocol.AppFlavor
import com.kapp.tenon.core.protocol.FlavorMode
import com.kapp.tenon.rust.controlplane.control_plane_check_binding
import com.kapp.tenon.rust.controlplane.control_plane_check_request_flavor
import com.kapp.tenon.rust.controlplane.control_plane_flavor_fields
import com.kapp.tenon.rust.controlplane.control_plane_flavor_from_id
import com.kapp.tenon.rust.controlplane.control_plane_free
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
 * 真正的双端对拍：把 Kotlin 生产实现 [AppFlavor] 真跑出来的每一个端口/字段，
 * 与被链进同一个 iOS 模拟器二进制的 Rust C ABI（桌面 core 同一份源码）逐条比。
 * 断言的期望值全部来自 Kotlin 生产对象，不是手抄常量。
 *
 * 这是 flavor 判据 parity；route 判据 parity 在 :rust-interop 的
 * ControlPlaneCabiIosCinteropTest 里，与从 Kotlin 生产源码生成的路由表对拍。
 */
class ControlPlaneFlavorParityIosTest {
    private fun takeOut(ptr: CPointer<ByteVar>?, len: ULong): String? {
        if (ptr == null) return null
        return try {
            ptr.readBytes(len.toInt()).toKString()
        } finally {
            control_plane_free(ptr, len)
        }
    }

    private fun callOut(call: (CPointer<ULongVar>) -> CPointer<ByteVar>?): String? = memScoped {
        val len = alloc<ULongVar>()
        takeOut(call(len.ptr), len.value)
    }

    // cinterop maps `const char *` to Kotlin String?; byte length is a separate
    // size_t argument, so derive it from UTF-8 (same shape as crypto-stdlib seam).
    private fun utf8Len(value: String): ULong = value.encodeToByteArray().size.toULong()

    private fun flavorCode(mode: FlavorMode): Int =
        if (mode == FlavorMode.RELEASE) 0 else 1

    private fun fields(code: Int): String? = callOut { control_plane_flavor_fields(code, it) }

    private fun fromId(id: String): String? =
        callOut { control_plane_flavor_from_id(id, utf8Len(id), it) }

    private fun binding(code: Int, port: Int): String? =
        callOut { control_plane_check_binding(code, port.toUShort(), it) }

    private fun requestFlavor(code: Int, declared: String?): String? = callOut { out ->
        if (declared == null) control_plane_check_request_flavor(code, null, 0uL, out)
        else control_plane_check_request_flavor(code, declared, utf8Len(declared), out)
    }

    private fun jsonField(obj: String, key: String): String {
        val m = Regex("\"$key\":(\"[^\"]*\"|-?\\d+)").find(obj)
            ?: error("missing $key in $obj")
        return m.groupValues[1].trim('"')
    }

    @Test
    fun everyKotlinAppFlavorFieldMatchesRustCAbi() {
        for (mode in FlavorMode.entries) {
            val kotlin = AppFlavor.of(mode) // 真正的 Kotlin 生产对象
            val code = flavorCode(mode)
            val rust = assertNotNull(fields(code), "C ABI returned NULL — native did not run")
            assertEquals(kotlin.mode.id, jsonField(rust, "id"), "flavor id: $mode")
            assertEquals(kotlin.controlPlanePort.toString(), jsonField(rust, "controlPlanePort"), "control plane port: $mode")
            assertEquals(kotlin.udpPort.toString(), jsonField(rust, "udpPort"), "UDP port: $mode")
            assertEquals(kotlin.tcpPort.toString(), jsonField(rust, "tcpPort"), "TCP port: $mode")
            assertEquals(kotlin.mdnsServiceType, jsonField(rust, "mdnsServiceType"), "mDNS: $mode")
            assertEquals(kotlin.scheme, jsonField(rust, "scheme"), "scheme: $mode")
            assertEquals(kotlin.desktopDataDirSuffix, jsonField(rust, "dataDirSuffix"), "data dir suffix: $mode")
            // from_id 与 Kotlin FlavorMode.fromIdOrNull 同口径
            assertEquals(kotlin.mode.id, fromId(mode.id), "fromId: $mode")
        }
        assertEquals("null", fromId("staging"), "Kotlin fromIdOrNull 的 null 结论必须是普通字符串")
    }

    @Test
    fun bindingVerdictsMatchKotlinPortSingleSource() {
        for (mode in FlavorMode.entries) {
            val kotlin = AppFlavor.of(mode)
            val code = flavorCode(mode)
            val otherPort = if (mode == FlavorMode.RELEASE) {
                AppFlavor.Debug.controlPlanePort
            } else {
                AppFlavor.Release.controlPlanePort
            }
            assertEquals("ok", binding(code, kotlin.controlPlanePort), "own port: $mode")
            assertEquals("err", binding(code, otherPort), "cross-flavor port must be refused: $mode")
        }
    }

    @Test
    fun requestFlavorVerdictsMatchKotlinDeclarationRule() {
        for (mode in FlavorMode.entries) {
            val code = flavorCode(mode)
            val other = if (mode == FlavorMode.RELEASE) FlavorMode.DEBUG else FlavorMode.RELEASE
            assertEquals("ok", requestFlavor(code, null), "absent declaration is allowed: $mode")
            assertEquals("ok", requestFlavor(code, mode.id), "same flavor: $mode")
            assertEquals("err", requestFlavor(code, other.id), "cross-flavor declaration: $mode")
            assertEquals("err", requestFlavor(code, "staging"), "unknown declaration: $mode")
        }
    }
}
