// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.GroupWorkspaceInfo
import com.kapp.tenon.core.protocol.VirtualAgentMember
import com.kapp.tenon.core.protocol.declarationFor
import com.kapp.tenon.core.nowMillis
import com.kapp.tenon.core.protocol.resolveVirtualAgentKey
import com.kapp.tenon.core.protocol.withPointerProjection

/**
 * 群项目目录的**写路径**（项目目录决策稿 D5/D6/D14，P2）。
 *
 * 三个入口，全部收口到同一份投影重建：
 * - [handleSetGroupProjectDirectory]：群设置里设 / 换 / 清「本项目目录」（仅宿主可改）；
 * - [handleAddGroupAgent]：加智能体进群 —— **不再问目录**（D6），席位就地继承群项目目录；
 * - [handleRebuildGroupSeatProjections]：指针没变但解析结果可能变了（agent 刚宣告了目录、
 *   「去暴露」之后）—— 重新解析、重写投影。
 *
 * ## 为什么投影写回要经过群声明广播
 *
 * 指针与解析都在宿主本机（`HostDirectoryPort`），但「这个群干哪个目录」是**全群共识**：
 * 非宿主成员的显示（本项目目录行）、@ 派单的目标、执行前的 preflight 全都读席位声明
 * （`defaultWsId` / `allowedWorkspaces` 是协议既有字段，投影写入 = 零协议）。
 * 所以解析结果落回 `VirtualAgentMember`，经 `commitGroupMetaUpdate` 落库 + 广播 ——
 * 与工作区授权、团队编制同一条收口，不另开第三条写路径。
 *
 * ## 纪律
 *
 * - 名字 / 团队 / 实体形态**一概不碰**（D13：换目录不改名）——投影只走
 *   `withPointerProjection`，其余字段由 [declarationFor] 从 previous 原样带来。
 * - 解析不出（未暴露 / 群没设目录）⇒ `defaultWsId = null`、白名单清空 —— **不猜**，
 *   席位照常在群里（能对话），执行面显示「不可执行：未暴露本项目目录」。
 * - 手机端（无 `hostDirectoryPort`）：`handleSetGroupProjectDirectory` 直接拒绝
 *   （指针是宿主本机事实）；`handleAddGroupAgent` 允许，解析一律 null。
 */

/** [handleAddGroupAgent] 的结果：成功时带解析出的执行 wsId（null = 未暴露，席位仍然建立）。 */
sealed interface AddGroupAgentResult {
    /** 席位已写入并广播。[resolvedWsId] = 群项目目录解析出的执行点；null = 未暴露/未设置。 */
    data class Added(val resolvedWsId: String?) : AddGroupAgentResult

    /** 群不存在 / 本机不是成员 / 本机没有这个 agent（按本机工作区台账）/ 写入被拒。 */
    data class Rejected(val reason: Reason) : AddGroupAgentResult

    enum class Reason {
        GROUP_UNKNOWN,
        NOT_MEMBER,
        AGENT_UNKNOWN,

        /**
         * 写路径拒收：元数据没过 `validateGroupMeta` 被挡在落盘之前（什么都没改）。
         *
         * 与 [AGENT_UNKNOWN] 分开，是因为两者的修法完全不同：一个是「台账里没这个 agent」，
         * 一个是「这份声明本身会让广播变成毒帧」。混成一个值，界面只能笼统说「失败」。
         */
        WRITE_REJECTED,
    }
}

/**
 * 群设置「本项目目录」的写入口（D5：宿主本机指针 `groupId → dirId`，一个群一个项目现场）。
 *
 * @param dirId null = 清除指针（群回到「未设置」）。
 * @return false = 群不存在 / 本机不是成员 / 本机没有目录端口（手机）/ dirId 悬空被拒 ——
 *   什么都没改。true = 指针已写、席位投影已重建并广播。
 */
