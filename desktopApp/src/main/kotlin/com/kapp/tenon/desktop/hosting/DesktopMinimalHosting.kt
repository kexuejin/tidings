// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.desktop.hosting

import com.kapp.tenon.agent.BotExecPolicyStore
import com.kapp.tenon.agent.BotGrantStore
import com.kapp.tenon.agent.BotSessionRegistry
import com.kapp.tenon.agent.BotTaskProjection
import com.kapp.tenon.agent.BotToolApprovalStore
import com.kapp.tenon.agent.ControlPlane
import com.kapp.tenon.agent.GrantReplyOutcome
import com.kapp.tenon.agent.HostDirectoryStore
import com.kapp.tenon.agent.SessionConversationLedger
import com.kapp.tenon.agent.drivers.DriverRegistry
import com.kapp.tenon.agent.drivers.WorktreeSandboxExecutor
import com.kapp.tenon.agent.plugins.BuiltinPluginSeeder
import com.kapp.tenon.agent.plugins.PluginHost
import com.kapp.tenon.agent.plugins.PluginStateManager
import com.kapp.tenon.agent.plugins.PluginTokenGate
import com.kapp.tenon.agent.schedule.userScheduleRunner
import com.kapp.tenon.agent.sendGrantReply
import com.kapp.tenon.botbridge.BotMessageBridge
import com.kapp.tenon.core.protocol.ConvId
import com.kapp.tenon.core.session.NodeRuntime
import com.kapp.tenon.domain.RelayController
import com.kapp.tenon.feature.automation.AutomationController
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File

/**
 * 桌面壳的**最小可运行装配**：只持有 IM 底座、bot 身份/消息通道与插件运行时。
 *
 * ## 它替代的是什么
 *
 * 桌面扩展里的 agent 事件胶水是一个总装配：跟随运行时挂控制面、装配 CLI 驱动与插件宿主、
 * 注册 bot→IM 桥、接授权帧，外加工单/责任链/自愈/台账/规划/触发队列/定时任务。
 * 这里**只搬前半段**（IM + bot + 插件运行时）；后半段（工单/责任链/自愈/台账/规划/触发队列/定时任务）已随编排删除（历史见 b1-orchestration-removed.md），不存在双跑期。
 * 依赖面因此只有 agentNode（控制面 + 插件运行时）、agent-contract（驱动事件）、core
 * （身份）、app（消息写入口）与 bot-im（桥）——零编排 import。
 *
 * ## 生命周期形状与桌面扩展一致
 *
 * 必须在 controller.start() **之前** start()：运行时是异步创建的，跟随循环靠轮询
 * activeRuntime() 挂/摘控制面；晚挂会错过创建时机，界面正常但回环端口永远不出现。
 * 退出时先摘控制面再停控制器，顺序反了会把端口从还读着它的运行时下面抽走。
 *
 * ## 刻意不接的东西（诚实降级，不伪造）
 *
 * 工单派发 / 责任链 / 自愈 / 台账治理 / 规划 / 触发队列 / 定时任务 / 拟人化发言都不在这里；
 * webhook 的 durableSink 不注册 ⇒ 「没有消费者」时如实回 503，不 ACK 后石沉大海。
 * 两个域层端口（HostDirectoryPort / AccessChannelPort）保持 controller 的默认 null，
 * 界面据此画「读不到」，而不是假装有实现。
 */
