// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.core.transport.UdpTransport
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.domain.createMessageStore
import com.kapp.tenon.domain.createSettingsStore
import com.kapp.tenon.platform.AppPlatform
import com.kapp.tenon.platform.DataDirectoryProvider
import com.kapp.tenon.platform.InMemoryAppPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.util.Comparator
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * P0-1 运行期回归：桌面生产装配必须**真的打开**控制面回环 HTTP 监听。
 *
 * 与 [DesktopMinimalHostingAssemblyTest] 的源码文本守卫不同，这里测的是行为：
 * 真起一个 [DesktopMinimalHosting]、真让跟随循环挂上控制面，然后对 [DesktopMinimalHosting.controlPlanePort]
 * 指向的回环端口做**真 TCP 连接 + 真 GET /healthz**；装配漏掉控制面的 start() 时，
 * 要么端口根本不存在、要么 boundPort 停在初值，探针都会失败。stop() 之后再探同一端口必须连不上。
 *
 * 夹具刻意用临时数据目录 + 端口 0（系统分配），不碰真机端口与真机数据目录；
 * 运行时以真实 [NodeRuntime] 提供（控制面需要它的 nodeId / inbound），
 * 通过反射放进控制器的 internal runtime 字段 —— 只影响测试夹具，不改生产装配与领域层可见性。
 * 等待全部走「真探针 + 有界观测窗」，没有靠固定 sleep 赌时序。
 */
class DesktopMinimalHostingRuntimeTest {

    private lateinit var scope: CoroutineScope
    private lateinit var dataDir: File
    private lateinit var runtime: NodeRuntime
    private lateinit var controller: RelayController
    private var hosting: DesktopMinimalHosting? = null

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        dataDir = Files.createTempDirectory("minimal-hosting-runtime-").toFile()
        val platform: AppPlatform = InMemoryAppPlatform(
            dataDirectory = object : DataDirectoryProvider {
                override fun dataDirectory(): String = File(dataDir, "im").absolutePath
                override fun cacheDirectory(): String = File(dataDir, "im/cache").absolutePath
            },
        )
        controller = RelayController(
            platform = platform,
            store = createSettingsStore(platform),
            scope = scope,
            messageStore = createMessageStore(platform),
        )
        runtime = NodeRuntime(
            messengerTransportFactory = { _ -> UdpTransport(0, ControlPlane.LOOPBACK) },
            profile = Profile.mobile(
                nodeId = newId(),
                nick = "Minimal Hosting Runtime Host",
                host = "relay-host",
                ver = "relay-test",
            ),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }

        // RelayController.runtime 是 app 模块的 internal，桌面测试模块不可直接写；
        // 反射只为把上面这个真 runtime 放到跟随循环 activeRuntime() 看得见的位置。
        RelayController::class.java.getDeclaredField("runtime").apply { isAccessible = true }
            .set(controller, runtime)
    }

    @AfterTest
    fun tearDown() {
        runCatching { hosting?.stop() }
        runCatching { runBlocking { runtime.stop() } }
        scope.cancel()
        deleteTreeSafely(dataDir)
    }

    @Test
    fun `装配后回环端口真可连且healthz回真身份_stop后端口关闭`() = runBlocking {
        val underTest = DesktopMinimalHosting(controller, scope, httpPort = 0)
        hosting = underTest

        underTest.start()

        // 探针从生产装配自己的 controlPlanePort 取端口，不猜、不写死。
        val port = awaitListening { underTest.controlPlanePort }
        assertTrue(port > 0, "controlPlanePort 必须是 start() 更新后的真实端口")

        val response = healthz(port)
        assertEquals(200, response.first, "GET /healthz 必须真拿到响应")
        assertTrue(response.second.contains("nodeId"), "healthz 必须回真实身份：" + response.second)
        assertTrue(response.second.contains("httpPort"), "healthz 必须回真实监听端口：" + response.second)
        println("[p0-1][runtime] listening port=" + port + " healthz=" + response.second)

        underTest.stop()
        awaitClosed(port)
        assertEquals(0, underTest.controlPlanePort, "detach 之后控制面端口应回到未连接")
        println("[p0-1][runtime] after stop port=" + port + " is closed")
    }

    // ---------------------------------------------------------------- 确定性探针

    /** 真 TCP 连接（带超时预算）；连不上就是 false，不伪造。 */
    private fun tcpConnect(port: Int): Boolean {
        if (port <= 0) return false
        return try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress("127.0.0.1", port), CONNECT_TIMEOUT_MS)
                true
            }
        } catch (t: Throwable) {
            false
        }
    }

    /** 真 HTTP GET /healthz；连接/读都带超时预算。 */
    private fun healthz(port: Int): Pair<Int, String> {
        val conn = URI("http://127.0.0.1:$port/healthz").toURL().openConnection() as HttpURLConnection
        conn.connectTimeout = CONNECT_TIMEOUT_MS
        conn.readTimeout = CONNECT_TIMEOUT_MS
        return try {
            val code = conn.responseCode
            val body = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.use { it.readBytes().decodeToString() } ?: ""
            code to body
        } finally {
            conn.disconnect()
        }
    }

    /**
     * 轮询等「端口真可连且 healthz 真回 200」。退出由确定事件决定，sleep 只是观测间隔，
     * 时限是愿意等多久（观测预算），不是「允许多慢」的断言（§2.7-6）。
     */
    private fun awaitListening(portOf: () -> Int): Int {
        val deadline = System.nanoTime() + OBSERVE_BUDGET_MS * 1_000_000L
        var lastPort = 0
        while (System.nanoTime() < deadline) {
            val port = portOf()
            lastPort = port
            if (port > 0 && tcpConnect(port)) {
                val response = runCatching { healthz(port) }.getOrNull()
                if (response?.first == 200) return port
            }
            Thread.sleep(POLL_INTERVAL_MS)
        }
        throw AssertionError(
            "桌面装配后控制面端口仍不可连/healthz 不回 200（最后读到的端口=$lastPort）",
        )
    }

    /** 轮询等 stop 后的端口彻底不可连（否定式断言同样要有界观测窗）。 */
    private fun awaitClosed(port: Int) {
        val deadline = System.nanoTime() + OBSERVE_BUDGET_MS * 1_000_000L
        while (System.nanoTime() < deadline) {
            if (!tcpConnect(port)) return
            Thread.sleep(POLL_INTERVAL_MS)
        }
        throw AssertionError("stop 之后端口 $port 仍在监听")
    }

    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 1_500
        const val OBSERVE_BUDGET_MS = 20_000L
        const val POLL_INTERVAL_MS = 25L
    }
}
