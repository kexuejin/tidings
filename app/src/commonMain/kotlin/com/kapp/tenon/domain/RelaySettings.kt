// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.domain

import com.kapp.tenon.core.protocol.AppFlavor
import com.kapp.tenon.core.protocol.GroupMeta
import com.kapp.tenon.core.protocol.Limits
import com.kapp.tenon.core.protocol.MsgTypes
import com.kapp.tenon.core.protocol.Profile
import com.kapp.tenon.core.protocol.Protocol
import com.kapp.tenon.core.protocol.newId
import com.kapp.tenon.platform.AppPlatform
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * 一个手动添加的节点。手机端主路径就是"知道电脑 IP 就能建立双向在线"。
 */
@Serializable
data class ManualPeerEntry(
    val host: String,
    val port: Int = Protocol.DEFAULT_UDP_PORT,
    /**
     * 本机给这条地址起的名字，**只用于本机显示**（原型 `m08-nodes` 里那台
     * `ci-runner` / `老周的旧笔记本` 就是这种名字）。
     *
     * 为什么不进 wire：名字是"我给这条地址贴的便条"，不是对端声明的身份。
     * 对端一旦握手成功，节点表里就有它自己的昵称，那时候显示的是它的昵称；
     * 这个名字只在**还没握上手**的时候顶替 `host:port` 出现在列表里。
     * 所以它既不参与握手，也不该出现在 `entry` 报文里。
     *
     * `null` = 没起过名字，回落成 `host:port`（与加这个字段之前完全一致）。
     * 有默认值 ⇒ 旧存档反序列化后是 `null`，读得出来。
     */
    val name: String? = null,
)

/**
 * 公网中继配置（Cloudflare Tunnel / agentNode 控制面）。
 */
@Serializable
data class RemoteRelayConfig(
    val url: String,
    val token: String = "",
    val nodeId: String? = null,
    val nick: String? = null,
    val enabled: Boolean = true,
)

/**
 * 共享文件柜针对联系人的单独权限配置。
 */
@Serializable
data class ShareGrantEntry(
    val nodeId: String,
    val mode: String, // "off" | "read" | "write"
)

/**
 * 共享文件柜最近有人放进来的动态记录。
 */
@Serializable
data class CabinetRecentUpload(
    val transferId: String,
    val uploaderNodeId: String,
    val uploaderNick: String,
    val fileCount: Int,
    val totalSize: Long,
    val ts: Long,
)

/**
 * 网段扫描与自动同步配置项。
 */
@Serializable
data class ScanRangeEntry(
    val cidr: String,
    val addedAt: Long,
    val source: String = "self", // "self" | "peer"
    val sourceNodeId: String? = null,
    val sourceNick: String? = null,
    /**
     * 上一次扫描**结束**的时刻（毫秒）；null = 从来没探过。
     *
     * 为什么与 [addedAt] 分开：添加时间回答"我什么时候配的它"，探测时间回答
     * "它现在还算不算数"。用户配了五个网段之后，唯一想知道的是哪几个探过、探到几个。
     *
     * 持久化：它属于 [RelaySettings]，走 `SettingsStore` 的 JSON（不是消息库），
     * 两个字段都是**有默认值的可选字段** —— 老 settings.json 读进来取 null，
     * 新 settings.json 被旧构建读到会被 `ignoreUnknownKeys` 忽略，两个方向都兼容，
     * 既不需要 schema 版本，也不需要 .sqm。
     */
    val lastScanAt: Long? = null,
    /**
     * 上一次扫描结束时，**该网段内在线**的节点数；null = 从来没探过。
     *
     * **0 与 null 是两件事**：0 = 探过了、里面一个都没有；null = 还没探过。
     * 界面上前者说「扫到 0 个」，后者说「还没探测过」—— 混起来就是把"没做"
     * 说成"做了但没有"。
     */
    val lastFoundCount: Int? = null,
)

/**
 * 自动化定时任务配置项。
 */
@Serializable
data class AutomationTask(
    val id: String,
    val name: String,
    val cron: String = "",
    val intervalMinutes: Int = 0,
    val workspacePath: String = "",
    val prompt: String = "",
    val assignedPersona: String = "",
    val autoMerge: Boolean = false,
    /** 门禁命令（如 `./gradlew test`）：合流前在支线 worktree 里执行，退出 0 才放行；空 = 不跑门禁。 */
    val gateCommand: String = "",
    /** 由哪条发现建议立项；仅本机设置，用于去重，不进协议帧。 */
    val sourceFingerprint: String? = null,
    val enabled: Boolean = true,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val lastRunAt: Long? = null,
    val lastStatus: String? = null,
)

/**
 * 本节点的持久设置。
 *
 * [nodeId] 与 [profileRev] 是**协议状态**，不是用户偏好：
 * - `nodeId` 必须跨重启稳定，否则每次启动在桌面茶话间里都是一个新联系人；
 * - `profileRev` 每次改资料都要递增，对端据此判断"资料变了，该刷新头像/昵称"。
 */