internal fun RelayController.handleSetGroupProjectDirectory(groupId: String, dirId: String?): Boolean {
    val meta = _state.value.settings.groups.firstOrNull { it.groupId == groupId } ?: return false
    if (_state.value.selfNodeId !in meta.members) return false
    val port = hostDirectoryPort ?: return false
    if (!port.setGroupPointer(groupId, dirId)) return false
    // 指针变了 ⇒ 每个本机席位的执行点都可能变（换目录 = 新会话，D8）。
    return handleRebuildGroupSeatProjections(groupId)
}

/**
 * 重新解析**本机席位**的执行投影并广播（幂等：没有变化就不产生新 rev）。
 *
 * @return false = 群不存在或没有目录端口（手机端没有解析点，投影只能由宿主广播过来）。
 */
internal fun RelayController.handleRebuildGroupSeatProjections(groupId: String): Boolean {
    val meta = _state.value.settings.groups.firstOrNull { it.groupId == groupId } ?: return false
    val port = hostDirectoryPort ?: return false
    val self = _state.value.selfNodeId
    if (self !in meta.members) return false
    val next = rebuildSelfSeatsForPointer(
        meta = meta,
        selfNodeId = self,
        resolveWsId = { agentId -> port.resolveForGroup(groupId, agentId) },
        titleOfWs = { wsId ->
            _state.value.agentWorkspaces.values.firstOrNull { it.wsId == wsId }?.wsTitle
                ?: port.snapshot().pointedDirectoryOf(groupId)?.displayName
        },
    ) ?: return true
    commitGroupMetaUpdate(
        meta.copy(
            virtualAgents = next.distinct().ifEmpty { null },
            rev = meta.rev + 1,
            updatedBy = self,
            updatedTs = nowMillis(),
        ),
    )
    return true
}

/**
 * 投影重建的**纯函数**（可单测）：对每个本机席位解析执行点、重写投影。
 *
 * 返回 null = 没有任何本机席位发生变化（调用方不广播）。
 * 非本机席位原样保留 —— 撤回是机主主权，覆盖不到别人。
 */
internal fun rebuildSelfSeatsForPointer(
    meta: GroupMeta,
    selfNodeId: String,
    resolveWsId: (agentId: String) -> String?,
    titleOfWs: (wsId: String) -> String?,
): List<VirtualAgentMember>? {
    var changed = false
    val next = meta.virtualAgents.orEmpty().map { seat ->
        if (seat.hostNodeId != selfNodeId) return@map seat
        val wsId = resolveWsId(seat.agentId)
        val allowed = wsId?.let { listOf(GroupWorkspaceInfo(wsId, titleOfWs(it).orEmpty())) }
            ?: emptyList()
        if (seat.defaultWsId == wsId && seat.allowedWorkspaces == allowed) {
            seat
        } else {
            changed = true
            seat.withPointerProjection(wsId, allowed)
        }
    }
    return if (changed) next else null
}

/**
 * 加智能体进群（D6：**不再出现目录选择**；席位就地继承群项目目录）。
 *
 * 本函数只做**入口该做的事**：从本机台账把 `agentId` 归一成身份键、认出 agentKind，
 * 然后交 [applyDeclaration] —— 校验、rev 推进、落库与广播都在那条唯一写路径里。
 * 席位名的派生（`kind-职责` + 群内唯一）也在写路径里，这里不再算一遍。
 *
 * @param agentId 本机工作区台账里的 agent 身份（`resolveVirtualAgentKey` 口径，
 *   大小写不敏感匹配）。
 */
