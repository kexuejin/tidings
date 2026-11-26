// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

/**
 * agent 作为群消息发送者时的**身份**：`(hostNodeId, agentId)`。
 *
 * ## 为什么必须带设备
 *
 * agent 不是"一个全局的东西"，而是**某台设备上的一个工具** —— 每台设备可以有自己的
 * agent，两台设备也可以有同名的 agent（都叫 `dsh`）。只写 `bot:<kind>` 时这两个
 * 会在 senderId 里**完全一样**，于是被合并成同一个人。
 *
 * 真机数据（桌面 relay.db）：同一个 agent 在库里是两种拼写 ——
 * `agent:DSH` 860 条 / `agent:dsh` 794 条，只差大小写。那不是两台机器，是一次拼写
 * 修订留下的版本边界；但它证明了**身份没有被归一化**。
 *
 * ## 三种形态与硬切
 *
 * | 形态 | 含义 | 谁在写 |
 * |---|---|---|
 * | `bot:<hostNodeId>:<agentId>` | 完整身份（本函数产出） | 新代码 |
 * | `agent:<kind>` | 旧端形态，硬切后读侧不认 | 旧版本对端 |
 * | `<nodeId>` | 人的设备 | 用户自己发言 |
 *
 * 读侧只认 `bot:`（[com.kapp.tenon.domain.resolveSenderIdentity] 已分支处理）：旧端写下的
 * `agent:` 前缀消息按旧端处理，`isBotSenderId` 为 false，**没有兼容层**。
 * **写侧只产完整形态。**
 *
 * ## 长度预算
 *
 * `Limits.ID = 64`，接收侧 `CodecWire.strOrNull` 按 **UTF-16 码元**计长。
 * `bot:`(4) + hostNodeId(36) + `:`(1) = 41，**留给 agentId 只有 23 个码元**。
 * 超了会让整帧被 `isStr(o["senderId"], Limits.ID)` 拒收 —— 而发送侧拿不到任何错误，
 * 表现为"对方没收到"。所以这里在发送侧主动截断，让"不产出注定被拒的帧"成为不变量。
 *
 * host 同样有预算（[MAX_HOST_ID]）：它超长时整帧必被拒；它含冒号时 `parse` 的
 * `substringBefore(':')` 会静默改写身份。两者都在 [of] 入口 fail-closed。
 */
object BotSenderId {

    /** `agentId` 在完整形态里可用的字符数（见上面长度预算）。 */
    const val MAX_AGENT_ID = Limits.ID - 4 - 36 - 1

    /** `hostNodeId` 的预算：`bot:`(4) + `:`(1) + [MAX_AGENT_ID](23) 之外只剩 36。 */
    const val MAX_HOST_ID = Limits.ID - 4 - 1 - MAX_AGENT_ID

    /**
     * 产出一个 agent 的**发送者身份**。
     *
     * @param hostNodeId 托管它的设备（本机发消息时就是本机 nodeId）。
     * @param agentId agent 自己的身份名；空则退回 [kind]。
     * @param kind 驱动类型（`dsh` / `native` …），只作 [agentId] 缺失时的兜底与去重提示。
     * @throws IllegalArgumentException [agentId] 与 [kind] 双缺（或归一化后为空）时 ——
     *   **不再有任何内置默认种类**（债#6）：身份必须来自注册的清单（M2 起）或会话/
     *   工作区帧里自报的 kind。静默产出一个 `dsh` 幽灵身份，收端会把它当成真实 agent 渲染。
     */
    fun of(hostNodeId: String, agentId: String?, kind: String? = null): String {
        val host = hostNodeId.trim()
        require(host.isNotEmpty()) { "agent identity requires a host nodeId (two-part ids have no reader since the legacy branch was removed)" }
        // host 的超长/含冒号两种坏形状都在这里挡住：前者产出注定被 `isStr` 拒收的帧，
        // 后者让 `parse` 的 substringBefore(':') 把身份悄悄改写成另一台机器。
        require(':' !in host) { "host nodeId must not contain ':' — parse() splits on it and would silently rewrite the identity" }
        require(host.length <= MAX_HOST_ID) {
            "host nodeId is ${host.length} chars, over the $MAX_HOST_ID budget; " +
                "the whole senderId would be rejected by isStr(senderId, Limits.ID) with no sender-side error"
        }
        val raw = (agentId?.trim()?.takeIf { it.isNotBlank() }
            ?: kind?.trim()?.takeIf { it.isNotBlank() })
            ?: throw IllegalArgumentException("agent identity requires agentId or kind; no built-in default kind exists")
        val name = senderSlug(raw)
        require(name.isNotEmpty()) { "agent identity is empty after normalization: $raw" }
        return AGENT_SENDER_PREFIX + host + ":" + name
    }

