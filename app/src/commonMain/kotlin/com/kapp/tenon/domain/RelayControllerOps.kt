// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.domain.model.MessageUi
import com.kapp.tenon.domain.model.TransferState
import com.kapp.tenon.domain.model.hasRenderableContent
import kotlinx.coroutines.flow.update
import com.kapp.tenon.core.ioDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 横切操作：落在 [RelayController] 本身，不属于任何一个组件。
 *
 * 这几件事的共同点是**横跨多个功能族**：改设置要落盘（persist），落盘要写
 * messages 表（persistThreads 调 appendMessage），传输卡片要插进消息流
 * （appendMessage），撤回要改消息再重排（replaceMessage）。按功能分家时它们
 * 必然被切碎 —— Groups 与 Transfers 都要落盘、Cidr 与 Cabinet 都要改设置。
 *
 * 所以它们留在顶层扩展里，与 8 个组件平级。组件内部仍用 `host.xxx(...)` 调，
 * 靠的是 [RelayController] 上那几条同名单行委托。
 */
object RelayControllerOps


/**
 * [RelayController] 的设置与偏好配置域扩展。
 *
 * 覆盖个人资料、端口、主题、通知免打扰策略、持久化配置与 Remote Tenon 中继通信。
 */
/**
 * P1-3：设置写的唯一原子入口 —— 读旧值 → 算新值 → 落盘 → 推 UI，全部在一个临界区。
 *
 * 为什么收 transform 而不是"一份算好的 settings"：旧写法所有调用点都是
 * `state.value.settings.copy(...)` 再 handlePersist，读在锁外、写也在锁外。两个后台协程
 * （例如中继配置与传输卡片上传记录）能拿到同一份陈旧 settings，后落的把先落的字段整体盖掉
 * ——没有异常、没有日志，用户只看到某个设置"自己回去了"。
 *
 * 为什么用专用的 [RelayController.settingsLock] 而不是 state.lock：
 * store.save 是阻塞文件 IO（FileSettingsStore），不该占着保护全部 core 表的那把锁；
 * 这里只串行化设置写，与其它锁无锁序环。
 * 也**不把 store.save 放进 _state.update 的 lambda**：那个 lambda 在 CAS 竞争下会重放，
 * 同一份设置会被写多次盘，还会让别的 flow 更新卡在 IO 上。
 */
internal fun RelayController.handlePersist(transform: (RelaySettings) -> RelaySettings) {
    settingsLock.withLock {
        val next = transform(_state.value.settings)
        store.save(next)
        _state.update { it.copy(settings = next) }
    }
}

/**
 * 调用方已经持有完整 [RelaySettings] 时用（恢复流程、测试夹具）。
 *
 * 这条重载没法修补"调用方在锁外从陈旧快照算出的值"：生产路径只要出现
 * `state.value.settings.copy(...)` 再写，就必须改用上面的 transform 重载，
 * 把计算搬进临界区，否则 P1-3 的丢写照样发生。
 */
internal fun RelayController.handlePersist(settings: RelaySettings) {
    handlePersist { settings }
}



internal fun RelayController.handleAppendMessage(message: MessageUi, incoming: Boolean = false) {
    // **空帧不进会话流**（判据一处：`hasRenderableContent`）。
    //
    // agent 事件流会推只有结构没有正文的帧；它们过去会成一行 MessageEntity ——
    // 界面靠空气泡防线看不见，但会话列表预览取"最新一条"时会取到它 ⇒ 预览 null
    // ⇒ 列表写「还没聊过，打个招呼」，而上面明明有上百条真消息（真机 A22）。
    // 丢弃而不是"插进去让 UI 挡"：库里少一批零正文行，摘要与搜索都不会被它们污染。
    if (!message.hasRenderableContent) return
    // 可重入：下面的 messagesCtl.handleApplyPendingRecall / refreshPeers / handlePersistThreads 也会取这把锁。
    stateLock.withLock {
        val thread = core.threads.getOrPut(message.peerId) { mutableListOf() }
        if (thread.any { it.id == message.id }) return
        // 按 `at` 插到该在的位置，不是无脑追加。
        //
        // 为什么：`handleRestoreMessages()` 读回来时会 `sortBy { it.at }`，而无脑追加只在"新消息就是
        // 最新的"时才与排序一致。屏幕协助历史卡的 `at` 取的是 `requestedAt`（见
        // `screenRecordMessage`），它常早于流里后来到的消息 —— 独立验证者实测到
        // 同一条记录在内存里是 [200,100]、重启后变 [100,200]。一条消息的位置不该取决于它
        // 经历过几次重启。
        //
        // 常见路径（`at` 最大）下这个循环一次都不进，落在末尾，与 `+=` 完全等价 ⇒
        // 不改"最后一条就是最新"这个既有假设（`refreshPeers` 等按 `.lastOrNull()` 取预览）。
        var index = thread.size
        while (index > 0 && thread[index - 1].at > message.at) index--
        thread.add(index, message)
        if (incoming && message.peerId != core.visibleConversationId) {
            core.unread[message.peerId] = (core.unread[message.peerId] ?: 0) + 1
        }
    }
    messagesCtl.touchActiveConversation(message.peerId)
    messagesCtl.handleApplyPendingRecall(message)
    refreshPeers()
    handlePersistThreads()
}