class DesktopMinimalHosting(
    private val controller: RelayController,
    private val scope: CoroutineScope,
    private val httpPort: Int,
) {
    private var followJob: Job? = null
    private var plane: ControlPlane? = null
    private var attachedRuntime: NodeRuntime? = null
    private var inboundJob: Job? = null
    private var pluginHost: PluginHost? = null
    private var bridge: BotMessageBridge? = null

    /** 纯净 IM Bot 底座桥接实例；与运行时同生命周期，挂起后提供本地 Bot 与 UI 回环网关。 */
    var botHostBridge: DesktopBotHostBridge? = null
        private set
    private var grantSyncUnsubscribe: (() -> Unit)? = null

    /** 控制面实际监听端口；未挂载时为 0（菜单栏/状态栏据此画「未连接」）。 */
    val controlPlanePort: Int
        get() = plane?.boundPort ?: 0

    /**
     * 定时任务 UI 端口：store 落在宿主数据目录，runner 由当前 plane 现造。
     *
     * 与插件目录 / 授权台账同一条 flavor 隔离口径（dataDir 已按 flavor 收窄），
     * 所以 Debug 的定时任务不会落到 Release 的 user-schedules.json。
     * runner 的 autoFireEnabled 默认关，这里从不打开 —— UI 的「立即运行一次」是唯一派单口。
     */
    val automationController: AutomationController by lazy {
        DesktopAutomationController(controller.dataDirectory) { store -> plane?.userScheduleRunner(store) }
    }

    /** 授信设备面板读的授权台账；与控制面同一个实例，随挂载重建。 */
    var grantStore: BotGrantStore? = null
        private set

    /** 免批表直取控制面实例：另开一个实例会让面板「已撤销」与入口判定各说各话。 */
    val toolApprovalStore: BotToolApprovalStore?
        get() = plane?.toolApprovalStore

    /**
     * 把已写进本机台账的授权决定回给设备。发帧实现只有 ControlPlane 那一份，
     * 这里直连它；控制面没挂时如实报失败，不假装发了（面板据此显示发送失败）。
     */
    suspend fun sendGrantReply(
        nodeId: String,
        state: String,
        grantScope: String,
        agentKey: String? = null,
        wsId: String? = null,
        access: String? = null,
        isMyDevice: Boolean? = null,
        delegatedApproval: Boolean? = null,
    ): GrantReplyOutcome {
        val active = plane ?: return GrantReplyOutcome.Failed(nodeId, "control-plane-not-running")
        return active.sendGrantReply(
            nodeId = nodeId,
            state = state,
            scope = grantScope,
            agentKey = agentKey,
            wsId = wsId,
            access = access,
            isMyDevice = isMyDevice,
            delegatedApproval = delegatedApproval,
        )
    }

    /** 必须在 controller.start() 之前调用，见类注释。 */
    fun start() {
        if (followJob != null) return
        followJob = scope.launch {
            while (isActive) {
                // 单拍异常隔离：任何一拍里的异常都不许杀死跟随循环，否则运行时重启后
                // 再也不会重挂控制面，症状是「界面正常但回环端口全空」且无人报错。
                // 取消必须原样放行，吞掉它会让已取消的协程继续跑。
                try {
                    syncOnce()
                } catch (c: CancellationException) {
                    throw c
                } catch (t: Throwable) {
                    println("[minimal-hosting] follow tick failed (isolated): " + t)
                }
                delay(FOLLOW_POLL_MS)
            }
            detach()
        }
    }

    fun stop() {
        followJob?.cancel()
        followJob = null
        detach()
    }

    /** 一拍对齐：运行时换了就重挂，没运行时就摘掉；稳态只做一次引用比较。 */
    private fun syncOnce() {
        val runtime = controller.activeRuntime()
        if (runtime == null || (plane != null && attachedRuntime !== runtime)) {
            detach()
            if (runtime == null) return
        }
        if (plane != null) return

        val dataDir = File(controller.dataDirectory)
        val pluginsDir = File(dataDir, "plugins")
        val stateManager = PluginStateManager(File(dataDir, "plugins-state.json"))
        val driverRegistry = DriverRegistry.withCliDrivers(
            sandbox = WorktreeSandboxExecutor(WorktreeSandboxExecutor.defaultRoot()),
        )
        // §2.9 默认保护正式环境数据：这里所有会落盘的台账都必须显式钉在 dataDir。
        // ControlPlane 的默认参数一律经 HostDirs.default()（无 flavor 后缀）落到 Release
        // 目录；Debug 装配漏传任何一项，调试读改的就是 Release 生产数据。PluginHost
        // 又把 token 写进同一个 pluginsDir，控制面的门闸却默认读 Release 的 token 文件，
        // 两边不一致会让 Debug 下所有插件注册 503/401（bot 桥零调用）。
        val grants = BotGrantStore(File(dataDir, "agent-grants.json"))
        val execPolicies = BotExecPolicyStore(File(dataDir, "agent-exec-policies.json"))
        val toolApprovals = BotToolApprovalStore(File(dataDir, "agent-tool-approvals.json"))
        val hostDirectoryStore = HostDirectoryStore(File(dataDir, "host-directories.json"))
        val conversationLedger = SessionConversationLedger(File(dataDir, "session-conversations.json"))
        // 与 PluginHost.start() 里 ensureTokenFile(dataDir) 写的是同一个文件：host 把它的
        // 内容注入插件 env，控制面也从它读期望 token —— 同一真相，两端不会各读一份。
        val pluginTokenGate = PluginTokenGate.fromFile(File(pluginsDir, "plugin-token"))
        val created = ControlPlane(
            runtime = runtime,
            httpPort = httpPort,
            token = "",
            cliDrivers = driverRegistry,
            sessions = BotSessionRegistry(),
            grants = grants,
            toolApprovals = toolApprovals,
            hostDirectoryStore = hostDirectoryStore,
            conversationLedger = conversationLedger,
            execPolicies = execPolicies,
            pluginStateManager = stateManager,
            pluginsDir = pluginsDir,
            pluginTokenGate = pluginTokenGate,
        )

        // bot→IM 投影桥：spec 从 classpath 真源读，缺资源大声失败，不用内置副本兜底；
        // 只有登记过的 bot 且派单带 convId 时事件才交给它。桥自身逐条 fail-closed。
        val newBridge = BotMessageBridge(
            spec = BotMessageBridge.loadSpecFromClasspath(),
            hostNodeId = runtime.nodeId,
            botKey = BOT_TASK_PLUGIN_ID,
            controller = controller,
        )
        created.botTaskPluginIds = setOf(BOT_TASK_PLUGIN_ID)
        // 定时任务 convId 是手填的：派单前按域层 state 验会话存在，拒绝写进幽灵会话。
        // 判据只认已有的会话事实（群台账 / 摘要 / 在库消息 / 已知对端），不凭字符串形状放行。
        created.triggerTargetConvKnown = { convId ->
            val state = controller.state.value
            val groupKnown = ConvId.groupIdOf(convId)?.let { gid ->
                state.settings.groups.any { it.groupId == gid }
            } ?: false
            groupKnown || ConvId.isAssistant(convId) ||
                state.conversationSummaries.any { it.convId == convId } ||
                state.messages.containsKey(convId) ||
                state.peers.any { it.nodeId == convId }
        }
        // 投影结论必须回传：桥拒收时派单口拿到 Rejected → Failed → 运行态不推进。
        created.onBotTaskEvents = { convId, events ->
            when (val outcome = newBridge.project(events, convId)) {
                is BotMessageBridge.Outcome.Rejected -> {
                    println("[bot-im] rejected bot projection: " + outcome.reason)
                    BotTaskProjection.Rejected(outcome.reason)
                }
                is BotMessageBridge.Outcome.Written -> BotTaskProjection.Written
            }
        }

        try {
            bridge = newBridge
            plane = created
            attachedRuntime = runtime
            grantStore = grants
            // 回环 HTTP 监听只由控制面自己的 start() 打开，boundPort 也只在那里从初值
            // 更新为真实端口。漏掉它 ⇒ 端口根本没监听，而 controlPlanePort 仍返回初值，
            // UI 误报「已连接」、插件与 bot 桥整条生产链是死的。
            // 放在本 try 内：端口占用等失败由 catch 里的 detach() 回滚，再由跟随循环的
            // 单拍异常隔离兜住，一次失败不杀死循环（运行时重启后仍能重挂）。
            created.start()
            inboundJob = created.observeInbound(scope)
            // 托管插件：目录里有就拉起；坏了如实记录但不上抛（加装能力不能拖垮 UI）。
            runCatching {
                BuiltinPluginSeeder.retire(pluginsDir, stateManager)
                val host = PluginHost(
                    dataDirectory = dataDir,
                    controlBaseUrl = { "http://127.0.0.1:" + created.boundPort },
                    plugins = created.plugins,
                    stateManager = stateManager,
                )
                host.start()
                pluginHost = host
                created.pluginHostRef = { pluginHost }
            }.onFailure { t ->
                println("[minimal-hosting] plugin host failed (ignored): " + (t.message ?: t::class.simpleName))
            }
            // 新一代纯 Bot 底座回环网关（独立随机回环端口，不与旧 8788 控制面冲突）。
            runCatching {
                val botHostDataDir = File(dataDir, "bot-host").toPath()
                // 内置插件目录（随 .app 打包）必须优先于数据目录里的旧副本：
                // discoverManifests 是「先遇到的赢」，把数据目录放前面会让宿主重建后
                // 仍拉起上一版脚本，界面却显示 online，等于用旧代码验新构建。
                val bundledPlugins = System.getProperty("compose.application.resources.dir")
                    ?.let { File(it).parentFile?.resolve("plugins") }
                    ?.takeIf { it.isDirectory }
                val searchDirs = buildList {
                    if (bundledPlugins != null) add(bundledPlugins.toPath())
                    add(pluginsDir.toPath())
                    add(botHostDataDir.resolve("plugins"))
                    System.getenv("TENON_PLUGINS_DIR")?.trim()?.takeIf { it.isNotEmpty() }?.let { envDir ->
                        val f = File(envDir)
                        if (f.isDirectory) add(f.canonicalFile.toPath())
                    }
                    val cwd = File(System.getProperty("user.dir"))
                    val cwdPlugins = File(cwd, "plugins")
                    if (cwdPlugins.isDirectory) add(cwdPlugins.canonicalFile.toPath())
                    val parentPlugins = File(cwd, "../plugins").canonicalFile
                    if (parentPlugins.isDirectory) add(parentPlugins.toPath())
                }.distinct()
                val trustedOwners = buildSet {
                    add(runtime.nodeId)
                    grants.snapshot().grants.forEach { rec ->
                        if (rec.isMyDevice) add(rec.nodeId)
                    }
                }
                val newBotHost = DesktopBotHostBridge(
                    controller = controller,
                    hostNodeId = runtime.nodeId,
                    dataDirectory = botHostDataDir,
                    initialOwnerNodeIds = trustedOwners,
                    pluginSearchDirs = searchDirs,
                    bindPort = 0,
                ).start()
                newBotHost.attachToController(controller)
                grantSyncUnsubscribe = grants.addChangeListener {
                    val updatedOwners = buildSet {
                        add(runtime.nodeId)
                        grants.snapshot().grants.forEach { rec ->
                            if (rec.isMyDevice) add(rec.nodeId)
                        }
                    }
                    newBotHost.grants.replaceTrustedOwnerNodes(updatedOwners)
                }
                botHostBridge = newBotHost
                println(
                    "[bot-host] listening url=" + newBotHost.gateway.baseUrl +
                        " plugins=" + newBotHost.catalog.scanCatalog().map { it.pluginId },
                )
            }.onFailure { t ->
                println("[minimal-hosting] bot-host gateway failed (ignored): " + (t.message ?: t::class.simpleName))
            }
        } catch (t: Throwable) {
            // 半挂状态比没挂更危险：控制面在监听而订阅/台账没接好。整拍回滚，下一拍重试。
            detach()
            throw t
        }
    }

    private fun detach() {
        bridge = null
        runCatching { grantSyncUnsubscribe?.invoke() }
        grantSyncUnsubscribe = null
        runCatching { botHostBridge?.detachFromController(controller) }
        runCatching { botHostBridge?.close() }
        botHostBridge = null
        // 先停插件（注销要走控制面 HTTP）再停控制面；最后撤入站订阅（collector 会发帧）。
        runCatching { pluginHost?.stop() }
        pluginHost = null
        plane?.stop()
        plane = null
        attachedRuntime = null
        grantStore = null
        inboundJob?.cancel()
        inboundJob = null
    }

    companion object {
        private const val BOT_TASK_PLUGIN_ID = "ping-bot"
        private const val FOLLOW_POLL_MS = 1_000L
    }
}