@Serializable
data class RelaySettings(
    val nodeId: String,
    /**
     * 本机在对端列表里的显示名。**空串 = 还没定过**，由各宿主在首次运行时填自己的默认
     * （手机填「我的手机」，桌面端填系统给的机器名 —— 见 [firstRun] 的说明）。
     * 默认值由平台提供（手机与桌面端采用不同的默认设备名），不硬编在共享模型中。
     */
    val nick: String = "",
    val company: String = "",
    val dept: String = "",
    val team: String = "",
    val avatar: Int = -1,
    val udpPort: Int = Protocol.DEFAULT_UDP_PORT,
    val tcpPort: Int = Protocol.DEFAULT_TCP_PORT,
    val manualPeers: List<ManualPeerEntry> = emptyList(),
    val profileRev: Int = 0,
    /**
     * 上一次**对外声明**的 caps 指纹（`capsFingerprintOf` 的输出）。
     *
     * caps 不是用户资料，却随实验开关（luciola）与平台能力变 —— 而对端刷新资料的判据
     * 只有 [profileRev]（A13c：rev 失配 ⇒ 单播 entry 换回全量资料）。开关变了 rev 不动，
     * 对端就永远拿着旧 caps 行事：真机现场（验证轮抓到）：手机注册表里桌面身份一直带着
     * `fch1`（桌面早就不声明了），文件字节被登记到一条并不存在的信道上，两端互等。
     *
     * 启动时比对指纹、变了就 bump rev（见 [withCapsFingerprint]）。null = 旧版本落盘的
     * 设置，首轮启动补一次基准。
     */
    val capsFingerprint: String? = null,
    /**
     * 聊天记录是否落盘（设置屏 2「数据与存储」里的那个开关）。
     *
     * 它必须住在这里而不是只活在内存里：一个**用户偏好**如果重启就自己弹回 OFF，
     * 那界面上那个开关就是在骗人 —— 用户以为历史留住了，实际重启即丢。
     *
     * 默认 `true`（真机反馈 #2：离线打开 App 时会话列表先空屏再加载，像完全依赖设备在线）。
     * 根因就是默认不落盘 ⇒ 冷启动时 [RelayUiState.messages] 为空，只剩要等局域网发现的
     * [RelayUiState.peers]；把默认改成"存"之后，冷启动先读盘、再等网络，离线也能看到历史会话。
     */
    val persistMessages: Boolean = true,
    /**
     * 跨网通道开关（K1 长连接的文本下行 + F1 的跨网文件传输**共用这一个**）。**默认关**。
     *
     * 关着 = 今天的行为（UDP + TCP 回退 + 离线队列 + 文件只走局域网），这条开关就是
     * K1/F1 的回滚开关 —— 关掉即可回到今天的行为。
     * 开着之后：**局域网**对端仍走明文（与今天的 LAN 路径风险相同，不新增暴露面）；
     * **公网**对端一律走 K2 的 TLS + 双向 pin（fail-closed：没有 pin / 平台没有 TLS 实现
     * 就不拨，绝不降级明文）。F1 的跨网文件另起一条独立 TCP（裸流数据阶段），
     * 所以大文件不会拖累这条通道上的文本延迟。
     *
     * 为什么放在设置里而不是内存里：它与"聊天记录落盘"同类，是**用户偏好**，重启必须还在，
     * 否则开关会在用户没动过的情况下自己弹回去。
     */
    /**
     * **已废弃：长连接不再是一个用户设置。**
     *
     * 曾经它是设置页里的「跨网通道」开关（默认关）。那个设计有两个致命前提：
     *
     *  1. **关掉 ≠ 回滚到可用状态**。关掉后 [com.kapp.tenon.core.transport.LinkClient] **不拨号**，
     *     只剩"等对端主动连入"——而移动网 / NAT 下对端拨不进来，用户看到的就是
     *     "怎么都连不上"。一个默认关闭的开关，等于每个新用户装完就是坏的。
     *  2. **它守护的风险已经不存在**。当初默认关是为了避免"公网明文出网"，而那条早已由
     *     K2 的 TLS + 双向 pin 解决（公网没有 pin 就不拨，fail-closed，见
     *     `LinkClient.linkTargets`）。开关保护的是一个不存在的问题。
     *
     * 用户的心智是「**在移动网 / WiFi / 内网都能无感连上**」，不是"我要不要开一条长连接"。
     * 所以这个开关已从设置页移除，长连接恒开。
     *
     * **字段保留**只为读旧文件：老库里可能存在 `"linkDownlink": true`，留着字段能让
     * `ignoreUnknownKeys` 之外的行为保持稳定，也方便将来真要做诊断开关时复用。
     * **不要再在任何地方读它来做门控。**
     */
    @Deprecated("Link is always enabled; this toggle is not user-facing")
    val linkDownlink: Boolean = true,
    /**
     * 用户是否就 [persistMessages] 明确做过选择；[migrateRelaySettings] 替老库补默认时也写它。
     *
     * 为什么需要单独一格而不是只看 [persistMessages] 的值：
     * `SettingsStore.json` 的 `encodeDefaults = false`（kotlinx.serialization 的默认）意味着
     * **等于默认值的字段不写进文件**。老版本的默认值是 `false` ⇒ 旧 settings.json 里
     * 「从没设过」与「显式关掉」是**同一串字节**（实况见
     * `design/runtime-evidence/persist-04-android-on-disk.txt:33`：只有为 true 时才写了这个键）。
     * 光看字段缺失无法区分这两档，所以把"做过决定"独立成一位：迁移只认它，
     * 认过一次就不再重来 —— 以后即使再改默认值，也不会把用户关掉的开关重新打开。
     *
     * 代价（写在这里免得下一个人以为漏了）：**旧文件里显式关掉的用户无法与"从没设过"区分**，
     * 迁移会把他们也补成开启。这是旧序列化格式丢掉的信息，可靠恢复不了；新版本写出的
     * `"persistMessages": false`（false ≠ 新默认值，会落盘）从此是可判别、且被尊重的选择。
     */
    val persistMessagesDecided: Boolean = false,
    /**
     * **历史字段，不再被读取。** luciola 是唯一的传输形态（legacy 已删），没有开关。
     *
     * ## 为什么留着这个字段而不删
     *
     * 它只是"已落盘的 settings.json 里有这个键"的占位。删掉字段意味着老文件里那个键
     * 变成未知键 —— 能不能解出来取决于 `SettingsStore.json` 的 `ignoreUnknownKeys`，
     * 而这个字段的存在成本是零、误删的后果是一份设置文件读不出来。所以留着，
     * 但注释写清：**改它不会改变任何行为**。
     *
     * ## 转正与退役的历史（保留是为了不重犯）
     *
     * - 曾经默认 `false`（实验），靠 `TENON_LUCIOLA=1` + 设置页开关两处门控分别打开；
     * - 转正为默认 `true` 之后仍有回退路径（关开关 + 重启 ⇒ 回到 legacy 发现与传输）；
     * - 再后来：**legacy 传输整体删除**，回退路径消失。现在两端只有一条路，
     *   装配失败会显示「加密信道未能启动」横幅，而不是静默跑明文。
     */
    val experimentalLuciola: Boolean = true,
    /**
     * 外观档位的 wire 形态（`system` / `light` / `dark`，认不出的值一律当跟随系统）。
     *
     * 与 [persistMessages] 同一条理由：一个**用户偏好**如果重启就自己弹回「跟随系统」，
     * 那个三选一的选择器就是在骗人 —— 用户以为选定了，实际下次启动又跟着系统跑。
     *
     * 默认 `""`（取不到 = 跟随系统）：这里刻意**不**引用 `feature.settings` 里那三个
     * `THEME_MODE_*` 常量，因为那是 UI 层的东西，`app` 层反向依赖它会绕成一个圈。
     * 值最终由 `ThemeMode.fromWire` 兜底解释，任何认不出的串都安全地落回跟随系统。
     */
    val themeMode: String = "",
    /**
     * 1:1 派单药丸**上次选中的工作区**（`ws-…`）。空串 = 从没选过。
     *
     * 为什么必须落盘：这个值决定「这条指令写进哪个仓」。只放在界面态里（`rememberSaveable`）
     * 时，App 被系统回收或被用户从最近任务划掉，重启后药丸静默回到工作区列表的**第一个**
     * ——真机现场（A22 第四轮）：重启后的第一单派进了 `china-pass`，而当时想派的是
     * `teahouse-mobile`。往别的项目写文件属于**不可撤销的副作用**，不能靠运气。
     *
     * 用法是**带校验的建议**而不是命令：`DispatchWorkspaceChoice.resolve` 只在它仍出现在
     * 本机工作区列表里时才采纳，否则退回第一个。这样解绑/换机后不会指向一个不存在的仓。
     *
     * 为什么是全局一格、不按 peerId 分：用户的心智是「我最近在往哪个项目派单」，
     * 而不是「我对每一台机器各有一个选择」。按 peer 存还要处理"新机器第一次派单"的
     * 默认档，收益不明显、状态翻倍。
     */
    val lastDispatchWsId: String = "",
    /**
     * 能力声明 `tw1`：本机**能收 wait 帧**（不是"能收发文本"，那是这张卡以前的假文案）。
     *
     * 声明它 = 对端在自己忙（给文件做预哈希）时**可以**给我们发保活帧，排队中的传输不会
     * 撞上对端的空闲超时；不声明 = 对端按"老端"对待我们（协议规定 wait 帧只能发给声明了
     * `tw1` 的对端，发给老端会直接断链）。
     *
     * 默认 `true`：这是 [MsgTypes.MOBILE_CAPS] 的基线，也是手机端能力声明的基线要求。
     */
    val waitFrameCapability: Boolean = true,
    /**
     * 能力声明 `mrec1`：本机**认媒体撤回**（对端撤回自己发的图片/文件消息时，本端隐藏消息、
     * 取消进行中的拉取并清理 `.part`）。上游依据＝协议 §3 —— 这个键**不是**录音。
     *
     * 与 [waitFrameCapability] 同理，它声明的是"对端可以给我发什么"，不是"我这边有什么功能"。
     */
    val recordMessageCapability: Boolean = true,
    /**
     * 通知策略：**Agent 会话**的新消息要不要提醒。
     *
     * Agent 节点会自己往外说话（状态、进度），是最吵的一类；它和人类会话分开管，
     * 这样"把机器人静音"不需要把同事也一起静音。
     */
    val notifyAgentMessages: Boolean = true,
    /**
     * 通知策略：只对**被 @ 到**的消息响铃，其余静默进列表。
     *
     * 只对群消息有判定依据：协议里 `mentions` 只存在于群消息载荷（`GroupTextMsgPayload`），
     * 一对一的消息没有"提到"这个概念 —— 私聊本来就是对你说的话，不能因为这条策略静音，
     * 否则用户会以为对方没回过。默认 `true`（与设置屏上的默认档一致）。
     */
    val notifyMentionOnly: Boolean = true,
    /**
     * 通知策略：22:00–08:00（**用户当地时间**）不响铃。
     *
     * 默认 `false`：这个偏好一旦默认为真，用户会在自己没设过的地方错过消息。
     */
    val notifyQuietHours: Boolean = false,
    /**
     * 「后台保持连接」：退到后台时用一条常驻通知的前台服务把进程留在前台状态，
     * 这样节点仍能被局域网里的设备发现、仍能收发消息（Android 专属能力）。
     *
     * ## 为什么默认 true
     *
     * 这是"能收到消息"的前提，不是可选优化。默认关等于默认收不到：Android 会把退到后台的
     * 进程打成 cached 并收紧其网络，真机实测约 90 秒后对端就把它判成
     * 离线、消息全部积压。信使应用默认收不到消息，是产品性的错，不是省电。
     *
     * ## 代价是**可见**的，不是隐藏行为
     *
     * 打开它 = 通知栏里常驻一条「正在保持连接」，并增加耗电。所以设置页必须把这个开关
     * 连同代价一起写清楚，关掉时必须**真的停服务**（[com.kapp.tenon.platform.BackgroundConnectionService.setEnabled]）。
     *
     * ## 别的平台
     *
     * 桌面端与 iOS 的进程模型不需要这条能力（平台侧的 backgroundConnection 为 null，
     * 设置页据此不画这个开关）。这个字段在那里只是被序列化的一个值，不产生任何行为。
     */
    val keepConnectionAlive: Boolean = true,
    /**
     * 本机认识的群（成员表 + 版本）。
     *
     * 为什么住在这里而不是单开一个 `groups.json`：群列表的读取时机与设置完全一样（启动时
     * 读一次、变更时整份写回），而每多一个平台文件就多一套 expect/actual、多一处"iOS 写哪儿"
     * 的分支。`SettingsStore.json` 的 `ignoreUnknownKeys = true` 保证旧版本读到带 `groups`
     * 的文件不会炸，新版本读到不带它的文件也能拿到空列表 —— 两个方向都安全。
     *
     * **它不是用户偏好，而是协议状态**（与 [nodeId]、[profileRev] 同类）：丢了就等于"我退出了
     * 所有群"，而对端仍然认为我们在群里，会继续把群消息发过来，我们却只能把它们归到一个
     * 不存在的会话里。所以它必须落盘，而且默认值只能是空列表（老用户升级后行为不变）。
     */
    val groups: List<GroupMeta> = emptyList(),
    /**
     * 本机的**员工档案**（员工先创建、群只负责添加）。
     *
     * 员工原先没有对象：它是「席位 + 工作区行 + 会话」的聚合投影，名字在入驻那一刻
     * 现场派生（`kind-职责`）并按群去重 —— 同一个 agent 进两个群可能叫两个名字。
     * 档案把「员工叫什么、干什么」提升成本机的一份对象，群里的席位只持有
     * `employeeId` 引用 + 一份广播快照（`employeeName`）。
     *
     * ## 为什么默认空列表
     *
     * 老用户升级后没有任何档案，席位仍然用派生名工作（`employeeId == null` ⇒ 回落
     * 现有规则）。写成非空默认值就等于替用户伪造员工。
     */
    val employeeProfiles: List<EmployeeProfile> = emptyList(),
    /**
     * 被**置顶**的会话键（私聊 = 对端 nodeId、群 = `group:<id>`）。
     *
     * **纯本机偏好，不进 wire**：对端并不知道我们把它置顶了，也不需要知道
     * （与 [manualPeers] 的备注同一条纪律 —— 那是给人看的，不是协议状态）。
     *
     * 用 `List` 而不是 `Set`：这里是 @Serializable 的设置模型，List 的兼容性更稳
     * （加字段时老 JSON 缺这个键就是空列表，行为不变）。
     */
    val pinnedConvIds: List<String> = emptyList(),
    /**
     * 被**静音**（免打扰）的会话键。静音 = 该会话不再产生通知，但消息照收、红点照挂。
     *
     * 为什么不复用「取消未读」来表达静音：那等于**假装没收到**，
     * 用户下次打开仍会看到未读；静音是「收到了，但别吵我」——两件事。
     */
    val mutedConvIds: List<String> = emptyList(),
    val remoteRelay: RemoteRelayConfig? = null,
    /**
     * 共享文件柜：本机发布的本地文件夹绝对路径。null 或空串表示未开启。
     */
    val shareRoot: String? = null,
    /**
     * 共享文件柜：默认权限模式。
     * "off" (不共享) / "read" (只读) / "write" (可读可传)。默认 "read"。
     */
    val shareMode: String = "read",
    /**
     * 共享文件柜：按联系人单独定制的权限例外列表。
     */
    val shareGrants: List<ShareGrantEntry> = emptyList(),
    /**
     * 共享文件柜：最近被其他人放进来的文件汇总记录。
     */
    val cabinetRecentUploads: List<CabinetRecentUpload> = emptyList(),
    /**
     * 已配置与网络学习到的 CIDR 网段。
     */
    val scanRanges: List<ScanRangeEntry> = emptyList(),
    /**
     * **本机**给各个节点起的备注名，`nodeId` → 备注（茶话间 F-DISC-9）。
     *
     * ## 为什么是 map 而不是加在 [ManualPeerEntry] 上
     *
     * 备注要能挂在**任何**节点上，不只是手动添加的那些：局域网扫到的、Agent、
     * 甚至中继来的远端节点都得能起名。挂进 `ManualPeerEntry` 就只有手填的地址能备注，
     * 而"两台都叫 mac mini 分不清"这件事恰恰最常发生在自动发现的节点上。
     *
     * ## 为什么落盘在设置里而不是新开一个文件
     *
     * 与 [groups] 同一条理由：读取时机完全一样（启动读一次、变更整份写回），
     * 而每多一个平台文件就多一套 expect/actual、多一处"iOS 写哪儿"的分支。
     * `SettingsStore.json` 的 `ignoreUnknownKeys = true` 保证两个方向都安全。
     *
     * ## 它不是协议状态，是纯本机偏好
     *
     * 丢了不会让任何对端进入不一致状态（对端根本不知道我们叫他什么），
     * 所以默认值只能是空 map，老用户升级后行为不变。
     */
    val peerRemarks: Map<String, String> = emptyMap(),
    /**
     * 旧版内置「私人助理」伪会话开关（纯 Bot 底座下默认关闭；直接用 Bot 1:1 私聊替代）。
     * 保留字段仅用于兼容反序列化存量 settings.json。
     */
    val assistantEnabled: Boolean = false,
    /** 外部节点 1:1 单聊开关 (默认关闭，机主显式开启后才放行)。 */
    val allowExternalPrivateChat: Boolean = false,
    /** 私人助理自定义昵称 (null 时展示默认标题)。 */
    val assistantCustomName: String? = null,
    /** 私人助理当前绑定的员工角色 Key (null 时回落默认领队)。 */
    val assistantRoleKey: String? = null,
    /** 群聊中被允许发起智能体指令的操作员白名单 (为空时默认全群成员按群角色授权)。 */
    val allowedOperators: List<String> = emptyList(),
    /** 自动化定时任务列表。 */
    val automationTasks: List<AutomationTask> = emptyList(),
    /** 发现器产出的建议；只由机主处理，永不自动开工。 */
    val discoverySuggestions: List<DiscoverySuggestion> = emptyList(),
    /**
     * 支线派单对端（对称配对）：名单内的对端可互为便签派发的两端
     * （本机发便签给它执行；它执行完的通知回本机翻面）。**空 = 双向 fail-closed**。
     * 不进广播 caps（桌面档 16/16 满额，D-018 同款裁决）——能力由两端显式设置承担。
     */
    val questPairNodes: List<String> = emptyList(),
) {
    /**
     * 按当前能力开关生成的 `caps` 列表。
     *
     * 两个都关掉是**协议上合法**的（caps 允许空数组，对端按老端处理），
     * 只是传输会退化成"没有排队保活、取消后不能断点重拉"。这里不替用户兜底，
     * 因为那两个开关存在的唯一理由就是让他能这么试。
     *
     * `agn1` **不受开关影响，恒在**：它不是用户偏好，而是"这个壳实现了 agent 会话帧"的事实
     * 声明 —— 与"手机一定监听 TCP"同一类。接到开关上就会出现"关掉之后别人发的 agent 帧被
     * 静默丢弃、对方一直重传"的状态，而那正是 caps 机制要避免的事。
     *
     * `tbl1` 同理恒在（也没有开关）：它是"这个壳认识 `offer.tableText`"的事实声明，
     * 而发送端只向声明者附带那段文字。顺序与 [MsgTypes.MOBILE_CAPS] 一致。
     */
    /** 本机文件柜是否对任何人开放（对齐茶话间 ShareService.isEnabled） */
    fun isShareEnabled(): Boolean {
        val root = shareRoot?.trim().orEmpty()
        if (root.isEmpty()) return false
        if (shareMode != "off") return true
        return shareGrants.any { it.mode != "off" }
    }

    /**
     * @param advertiseAgent 桌面端承载 agent 节点时为 true —— 声明 `ag1` 与 agent 帧能力。
     *   手机端恒 false（见 [toProfile] 的 KDoc）。
     */
    fun caps(
        remoteView: Boolean = false,
        remoteShare: Boolean = false,
        customAvatar: Boolean = false,
        advertiseAgent: Boolean = false,
        /**
         * 本机是否声明 `agc1`（M7-T2，D-017 修订）。默认 true = 手机姿态（解得动
         * Channel 帧，误指名回诚实拒绝）；桌面端传 false —— caps 预算 16/16 满额，
         * 见 [MsgTypes.CAP_AGENT_CHANNEL] 与 buildList 体内那条注释。
         */
        channelCapable: Boolean = true,
        /**
         * 本机是否**真的**建起了一条引擎 WAN 流（`connectWanStream`，
         * 见 SECURITY.md 的 Known Protocol Scope 与模块文档的「引擎级 WAN 承载」一节）。默认 false = 全端行为零变化。
         *
         * 只有宿主配置了信令端点、对端已在本机信任库、握手成功时才传 true。
         * 开启时广播 `wan1`；桌面 16/16 满额档按 D-018 同一套腾位裁决让出 `rv1`，
         * 保证广播始终 ≤ [Limits.CAPS]（超一项对端整份拒收，task-10 存量自拒同款）。
         */
        wanEnabled: Boolean = false,
    ): List<String> = buildList {
        // fch1 / scr1 **不进广播 caps**（D-018 分级声明）：桌面 caps 16/16 满额，
        // luciola-on 时这两项把广播撑到 18 项 ⇒ 对端整份拒收 profile（task-10 实锤，
        // 存量自拒自 56688102 起）。本端「能不能走信道」改由本地事实承担（luciola
        // 数据面是否真的起来），协商判据在 FileChannelNegotiation / ScreenChannelNegotiation：
        // 对端声明（远端事实）× 本端数据面（本地事实）。
        // `ag1` 在最前：它是「这个节点能承载 agent 会话」的身份声明，与后面的帧能力不同层。
        // 桌面端（托盘常驻）与 agentNode 都声明它；手机端不声明。
        if (advertiseAgent) add(MsgTypes.CAP_AGENT)
        // lnk1 = "我能接受一条长连接（K1/K2 的下行通道）"，必须**如实声明**，否则手机的
        // LinkClient 会把我们当成老端、一个拨号都不发（task-31 真机：linkConnected 恒 false、
        // links.count=0、17880 一条 ESTABLISHED 都没有 —— 而消息仍然走 UDP/TCP，看起来"一切正常"）。
        //
        // 只随 ag1 一起声明（宿主侧）：K1/K2 的设计是**手机拨主机**，主机侧才有下行通道的
        // 意义。手机不声明 ⇒ 桌面不会反过来去拨手机，连接数不会凭空翻倍。
        //
        // **这个耦合是刻意的，不是漏配**（workspace-ia 审查点出：没有这句话，
        // 读者看到 `lnk1` 挂在 `advertiseAgent` 下会以为是漏了一处清单 —— 今天已经因为
        // "只加进一份清单、没进生效清单" 栽过两次（`lnk1` 与 `att1`），凡是**看着像漏配**
        // 的地方都值得一句话讲清）：
        //   · 长连接存在的唯一理由是**服务 agent 下行**（会话事件、附件、审批）；
        //   · 用户关掉「宣告 agent」⇒ 本机不是 agent 宿主 ⇒ 那条下行通道**没有受众**，
        //     声明它只会让手机白拨一条没人用的连接（还多一份握手与心跳开销）。
        // 所以两个能力同开同关是设计意图；将来若真要让"非宿主也能收下行"，那要另立一个
        // 独立的开关与用途，而不是把这一行挪出来。
        if (advertiseAgent) add(MsgTypes.CAP_LINK)
        if (waitFrameCapability) add(MsgTypes.CAP_MOBILE_TEXT)
        if (recordMessageCapability) add(MsgTypes.CAP_MOBILE_RECORD)
        add(MsgTypes.CAP_AGENT_SESSION)
        // 支持任务排队与审批交互（agent-approval、agent-ack、agent-queue、agent-run、agent-cancel）
        add(MsgTypes.CAP_AGENT_QUEUE)
        // D1/D2/D3 已在 Codec 落地 ⇒ 如实声明 `aws1`（能收 agent-session 的四个新可选键
        // 与 `agent-workspace` 帧）。
        add(MsgTypes.CAP_AGENT_WORKSPACE)
        // D7 已落地（收 grant 三帧 + 发 grant-request）⇒ 如实声明 `agr1`。
        // 不声明的后果不是「更安全」而是「宿主的 byDevice/request 档直接不发数据给我们」：
        // 沉默 = 未授权（父稿 §3.3），手机端会永远停在「未申请」，连申请都发不出。
        add(MsgTypes.CAP_AGENT_GRANT)
        // D8 已落地（点开工作区时向宿主要一页历史会话）⇒ 如实声明 `agp1`。
        // 不声明时宿主不会把「加载更多」那一路当回事（它按 cap 决定要不要应答），
        // 而手机端会永远只看得到活动过的那几条会话。
        add(MsgTypes.CAP_AGENT_SESSION_PAGE)
        add(MsgTypes.CAP_TABLE_TEXT)
        // atr1（免批规则读撤）：手机发读/撤请求、收快照帧 —— 事实声明，不是用户偏好。
        // 漏了这一行就是 lnk1/att1 那类静默：core 的 MOBILE_CAPS 有它、生效清单没有它 ⇒
        // 对端按能力门控，宿主的快照永远发不过来，免批表在手机上仍然不可见。
        add(MsgTypes.CAP_AGENT_TOOL_RULES)
        // att1（附件元数据卡片）：**只在手机档声明**（顺序跟 MOBILE_CAPS 一致）。
        //
        // 为什么桌面不声明 —— caps 预算：Limits.CAPS=16 是上游 codec 的硬约束，桌面
        // 广播档（ag1+lnk1+tw1/mrec1+agn1/agq1/aws1/agr1/agp1/tbl1+atr1+gta1/agi1/agf1
        // +rv1/rs1）恰好 16/16，atr1 进来必有一项出去。att1 的消费面在**发送侧**
        // （发送方只向声明者附带附件元数据），而桌面上 agent 事件的主要来源是**本机
        // 桥/宿主（同进程直投，不过 caps 门控）**—— 桌面自己的附件卡不受影响；唯一
        // 代价是桌面看**远程宿主**的会话时，那台宿主按 caps 不带附件元数据 ⇒ 退回
        // 文本占位（外观性降级，窄路径）。这是 D-018 分级声明的同款裁决（fch1/scr1
        // 当年就是从广播档让位的）；谁把 att1 加回桌面档，:app 的 CapsBroadcastTieringTest
        // 会红（预算 17 = profile 整份被对端拒收，task-10 的存量自拒同款）。
        if (!advertiseAgent) add(MsgTypes.CAP_ATTACHMENT)
        // gta1：本端能收发带扩展键（senderId 与 agent 意图/状态/卡片）的群文本。
        // 与 tbl1/att1 同一类事实声明：它决定对端发不发归属键，不是用户偏好；
        // 漏了就是 lnk1/att1 那次静默 —— 手机自己收得到，对端永远不带。
        add(MsgTypes.CAP_GROUP_TEXT_ATTRIBUTED)
        // agi1：跨端派单网道（M4）。本端认识 agent-invoke 族帧 —— 能发卡片动作请求
        // （只发给声明它的对端）、被误指名派单时也答一帧诚实的拒绝而不是沉默。
        add(MsgTypes.CAP_AGENT_INVOKE)
        // agf1（M7-T3）：本端认识 agent-artifact 的校验增量键（sha256/summary）——
        // 收方语义的事实声明：发送方按它决定带不带新键。漏了就是 lnk1/att1 那类静默：
        // 宿主实测了哈希也发不过来，端到端校验永远空转。
        add(MsgTypes.CAP_AGENT_ARTIFACT_VERIFIED)
        // agc1（M7-T2，D-017 修订）：手机声明「解得动 Channel 委派族帧」（误指名回
        // no-executor）；**桌面端不声明** —— 桌面 caps() 在 share 支持的宿主上已 16/16
        // 满额（Limits.CAPS=16，多一项整份 profile 被对端拒收），而桌面↔桌面网道今天
        // 没有消费者。桌面激活等用户裁决，另行任务。条件声明而不是删常量：
        // caps() 是手机/桌面共用的一个函数，无条件删行会把手机的有效声明一起删掉
        // （lnk1/att1 的「常数在、生效清单没有」形状）。
        if (channelCapable) add(MsgTypes.CAP_AGENT_CHANNEL)
        // WAN 腾位（D-018 同款分级裁决，见 SECURITY.md 的 Known Protocol Scope 与模块文档的「引擎级 WAN 承载」一节）：
        // 桌面广播档 16/16 满额，开启 WAN 时要加 wan1 必有一项让位。让 rv1（屏幕查看）——
        // 它是平台/共享条件声明，让位只影响远程看屏这一窄路径；wan1 是本轮显式开启的
        // 新数据面事实声明。腾位后桌面仍是 16 项，CapsBroadcastTieringTest 三条钉子不动。
        // 未开启 WAN 时这一行与改动前逐字等价（rv1 照常随 remoteView 声明）。
        if (remoteView && !wanEnabled) add(MsgTypes.CAP_REMOTE_VIEW)
        if (remoteShare) add(MsgTypes.CAP_REMOTE_SHARE)
        // shr1 停止声明（裁决：共享文件柜协议侧只有壳 —— 入站 share 帧业务层丢弃、
        // 本端从不发 share:list，宣告即对端眼中的假承诺，见 PROTOCOL-COVERAGE §五）。
        // isShareEnabled()/shareRoot 保留：它们还管本机柜面的本地上传记录。
        // 副产物：share 支持的桌面宿主从 caps 16/16 满额释放出一格（D-017 的约束松了一格）。
        if (customAvatar) add(MsgTypes.CAP_AVATAR)
        // wan1 只在显式开启时追加 —— 它是 opt-in 的"这条连接真的建起来了"事实声明，
        // 未开启时绝不广播（fail-closed）。手机档 13→14，桌面档腾位后仍 16。
        // 只在预算内追加：任何组合下都不产出超限 profile（超限 = 对端整份拒收）。
        // 标准桌面档腾位后是 15 项、手机档 13 项，都有余量；万一某宿主把 av1 等条件位
        // 也叠满导致没余量，宁可不广播 wan1（fail-closed），也不发一份会被整份拒收的档案。
        if (wanEnabled && size < Limits.CAPS) add(MsgTypes.CAP_WAN)
    }

    /**
     * 按当前设置生成协议档案。
     *
     * ## advertiseAgent
     *
     * 桌面端原生承载 agent 节点（托盘常驻、固定回环 8788），需要广播 `ag1`。
     *
     * 而**手机端绝不能**声明 `ag1`：一个手机不承载 AI 会话，声明了就是骗对端
     * （对方会把会话帧推过来，我们只回 ACK、业务层丢弃）。所以这是一个**显式开关**，
     * 而不是照着平台自动判断 —— 两个宿主的区别是**角色**，不是平台。
     *
     * 默认 false 让所有既有调用点（手机、测试、预览）行为不变。
     */
    fun toProfile(
        host: String,
        ver: String,
        remoteView: Boolean = false,
        remoteShare: Boolean = false,
        customAvatar: Boolean = false,
        advertiseAgent: Boolean = false,
        /** 手机 true / 桌面 false（D-017 修订，见 [caps] 的 channelCapable）。 */
        channelCapable: Boolean = true,
        /** 是否真的建起了引擎 WAN 流；仅此开关为 true 时才广播 wan1（见 [caps]）。 */
        wanEnabled: Boolean = false,
    ): Profile = Profile.mobile(
        nodeId = nodeId,
        nick = nick.take(LIMIT_NICK),
        host = host.take(LIMIT_HOST),
        // `tcpPort = 0` 是**设置层**「交给系统挑端口」的内部语义，绝不能进对外资料：
        // `Codec.validateProfile` 要求 1..65535，越界值会让**整帧**被对端拒收
        // （实测：客户端 entry 送达、对端 `decoded=Rejected`，节点表空、
        // 没有任何一行告警）。它在 legacy 时代不会漏出去，因为运行时绑完 TCP 会把
        // 真实端口回写进 profile；luciola 模式不再绑 17879（`legacyTcpListener=false`），
        // 那条回写不会发生，0 就一路带到线上 —— 所以在这里收口成协议默认端口。
        tcpPort = tcpPort.takeIf { it in 1..65535 } ?: Protocol.DEFAULT_TCP_PORT,
        // K2：TLS 监听端口在 TCP 端口之上一个（独立端口，不复用 17879 做嗅探 —— task-13 裁决 ③）。
        // 平台不支持 TLS 时（iOS 尚未落地）这个键照样广播，但本机不会绑它，对端连不上会退回原路径。
        tlsPort = tcpPort.takeIf { it in 1..65534 }?.plus(1),
        ver = ver.take(LIMIT_VER),
        profileRev = profileRev,
        avatar = avatar,
        company = company.take(LIMIT_COMPANY),
        dept = dept.take(LIMIT_DEPT),
        team = team.take(LIMIT_TEAM),
        caps = caps(
            remoteView = remoteView,
            remoteShare = remoteShare,
            customAvatar = customAvatar,
            advertiseAgent = advertiseAgent,
            channelCapable = channelCapable,
            wanEnabled = wanEnabled,
        ),
    )

    companion object {
        const val LIMIT_NICK = 32
        const val LIMIT_COMPANY = 32
        const val LIMIT_DEPT = 32
        const val LIMIT_TEAM = 32
        /**
         * 本机备注的长度上限。与茶话间 `ProfileCard.vue:141` 的 `maxlength="32"` 对齐，
         * 也与 [LIMIT_NICK] 同量级 —— 备注是拿来在列表里认人的，不是第二份简介。
         */
        const val LIMIT_REMARK = 32
        const val LIMIT_HOST = 64

        /**
         * caps 列表的指纹（sha256 前 16 位 hex）。只要求**稳定**与**碰撞性足够低**：
         * 它的唯一用途是"这次的 caps 和上次对外声明的那份是不是同一份"。
         */
        fun capsFingerprintOf(caps: List<String>): String {
            val digest = com.kapp.tenon.core.crypto.Sha256()
            digest.update(caps.joinToString(",").encodeToByteArray())
            return digest.hexDigest().take(16)
        }

        const val LIMIT_VER = 16

        /**
         * 首次运行的默认设置。
         *
         * `defaultNick` 由**宿主**传入而不是写在这里：手机与桌面端是同一份模型的两个宿主，
         * 各宿主提供自己的默认设备名，避免产生命名冲突。
         *
         * @param defaultNick 该宿主的默认显示名；空串则由调用方之后再定。
         */
        fun firstRun(defaultNick: String = "", flavor: AppFlavor = AppFlavor.Release): RelaySettings =
            RelaySettings(
                nodeId = newId(),
                nick = defaultNick,
                udpPort = flavor.udpPort,
                tcpPort = flavor.tcpPort,
            )
    }

    /**
     * caps 变了就 bump [profileRev] 并记下新指纹；没变就原样返回 `this`。
     *
     * 为什么必须由它来 bump：对端刷新资料的唯一判据是 profileRev（A13c），而 caps 会随
     * 实验开关/平台能力变，**不经过任何"改资料"的入口** —— 没有这一步，对端永远拿着旧
     * caps 行事（真机现场见 [capsFingerprint] 的 KDoc）。返回新实例；调用方负责落盘。
     * 纯函数，方便单测钉住"变了才 bump、没变不 bump"两条。
     */
    fun withCapsFingerprint(caps: List<String>): RelaySettings {
        val fingerprint = RelaySettings.capsFingerprintOf(caps)
        if (capsFingerprint == fingerprint) return this
        return copy(capsFingerprint = fingerprint, profileRev = profileRev + 1)
    }
}

