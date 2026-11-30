// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.CodecProfile
import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.ProfilePayload
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 分级声明（D-018 方案 b）的**核心读数**：桌面广播 caps 无论 luciola 开关如何，
 * 都必须 ≤ [Limits.CAPS] 且过 [CodecProfile.validateProfile] —— task-10 实锤的
 * 存量自拒（luciola-on 桌面 18 项被对端整份拒收 ⇒ 握手死）从这里起不再可能。
 *
 * 四种组合各有判据（luciola on/off × 手机/桌面）：
 *  - 桌面 on/off：fch1/scr1 不在广播里（改由本地事实 × 对端 caps 协商），清单 ≤16 且合法；
 *  - 手机 on（默认开）：13 项，合法；
 *  - 桌面 luciola-on 若仍把 fch1/scr1 加回去 ⇒ 超限（这条由「不在清单」的反向断言钉住 ——
 *    谁把广播分级撤了，这条红）。
 */
class CapsBroadcastTieringTest {

    private fun settings() = RelaySettings(nodeId = "self", nick = "demo-mac-97", profileRev = 1)

    private fun valid(p: Profile): Boolean {
        val json = Codec.wireJson.encodeToString(ProfilePayload.serializer(), ProfilePayload(p))
        return CodecProfile.validateProfile(
            (Codec.wireJson.parseToJsonElement(json) as kotlinx.serialization.json.JsonObject)
                .getValue("profile"),
        )
    }

    @Test
    fun desktopBroadcastStaysWithinCapsBudgetRegardlessOfLuciola() {
        val s = settings()
        val on = s.toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false,
        )
        // 注意：luciola 数据面可用性（原 fileOverChannel/screenOverChannel 实参）已不进
        // 广播 —— 两个开关值对广播面不再有影响，这里只验「无论什么状态都 ≤16 且合法」。
        assertTrue(on.caps.size <= Limits.CAPS, "桌面广播必须 ≤16：实际 " + on.caps.size)
        assertTrue(valid(on), "桌面广播必须过 validateProfile（存量自拒不再可能）")
    }

    @Test
    fun desktopLuciolaChannelsAreNeverBroadcast() {
        val on = settings().toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false,
        )
        assertFalse(
            MsgTypes.CAP_FILE_CHANNEL in on.caps,
            "fch1 停止广播（D-018 分级声明）—— 谁把它加回广播，这条红",
        )
        assertFalse(
            MsgTypes.CAP_SCREEN_CHANNEL in on.caps,
            "scr1 停止广播（D-018 分级声明）",
        )
    }

    @Test
    fun phoneBroadcastRemainsValidWithAgc1() {
        val phone = settings().toProfile(host = "phone", ver = "relay-0.1.0")
        assertTrue(phone.caps.size <= Limits.CAPS, "手机广播 ≤16")
        assertTrue(valid(phone), "手机广播合法")
        assertTrue(
            MsgTypes.CAP_AGENT_CHANNEL in phone.caps,
            "手机保留 agc1（D-017 修订：解得动 Channel 帧）",
        )
        assertTrue(
            MsgTypes.CAP_ATTACHMENT in phone.caps,
            "手机保留 att1（附件卡）：att1 只从桌面档让位 —— 手机预算未满，没有理由放弃",
        )
    }

    @Test
    fun desktopBroadcastIsExactlyTheSixteenItemTier() {
        val on = settings().toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false,
        )
        // 精确清单钉住：桌面广播 = 身份族 16 项（luciola 两项已移出）—— 数量级变了这条红。
        assertEquals(16, on.caps.size, "桌面广播清单 = 16 项（分级后）")
    }

    @Test
    fun desktopBroadcastTradesAttachmentCapForToolRulesCap() {
        val on = settings().toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false,
        )
        // 预算裁决（见 RelaySettings.caps 的 att1 注）：桌面 16/16 满额，atr1 进来
        // att1 让位 —— 桌面自己的事件走同进程直投不受影响，唯一代价是远程会话的
        // 附件卡退回文本占位。谁把 att1 加回桌面档，上面那条 16 项的钉子会红。
        assertFalse(
            MsgTypes.CAP_ATTACHMENT in on.caps,
            "att1 不在桌面广播档（D-018 分级裁决：预算让位给 atr1）",
        )
        assertTrue(
            MsgTypes.CAP_AGENT_TOOL_RULES in on.caps,
            "宿主必须声明 atr1 —— 手机的免批表读撤按对端 caps 门控，宿主不声明 = 功能整条死",
        )
    }

    // ---- WAN 腾位（docs/plans/2026-11-30-tenon-wan-design.md）----
    // 三条原有钉子（≤16 / 无 fch1-scr1 / 恰好16）一字不改；下面补「开启 WAN 后仍守预算」。

    @Test
    fun desktopWanBroadcastStaysWithinBudgetAndDeclaresWan() {
        val on = settings().toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false, wanEnabled = true,
        )
        assertTrue(on.caps.size <= Limits.CAPS, "开启 WAN 后桌面广播仍必须 ≤16：实际 " + on.caps.size)
        assertTrue(valid(on), "开启 WAN 后桌面广播仍必须过 validateProfile")
        assertTrue(MsgTypes.CAP_WAN in on.caps, "开启 WAN 必须如实声明 wan1")
        assertFalse(MsgTypes.CAP_REMOTE_VIEW in on.caps, "WAN 腾位让出 rv1（桌面 16/16 满额）")
        assertFalse(MsgTypes.CAP_FILE_CHANNEL in on.caps, "fch1 永不广播")
        assertFalse(MsgTypes.CAP_SCREEN_CHANNEL in on.caps, "scr1 永不广播")
    }

    @Test
    fun wanIsNeverBroadcastUnlessEnabled() {
        val off = settings().caps()
        assertFalse(MsgTypes.CAP_WAN in off, "未开启 WAN 时绝不声明 wan1（fail-closed）")
        val desktopOff = settings().toProfile(
            host = "mac", ver = "relay-0.1.0", remoteView = true, remoteShare = true,
            advertiseAgent = true, channelCapable = false,
        )
        assertFalse(MsgTypes.CAP_WAN in desktopOff.caps)
        assertTrue(MsgTypes.CAP_REMOTE_VIEW in desktopOff.caps, "未开 WAN 时 rv1 照常声明（行为零变化）")
    }
}
