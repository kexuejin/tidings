// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.domain.model.DeliveryState
import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.domain.model.PeerUi
import com.kapp.tenon.core.nowMillis
import com.kapp.tenon.core.protocol.Codec
import com.kapp.tenon.core.protocol.CronValidation
import com.kapp.tenon.core.protocol.DecodeResult
import com.kapp.tenon.core.protocol.Protocol
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 设置项的写入：把 UI 的开关与输入落到 store，再刷新能力声明与远程中继。
 *
 * 切出来的理由：这一族的演化动力与其它 7 个分片互不相干。过去它们都是
 * `internal fun RelayController.` 的顶层扩展，凑在一起约 3000 行；改其中一族要在
 * 另外六族里找它依赖了什么。
 *
 * @param host 节点域的窄缝（[NodeDomainHost]）。**不是** `RelayController`：本族碰不到
 *   消息表、传输表或其它分片，越界成员在编译期就报错。逐个 `host.` 前缀是为了让依赖面
 *   一眼可见；只对本族真正用到的名字加前缀 —— 同名的函数形参会遮蔽宿主成员（`state` 就是
 *   一例：宿主有 `state: StateFlow<RelayUiState>`，而 agent 帧形参叫 `state: String?`），
 *   给它加前缀会直接产出语法垃圾。
 */
