// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.agent

import com.kapp.tenon.core.protocol.AgentSessionStates
import com.kapp.tenon.core.protocol.Limits
import com.sun.net.httpserver.HttpExchange
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * hook 桥（外部 agent 工具的会话 / 审批 / 注入 / 卡片 / 派单）。
 *
 * Antigravity（App/IDE/agy）经 `antigravity-tenon-hook` 脚本（stdin/stdout JSON）打到
 * 这几条回环路由：SessionStart/Stop 宣告会话（手机看板可见）、PreToolUse 走免批表 + 手机
 * 审批（**fail-closed**：联系不上或超时 = deny）、PreInvocation 拉走手机端注入池里的待注入
 * 消息（RFC §4 的 injectSteps 契约）。
 *
 * 注入池按 hook 会话键（`agy-<conversationId>`）归集；feed 方（桌面壳 / 手机侧桥接）可按
 * conversationId 或 wsPath 投递。池与别名都是**进程内**状态（不进任何协议帧），卡片游标按
 * 会话递增 —— 同一会话多张卡按序推进，面板才排得对。
 */

private fun ControlPlane.hookKeyOf(conversationId: String): String = "agy-" + conversationId.trim()

/**
 * 这个 `sessionId` 是不是**本节点派单出去**的会话？（hook 审批对齐键的对账判据）
 *
 * 为什么需要：`sessionId` 来自 hook 请求体，是客户端给的字符串。直接拿它当会话键，
 * 回环上任意进程都能把审批卡挂到别人的会话上 —— 「这条对话正在请求 git push」比
 * 「有个匿名审批」更容易被点通过。
 *
 * 判据是「本节点知道它」，两条路径任一成立：
 *  - `conversationOf(sid)` 非空：派单侧 `bindConversation` 绑过（只有 executeCliTask /
 *    executePluginTask 带 convId 时写），外部进程写不了这条；
 *  - 台账里 `announcedOut` 为真：只有 `recordSession(outbound = true)` 会置真，那是
 *    本节点自己发出去的宣告。`ensureSession` 造的占位行两个 announced 都是 false，不算。
 *
 * 为什么不用 `findSession(...) != null` 单独判：`ensureSession` 会为「先到事件后到宣告」
 * 的乱序帧造占位会话，占位行同样能被 findSession 查到 —— 那等于只要往本节点扔过一条
 * 带该 sessionId 的帧就能冒名，判据就失效了。
 */
private fun ControlPlane.isHostDispatchedSession(sessionId: String): Boolean {
    if (sessions.conversationOf(sessionId) != null) return true
    val record = sessions.findSession(runtime.nodeId, sessionId) ?: return false
    return record.announcedOut
}

/**
 * hook 审批的收件人对端：显式 to 优先；缺省走 [pickHookPeer]（先折叠同端点旧记录，再取确定性）。
 */