internal fun RelayController.handleReplaceMessage(peerId: String, message: MessageUi) {
    replaceMessage(peerId, message.id, message)
}

/**
 * 把 [peerId] 线程里 id 为 [previousId] 的那条换成 [message]（**可以换 id**）。
 *
 * 为什么需要它：乐观插入（`DeliveryState.Sending`）先落一个**临时 id** 的气泡
 * （`local-N-时间戳`），发送路径返回后才知道真实的 `envelopeId`。只按新 id 去找
 * 会 `indexOfFirst` 落空 —— 于是替换**静默失败**，那条气泡永远停在「发送中」。
 * 真机上这就是"发出去的消息一直转圈"，比不显示气泡更糟（它看起来像卡死）。
 *
 * 找到后整条替换（含 id），所以之后回执 / 撤回按真实 id 走都能对上。
 */
internal fun RelayController.replaceMessage(peerId: String, previousId: String, message: MessageUi) {
    val found = stateLock.withLock {
        val thread = core.threads[peerId] ?: return@withLock false
        val index = thread.indexOfFirst { it.id == previousId }
        if (index < 0) return@withLock false
        thread[index] = message
        true
    }
    if (found) {
        messagesCtl.touchActiveConversation(peerId)
    }
    if (!found) {
        // **静默失败是这条链最贵的一种沉默。**
        //
        // 文件卡从 Offered → Active → Completed 全靠这里整条替换；一旦 id 对不上
        // （会话键不一致、或消息还没插进 threads），替换就悄悄没发生，界面停在
        // 旧状态，而日志里一个字都没有 —— 真机「字节已经落盘、卡面还写着等你接收」
        // 就是这种沉默的后果。只在失败时打一行，正常路径零开销。
        println(
            "[xfer] replace-miss conv=" + peerId.take(8) + " msg=" + previousId.take(12) +
                " state=" + (message.file?.state?.toString() ?: "-"),
        )
        return
    }
    publish()
    // 只对文件卡打：这是"发出去的状态里到底有没有新值"的判据。
    //
    // 卡面不刷新时，可能有两种完全不同的原因：① 状态没推出去（写表/commit 的问题），
    // ② 状态推出去了但界面没重绘。日志里这一行能直接把两者分开 ——
    // 真机排查"字节已落盘、卡面还写着等你接收"时，没有它就只能靠退出再进来猜。
    if (message.file != null && message.file.state != TransferState.Active) {
        val emitted = state.value.messages[peerId]?.firstOrNull { it.id == message.id }?.file?.state
        println("[xfer] emitted conv=" + peerId.take(8) + " state=" + emitted)
    }
    // **换了 id 就得把旧行删掉。**
    //
    // 乐观气泡先用 `local-<n>-<ts>` 落地，发送路径返回后整条换成真实信封 id；内存里是
    // 一次替换（一条），但库里是**两行** —— `save()` 只做 upsert、不按"快照里没有"反推
    // 删除（那会把窗口外的历史整批删掉，见 MessageStore.save 的 KDoc）。于是重启后
    // 同一句话出现两遍，而且两遍都是"我发的"（真机 A22：`local-5-…` 与 `da0f2339` 并存）。
    // 删除只针对**旧 id 这一行**，语义上就是"这条乐观气泡改名叫真实 id 了"。
    if (previousId != message.id && persistMessages) {
        val target = messageStore
        scope.launch {
            persistMutex.withLock {
                withContext(ioDispatcher) { runCatching { target.deleteMessage(previousId) } }
            }
        }
    }
    handlePersistThreads()
}



internal fun RelayController.handlePersistThreads() {
    if (!persistMessages) return
    // 快照在锁内取（遍历 core.threads），launch 在锁外 —— 挂起绝不能在持锁期间发生。
    val snapshot = stateLock.withLock {
        core.threads.mapValues { (_, list) -> list.map { it.toStorable() } }
    }
    val target = messageStore
    scope.launch {
        persistMutex.withLock {
            withContext(ioDispatcher) { runCatching { target.save(snapshot) } }
        }
    }
}