internal fun RelayController.handleAddGroupAgent(
    groupId: String,
    agentId: String,
    duty: String? = null,
): AddGroupAgentResult {
    val self = _state.value.selfNodeId
    // 本机必须是这个 agent 的宿主：席位声明的是「我的 agent」，不是别人的
    // （执行授权与解析都在宿主侧，替别人声明 = 两边各说各话）。
    val rows = _state.value.agentWorkspaces.values.filter { it.peerId == self }
    val row = rows.firstOrNull {
        resolveVirtualAgentKey(null, it.agentId, it.agentKind)?.equals(agentId.trim(), ignoreCase = true) == true
    } ?: return AddGroupAgentResult.Rejected(AddGroupAgentResult.Reason.AGENT_UNKNOWN)
    val canonicalAgentId = resolveVirtualAgentKey(null, row.agentId, row.agentKind) ?: agentId.trim()

    val result = applyDeclaration(
        GroupDeclarationCommand.JoinSeat(
            groupId = groupId,
            agentId = canonicalAgentId,
            agentKind = row.agentKind,
            duty = duty,
            actor = DeclarationActor.Human(self),
            origin = DeclarationOrigin.GROUP_INFO,
        ),
    )
    return when (result) {
        is DeclarationResult.Applied -> AddGroupAgentResult.Added(result.resolvedWsId)
        is DeclarationResult.Rejected -> AddGroupAgentResult.Rejected(
            when (result.reason) {
                DeclarationRejection.GROUP_UNKNOWN -> AddGroupAgentResult.Reason.GROUP_UNKNOWN
                DeclarationRejection.NOT_MEMBER -> AddGroupAgentResult.Reason.NOT_MEMBER
                DeclarationRejection.PERSIST_REJECTED -> AddGroupAgentResult.Reason.WRITE_REJECTED
                else -> AddGroupAgentResult.Reason.AGENT_UNKNOWN
            },
        )
        // 本入口不带 baseRev（界面上没有「我看到的是哪一版」这个输入）⇒ 不可能冲突。
        is DeclarationResult.Conflict -> AddGroupAgentResult.Rejected(
            AddGroupAgentResult.Reason.WRITE_REJECTED,
        )
    }
}

/**
 * 移除本机的一个席位（撤回入驻）—— D6 的另一半：机主主权，只覆盖自己的声明。
 *
 * 与 [handleAddGroupAgent] 对称：入驻是显式动作，撤回也是。旧「工作区授权面板」的
 * 撤回靠「把声明集合整体改写为不含它的列表」，那条路随勾选流一起删了；席位身份
 * （D4：`(groupId, hostNodeId, agentId)`）现在是显式定位键，按 agentId 摘除一条。
 *
 * @return false = 群不存在 / 本机不是成员 / 本机没有这个 agentId 的席位 —— 什么都没改。
 */
internal fun RelayController.handleRemoveGroupAgent(groupId: String, agentId: String): Boolean {
    val result = applyDeclaration(
        GroupDeclarationCommand.LeaveSeat(
            groupId = groupId,
            agentId = agentId,
            actor = DeclarationActor.Human(_state.value.selfNodeId),
            origin = DeclarationOrigin.GROUP_INFO,
        ),
    )
    return result is DeclarationResult.Applied
}

/**
 * Pure IM bot seat admission: adds a locally registered bot (`botId`) to `GroupMeta.virtualAgents`
 * via the single [applyDeclaration] write path without requiring legacy `agentWorkspaces` rows.
 */
internal fun RelayController.handleAddGroupBot(
    groupId: String,
    botId: String,
    seatName: String? = null,
): Boolean {
    val canonical = botId.trim().lowercase()
    if (canonical.isEmpty()) return false
    val self = _state.value.selfNodeId
    val normalizedName = seatName?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: canonical
    val result = applyDeclaration(
        GroupDeclarationCommand.JoinSeat(
            groupId = groupId,
            agentId = canonical,
            agentKind = canonical,
            seatName = normalizedName,
            actor = DeclarationActor.Human(self),
            origin = DeclarationOrigin.GROUP_INFO,
        ),
    )
    return result is DeclarationResult.Applied
}

internal fun RelayController.handleRemoveGroupBot(groupId: String, botId: String): Boolean =
    handleRemoveGroupAgent(groupId, botId.trim().lowercase())