private fun ControlPlane.resolveHookPeer(exchange: HttpExchange, obj: JsonObject): String? {
    val explicit = obj["to"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    if (explicit.isNotEmpty()) return explicit
    val picked = pickHookPeer(runtime.peerList())
    if (picked == null) {
        respond(exchange, 503, errorJson("no-phone", "没有在线且声明 agq1 的对端可收审批 —— 手机不在线时 hook 按超时拒绝"))
    }
    return picked
}

/**
 * `POST /v1/bot/hook/session` —— SessionStart / Stop 宣告。
 * 本机台账 + 送达给 hook 收件人对端（手机看板「正在运行」的来源）。
 */
internal fun ControlPlane.agentHookSession(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val conversationId = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    if (conversationId.isEmpty()) {
        respond(exchange, 400, errorJson("bad-request", "缺少 conversationId"))
        return
    }
    val event = obj["event"]?.jsonPrimitive?.contentOrNull ?: "start"
    if (event !in setOf("start", "stop")) {
        respond(exchange, 400, errorJson("bad-request", "event 只认 start / stop"))
        return
    }
    val wsPaths = (obj["wsPaths"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()
    val sessionId = hookKeyOf(conversationId)
    val state = if (event == "start") AgentSessionStates.BUSY else AgentSessionStates.DONE
    val title = obj["title"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: "Antigravity 会话"
    // §14.4 工作区感知两键：hook 请求体里带了就透传给手机看板，没带就是 null。
    // 仓库内的 antigravity-tenon-hook.py 目前不发这两个键 —— 不在这里猜分支名
    // （从 wsPath 猜等于编造事实）；真机要显示分支行得由 hook 脚本带上真实值。
    val gitBranch = obj["gitBranch"]?.jsonPrimitive?.contentOrNull
    val segmentId = obj["segmentId"]?.jsonPrimitive?.contentOrNull
    sessions.recordSession(
        nodeId = runtime.nodeId,
        sessionId = sessionId,
        agentKind = "antigravity",
        agentId = null,
        state = state,
        title = title,
        wsPath = wsPaths.firstOrNull(),
        outbound = true,
    )
    if (event == "start" && wsPaths.isNotEmpty()) hookWsAlias[wsPaths.first()] = sessionId
    if (event == "stop") {
        hookWsAlias.entries.removeIf { it.value == sessionId }
        hookInjectPool.remove(sessionId)
    }
    // 宣告给对端（手机看板）：失败只记日志 —— 会话可见性是尽力而为，不是审批安全面。
    var announcedTo: String? = null
    val peer = resolveHookPeer(exchange, obj)
    if (peer != null) {
        runCatching {
            CarrierHold.hold("hook.sessionAnnounce", CarrierHold.SEND_MS) {
                runtime.sendAgentSession(
                    peerId = peer, sessionId = sessionId, agentKind = "antigravity", state = state,
                    title = title, wsPath = wsPaths.firstOrNull(), updatedAt = System.currentTimeMillis(),
                    gitBranch = gitBranch, segmentId = segmentId,
                )
            }
        }.onSuccess { announcedTo = peer }
            .onFailure { println("[hook] session announce failed: " + it.message) }
    }
    respond(exchange, 200, buildJsonObject {
        put("sessionId", sessionId)
        put("state", state)
        put("announcedTo", announcedTo?.let { JsonPrimitive(it) } ?: JsonNull)
    })
}

/**
 * `POST /v1/bot/hook/approval` —— PreToolUse 审批（**长轮询**）。
 * 顺序：只读通道否决（硬约束）→ 免批表短路（不打扰）→ 手机审批卡 → 阻塞等 ack → 决定。
 * fail-closed：没有可收审批的对端 / 送达失败 / 超时，一律 `deny`。
 */
internal fun ControlPlane.agentHookApproval(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val tool = obj["tool"]?.jsonPrimitive?.contentOrNull
    val summary = obj["summary"]?.jsonPrimitive?.contentOrNull
    val conversationId = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    val riskLevel = obj["riskLevel"]?.jsonPrimitive?.contentOrNull
    val diff = obj["diff"]?.jsonPrimitive?.contentOrNull
    val timeoutMs = (numberOrNull(obj["timeoutMs"]) ?: Limits.APPROVAL_TTL_MS.toDouble()).toLong().coerceIn(1_000, 180_000)
    // 会话对齐键（提案 §9 阶段三）：宿主派起的 CLI 经 TENON_HOOK_SESSION_ID 注入
    // 真实 sessionId，hook 脚本透传——审批帧因此挂在派单会话上（手机的审批卡
    // 归位），不再是合成的 agy-* 池键。没有对齐键时维持旧行为。
    //
    // 但这个字符串是**请求体里给的**，不是我们验证过的。此前直接拿它当会话键用：
    // 回环上的任意进程都能把审批卡挂到别人的会话上（「这条对话正在请求 git push」
    // 比「有个匿名审批」更容易被点通过）。所以先对账：只有**本节点派单出去**的
    // 会话才认，其余一律回退派生键并记一行日志。
    //
    // 判据是「本节点知道它」而不是「它存在」：
    //  - `conversationOf(sid)` 非空 = 派单侧 `bindConversation` 绑过（executeCliTask /
    //    executePluginTask 带 convId 时写），回环上的进程写不了这条；
    //  - 否则看台账里 `announcedOut`：只有 `recordSession(outbound = true)` 会把它置真，
    //    那是本节点自己发出去的宣告。`ensureSession` 造的占位行是 false，不算数。
    //
    // 时机上安全：`executeCliTask` 先 `recordSession` 再 `driver.executeTask`，所以
    // 首个 PreToolUse 到达时这条账已经落了（`ControlPlanePluginGateway.kt` 里两步相邻）。
    //
    // 边界：这只关掉「冒名挂会话」，关不掉「任意本地进程发起一次审批请求」——
    // 后者仍会弹卡（挂在自己的/池键上），用户仍可拒绝。真正的收紧需要给回环
    // 控制面加鉴权，不是这一处能解决的。
    val hookSessionId = obj["sessionId"]?.jsonPrimitiveOrNull()?.contentOrNull?.trim().orEmpty()
    val hookSessionTrusted = hookSessionId.isNotEmpty() && isHostDispatchedSession(hookSessionId)
    if (hookSessionId.isNotEmpty() && !hookSessionTrusted) {
        println(
            "[hook] approval carries an unknown sessionId (\"" + hookSessionId +
                "\"); not a session this host dispatched — falling back to the derived key",
        )
    }
    val sessionId = if (hookSessionTrusted) {
        hookSessionId
    } else {
        if (conversationId.isEmpty()) "agy-approval" else hookKeyOf(conversationId)
    }
    // 只读通道的**执行前**否决（提案 §7.1 第 3 条约束）。判据由派单侧登记在
    // `readOnlyToolPolicies` 上，键是**对账通过**的会话 —— 没对账的字符串取不到
    // 别人的白名单（否则回环上一句伪造的 sessionId 就能拿别人的策略来放行自己）。
    //
    // 位置在「免批表」**之前**，这是故意的：免批表是机主以前点过的「这个工具以后
    // 别再问我」，属于便利；只读是宿主对这次派单的硬约束。便利不该覆盖硬约束 ——
    // 否则一次「始终允许 git push」就能让之后每个只读触发任务都能推远端。
    //
    // 这里只拒绝，不弹卡：越界的调用不该有「问一下也许能过」的路径，问就是给它
    // 机会。拒绝同时被记进策略（第一个越界工具），任务收场时据此判负。
    if (hookSessionTrusted) {
        val policy = readOnlyToolPolicies[hookSessionId]
        if (policy != null && !policy.admit(tool)) {
            respond(exchange, 200, buildJsonObject {
                put("decision", "deny")
                put("reason", "read-only trigger channel: tool \"" +
                    (tool?.takeIf { it.isNotBlank() } ?: "(unnamed)") +
                    "\" is not on the allow-list")
                put("readOnly", true)
            })
            return
        }
    }
    val peer = resolveHookPeer(exchange, obj) ?: return
    val agentKey = "antigravity"
    if (tool != null && toolApprovals.isAlwaysApproved(
        nodeId = peer,
        agentKey = agentKey,
        // F3（C5）：hook 通道同样按会话工作区查免批（null 只命中 null）。
        wsId = hookSessionId?.let { sessions.sessionOrNull(peer, it)?.wsId },
        tool = tool,
    )) {
        respond(exchange, 200, buildJsonObject {
            put("decision", "allow")
            put("reason", "matched an always-allow rule for tool=$tool")
        })
        return
    }
    val approvalId = "hook-" + java.util.UUID.randomUUID()
    val expiresAt = System.currentTimeMillis() + timeoutMs
    val choices = defaultApprovalChoices
    val delivered = runCatching {
        CarrierHold.hold("hook.approvalSend", CarrierHold.SEND_MS) {
            runtime.sendAgentApproval(peer, approvalId, sessionId, tool, summary, expiresAt, choices, riskLevel, diff)
        }
    }
    if (delivered.isFailure) {
        sessions.recordApproval(peer, sessionId, approvalId, tool, summary, expiresAt, choices,
            status = "denied", outbound = true)
        respond(exchange, 200, buildJsonObject {
            put("decision", "deny")
            put("reason", "approval delivery failed: " + (delivered.exceptionOrNull()?.message ?: "unknown"))
        })
        return
    }
    sessions.recordApproval(peer, sessionId, approvalId, tool, summary, expiresAt, choices,
        status = "sent", outbound = true)
    // 长轮询改「决定落账信号」唤醒（T-G4）：recordApproval 推进 status 时触发
    // 监听 —— 不再 200ms 盲睡占线程。超时 = deny（fail-closed 语义不变）。
    val signal = kotlinx.coroutines.CompletableDeferred<String>()
    val disposeListener = sessions.addApprovalListener { id, status ->
        if (id == approvalId) signal.complete(status)
    }
    val finalStatus = try {
        // 这是**按设计**最长的一次按：长轮询等手机/桌面审批，等于 timeoutMs（上限 180 s）。
        // 预算照 timeoutMs 给 —— 在它之内按住是契约，不是缺陷。真正的超时由内层
        // withTimeoutOrNull 收场（超时 = deny，fail-closed 语义不变）。
        CarrierHold.hold("hook.approvalLongPoll", budgetMs = timeoutMs) {
            kotlinx.coroutines.withTimeoutOrNull(timeoutMs) { signal.await() }
        }
    } finally {
        disposeListener()
    }
    val allow = finalStatus in setOf("approved", "allow_session")
    respond(exchange, 200, buildJsonObject {
        put("decision", if (allow) "allow" else "deny")
        put("reason", finalStatus ?: "approval timeout — denied fail-closed")
        put("approvalId", approvalId)
        // 派单侧绑定的 Tenon 会话键（有对齐键**且对账通过**时非空）：hook 脚本可如实
        // 转述「这次审批属于哪条对话」。没对账通过时不给 convId —— 否则等于把
        // 「任意字符串 → 某条真实对话」的映射白送给调用方。
        hookSessionId.takeIf { hookSessionTrusted }?.let { sid ->
            sessions.conversationOf(sid)?.let { put("convId", it) }
        }
    })
}

/** `POST /v1/bot/hook/inject` —— PreInvocation 拉取并清空注入池（RFC §4 契约原样返回）。 */
internal fun ControlPlane.agentHookInject(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val conversationId = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    if (conversationId.isEmpty()) {
        respond(exchange, 400, errorJson("bad-request", "缺少 conversationId"))
        return
    }
    val key = hookKeyOf(conversationId)
    // 一次 synchronized 内 take+clear：拷贝与清空之间不留窗口。旧写法先拷贝、释放锁、再
    // 另起 synchronized 清空 —— feed 侧若在这两段之间 add（它拿到 202），那条消息会被这次
    // clear 抹掉：发送侧一切正常、接收侧什么都没有的并发版静默丢失。同锁内取走即清空后，
    // 晚到的 add 只会留在池里等下一次拉取，绝不丢。
    val messages = synchronized(hookInjectPool) {
        val bucket = hookInjectPool[key]
        val snapshot = bucket?.messages?.toList().orEmpty()
        bucket?.messages?.clear()
        bucket?.lastTouchNanos = System.nanoTime()
        // 顺带做空闲淘汰（同一把锁内，避免「查空闲→删键」又是一次 check-then-act）。
        evictIdleInjectPoolsLocked()
        snapshot
    }
    respond(exchange, 200, buildJsonObject {
        put("decision", "continue")
        put("injectSteps", buildJsonArray {
            messages.forEach { m ->
                add(buildJsonObject { put("userMessage", JsonPrimitive(m)) })
            }
        })
    })
}

/** `POST /v1/bot/hook/inject-feed` —— 手机侧桥接投递（按 conversationId 或 wsPath 寻池）。 */
internal fun ControlPlane.agentHookInjectFeed(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val message = obj["message"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    if (message == null) {
        respond(exchange, 400, errorJson("bad-request", "缺少 message（要注入的正文）"))
        return
    }
    val key = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        ?.let { hookKeyOf(it) }
        ?: obj["wsPath"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { hookWsAlias[it] }
    if (key == null) {
        respond(exchange, 404, errorJson("no-session", "没有活跃的 hook 会话对得上这次投递（先 SessionStart 宣告）"))
        return
    }
    val queued = synchronized(hookInjectPool) {
        val bucket = hookInjectPool.getOrPut(key) { HookInjectBucket() }
        bucket.lastTouchNanos = System.nanoTime()
        bucket.messages.add(message)
        while (bucket.messages.size > 50) bucket.messages.removeAt(0)
        evictIdleInjectPoolsLocked()
        bucket.messages.size
    }
    respond(exchange, 202, buildJsonObject { put("queued", queued); put("key", key) })
}

/**
 * 合流动作（T-G1）的本机事实查询：某会话最近一次沙箱 patch 的 (工作区路径, patch 路径)。
 * 两条都齐才返回 —— 合流要同时知道「patch 在哪」与「应用到哪个仓」。
 * 路径是本机事实，只经进程内返回，不进任何协议帧。
 */
fun ControlPlane.latestPatchRefFor(sessionId: String): Pair<String, String>? {
    val nodeId = runtime.nodeId
    val wsPath = sessions.sessionOrNull(nodeId, sessionId)?.wsPath?.takeIf { it.isNotBlank() } ?: return null
    val patchPath = sessions.events(nodeId, sessionId)
        .lastOrNull { it.eventType == "artifact" && it.body?.contains("path=") == true }
        ?.body
        ?.split("path=")?.lastOrNull()?.trim()
        ?.takeIf { it.isNotEmpty() }
        ?: return null
    return wsPath to patchPath
}

/**
 * 同 [latestPatchRefFor]，但按**卡片**找回 —— 动作帧只带 cardId，从来不携带会话。
 *
 * 这不是「顺手多写一个重载」：`onHostCardAction` 那一处签名里的 `sessionId` 在
 * 现有链路上**恒为 null**（动作帧由 `groupId/cardId/rev/actionId` 组成，协议里没有
 * 会话位），于是按会话合流的判据永远不成立，点「合并此补丁」只会改卡面状态、
 * 宿主仓零提交 —— 真机实测就是这样（点「合并此补丁」只改了卡面状态）。
 *
 * 归属本来就落在台账里：派单出卡时写了一条 `card` 事件，body 就是卡片 JSON。
 * 按它反查会话最稳，也不引入协议键：同一张卡只可能由一个会话发出。
 */
fun ControlPlane.latestPatchRefForCard(cardId: String): SandboxPatchRef? {
    if (cardId.isBlank()) return null
    val nodeId = runtime.nodeId
    // 先按 cardId 找会话（最近的排前面），再用它复用会话那条路径 —— 两条查询的
    // 「哪条 artifact 才算这次的 patch」判据只写一遍。
    val owner = sessions.sessions()
        .filter { it.nodeId == nodeId }
        .sortedByDescending { it.updatedAt }
        .firstOrNull { rec ->
            sessions.events(nodeId, rec.sessionId)
                .any { it.eventType == "card" && it.body?.contains(cardId) == true }
        }
        ?: return null
    val (wsPath, patchPath) = latestPatchRefFor(owner.sessionId) ?: return null
    return SandboxPatchRef(owner.sessionId, wsPath, patchPath)
}

/**
 * `POST /v1/bot/hook/card` —— MCP `tenon_send_group_card` 的宿主落点：
 * 卡片 JSON 落 hook 会话的台账（type=card，与插件卡片同一渲染管线），随
 * 会话分页到手机。**归属即会话**：没有活跃 hook 会话 = 404，不替它造一个
 * （卡片挂错会话比发不出去更难排查）。
 */
internal fun ControlPlane.agentHookCard(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val conversationId = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    val cardJson = obj["card"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    if (conversationId.isEmpty() || cardJson == null) {
        respond(exchange, 400, errorJson("bad-request", "conversationId 与 card 都必填"))
        return
    }
    val key = hookKeyOf(conversationId)
    if (sessions.sessionOrNull(runtime.nodeId, key) == null) {
        respond(exchange, 404, errorJson("no-session", "没有宣告中的 hook 会话 " + key + "（先 SessionStart）"))
        return
    }
    // 卡片预算：与 §6.12 同一把尺子 —— 超限拒绝不截断（发送侧不产出注定被拒的帧）。
    val bytes = cardJson.toByteArray(Charsets.UTF_8).size
    if (bytes > com.kapp.tenon.core.protocol.Limits.CARD_BYTES) {
        respond(exchange, 400, errorJson("card-too-large", "card " + bytes + " B 超过预算 " + com.kapp.tenon.core.protocol.Limits.CARD_BYTES + " B（拒绝不截断）"))
        return
    }
    val cursor = hookCardCursors.computeIfAbsent(key) { java.util.concurrent.atomic.AtomicLong(0) }
    evictStaleSessionCursor(hookCardCursors)
    sessions.recordEvent(
        nodeId = runtime.nodeId,
        sessionId = key,
        cursor = cursor.incrementAndGet(),
        eventType = "card",
        summary = null,
        body = cardJson,
    )
    respond(exchange, 200, buildJsonObject { put("recorded", true); put("cursor", cursor.get()) })
}

/**
 * `POST /v1/bot/hook/dispatch` —— E2E 指挥入口（T-G 装置）：直驱 [executeCliTask]
 * （agentKey 别名解析 → CLI 驱动 → 沙箱）。绕过群座席（席位由 UI/工作区宣告形成，
 * 脚本场景没有 UI）—— 台账/实时流/产物回调与群路径**同一套**。
 */
internal fun ControlPlane.agentHookDispatch(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val agentKey = obj["agentKey"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    val prompt = obj["prompt"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    val wsPath = obj["wsPath"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    if (agentKey.isEmpty() || prompt == null) {
        respond(exchange, 400, errorJson("bad-request", "agentKey 与 prompt 都必填"))
        return
    }
    if (resolveCliDriver(agentKey) == null) {
        respond(exchange, 404, errorJson("no-driver", "没有匹配 agentKey 的 CLI 驱动（装了 agy/claude/codex 才有）"))
        return
    }
    respond(exchange, 202, buildJsonObject { put("accepted", true) })
    // 执行异步（HTTP 线程不被沙箱任务占住）；结果走台账与 liveAgentEvents。
    dispatchScope.launch {
        val (sessionId, status, error) = executeCliTask(agentKey, prompt, wsPath, null) { _, _, _, _ -> }
        println("[e2e] dispatch done: agentKey=" + agentKey + " sessionId=" + sessionId + " status=" + status + (error?.let { " error=" + it } ?: ""))
    }
}

/**
 * `POST /v1/bot/hook/question` —— `ask_question` 多选决策（长轮询）。
 *
 * 构造标准 `type: "ask_question"` 卡片，广播至协同群（或落进会话台账）。
 * 机主在手机或桌面点击选项，推进 [BotSessionRegistry.recordCardAction]，
 * 本路由等待信号唤醒返回用户选定的文本；超时 = timeout（fail-closed 语义）。
 */
internal fun ControlPlane.agentHookQuestion(exchange: HttpExchange) {
    val obj = readJsonObject(exchange) ?: return
    val question = obj["question"]?.jsonPrimitive?.contentOrNull?.trim()
        ?: obj["title"]?.jsonPrimitive?.contentOrNull?.trim()
    val optionsRaw = obj["options"] as? JsonArray
    val conversationId = obj["conversationId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
    val groupId = obj["groupId"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotBlank() }
    val agentKey = obj["agentKey"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotBlank() } ?: "antigravity"
    val timeoutMs = (numberOrNull(obj["timeoutMs"]) ?: Limits.APPROVAL_TTL_MS.toDouble()).toLong().coerceIn(1_000, 300_000)

    if (question.isNullOrEmpty() || optionsRaw.isNullOrEmpty()) {
        respond(exchange, 400, errorJson("bad-request", "question 与 options 都必填"))
        return
    }

    val cardId = "question-" + java.util.UUID.randomUUID().toString().take(12)
    val optionsArray = buildJsonArray {
        optionsRaw.forEach { opt ->
            when (opt) {
                is JsonPrimitive -> add(buildJsonObject { put("label", opt.content) })
                is JsonObject -> {
                    val label = opt["label"]?.jsonPrimitive?.contentOrNull
                    if (!label.isNullOrBlank()) {
                        add(buildJsonObject {
                            put("label", label)
                            if (opt["recommended"]?.jsonPrimitive?.contentOrNull == "true") {
                                put("recommended", true)
                            }
                        })
                    }
                }
                else -> {}
            }
        }
    }
    if (optionsArray.isEmpty()) {
        respond(exchange, 400, errorJson("bad-request", "options 列表中至少需要一个有效选项"))
        return
    }

    val cardJson = buildJsonObject {
        put("type", "ask_question")
        put("cardId", cardId)
        put("rev", 1)
        put("title", question)
        put("options", optionsArray)
    }.toString()

    val bytes = cardJson.toByteArray(Charsets.UTF_8).size
    if (bytes > Limits.CARD_BYTES) {
        respond(exchange, 400, errorJson("card-too-large", "card 超过预算 " + Limits.CARD_BYTES + " B"))
        return
    }

    // 1. 群广播（如提供了 groupId）
    if (groupId != null) {
        groupCardPublisher?.invoke(groupId, agentKey, cardJson)
    }

    // 2. 会话台账记录（如提供了 conversationId 且会话已宣告）
    if (conversationId.isNotEmpty()) {
        val key = hookKeyOf(conversationId)
        if (sessions.sessionOrNull(runtime.nodeId, key) != null) {
            val cursor = hookCardCursors.computeIfAbsent(key) { java.util.concurrent.atomic.AtomicLong(0) }
            evictStaleSessionCursor(hookCardCursors)
            sessions.recordEvent(
                nodeId = runtime.nodeId,
                sessionId = key,
                cursor = cursor.incrementAndGet(),
                eventType = "card",
                summary = question,
                body = cardJson,
            )
        }
    }

    // 3. 挂起等待点选
    val signal = kotlinx.coroutines.CompletableDeferred<Pair<String, String>>()
    val dispose = sessions.addCardActionListener { id, actionId, decidedBy ->
        if (id == cardId) signal.complete(actionId to decidedBy)
    }
    val answerPair = try {
        CarrierHold.hold("hook.questionLongPoll", budgetMs = timeoutMs) {
            kotlinx.coroutines.withTimeoutOrNull(timeoutMs) { signal.await() }
        }
    } finally {
        dispose()
    }

    if (answerPair != null) {
        respond(exchange, 200, buildJsonObject {
            put("status", "answered")
            put("decision", "allow")
            put("answer", answerPair.first)
            put("decidedBy", answerPair.second)
            put("cardId", cardId)
        })
    } else {
        respond(exchange, 200, buildJsonObject {
            put("status", "timeout")
            put("decision", "deny")
            put("reason", "question timeout after " + timeoutMs + "ms")
            put("cardId", cardId)
        })
    }
}
