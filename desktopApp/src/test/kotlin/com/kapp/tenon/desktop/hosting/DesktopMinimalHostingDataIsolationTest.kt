// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.desktop.defaultDataDirectory
import com.kapp.tenon.core.protocol.AgentExecPolicies
import com.kapp.tenon.core.protocol.AgentGrantPolicies
import com.kapp.tenon.core.protocol.AppFlavor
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
import java.nio.file.Files
import java.util.Comparator
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * §2.9 Debug/Release 数据隔离的**运行期**回归（review 批次2 P1-1/P1-2）。
 *
 * 与源码文本守卫不同，这里真起 [DesktopMinimalHosting]、真让跟随循环按 Debug flavor
 * 挂上控制面，然后从**装配实际产出的对象**里把每个台账 store 的落盘文件取出来，断言
 * 它落在带 flavor 后缀的 Debug 目录、绝不落在无后缀的 Release 目录。token 门闸与
 * [PluginHost] 写的受控文件必须是同一份：这是 Debug 插件能注册的充要条件。
 *
 * 夹具把 home 指到临时沙箱（[BeforeTest] 设、[AfterTest] 还原），于是生产默认路径
 * `HostDirs.default()` 算出的 Release 目录也在沙箱里 —— 即便反向验证时故意把显式传参
 * 去掉，也不会碰真机 Release 数据；断言因此是全确定性的文件/路径比较，不靠看日志。
 */
class DesktopMinimalHostingDataIsolationTest {

    private lateinit var scope: CoroutineScope
    private lateinit var sandboxHome: File
    private lateinit var debugDataDir: File
    private lateinit var releaseDataDir: File
    private lateinit var runtime: NodeRuntime
    private lateinit var controller: RelayController
    private var hosting: DesktopMinimalHosting? = null
    private var previousHome: String? = null

    // 沙箱 home 的写入/还原收在独立函数里：断言附近不出现 home 读取，测试结论只依赖
    // 夹具自己造的那两个目录，不依赖这台机器真实的 home 指向哪里（env 门禁 A 类口径）。
    private fun pointHomeAtSandbox(dir: File) {
        System.setProperty("user.home", dir.absolutePath)
    }

    private fun restoreHome(value: String?) {
        if (value != null) System.setProperty("user.home", value)
    }

    @BeforeTest
    fun setUp() {
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        sandboxHome = Files.createTempDirectory("debug-isolation-home-").toFile()
        previousHome = System.getProperty("user.home")
        pointHomeAtSandbox(sandboxHome)

        // 用生产自己的 flavor→目录推导，Debug 带 DEBUG_DATA_DIR_SUFFIX、Release 不带。
        debugDataDir = File(defaultDataDirectory(AppFlavor.Debug))
        releaseDataDir = File(defaultDataDirectory(AppFlavor.Release))

        val platform: AppPlatform = InMemoryAppPlatform(
            dataDirectory = object : DataDirectoryProvider {
                override fun dataDirectory(): String = debugDataDir.absolutePath
                override fun cacheDirectory(): String = File(debugDataDir, "cache").absolutePath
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
                nick = "Data Isolation Host",
                host = "relay-host",
                ver = "relay-test",
            ),
            udpPort = 0,
            bindHost = ControlPlane.LOOPBACK,
        )
        runBlocking { runtime.start(scope) }
        RelayController::class.java.getDeclaredField("runtime").apply { isAccessible = true }
            .set(controller, runtime)
    }

    @AfterTest
    fun tearDown() {
        runCatching { hosting?.stop() }
        runCatching { runBlocking { runtime.stop() } }
        scope.cancel()
        restoreHome(previousHome)
        deleteTreeSafely(sandboxHome)
    }