/**
 * 宿主兑现「别处建的群」对它提的**目录请求**（UX 规范 §2.6 手机侧）。
 *
 * ## 请求已经发出去了，缺的是兑现的人
 *
 * 手机建绑定群时（`handleCreateWorkspaceGroup`）会把席位声明一起放进 `group.info`：
 * `hostNodeId` = agent 真正运行的那台宿主、`defaultWsId` = 用户在手机上点选的那个目录
 * （见 `virtualAgentMemberFor`）。**那就是请求本身** —— 零新增协议键，路径一个字都没出宿主
 * （线上只有 `wsId`）。
 *
 * 但指针（`groupId → dirId`）只能写在宿主本机，手机写不了；宿主收到这份声明后此前什么也
 * 不做，于是群里「本项目目录」永远空着，派单按 `NotConfigured` 退单 ——
 * `no git workspace bound to group`。真机症状是「手机上建了群、@ 了不动」。
 *
 * 所以补的是**兑现**，不是新控制面：宿主在自己的工作区台账里按 `wsId` 找回本机路径
 * （路径从未过网），登记目录、设指针、重建席位投影，一次做完。
 *
 * ## 五条 fail-closed（任何一条不成立就整群跳过，不猜）
 *
 * 1. **本机没有目录端口**（手机）⇒ 整段不跑：指针是宿主本机事实。
 * 2. **指针已经设过** ⇒ 不碰。用户（宿主机主）选过的目录优先，自动逻辑永不覆盖显式选择。
 * 3. **本机席位提出的 `wsId` 必须唯一**：两个本机席位指向不同目录 ⇒ 分叉已经存在，
 *    按 D14「写入目标只有一个」不替用户裁决（与解析规则 2「多义不执行」同一条纪律）。
 * 4. **`wsId` 必须能在本机台账里找回路径**，且该行属于本机（`peerId == self`）。
 *    别人的工作区行里没有本机可写的目录。
 * 5. **登记失败就不设指针**：留一个悬空指针比没有指针更糟（执行点会指向查无此目录的 id）。
 *
 * ## 边界（写清，别当成它没做）
 *
 * - **不新建目录**：手机从不指定路径（§2.1 明确禁止手打绝对路径），所以「新建一个空目录」
 *   只能在有目录端口的桌面壳做。本函数只把**agent 已经宣告、机器上已经存在**的目录补进台账。
 * - **可逆**：指针可在群设置里换/清（[handleSetGroupProjectDirectory]）；登记带来的白名单
 *   条目可在授权面板收回。这不是不可撤销的数据改写。
 * - 登记留下的痕迹就是 `host-directories.json` 本身（dirId + path + 白名单三行），
 *   与用户在面板上点一次「关联」写进去的东西逐字相同。
 *
 * @return 本次真的补上的群数（幂等：已有关联的群不再计入）。
 */
internal fun RelayController.adoptRequestedGroupDirectories(): Int {
    val port = hostDirectoryPort ?: return 0
    val self = _state.value.selfNodeId
    var adopted = 0
    for (meta in _state.value.settings.groups.toList()) {
        if (self !in meta.members) continue
        val snap = port.snapshot() ?: continue
        // ②：机主已经选过 —— 自动逻辑不覆盖显式选择。
        if (snap.groupPointers.containsKey(meta.groupId)) continue
        // ③：本机席位提出的目录必须唯一；0 个 = 没有请求，≥2 个 = 多义，都跳过。
        val requested = meta.virtualAgents.orEmpty()
            .filter { it.hostNodeId == self }
            .mapNotNull { it.defaultWsId?.trim()?.takeIf { id -> id.isNotEmpty() } }
            .distinct()
        if (requested.size != 1) continue
        val wsId = requested.single()
        // ④：只认本机自己的工作区行；路径从这里取，不从线上取。
        val ws = _state.value.agentWorkspaces.values
            .firstOrNull { it.wsId == wsId && it.peerId == self } ?: continue
        val path = ws.wsPath?.trim()?.takeIf { it.isNotEmpty() } ?: continue
        val dirId = snap.directories.firstOrNull { it.path == path }?.dirId
            ?: port.register(path, ws.wsTitle)?.dirId
            ?: continue
        // ⑤：设不上指针（悬空 / 群 id 失效）就什么也不算补上。
        if (!port.setGroupPointer(meta.groupId, dirId)) continue
        handleRebuildGroupSeatProjections(meta.groupId)
        adopted++
    }
    return adopted
}
