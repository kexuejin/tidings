// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.platform.InMemoryAppPlatform
import com.kapp.tenon.platform.QrScanner
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking

/**
 * 设置页「公网中继」这条写路径的判据。
 *
 * 钉的是三件在界面上看不出来的事：
 * 1. **脏值不落盘**：手填入口可以打出 `relay.example.com:8788` / `ws://…`，而
 *    `handleSetRemoteRelay` 以前对空串也照存 —— 存进去之后 `RemoteRelayClient` 拼出的地址
 *    没有 scheme，症状是「配好了但永远离线」，用户只会去怀疑地址。
 * 2. **读数如实**：`remoteRelayStatusFlow` 是设置卡的唯一数据源，它的 `online` 必须来自探活、
 *    `problem` 必须来自「本机有没有 HTTP 通路」，不能靠「配了就绿」。
 * 3. **清除之后不残留**：在线态必须一起归零（本仓在别处栽过「停掉之后留着上一次的健康」）。
 *
 * 反向验证：把 `handleSetRemoteRelay` 开头那段 `normalizeRemoteRelayUrl` 闸删掉，
 * `aBadAddressIsRejectedInsteadOfStored` 变红；把 `publishRemoteRelayStatus` 里的
 * `problem =` 那行删掉，`aDeviceWithoutAnHttpPathSaysSoInsteadOfLookingOffline` 变红。
 */
class RemoteRelaySetupControllerTest {

    @Test
    fun aBareHostIsNormalizedBeforeItIsStored() = runBlocking {
        val controller = controller(this)
        controller.setRemoteRelay(url = "  relay.example.com:8788  ", token = "  tok  ", nodeId = "", nick = "")
        val saved = controller.state.value.settings.remoteRelay
        assertEquals("https://relay.example.com:8788", saved?.url)
        assertEquals("tok", saved?.token)
        // 空串要归一成 null，否则界面会把「一个空的对端标识」当成真值显示出来。
        assertNull(saved?.nodeId)
        assertNull(saved?.nick)
        assertTrue(saved?.enabled == true)
    }

    @Test
    fun aBadAddressIsRejectedInsteadOfStored() = runBlocking {
        val controller = controller(this)
        controller.setRemoteRelay(url = "ws://relay.example.com", token = "tok")
        // 没落盘。
        assertNull(controller.state.value.settings.remoteRelay)
        // 而且要**说清为什么**（设置子页没有横幅宿主，这条横幅是上一层的唯一回声）。
        assertEquals(BannerMessage.InvalidHost, controller.state.value.banner?.message)

        // 空地址同样拒：以前它是照存的。
        controller.setRemoteRelay(url = "   ", token = "tok")
        assertNull(controller.state.value.settings.remoteRelay)
    }

    @Test
    fun theStatusFlowReflectsTheSavedConfig() = runBlocking {
        val controller = controller(this)
        assertEquals(RemoteRelayStatus(), controller.remoteRelayStatusFlow.value)

        controller.setRemoteRelay(url = "https://relay.example.com", token = "tok", nodeId = "n1")
        controller.refreshPeers()
        val status = controller.remoteRelayStatusFlow.value
        assertEquals("https://relay.example.com", status.configured?.url)
        assertTrue(status.isConfigured)
        // 还没探活过：不能先骗一次在线（handleStartRemoteRelay 的 KDoc 同一条纪律）。
        assertTrue(!status.online)
    }

    @Test
    fun aDeviceWithoutAnHttpPathSaysSoInsteadOfLookingOffline() = runBlocking {
        // InMemoryAppPlatform 有 InMemorySimpleHttpClient ⇒ 这里没有 problem。
        val withHttp = controller(this)
        withHttp.setRemoteRelay(url = "https://relay.example.com", token = "tok")
        withHttp.refreshPeers()
        assertNull(withHttp.remoteRelayStatusFlow.value.problem)

        // 纯函数两向：这一格写反了，界面就会对着一台好设备说「你连不上」。
        assertNull(remoteRelayProblemFor(hasHttpPath = true))
        assertEquals(RemoteRelayProblem.NoHttpClient, remoteRelayProblemFor(hasHttpPath = false))
    }

    @Test
    fun clearingWipesTheStatusToo() = runBlocking {
        val controller = controller(this)
        controller.setRemoteRelay(url = "https://relay.example.com", token = "tok", nodeId = "n1")
        controller.refreshPeers()
        assertTrue(controller.remoteRelayStatusFlow.value.isConfigured)

        controller.clearRemoteRelay()
        controller.refreshPeers()
        assertNull(controller.state.value.settings.remoteRelay)
        // 状态流不能留着上一条配置：卡上会继续显示一台已经删掉的中继。
        assertNull(controller.remoteRelayStatusFlow.value.configured)
        assertEquals(BannerMessage.RemoteRelayCleared, controller.state.value.banner?.message)
    }

    // ---- 装置 ----

    private fun controller(scope: CoroutineScope): RelayController = RelayController(
        platform = InMemoryAppPlatform(
            qrScanner = object : QrScanner {
                override suspend fun scan(): String? = null
                override suspend fun scanImage(path: String): String? = null
            },
        ),
        store = MemoryRelaySettingsStore(),
        scope = scope,
        version = "relay-test",
    )

    private class MemoryRelaySettingsStore : SettingsStore {
        private var current: RelaySettings? = RelaySettings(
            nodeId = "abc12345-0000-4000-8000-000000000000",
            nick = "我的手机",
            udpPort = 0,
            tcpPort = 0,
        )

        override fun load(): RelaySettings? = current

        override fun save(settings: RelaySettings) {
            current = settings
        }
    }
}