    /**
     * agentId → `senderId` 名字字段的**唯一**归一化入口：小写化、ASCII slug、按
     * [MAX_AGENT_ID] 截断。[of] 与注册侧去重必须都调这一处 —— 两处各写一份，
     * 就会出现「注册看到两个 agent、线上合成一个人」或「台账 agentKey 与线上漂移」。
     *
     * 归一化成 ASCII 短名同时消掉两个隐患：没有多字节字符（预算按 UTF-16 码元算，
     * ASCII 下码元数就是字符数），也没有冒号分隔符（`parse` 可以无歧义还原）。
     */
    fun senderSlug(raw: String?): String {
        if (raw == null) return ""
        return slugForSenderId(raw).take(MAX_AGENT_ID).trimEnd('-')
    }

    /**
     * 把任意 agent 名归一化成能安全放进 `senderId` 的 ASCII 片段。
     *
     * 内部先 lowercase，与 `AgentMemberName.slug` 同一套规则（大小写变体必须是同一个
     * 身份，全大写名不能被抹成空串）。只保留 `a-z` / `0-9` / `-`，这是 `parse` 能
     * 无歧义还原的字符集；其它一律折成 `-`。
     *
     * 仍然不共用 `AgentMemberName.slug` 那份实现是刻意的：那一份的职责是「群内可被
     * @ 的名字」，这一份的职责是「senderId 的字段边界」。两者将来若要放宽（比如允许
     * 中文名），放宽的代价不一样 —— 这里一旦允许非 ASCII 或冒号，就必须同时重算
     * `Limits.ID` 的码元预算与 `parse` 的切分规则。
     *
     * 公开给**注册侧**（agentNode 的插件清单校验，M2）：注册方对 `agentId` 做同样的
     * 归一化并检查长度预算（slug 为空或超过 [MAX_AGENT_ID] 就拒绝注册），让「不产出注定
     * 被拒的帧」在插件入驻这一刻成立，而不是等到发消息才发现对方什么都没收到。
     * **去重**则必须走 [senderSlug]，那是 [of] 真正使用的函数。
     */
    fun slugForSenderId(raw: String): String {
        if (raw.isEmpty()) return ""
        val sb = StringBuilder(raw.length)
        var lastDash = false
        for (ch in raw.lowercase()) {
            val ok = ch in 'a'..'z' || ch in '0'..'9'
            if (ok) {
                sb.append(ch)
                lastDash = false
            } else if (!lastDash && sb.isNotEmpty()) {
                sb.append('-')
                lastDash = true
            }
        }
        return sb.toString().trimEnd('-')
    }

    /**
     * 从任意形态里解出 `(hostNodeId, agentId)`。
     *
     * 两段形态 `bot:<kind>` 的 host 为 null —— 调用方靠 `agentKindsByHost` 反查；
     * 旧端 `agent:` 前缀在硬切后返回 null，不进这里。
     */
    fun parse(senderId: String?): Pair<String?, String>? {
        val id = senderId?.trim()?.takeIf { it.isNotBlank() } ?: return null
        if (!id.startsWith(AGENT_SENDER_PREFIX)) return null
        val rest = id.removePrefix(AGENT_SENDER_PREFIX).trim()
        if (rest.isEmpty()) return null
        return if (rest.contains(':')) {
            val host = rest.substringBefore(':').trim().ifBlank { null }
            val agentId = rest.substringAfterLast(':').trim()
            if (agentId.isBlank()) null else (host to agentId)
        } else {
            null to rest
        }
    }
}
