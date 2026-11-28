// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * `%zone`（IPv6 scope id）**不得改变地址的可达性类别**。
 *
 * 现场成因：`isPrivateOrLocal` 曾经「见到 `%` 就返回 true」。于是带网卡后缀的公网 GUA
 * （`2001:4860:4860::8888%en0`）被判成局域网 —— 经 `isLanAddress` 传导到
 * `CrossNetworkTransferPolicy`：对公网地址拨**明文**直连，并把同一条公网地址从 TLS 候选里
 * 摘掉。这违反 AGENTS §2.5「公网必须 TLS + 双向 pin，验不过就拒（fail-closed）」。
 *
 * 反向验证：把那条 `if (contains('%')) return true` 放回去，本类里所有「公网 GUA 带 zone」
 * 的 assertFalse 必须变红；恢复修复后回绿。
 */
class IpAddressZoneScopeTest {

    @Test
    fun publicGuaWithZoneIsNotLan() {
        assertFalse(
            IpAddressUtils.isPrivateOrLocal("2001:4860:4860::8888%en0"),
            "带 zone 的公网 GUA 仍是公网，不许因为 % 就升格成局域网",
        )
        assertFalse(
            IpAddressUtils.isPrivateOrLocal("[2001:4860:4860::8888%en0]"),
            "方括号包裹同样要剥掉 zone 再判",
        )
        assertFalse(
            IpAddressUtils.isPrivateOrLocal("2001:db8:2020:8494::9%wlan0"),
            "文档段 GUA 带 zone 也不是局域网",
        )
    }

    @Test
    fun isLanAddressWithZoneGuaIsFalseWhenNoLocalSuffix() {
        assertFalse(
            IpAddressUtils.isLanAddress("2001:4860:4860::8888%en0", emptyList()),
            "公网 GUA 带 zone 不能被 isLanAddress 判成局域网（明文直连与 TLS 取舍的唯一判据）",
        )
        assertFalse(
            IpAddressUtils.isLanAddress("2001:4860:4860::8888%en0", listOf("192.168.2.22")),
            "本机只有 IPv4 时，公网 GUA 带 zone 仍是公网",
        )
    }

    @Test
    fun linkLocalWithZoneStaysLan() {
        assertTrue(IpAddressUtils.isPrivateOrLocal("fe80::1%en0"), "链路本地带 zone 仍是局域网")
        assertTrue(IpAddressUtils.isPrivateOrLocal("fe80::1%wlan0"))
        assertTrue(IpAddressUtils.isLanAddress("fe80::1%en0", emptyList()))
    }

    @Test
    fun uniqueLocalWithZoneStaysPrivate() {
        assertTrue(IpAddressUtils.isPrivateOrLocal("fd00::1%en0"), "ULA 带 zone 仍是私网")
        assertTrue(IpAddressUtils.isPrivateOrLocal("fc12:3456::1%en0"))
        assertTrue(IpAddressUtils.isLanAddress("fd00::1%en0", emptyList()))
    }

    @Test
    fun zoneDoesNotBreakSamePrefixLanInference() {
        // 家用 LAN 常是 GUA-/64：zone 只是作用域修饰符，不参与前缀比较。
        val locals = listOf("2001:db8:2020:cb44::1%en0")
        assertTrue(
            IpAddressUtils.isLanAddress("2001:db8:2020:cb44::a1b2%en0", locals),
            "同 /64 的 GUA 带 zone 仍应判成局域网（同段推断不能被 zone 掐断）",
        )
    }

    @Test
    fun addressesWithoutZoneKeepPreviousVerdicts() {
        // 公网 IPv6 / IPv4
        assertFalse(IpAddressUtils.isPrivateOrLocal("2001:4860:4860::8888"), "公网 GUA 必须拒")
        assertFalse(IpAddressUtils.isPrivateOrLocal("8.8.8.8"))
        assertFalse(IpAddressUtils.isPrivateOrLocal("172.32.0.1"))
        // 私网 / 本机
        assertTrue(IpAddressUtils.isPrivateOrLocal("fd00::1"), "ULA")
        assertTrue(IpAddressUtils.isPrivateOrLocal("fe80::1"), "链路本地")
        assertTrue(IpAddressUtils.isPrivateOrLocal("::1"), "回环")
        assertTrue(IpAddressUtils.isPrivateOrLocal("127.0.0.1"))
        assertTrue(IpAddressUtils.isPrivateOrLocal("10.0.0.9"))
        assertTrue(IpAddressUtils.isPrivateOrLocal("192.168.2.82"))
        assertTrue(IpAddressUtils.isPrivateOrLocal("169.254.1.1"))
        // 非法 / 主机名
        assertFalse(IpAddressUtils.isPrivateOrLocal("mac.local"))
        assertFalse(IpAddressUtils.isPrivateOrLocal("%en0"), "只有 zone、没有地址本体")
        assertFalse(IpAddressUtils.isPrivateOrLocal("%"))
    }

    @Test
    fun getIpv6ScopeKeepsItsOwnContract() {
        // `getIpv6Scope` 的接口契约是「带 % 即 LINK_LOCAL」（拨号侧靠它把 zone 地址挡掉），
        // 修复只把这条契约从**可达性判定**里摘出去，不改它本身。
        assertEquals(Ipv6Scope.LINK_LOCAL, IpAddressUtils.getIpv6Scope("fe80::1%en0"))
        assertEquals(Ipv6Scope.LINK_LOCAL, IpAddressUtils.getIpv6Scope("2001:4860:4860::8888%en0"))
        assertEquals(Ipv6Scope.GLOBAL, IpAddressUtils.getIpv6Scope("2001:4860:4860::8888"))
    }
}