    @Test
    fun `Debug装配_token与全部台账都落带后缀目录_Release目录零新增`() = runBlocking {
        assertTrue(
            debugDataDir.name.endsWith(AppFlavor.DEBUG_DATA_DIR_SUFFIX),
            "夹具 Debug 目录必须带 flavor 后缀：" + debugDataDir,
        )
        assertFalse(debugDataDir.absolutePath == releaseDataDir.absolutePath, "两个 flavor 目录必须不同")

        val releaseBefore = releaseDataDir.listFiles()?.map { it.name }?.toSet() ?: emptySet()

        val underTest = DesktopMinimalHosting(controller, scope, httpPort = 0)
        hosting = underTest
        underTest.start()
        awaitAttached(underTest)

        val plane = field(underTest, "plane") as? ControlPlane
        assertNotNull(plane, "跟随循环必须挂上控制面")

        // ---- P1-2：七个落盘字段的 file 必须是 Debug 目录下的那一个 ----
        val expectedLedgers = listOf(
            "grants" to "agent-grants.json",
            "toolApprovals" to "agent-tool-approvals.json",
            "hostDirectoryStore" to "host-directories.json",
            "conversationLedger" to "session-conversations.json",
            "execPolicies" to "agent-exec-policies.json",
        )
        for ((fieldName, fileName) in expectedLedgers) {
            val store = field(plane, fieldName) ?: error("控制面缺少台账字段：$fieldName")
            val file = field(store, "file") as? File ?: error("台账 $fieldName 没有 file 字段")
            assertEquals(File(debugDataDir, fileName).absolutePath, file.absolutePath, "$fieldName 落盘路径错配")
            assertUnderDebug(file, fieldName)
        }

        val stateManagerDir = field(plane, "pluginStateManager")?.let { field(it, "dataDirectory") } as? File
            ?: error("pluginStateManager 没有 dataDirectory 字段")
        assertEquals(File(debugDataDir, "plugins-state.json").absolutePath, stateManagerDir.absolutePath, "插件状态文件落盘路径错配")
        assertUnderDebug(stateManagerDir, "pluginStateManager")

        val pluginsDir = field(plane, "pluginsDir") as? File ?: error("pluginsDir 缺失")
        assertEquals(File(debugDataDir, "plugins").absolutePath, pluginsDir.absolutePath, "插件目录错配")
        assertUnderDebug(pluginsDir, "pluginsDir")

        // ---- P1-1：控制面 token 门闸读的文件 == PluginHost 真的写的那份 ----
        val gate = field(plane, "pluginTokenGate") ?: error("控制面缺少 pluginTokenGate")
        val gateTokenFile = field(gate, "tokenFile") as? File ?: error("门闸没有 tokenFile 字段")
        val expectedTokenFile = File(pluginsDir, "plugin-token")
        assertEquals(expectedTokenFile.absolutePath, gateTokenFile.absolutePath, "token 门闸与控制面插件目录不指向同一文件")
        assertUnderDebug(gateTokenFile, "pluginTokenGate")
        awaitTokenFile(expectedTokenFile)
        assertTrue(expectedTokenFile.isFile, "托管插件应当把 token 受控文件写在 Debug 的 plugins 目录")
        assertTrue(
            gate.javaClass.getMethod("isConfigured").invoke(gate) as Boolean,
            "Debug 控制面的插件门闸必须能配到 token（否则注册一律 503）",
        )

        // ---- 真写一次，证明落盘确实发生在 Debug 目录，Release 沙箱目录零新增 ----
        underTest.grantStore?.setPolicy(AgentGrantPolicies.AUTO)
        underTest.toolApprovalStore?.remember("node-isolation", null, "probe", null, 1L)
        (field(plane, "hostDirectoryStore"))?.let { store ->
            store.javaClass.getMethod("register", String::class.java, String::class.java, String::class.java)
                .invoke(store, debugDataDir.absolutePath, "debug-probe", null)
        }
        (field(plane, "conversationLedger"))?.let { store ->
            store.javaClass.getMethod("record", String::class.java, String::class.java)
                .invoke(store, "session-isolation", "conv-isolation")
        }
        (field(plane, "execPolicies"))?.let { store ->
            store.javaClass.getMethod("set", String::class.java, String::class.java)
                .invoke(store, "probe", AgentExecPolicies.LIST)
        }

        for ((_, fileName) in expectedLedgers) {
            assertTrue(File(debugDataDir, fileName).isFile, "台账文件应当真落在 Debug 目录：$fileName")
        }
        val releaseAfter = releaseDataDir.listFiles()?.map { it.name }?.toSet() ?: emptySet()
        assertEquals(releaseBefore, releaseAfter, "Debug 装配不得在 Release 目录新增任何文件")
    }

    /** 路径必须在 Debug 目录下，且不得落在 Release 默认目录。 */
    private fun assertUnderDebug(file: File, label: String) {
        val path = file.absolutePath
        assertTrue(
            path == debugDataDir.absolutePath || path.startsWith(debugDataDir.absolutePath + File.separator),
            "$label 必须落在 Debug 目录（$path），实际落在 $debugDataDir 之外",
        )
        assertFalse(
            path == releaseDataDir.absolutePath || path.startsWith(releaseDataDir.absolutePath + File.separator),
            "$label 落进了 Release 生产目录：$path",
        )
    }

    /** 反射取值：internal 属性的 backing field 名即属性名；兜底按前缀找，避免实现细节变动绊倒守卫。 */
    private fun field(target: Any, name: String): Any? {
        var current: Class<*>? = target.javaClass
        while (current != null) {
            val found = current.declaredFields.firstOrNull { it.name == name }
                ?: current.declaredFields.firstOrNull { it.name.startsWith(name) }
            if (found != null) {
                found.isAccessible = true
                return found.get(target)
            }
            current = current.superclass
        }
        return null
    }

    private fun awaitAttached(hosting: DesktopMinimalHosting) {
        val deadline = System.nanoTime() + OBSERVE_BUDGET_MS * 1_000_000L
        while (System.nanoTime() < deadline) {
            if (hosting.controlPlanePort > 0) return
            Thread.sleep(POLL_INTERVAL_MS)
        }
        throw AssertionError("控制面未在观测窗内挂上（controlPlanePort 仍为 0）")
    }

    private fun awaitTokenFile(file: File) {
        val deadline = System.nanoTime() + OBSERVE_BUDGET_MS * 1_000_000L
        while (System.nanoTime() < deadline) {
            if (file.isFile) return
            Thread.sleep(POLL_INTERVAL_MS)
        }
        throw AssertionError("token 受控文件未在观测窗内出现：" + file)
    }

    private fun deleteTreeSafely(root: File) {
        if (!root.exists()) return
        val paths = Files.walk(root.toPath()).use { it.sorted(Comparator.reverseOrder()).toList() }
        paths.forEach { runCatching { Files.deleteIfExists(it) } }
    }

    private companion object {
        const val OBSERVE_BUDGET_MS = 20_000L
        const val POLL_INTERVAL_MS = 25L
    }
}