/**
 * settings.json 的**一次性迁移**（真机反馈 #2）。
 *
 * 只有一件事：把「消息落盘」的默认值从关改成开。`SettingsStore.json` 不写等于默认值的字段
 * （`encodeDefaults = false`），所以老库升级后这里能观察到的只有两种输入：
 *
 * - 旧文件里**没有** `persistMessages` 键：可能是"从没设过"，也可能是"显式关掉" —— 两者
 *   在旧文件里是同一串字节，**无法区分**（见 [RelaySettings.persistMessagesDecided] 的 KDoc）。
 *   按"从没设过"迁移到开启：这是产品决定（用户反馈要的是离线可见），代价写在那段 KDoc 里。
 * - 旧文件里写着 `persistMessages: true`：用户本来就开着，迁移只是把结果写成恒等。
 *
 * 新版本写出的 `persistMessages: false` 一定同时带着 `persistMessagesDecided = true`
 * （见 `RelayControllerSettingsComponent.handleUpdatePersistMessages`），所以**用户显式关掉的
 * 选择不会被这条迁移覆盖** —— 这是 [RelaySettings.persistMessagesDecided] 存在的全部理由。
 *
 * @return 迁移后的设置；没有可迁移的东西时返回**同一个实例**，调用方据此决定要不要写盘。
 *   只判 `persistMessagesDecided`，不判值的字面量：否则以后每次改默认值都会把用户关掉的
 *   开关重新打开一遍。
 */
internal fun migrateRelaySettings(loaded: RelaySettings): RelaySettings =
    if (loaded.persistMessagesDecided) {
        loaded
    } else {
        loaded.copy(persistMessages = true, persistMessagesDecided = true)
    }

/**
 * 设置的读写。
 *
 * 这是"凭据/配置必须有录入界面"那条硬约束的落点：UI 改的是这个对象，
 * 平台实现负责把它落到应用私有目录 —— **不需要用户去手写任何配置文件**。
 */
interface SettingsStore {
    fun load(): RelaySettings?

    fun save(settings: RelaySettings)

    companion object {
        internal val json = Json {
            prettyPrint = true
            ignoreUnknownKeys = true
        }
    }
}

/** 平台壳提供落盘实现；测试与预览用内存实现。 */
expect fun createSettingsStore(platform: AppPlatform): SettingsStore

/** 内存实现：Compose 预览与单元测试用，绝不碰真实文件系统。 */
class InMemorySettingsStore(private var current: RelaySettings? = null) : SettingsStore {
    var saveCount: Int = 0
        private set

    override fun load(): RelaySettings? = current

    override fun save(settings: RelaySettings) {
        current = settings
        saveCount++
    }
}