internal class RelayControllerSettingsComponent(
    private val host: NodeDomainHost,
) {
fun handleUpdatePersistMessages(enabled: Boolean) {
    if (host.persistMessages == enabled) return
    host.persistMessages = enabled
    // persistMessagesDecided 必须一起写：它是"用户显式做过选择"的唯一记录，
    // 也是 migrateRelaySettings 唯一认的判据。只写值不写这一位的话，用户关掉之后
    // 下次启动仍会被当成"从没设过"而补回开启 —— 开关就又骗人了。
    host.handlePersist { it.copy(persistMessages = enabled, persistMessagesDecided = true) }
    if (enabled) host.handlePersistThreads()
}


fun handleUpdateThemeMode(wire: String) {
    if (host.themeMode == wire) return
    host.handlePersist { it.copy(themeMode = wire) }
}


fun handleUpdateWaitFrameCapability(enabled: Boolean) {
    updateCapability { it.copy(waitFrameCapability = enabled) }
}


fun handleUpdateRecordMessageCapability(enabled: Boolean) {
    updateCapability { it.copy(recordMessageCapability = enabled) }
}

private fun updateCapability(transform: (RelaySettings) -> RelaySettings) {
    // P1-3：先在锁外做一次"没变化就早退"的判断（纯读、不改变事务语义）；
    // 真正的读-改-落盘放进 handlePersist 的原子 transform，profileRev 基于**锁内**那份值。
    val current = host.state.value.settings
    if (transform(current) == current) return
    host.handlePersist { current ->
        val next = transform(current)
        if (next == current) current else next.copy(profileRev = current.profileRev + 1)
    }
    host.updateNodeState { it.copy(settingsNote = BannerMessage.CapabilitiesSaved) }
    host.scope.launch { host.restart() }
}


fun handleUpdateNotifyAgentMessages(enabled: Boolean) {
    updateNotificationPreference { it.copy(notifyAgentMessages = enabled) }
}


fun handleUpdateNotifyMentionOnly(enabled: Boolean) {
    updateNotificationPreference { it.copy(notifyMentionOnly = enabled) }
}


fun handleUpdateNotifyQuietHours(enabled: Boolean) {
    updateNotificationPreference { it.copy(notifyQuietHours = enabled) }
}


/**
 * 「后台保持连接」开关（Android 专属能力，见 RelaySettings.keepConnectionAlive）。
 *
 * 两件事分开做、且都必须做：
 * 1. 落盘 —— 这是用户偏好，重启后必须还在这儿（否则开关在骗人）；
 * 2. 平台动作 —— 拉起/停掉常驻通知的前台服务。**关掉必须真的停服务**，
 *    设置页那句"关掉立即停止"就是这么承诺的。
 *
 * 平台动作用 host.scope.launch：setEnabled 是挂起函数（Android 侧要读 Compose
 * 资源当通知文案），而这里在 UI 的事件回调里，不能挂起。
 */
fun handleUpdateKeepConnectionAlive(enabled: Boolean) {
    if (host.state.value.settings.keepConnectionAlive == enabled) return
    host.handlePersist { it.copy(keepConnectionAlive = enabled) }
    host.scope.launch { host.platform.backgroundConnection?.setEnabled(enabled) }
}

fun handleUpdateAssistantEnabled(enabled: Boolean) {
    if (host.state.value.settings.assistantEnabled == enabled) return
    host.handlePersist { it.copy(assistantEnabled = enabled) }
}

fun handleUpdateAllowExternalPrivateChat(enabled: Boolean) {
    if (host.state.value.settings.allowExternalPrivateChat == enabled) return
    host.handlePersist { it.copy(allowExternalPrivateChat = enabled) }
}

fun handleUpdateAssistantCustomName(name: String?) {
    val clean = name?.takeIf { it.isNotEmpty() }
    if (host.state.value.settings.assistantCustomName == clean) return
    host.handlePersist { it.copy(assistantCustomName = clean) }
}

fun handleUpdateAssistantRoleKey(roleKey: String?) {
    val clean = roleKey?.takeIf { it.isNotEmpty() }
    if (host.state.value.settings.assistantRoleKey == clean) return
    host.handlePersist { it.copy(assistantRoleKey = clean) }
}

fun handleToggleQuestPair(nodeId: String, enabled: Boolean) {
    host.handlePersist { current ->
        val updated = if (enabled) current.questPairNodes + nodeId else current.questPairNodes - nodeId
        current.copy(questPairNodes = updated.distinct())
    }
}

fun handleSaveAutomationTask(task: AutomationTask) {
    if (task.cron.isNotBlank()) {
        val err = CronValidation.validate(task.cron)
        require(err == null) { "Invalid cron expression: $err" }
    }
    host.handlePersist { current ->
        val existingIndex = current.automationTasks.indexOfFirst { it.id == task.id }
        val updatedList = if (existingIndex >= 0) {
            current.automationTasks.toMutableList().apply { set(existingIndex, task) }
        } else {
            current.automationTasks + task
        }
        current.copy(automationTasks = updatedList)
    }
}

fun handleDeleteAutomationTask(taskId: String) {
    host.handlePersist { current ->
        current.copy(automationTasks = current.automationTasks.filterNot { it.id == taskId })
    }
}

fun handleToggleAutomationTask(taskId: String, enabled: Boolean) {
    host.handlePersist { current ->
        current.copy(
            automationTasks = current.automationTasks.map {
                if (it.id == taskId) it.copy(enabled = enabled) else it
            },
        )
    }
}

fun handleReplaceDiscoverySuggestions(suggestions: List<DiscoverySuggestion>) {
    if (host.state.value.settings.discoverySuggestions == suggestions) return
    host.handlePersist { it.copy(discoverySuggestions = suggestions) }
}

fun handleUpdateDiscoverySuggestionState(id: String, state: DiscoverySuggestionState) {
    host.handlePersist { current ->
        current.copy(
            discoverySuggestions = current.discoverySuggestions.map {
                if (it.id == id) it.copy(state = state) else it
            },
        )
    }
}

/** 置顶 / 取消置顶一个会话。纯本机偏好，不进 wire。 */
fun handleTogglePinnedConv(convId: String) {
    updateNotificationPreference { current ->
        current.copy(
            pinnedConvIds = if (convId in current.pinnedConvIds) {
                current.pinnedConvIds - convId
            } else {
                // 插到最前：新置顶的排在已有置顶之前，用户刚点的那个一眼可见。
                listOf(convId) + current.pinnedConvIds
            },
        )
    }
}

/** 静音 / 取消静音一个会话。静音 = 不再产生通知，消息照收、红点照挂。 */
fun handleToggleMutedConv(convId: String) {
    updateNotificationPreference { current ->
        current.copy(
            mutedConvIds = if (convId in current.mutedConvIds) {
                current.mutedConvIds - convId
            } else {
                current.mutedConvIds + convId
            },
        )
    }
}

/**
 * **删掉一个会话**（只删本机）：消息、未读、以及它身上的置顶/静音标记。
 *
 * 与「清空聊天记录」不是一回事：那个保留会话行（你还能继续聊），
 * 这个把行也从列表里去掉。与「退出群聊」也不同：那个动协议、会告诉成员；
 * 这里**不动协议、不通知对方** —— 对方库里那条会话照旧，只是我这边不再显示。
 *
 * 群会话被删后，只要再收到一条群消息就会重新出现（消息会重建会话行）——
 * 这是对的：删除表示「不想再看到这段历史」，不是「退群」或「屏蔽」。
 */
fun handleDeleteConversation(convId: String) {
    host.clearConversation(convId)
    // 清掉这个会话身上的本机偏好：留着会让「下次收到消息重建的会话」
    // 莫名继承一个用户已经不想要了的置顶/静音。
    updateNotificationPreference { current ->
        current.copy(
            pinnedConvIds = current.pinnedConvIds - convId,
            mutedConvIds = current.mutedConvIds - convId,
        )
    }
}

private fun updateNotificationPreference(transform: (RelaySettings) -> RelaySettings) {
    val current = host.state.value.settings
    if (transform(current) == current) return
    // P1-3：transform 是纯函数，直接交给原子入口在锁内对**最新** settings 重算一遍。
    host.handlePersist(transform)
}


fun handleSaveProfile(
    nick: String,
    company: String,
    dept: String,
    team: String,
    avatar: Int,
) {
    val trimmedNick = nick.trim()
    if (trimmedNick.isEmpty()) {
        host.warn(BannerMessage.NickEmpty)
        return
    }
    var savedRev = 0
    host.handlePersist { settings ->
        val next = settings.copy(
            nick = trimmedNick.take(RelaySettings.LIMIT_NICK),
            company = company.trim().take(RelaySettings.LIMIT_COMPANY),
            dept = dept.trim().take(RelaySettings.LIMIT_DEPT),
            team = team.trim().take(RelaySettings.LIMIT_TEAM),
            avatar = avatar.coerceIn(-1, 209),
            profileRev = settings.profileRev + 1,
        )
        savedRev = next.profileRev
        next
    }
    host.updateNodeState { it.copy(settingsNote = BannerMessage.ProfileSaved(savedRev)) }
    host.scope.launch { host.restart() }
}

/**
 * 保存**本机**给某个节点起的备注（茶话间 F-DISC-9）。
 *
 * ## 为什么空串是「删除」而不是「存一个空备注」
 *
 * 空备注与没有备注在界面上完全一样（[PeerUi.displayName] 会回落到昵称），
 * 但空串留在 map 里会让 `settings.json` 越攒越多死条目 —— 清掉即干净。
 * 茶话间同款：`src/main/index.ts:2652-2653` 逐字
 * `if (trimmed) remarks.set(nodeId, trimmed); else remarks.delete(nodeId)`。
 *
 * ## 为什么不 `host.restart()`
 *
 * 与改昵称/端口不同：备注**不进协议**，对端根本不知道我们叫他什么，
 * 运行时没有任何东西需要重读它。写盘 + 更新 `host.state.value.settings` 之后，
 * 下一次 [RelayController.refreshPeers]（每 2 秒的轮询）就会把备注贴到 `peers` 上，
 * 界面自动跟着变 —— 重启节点只会让连接闪一下，白白打断用户。
 *
 * 但**必须**主动补一次 `host.refreshPeers()`：轮询最长有 2 秒空窗，
 * 而用户点「保存备注」时期望立刻在列表里看到新名字。
 */


/**
 * 保存**本机**给某个节点起的备注（茶话间 F-DISC-9）。
 *
 * ## 为什么空串是「删除」而不是「存一个空备注」
 *
 * 空备注与没有备注在界面上完全一样（[PeerUi.displayName] 会回落到昵称），
 * 但空串留在 map 里会让 `settings.json` 越攒越多死条目 —— 清掉即干净。
 * 茶话间同款：`src/main/index.ts:2652-2653` 逐字
 * `if (trimmed) remarks.set(nodeId, trimmed); else remarks.delete(nodeId)`。
 *
 * ## 为什么不 `host.restart()`
 *
 * 与改昵称/端口不同：备注**不进协议**，对端根本不知道我们叫他什么，
 * 运行时没有任何东西需要重读它。写盘 + 更新 `host.state.value.settings` 之后，
 * 下一次 [RelayController.refreshPeers]（每 2 秒的轮询）就会把备注贴到 `peers` 上，
 * 界面自动跟着变 —— 重启节点只会让连接闪一下，白白打断用户。
 *
 * 但**必须**主动补一次 `host.refreshPeers()`：轮询最长有 2 秒空窗，
 * 而用户点「保存备注」时期望立刻在列表里看到新名字。
 */
fun handleSetPeerRemark(nodeId: String, remark: String) {
    val id = nodeId.trim()
    if (id.isEmpty()) return
    // 与茶话间 `maxlength=32` 对齐（`ProfileCard.vue:141`），也与 `LIMIT_NICK` 同量级：
    // 备注是拿来在列表里认人的，32 个字符足够，再长只会把行撑坏。
    val trimmed = remark.trim().take(RelaySettings.LIMIT_REMARK)
    host.handlePersist { current ->
        if (trimmed.isEmpty()) {
            current.copy(peerRemarks = current.peerRemarks - id)
        } else {
            current.copy(peerRemarks = current.peerRemarks + (id to trimmed))
        }
    }
    host.refreshPeers()
}


fun handleSavePorts(rawUdp: String, rawTcp: String) {
    val udp = rawUdp.trim().toIntOrNull()
    val tcp = rawTcp.trim().toIntOrNull()
    if (udp == null || udp !in 1..65535) {
        host.warn(BannerMessage.InvalidPort)
        return
    }
    if (tcp == null || tcp !in 1..65535) {
        host.warn(BannerMessage.InvalidPort)
        return
    }
    host.handlePersist { settings ->
        settings.copy(udpPort = udp, tcpPort = tcp, profileRev = settings.profileRev + 1)
    }
    host.updateNodeState { it.copy(settingsNote = BannerMessage.PortsSaved(udp, tcp)) }
    host.scope.launch { host.restart() }
}


fun handleSetRemoteRelay(
    url: String,
    token: String,
    nodeId: String? = null,
    nick: String? = null,
) {
    // 校验闸放在**领域层**而不是只放界面，理由与 [handleSavePorts] 同一条：
    // 设置连接子页没有横幅宿主，界面侧拒绝只能就地标红；而这条入口现在有手填这一路
    // （用户会打出 `relay.example.com:8788`、`ws://…`、带空格的粘贴串），脏值必须
    // 在**落盘前**被拒 —— 否则配置已经写进 store、`RemoteRelayClient` 拼出的地址
    // 却没有 scheme，症状是「配好了但永远离线」，与本仓「诊断字段要么如实」相悖。
    val normalized = normalizeRemoteRelayUrl(url)
    if (normalized == null) {
        host.warn(BannerMessage.InvalidHost)
        return
    }
    val config = RemoteRelayConfig(
        url = normalized,
        token = token.trim(),
        nodeId = nodeId?.trim()?.ifEmpty { null },
        nick = nick?.trim()?.ifEmpty { null },
        enabled = true,
    )
    host.handlePersist { it.copy(remoteRelay = config) }
    val displayName = config.nick ?: config.url
    host.updateNodeState { it.copy(banner = BannerUi(BannerMessage.RemoteRelayConfigured(displayName), BannerTone.Info)) }
    if (host.runtime != null) {
        handleStartRemoteRelay(config)
    } else {
        host.refreshPeers()
    }
}


fun handleClearRemoteRelay() {
    host.handlePersist { it.copy(remoteRelay = null) }
    handleStopRemoteRelay()
    host.updateNodeState { it.copy(banner = BannerUi(BannerMessage.RemoteRelayCleared, BannerTone.Info)) }
}


fun handleStartRemoteRelay(config: RemoteRelayConfig) {
    handleStopRemoteRelay()
    val client = RemoteRelayClient(config, host.platform.httpClient)
    host.remoteRelayClient = client
    host.refreshPeers()
    // 起点如实：还没探活之前不算在线（第一轮探活前显示离线，而不是先骗一次在线）。
    host.remoteRelayHealthy = false
    host.remotePollingJob = host.scope.launch {
        var tick = 0
        while (isActive) {
            runCatching {
                // 每 5 个周期（≈15s）探一次活。轮询本身只拉 inbox，而 fetchInbox 把失败
                // 吞成空列表 —— 与"真的没消息"不可分，所以判活只能靠 checkHealth。
                if (tick % 5 == 0) host.remoteRelayHealthy = client.checkHealth()
                tick++
                val items = client.fetchInbox(since = host.lastRemoteSeq)
                for (item in items) {
                    // 游标只在 handleRemoteInboxItem 内部处理成功后前推（见它的 KDoc）。
                    // 放在调用前推是 P0-1 的原病因：解析失败的消息既没进会话，又被 since 跳过，永不重取。
                    handleRemoteInboxItem(item, config)
                }
            }
            delay(3000)
        }
    }.also { host.jobs += it }
}


fun handleStopRemoteRelay() {
    host.remotePollingJob?.cancel()
    host.remotePollingJob = null
    host.remoteRelayClient = null
    // 停掉之后不能留着上一次的"健康"：否则那条注入的 PeerUi 会继续显示在线。
    host.remoteRelayHealthy = false
    host.refreshPeers()
}


/**
 * 处理一条中继收件箱行；只有真正落进会话才算成功。
 *
 * agentNode 的 `/v1/inbox` 写的是 `Codec.encode(envelope)` 解析后的完整 Envelope
 * （顶层 `v/type/id/from/ts/payload`），正文在 `payload.text` —— 不是顶层的
 * `text`/`body`/`content`。走 [Codec] 的现成入站解码（与线上收帧同一条校验），
 * 再用 `RelayController.textOf` 取正文，不另造一套键读取。
 *
 * 游标 [NodeDomainHost.lastRemoteSeq] 只在这里、**处理成功之后**前推：
 * 处理失败时必须在下一轮 `since` 窗口里留着这条，否则一次解析失败就是永久丢。
 *
 * @return 是否真的落成了一条消息。
 */
fun handleRemoteInboxItem(item: RelayInboxItem, config: RemoteRelayConfig): Boolean {
    if (item.direction != "in") return false
    val decoded = Codec.decodeEnvelopeObject(item.envelope, Protocol.TEXT_TCP_LIMIT) as? DecodeResult.Ok
        ?: return false
    val text = RelayController.textOf(decoded.env)?.takeIf { it.isNotEmpty() } ?: return false
    val targetPeerId = item.peerId.ifEmpty { config.nodeId ?: "remote-relay" }
    val msgId = "remote-${item.seq}"
    host.handleAppendMessage(
        MessageUi(
            id = msgId,
            peerId = targetPeerId,
            mine = false,
            text = text,
            at = if (item.at > 0) item.at else nowMillis(),
            delivery = DeliveryState.Sent,
        ),
        incoming = true,
    )
    if (item.seq > host.lastRemoteSeq) host.lastRemoteSeq = item.seq
    return true
}
}
