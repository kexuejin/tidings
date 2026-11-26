// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.kapp.tenon.core.protocol.CodecWire.intOf
import com.kapp.tenon.core.protocol.CodecWire.isStr
import com.kapp.tenon.core.protocol.CodecWire.isStrAllowEmpty
import com.kapp.tenon.core.protocol.CodecWire.strAllowEmptyOrNull
import com.kapp.tenon.core.protocol.CodecWire.strOrNull
import com.kapp.tenon.core.protocol.CodecWire.wireJson

/**
 * 群元数据：`group` 帧的校验，以及 info/need 的构造与解码。
 *
 * 从 `Codec.kt` 按「变化原因」切出。`validateGroup` **刻意没有字段白名单**（与 `msg`
 * 不同），它自己的 KDoc 写了为什么：对端节点可能附带未扩展的已知/未知键，加严等于把新
 * 版本踢下线。加白名单之前请先读那段注释。
 */
object CodecGroup {

    /**
     * `group` 帧校验（协议 §7.4），逐条对齐 TS `codec.ts` 的 `MSG_TYPES.group` 分支。
     *
     * **没有字段白名单** —— 与 `msg` 不同，TS 这里不调 `hasOnlyKeys`，多一个键不会整帧丢弃。
     * 本函数刻意不"顺手加严"：对端节点可能附带未扩展的已知/未知键（v0.54 的 `description`/`announce`
     * 就是这么来的），加严等于单方面把新版本踢下线。
     */
    fun validateGroup(o: JsonObject): Boolean {
        val op = (o["op"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return false
        if (op == GroupOps.NEED) return isStr(o["groupId"], Limits.ID)
        if (op != GroupOps.INFO) return false

        val meta = o["group"] as? JsonObject ?: return false
        if (!isStr(meta["groupId"], Limits.ID)) return false
        if (!isStr(meta["name"], Limits.GROUP_NAME)) return false

        val membersEl = meta["members"] as? JsonArray ?: return false
        if (membersEl.isEmpty() || membersEl.size > GROUP_MAX_MEMBERS) return false
        if (!membersEl.all { isStr(it, Limits.FROM) }) return false
        val members = membersEl.map { (it as JsonPrimitive).content }

        val rev = intOf(meta["rev"]) ?: return false
        if (rev < 1) return false
        if (!isStr(meta["updatedBy"], Limits.FROM)) return false
        val updatedTs = intOf(meta["updatedTs"]) ?: return false
        if (updatedTs <= 0) return false

        if (meta.containsKey("creatorIp") && !isStrAllowEmpty(meta["creatorIp"], Limits.IP)) return false
        if (meta.containsKey("creatorId") && !isStrAllowEmpty(meta["creatorId"], Limits.FROM)) return false

        // memberNicks（可选）：nodeId → 昵称。只做**形状**校验（对象、键是成员、值是受限串），
        // 不做语义判断 —— 昵称是纯展示数据，越界的键在解码侧会被 members 过滤掉。
        if (meta.containsKey("memberNicks")) {
            val nicks = meta["memberNicks"] as? JsonObject ?: return false
            if (nicks.size > GROUP_MAX_MEMBERS) return false
            if (!nicks.all { (k, v) -> k in members && isStr(v, Limits.NICK) }) return false
        }

        // ownerId 与 adminIds 必须成对出现：只给一个就拒（TS: hasOwnerId !== hasAdminIds）。
        val hasOwnerId = meta.containsKey("ownerId")
        val hasAdminIds = meta.containsKey("adminIds")
        if (hasOwnerId != hasAdminIds) return false
        if (hasOwnerId) {
            val ownerId = strOrNull(meta["ownerId"], Limits.FROM) ?: return false
            if (ownerId !in members) return false
            val adminIds = (meta["adminIds"] as? JsonArray)?.mapNotNull {
                strOrNull(it, Limits.FROM)
            } ?: return false
            // mapNotNull 会悄悄吞掉非法项，长度对不上就说明吞过。
            if (adminIds.size != (meta["adminIds"] as JsonArray).size) return false
            if (adminIds.size > GROUP_MAX_MEMBERS) return false
            if (adminIds.toSet().size != adminIds.size) return false
            if (ownerId in adminIds) return false
            if (!adminIds.all { it in members }) return false
        }

        // avatarHash：空串是合法值（= 用默认群图标），非空必须是 hex64。
        if (meta.containsKey("avatarHash")) {
            val raw = strAllowEmptyOrNull(meta["avatarHash"], Limits.AVATAR_HASH) ?: return false
            if (raw.isNotEmpty() && !isHex64(raw)) return false
        }
        if (meta.containsKey("adminSecretHash")) {
            val raw = strAllowEmptyOrNull(meta["adminSecretHash"], Limits.GROUP_ADMIN_HASH) ?: return false
            if (raw.isNotEmpty() && !isHex64(raw)) return false
        }
        if (meta.containsKey("adminHint") && !isStrAllowEmpty(meta["adminHint"], Limits.GROUP_ADMIN_HINT)) return false
        if (meta.containsKey("description") && !isStrAllowEmpty(meta["description"], Limits.GROUP_DESCRIPTION)) return false
        if (meta.containsKey("announce") && !isStrAllowEmpty(meta["announce"], Limits.GROUP_ANNOUNCE)) return false

        // virtualAgents（可选，PPE-2）：**已知字段的形状/条数/预算校验** —— 不是字段白名单。
        //
        // 以前这里对 `virtualAgents` 完全不校验，坏条目靠解码侧 `mapNotNull` **静默丢弃**：
        // 一条超长的字段让整条声明（连同它的宿主归属）消失，发送侧毫无感知
        // —— AGENTS §3 那类「发送侧一切正常、接收侧什么都没有」。现在越界拒绝整帧
        // （bad-payload），发送侧能从队列的失败里看到。
        //
        // 三条刻意的**不加严**（与 group 帧的既有裁决同源，团队字段退场后依然成立）：
        // - 不加字段白名单：未知键照旧忽略（`validateGroup` 的 KDoc）。旧端带
        //   `entityType` / `teamMembers` / `teamId` / `teamName` 的声明帧就是未知键，
        //   本端按宽容解码忽略，**不整帧拒收** —— 这是两端同版本发布的口径，不是
        //   "硬切成严格白名单"（那会拒收一切带未知键的帧，是另一件事）；
        // - 未知键的**取值**同样不校验：连 `entityType` 是不是字符串都不再看；
        // - `allowedWorkspaces` 只校验键与长度，不加条数上限（方案 §4.5 的口径；
        //   它的体量由宿主自己的工作区表决定）。
        if (meta.containsKey("virtualAgents")) {
            val agents = meta["virtualAgents"] as? JsonArray ?: return false
            if (agents.size > Limits.GROUP_MAX_VIRTUAL_AGENTS) return false
            for (item in agents) {
                val a = item as? JsonObject ?: return false
                if (!isStr(a["agentId"], Limits.ID)) return false
                if (!isStr(a["hostNodeId"], Limits.FROM)) return false
                if (!isStr(a["name"], Limits.NICK)) return false
                if (a.containsKey("allowedWorkspaces")) {
                    val aws = a["allowedWorkspaces"] as? JsonArray ?: return false
                    for (aw in aws) {
                        val w = aw as? JsonObject ?: return false
                        if (!isStr(w["wsId"], Limits.ID)) return false
                        if (!isStr(w["title"], Limits.GROUP_NAME)) return false
                        if (w.containsKey("description") &&
                            !isStrAllowEmpty(w["description"], Limits.GROUP_DESCRIPTION)
                        ) {
                            return false
                        }
                    }
                }
                // defaultWsId：缺省/显式 null 都合法；给了就必须是受限串。
                val defaultWs = a["defaultWsId"]
                if (defaultWs != null && defaultWs !is kotlinx.serialization.json.JsonNull &&
                    !isStr(defaultWs, Limits.ID)
                ) {
                    return false
                }
                // 员工档案引用与名字快照：可缺省，给了就按形状收。
                // 员工名是**展示串**（可含中文，不进 `@` token 池），长度与昵称同一预算。
                if (a.containsKey("employeeId") && !isStr(a["employeeId"], Limits.ID)) return false
                if (a.containsKey("employeeName") && !isStr(a["employeeName"], Limits.NICK)) return false
            }
        }

        return true
    }

    // ------------------------------------------------------------------ 群元数据

    /**
     * `group{op:"info"}`：全量元数据快照。可靠 + 离线入队（"成员回来即知道自己进了群"）。 */
    fun groupInfoPayload(meta: GroupMeta): JsonElement =
        wireJson.encodeToJsonElement(
            GroupInfoPayload.serializer(),
            GroupInfoPayload(op = GroupOps.INFO, group = meta),
        )

    /**
     * **发送侧**的元数据预算校验：把要广播的 [meta] 编码后走 [validateGroup] 同一条判据。
     *
     * 为什么必须有一份发送侧的：`group.info` 没有发送侧 clamp（`Limits` 的 KDoc），
     * 超预算的帧在收端是 framing **peer-closed**，队列还会重放同一帧 —— 「发送侧不产出
     * 注定被拒的帧」只能靠发送前自检。写路径（工作区授权的提交入口）在
     * `handlePersist` 之前先跑它；写路径与收端从此读同一个数，不存在「两端各写一份上限」。
     */
    fun validateGroupMeta(meta: GroupMeta): Boolean =
        (groupInfoPayload(meta) as? JsonObject)?.let(::validateGroup) == true

    /** `group{op:"need"}`：请把 [groupId] 的全量元数据发我。尽力而为，不入离线队列。 */
    fun groupNeedPayload(groupId: String): JsonElement =
        wireJson.encodeToJsonElement(
            GroupNeedPayload.serializer(),
            GroupNeedPayload(op = GroupOps.NEED, groupId = groupId),
        )

    /**
     * 从**已通过** [validateGroup] 的载荷里取出元数据。
     *
     * 与入站解码的其余部分同一纪律：手写逐字段取，不用 `@Serializable` 反序列化 ——
     * 后者遇到"字段类型不对"会抛，而这里要的是"安静地返回 null"（坏帧不该让收包线程炸）。
     *
     * 调用方**必须先校验**：本函数只做"取"，不做"判"。`null` 只表示形状不是 info 帧。
     */
    fun decodeGroupInfo(payload: JsonElement?): GroupMeta? {
        val o = payload as? JsonObject ?: return null
        val meta = o["group"] as? JsonObject ?: return null
        val members = (meta["members"] as? JsonArray)
            ?.mapNotNull { strOrNull(it, Limits.FROM) } ?: return null
        return GroupMeta(
            groupId = strOrNull(meta["groupId"], Limits.ID) ?: return null,
            name = strOrNull(meta["name"], Limits.GROUP_NAME) ?: return null,
            members = members,
            rev = (intOf(meta["rev"]) ?: return null).toInt(),
            updatedBy = strOrNull(meta["updatedBy"], Limits.FROM) ?: return null,
            updatedTs = intOf(meta["updatedTs"]) ?: return null,
            creatorIp = strAllowEmptyOrNull(meta["creatorIp"], Limits.IP),
            creatorId = strAllowEmptyOrNull(meta["creatorId"], Limits.FROM),
            ownerId = strOrNull(meta["ownerId"], Limits.FROM),
            adminIds = (meta["adminIds"] as? JsonArray)?.mapNotNull { strOrNull(it, Limits.FROM) },
            avatarHash = strAllowEmptyOrNull(meta["avatarHash"], Limits.AVATAR_HASH),
            adminSecretHash = strAllowEmptyOrNull(meta["adminSecretHash"], Limits.GROUP_ADMIN_HASH),
            adminHint = strAllowEmptyOrNull(meta["adminHint"], Limits.GROUP_ADMIN_HINT),
            description = strAllowEmptyOrNull(meta["description"], Limits.GROUP_DESCRIPTION),
            announce = strAllowEmptyOrNull(meta["announce"], Limits.GROUP_ANNOUNCE),
            // 只收**属于 members** 的键：越界键一律丢掉（它们不可能是这个群的成员，
            // 留着只会在界面上凭空多出一行）。一个都没有就是 null —— 与"旧端不发"同义。
            memberNicks = (meta["memberNicks"] as? JsonObject)
                ?.mapNotNull { (k, v) ->
                    val nick = strOrNull(v, Limits.NICK) ?: return@mapNotNull null
                    if (k in members) k to nick else null
                }
                ?.takeIf { it.isNotEmpty() }
                ?.toMap(),
            // **`virtualAgents` 必须在这里解出来。**
            //
            // 本函数是**手写逐字段解析**，而编码走 `@Serializable`（`Codec.groupInfoPayload`）——
            // 加字段时只加进了 data class、忘了这里，于是：
            //
            //   发送端编码出 `virtualAgents: [...]`（完整）
            //   接收端解码成 `virtualAgents = null`（被漏掉）
            //
            // 后果是整条链路的判据全部失效：`GroupMerge` 里「本地缺、对方有」那个例外永远
            // 看到 `incomingHasAgents = false`，同 rev 的补全被当成 `stale-rev` 丢弃 ——
            // 手机上群里永远 0 个 agent、输入 `@` 找不到、气泡署名停在 `dsh`。
            //
            // 真机排查了很久：帧确实到了、数据确实完整（`messages.log` 里那个数组清清楚楚），
            // 但落库的结果一直是空。**编码与解码各写一遍，就是会漏在这一边。**
            // （`GroupInfoVirtualAgentsRoundTripTest` 为此做往返断言；
            // `allowedWorkspaces` / `defaultWsId` / `employeeId` / `employeeName` 都在解码侧
            // 逐字段解出 —— 授权面板与 @ 候选全靠它们。team 专属键已退场，见本文件
            // `validateGroup` 的「不加严」说明。）
            virtualAgents = (meta["virtualAgents"] as? JsonArray)?.mapNotNull { item ->
                val a = item as? JsonObject ?: return@mapNotNull null
                VirtualAgentMember(
                    agentId = strOrNull(a["agentId"], Limits.ID) ?: return@mapNotNull null,
                    hostNodeId = strOrNull(a["hostNodeId"], Limits.FROM) ?: return@mapNotNull null,
                    name = strOrNull(a["name"], Limits.NICK) ?: return@mapNotNull null,
                    // 隐私收口（方案 §3）：白名单条目只有 id/标题/描述 —— 路径即使被人塞进来
                    // 也不是这个形状的键，直接被忽略；本仓编码侧从不产出路径。
                    allowedWorkspaces = (a["allowedWorkspaces"] as? JsonArray)?.mapNotNull { aw ->
                        val w = aw as? JsonObject ?: return@mapNotNull null
                        GroupWorkspaceInfo(
                            wsId = strOrNull(w["wsId"], Limits.ID) ?: return@mapNotNull null,
                            title = strOrNull(w["title"], Limits.GROUP_NAME) ?: return@mapNotNull null,
                            description = strOrNull(w["description"], Limits.GROUP_DESCRIPTION),
                        )
                    }.orEmpty(),
                    defaultWsId = strOrNull(a["defaultWsId"], Limits.ID),
                    // 员工档案引用 + 名字快照：**手写解码，逐键补齐**（见本函数开头）。
                    // 漏了就是「发送端有、接收端 null」：手机上员工卡退回派生名、
                    // 别名标注消失、改名在手机侧无效。
                    employeeId = strOrNull(a["employeeId"], Limits.ID),
                    employeeName = strOrNull(a["employeeName"], Limits.NICK),
                )
            }?.takeIf { it.isNotEmpty() },
        )
    }

    /** 从 `group{op:"need"}` 载荷里取 groupId。同样要求调用方先校验。 */
    fun decodeGroupNeed(payload: JsonElement?): String? {
        val o = payload as? JsonObject ?: return null
        return strOrNull(o["groupId"], Limits.ID)
}
}
