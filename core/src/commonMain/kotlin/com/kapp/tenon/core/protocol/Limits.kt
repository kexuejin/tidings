// SPDX-License-Identifier: GPL-3.0-only

package com.kapp.tenon.core.protocol

/**
 * 协议常量。数值与点对点通讯协议规范逐条对齐，改动必须同步更新
 * `core/src/commonTest/.../GoldenVectorTest.kt` 的 golden vectors。
 */
object Protocol {
    /** 信封版本，`Envelope.v` 必须严格等于它，否则整帧丢弃（reason=version）。 */
    const val VERSION: Int = 1

    const val DEFAULT_UDP_PORT: Int = 17878
    const val DEFAULT_TCP_PORT: Int = 17879

    /** 出站 UDP 单包上限（防 IP 分片，protocol §2）。 */
    const val UDP_MAX_PAYLOAD: Int = 1200

    /** 入站硬上限，超过直接丢弃（reason=oversize）。 */
    const val UDP_MAX_INBOUND: Int = 4096

    /** 文本走 UDP 的上限，超过改走 TCP 控制帧。 */
    const val TEXT_UDP_LIMIT: Int = 800

    /** 文本硬上限，超过不再发送。 */
    const val TEXT_TCP_LIMIT: Int = 4096
}

/** 字段长度上限（UTF-16 码元数），对应 TS 侧 `LIMITS`。 */
object Limits {
    /**
     * 智能体支线与助理轻量通知帧（`AssistantQuestNotice`）的硬预算（字节数）。
     *
     * 必须严格 <= 650 字节，按 UDP 单包 800 字节扣除信封头（~150 字节）倒算（650 + 150 = 800），
     * 绝不超出 [Protocol.TEXT_UDP_LIMIT] (800)，防止超帧拆链。
     */
    const val QUEST_NOTICE_FRAME_BUDGET: Int = 650

    /** 系统预置卡片动作 ID：批准并合入主分支。 */
    const val SYSTEM_ACTION_MERGE_PATCH: String = "merge-patch"
    /**
     * 一条 TCP 控制帧**帧体**的硬上限（与 TS `frame.ts` 的 `MAX_FRAME` 逐字一致）。
     *
     * 单一定义：`pull-ok` 之后紧跟的裸流字节不受此限，但每条 JSON 帧都受。
     * 超出它的后果不是「截断」而是接收侧 framing 层直接判 peer-closed
     * （[com.kapp.tenon.core.transport.Link] 的读帧路径 `len > MAX_FRAME_BYTES` 返回 null），
     * 以及队列重放循环发同一毒帧 —— 所以**发送侧必须自己保证不产出超帧**
     * （ARP-17：`NodeOutbound.clampAgentEventBody` 按编码后帧长收敛）。
     */
    const val MAX_FRAME_BYTES: Int = 64 * 1024

    /**
     * avatar 信封包装余量：`v/type/id/from/ts` + `op`/`hash`/`data` 三个键与引号
     * ≈ 200 B，取 1 KiB（>5 倍实测余量）。见 [AVATAR_DATA_B64]。
     *
     * 声明在 [AVATAR_DATA_B64] 之前：`const val` 之间也按**声明顺序**求值，
     * 反过来写会得到 "must be initialized"（不是循环依赖，只是顺序）。
     */
    const val AVATAR_ENVELOPE_HEADROOM = 1024

    /**
     * `avatar(op:"data").data`（Base64 字符数）的**发送/接收统一上限**。
     *
     * ## 为什么不再是 65536
     *
     * 旧值是 65536，而整帧硬上限 [MAX_FRAME_BYTES] 也正好是 65536 字节 ——
     * 「字段合法」等于「信封必然超帧」，与 ARP-17 修掉的 `agent-event` body 是同一个形状。
     * 后果不是对方显示不了头像，而是对端 framing 层读到 `len > 上限` 直接按 peer-closed
     * **拆整条链**，而队列重放会把同一张超大头像循环重放。
     *
     * Base64 全是 ASCII（`A–Z a–z 0–9 + / =`），JSON 里一个字符占一字节且不需要转义，
     * 所以预算可以按字符数直接算：整帧 = 信封（`v/type/id/from/ts`）+ `{"op","hash","data"}`
     * 三个键名与引号，实测 ≈ 200 B；取 [AVATAR_ENVELOPE_HEADROOM] = 1 KiB（5 倍余量），
     * 剩下的全部给 data。**发送侧与接收侧读同一个数** —— 两侧各写一份就会演成
     * 「发得出去、收不下」。
     */
    const val AVATAR_DATA_B64: Int = MAX_FRAME_BYTES - AVATAR_ENVELOPE_HEADROOM

    const val NICK = 32
    const val COMPANY = 32
    const val DEPT = 32
    /**
     * 节点资料 `profile.team` 的长度上限（`CodecProfile` 消费）。
     *
     * 名字容易和已退场的团队席位字段混淆：这里守的是**用户资料里的「所属团队」文本**，
     * 与 `VirtualAgentMember` 的 team 字段无关。全仓核实后仍有真实消费者，故保留。
     */
    const val TEAM = 32
    const val HOST = 64
    const val VER = 16
    const val CAPS = 16
    const val CAP_ITEM = 16
    const val TYPE = 32
    const val ID = 64
    const val FROM = 64
    const val IP = 45
    const val AVATAR_HASH = 64

    /**
     * 群元数据（协议 §7.4）的字段上限，对应 TS `LIMITS` 的
     * `groupName` / `groupAdminHint` / `groupAdminHash` / `groupDescription` / `groupAnnounce`。
     *
     * `groupName` 在 TS 里是**写死的 32**（不在 `LIMITS` 对象里，直接 `isStr(meta.name, 32)`），
     * 这里提成常量只是为了让 `validateGroup` 读起来不是魔法数字 —— 值必须仍是 32。
     */
    const val GROUP_NAME = 32
    const val GROUP_ADMIN_HINT = 40
    const val GROUP_ADMIN_HASH = 64
    const val GROUP_DESCRIPTION = 200
    const val GROUP_ANNOUNCE = 1024

    /**
     * PPE-1 §6 的 agent-* 字段上限。
     *
     * 这些**不是**上游 `LIMITS` 的镜像（上游不认识 `agent-*`），是本项目扩展规范自己定的界：
     * 取值只保证「标识类字段不会无限长、描述类字段不会把一帧撑爆」。`body` 没有单独上限 ——
     * 它按 PPE-1 §6.2 与 `text` 同规矩受**通道**上限约束（UDP 800 / TCP 4096 字节）。
     */
    const val AGENT_SESSION_ID = 64
    const val AGENT_ALIAS = 64
    const val AGENT_KIND = 32
    const val AGENT_STATE = 16

    /**
     * 一份 `group.info` 里 `virtualAgents` 的声明条数上限（收端约束）。
     *
     * 真机单 agent 最多 15 个席位（`dsh-029bbbf3` 有 15 个 ws）；48 留足多 agent。
     * 团队字段退场后，这份预算单独约束声明条数，并配合 `GroupInfoFrameBudgetTest`
     * 保证最坏合法帧仍在 64 KiB 内 —— 调大它先跑那条测试，不许只改常量。
     */
    const val GROUP_MAX_VIRTUAL_AGENTS = 48
    const val AGENT_TITLE = 200
    const val AGENT_EVENT_TYPE = 32

    /** 档案里的 TLS pin（`sha256:<64 hex>` = 71 字符，留一倍余量）。 */
    const val TLS_PIN = 128

    // ---- agent-event 的附件元数据（task-45）----
    /** 附件 id（与 DSH 侧 content 块的 attachmentId 同口径）。 */
    const val AGENT_ATTACHMENT_ID = 128
    /** MIME 类型，如 image/png。 */
    const val AGENT_MEDIA_TYPE = 64
    /** 展示用文件名（可空）。 */
    const val AGENT_ATTACHMENT_NAME = 128
    /** 尺寸/大小上限：宽高 ≤ 32768、字节 ≤ 512 MiB —— 超出只能是坏载荷。 */
    const val AGENT_ATTACHMENT_DIMENSION_MAX = 32768
    const val AGENT_ATTACHMENT_BYTES_MAX = 512L * 1024 * 1024
    const val AGENT_SUMMARY = 200
    const val AGENT_REF = 64
    const val AGENT_TASK_ID = 64
    const val AGENT_RUN_ID = 64
    const val AGENT_APPROVAL_ID = 64
    const val AGENT_TOOL = 64
    const val AGENT_NOTE = 200
    const val AGENT_PROMPT = 4096
    const val AGENT_CHOICES = 64
    /**
     * agent-event 信封包装的发送侧余量：`v/type/id/from/ts` + payload 外壳
     * （sessionId/cursor/eventType/summary/ref 各键）+ JSON 转义膨胀 ≈ 数百字节，
     * 取 512 B（>4 倍实测余量）。body 的发送钳制上限 = [AGENT_BODY_TCP_LIMIT] − 它，
     * 保证「合法发出的帧」必然 < 64 KiB 整帧硬上限 —— 超帧帧会被对端 framing 层
     * 当 peer-closed **拆整条链**，且队列重放循环发同一毒帧（ARP-17）。
     */
    const val AGENT_EVENT_ENVELOPE_HEADROOM = 512
    /**
     * `agent-approval.diff` 的上限：16 KiB —— 装得下评审用的代码差异，又给信封
     * （信封 + 包装 ≈ 150 B）留足余量，使「合法的 diff 帧」必然 < 64 KiB 整帧硬上限
     * （同一套信封数学：§7.1 群文本 32 KiB + 卡片 24 KiB 的先例）。发给对端的
     * 超长差异应当走文件产物信道，不挤审批帧。
     */
    const val AGENT_DIFF = 16 * 1024
    /** Agent 事件的 body 在 TCP 通道上的上限（64 KB，给代码块、diff、深度思考、任务总结充足预算）。 */
    const val AGENT_BODY_TCP_LIMIT = 65536

    /**
     * `agent-invoke-result.summary` 的人话摘要上限（**UTF-8 字节**，与
     * `CodecInvoke.validateInvokeResult` 的判法同一口径 —— 按 UTF-16 码元切会
     * 产出比上限还大的中文串；发送侧钳制见 `NodeOutbound.clampInvokeResultFields`）。
     *
     * 摘要会进发起方拼装的看板卡（§6.1「Leader 是团队唯一对外发言人」），它的去向是
     * 群文本的正文槽（32 KiB）或卡片标题 —— 2000 字节足够装下一段任务结论，
     * 又不至于让一帧结果顶爆 64 KiB 整帧硬上限。
     */
    const val AGENT_INVOKE_SUMMARY = 2000

    /**
     * M7-T2：`agent-channel.targetTag` 的长度上限。形状校验在 `ChannelTags.isWellFormed`
     * （单一定义）—— 长度在这里、形状在那里，两处合起来才是完整判据。
     */
    const val AGENT_CHANNEL_TAG = 32

    /** M7-T2：一条 `agent-channel.resources` 声明的互斥资源上限。 */
    const val AGENT_CHANNEL_RESOURCES_MAX = 8

    /** M7-T2：`agent-channel.sourceMessageIds` 的出处回指上限。 */
    const val AGENT_CHANNEL_SOURCES_MAX = 8

    /**
     * 群文本**正文**在 TCP 通道上的上限（UTF-8 字节）。
     *
     * ## 为什么不能继续用 4096
     *
     * `Protocol.TEXT_TCP_LIMIT = 4096` 是 UDP 时代的产物（UDP 800 防 IP 分片，TCP 翻 5 倍
     * 而已）。但 agent 的长回复动辄 4000+ 字节：真机实测**140 条群消息**超过 4096
     * （最大 9902 字节），全部被接收侧 `utf8ByteLength(text) > textLimit` 判成 bad-payload
     * **整帧丢弃** —— 手机上一条都看不到，桌面端却好好地留着，用户描述成「没收到推送」。
     * 用户明确问的那条「全部完成。」(2530 字 / **4239 字节**) 就是超了 143 字节。
     *
     * 反证很干净：手机侧**没有任何一条**超过 4096 字节，最大一条恰好 3970 字节 ——
     * 不是「偶尔丢」，是「到 4096 就整齐地断掉」。
     *
     * ## 为什么是 32 KiB 而不是 65536
     *
     * 与 `agent-event` 的 body 同一档思路（那边早就放宽到 `AGENT_BODY_TCP_LIMIT`），
     * 但一帧的硬上限是 64 KiB（`Link.MAX_FRAME_BYTES`），而群文本还可以同时带
     * [CARD_BYTES]（24 KiB）的声明式卡片 —— 正文必须先给它们留出余量，
     * 否则「正文 + 卡片」合起来把整帧顶爆，等于把刚修好的路径又堵回去。
     */
    const val GROUP_TEXT_TCP_LIMIT = 32 * 1024

    /**
     * 支线日志流（`stream-chunk`）**帧体**（`text` 键）的 UTF-8 字节上限。
     *
     * 取 32 KiB（与 [GROUP_TEXT_TCP_LIMIT] 同档）：TTY 合批后的一帧装得下百行终端输出，
     * 又给信封留足余量 —— 整帧硬上限 [MAX_FRAME_BYTES] 是 64 KiB，而终端输出引号/控制符
     * 密集，JSON 转义**逐字符翻倍**是常态，「字节数达标的 body」照样可能编出超帧
     * （ARP-17 的同一形状）。所以发送侧是**双刀**：第一刀按 [STREAM_CHUNK_BODY] 卡 body，
     * 第二刀按编码后帧长收敛（`NodeOutbound.clampStreamChunkText`）——
     * 「发送侧不产出注定被拒的帧」在这里是不变量，不是愿望。
     */
    const val STREAM_CHUNK_BODY = 32 * 1024

    /**
     * `quest-sync-req` 的帧预算：**对账请求**（多端状态增量对账，Phase 2）里
     * `[questId, rev]` 对的条数上限与单帧 UTF-8 上限。10 × ~90 B ≈ 900 B，
     * 取 1 KiB —— 超出的由发送端分页（每帧 10 对），接收侧超限整帧拒收，
     * 「发送侧不产出注定被拒的帧」由分页不变量保证。
     */
    const val QUEST_SYNC_MAX_QUESTS = 10
    const val QUEST_SYNC_REQ_BUDGET = 1024

    /**
     * `quest-sync-resp` 的帧预算：**对账响应**里快照载荷的 UTF-8 总上限。
     * 单张卡片载荷本身 ≤ [CARD_BYTES]（24 KiB），多张叠加没有任何分页就会
     * 顶爆 64 KiB 整帧帽 —— 宿主按 `rev` 升序装箱，装不下的留在下一页
     * （`CodecQuestSync.packSnapshots`，判据 = 逐张实测编码长）。
     */
    const val QUEST_SYNC_RESP_BUDGET = 32 * 1024

    /**
     * `stream-chunk` 信封包装的发送侧余量：`v/type/id/from/ts` + `questId/seq/text`
     * 三键与引号 ≈ 数百字节，取 512 B（与 [AGENT_EVENT_ENVELOPE_HEADROOM] 同一口径）。
     * 只参与发送侧收敛的注释语义，接收侧校验只认 [STREAM_CHUNK_BODY]。
     */
    const val ENVELOPE_SHELL_HEADROOM = 512

    /**
     * 群消息可选字段 `card`（声明式卡片负载）的 UTF-8 字节上限（序列化后的对象）。
     *
     * 取 24 KiB：信封数学 = 正文 [GROUP_TEXT_TCP_LIMIT]（32 KiB）+ 卡片 24 KiB +
     * 信封开销 < 64 KiB 整帧硬上限。（`reasoning` 的同档预算已随该键一起退场 ——
     * CoT 不进群，见规格 §4.1。）
     *
     * **超限一律拒绝、绝不截断**（与正文/思考过程的「截断」策略相反）：卡片是一个
     * JSON 对象，截断之后它就解不了 —— 截断后发出去等于发送侧自己生产一帧注定被判
     * bad-payload 的帧。发送侧（`NodeOutbound.groupTextVariants`）超限直接抛出，
     * 由调用方回错误事件给插件、让插件瘦身重发；接收侧按同一数值整帧拒收；
     * 队列重放走 `decodeTcp`，校验同源（`validateMsg`）。
     */
    const val CARD_BYTES = 24 * 1024

    /**
     * PPE-1 增补 D1/D6（`docs/PROTOCOL-AGENT-WORKSPACE.md`）：
     * `agent-session` 的四个**可选**键。全部可选 = 旧接收端仍收得下；
     * `wsPath` 只进详情不进卡片主位（隐私纪律，父稿 §0）。
     */
    const val AGENT_ID = 64
    const val AGENT_WS_ID = 64
    const val AGENT_WS_TITLE = 200
    const val AGENT_WS_PATH = 512

    /**
     * §14.4 工作区感知：`agent-session` 的 `gitBranch` / `segmentId` 两键（追加在尾键）。
     *
     * 长度按 UTF-16 码元（与 `strOrNull` 同口径）：分支名取 200（与 `AGENT_WS_TITLE`
     * 同档，容纳 `feature/...` 这类长分支），分段 id 取 64（与 `AGENT_ID` 同档，它只是
     * 一个不透明标识）。两键满打满算 200+64+键名 ≈ 280 B，远在
     * [UNKNOWN_KEY_BYTES_MAX] 的 1024 B 之内 —— 即使发给**旧接收端**（把它们当未知键），
     * 也不会撑爆未知键预算导致整帧拒收。长度超限在 `validateAgentSession` 里整帧拒，
     * 控制面自检（编码后 `decodeTcp`）当场回 400，不产出注定被拒的帧。
     */
    const val AGENT_GIT_BRANCH = 200
    const val AGENT_SEGMENT_ID = 64

    /**
     * PPE-1 增补 D2：接收侧「忽略未知键」的放大预算 —— 未知键个数与未知键
     * UTF-8 总长（键名 + 该键序列化值）。超限仍丢弃整帧（防放大）。
     */
    const val UNKNOWN_KEYS_MAX = 8
    const val UNKNOWN_KEY_BYTES_MAX = 1024

    /**
     * PPE-1 增补 D7：`agentKey` = `agentId ?? agentKind`（Agent 身份键），与 `agentId`
     * 同界；`reason` 是人话（申请理由），与 note 同界。
     */
    const val AGENT_GRANT_AGENT_KEY = 64
    const val AGENT_GRANT_REASON = 200

    /** 审批 TTL（方案 §2.6 不变量 4：5 分钟，超时自动转挂起释放宿主，严禁锁屏死锁）。 */
    const val APPROVAL_TTL_MS: Long = 300_000L

    /** 派单 prompt 预算（§7.7 上下文裁剪：字符数；超限头尾保留 + 截断标注）。 */
    const val AGENT_TASK_BUDGET: Int = 8_000

    /**
     * 团队执行档里组员的**模型 id** 上限（团队执行方案 §3.4.4）。
     * 执行档是宿主本地事实（不进协议），这个上限只管本地文件里模型串的长度。
     */
    const val AGENT_MODEL_ID = 64

    /** 团队执行档里一个成员的**主备模型**个数上限（主 + 备 2；P2 消费）。 */
    const val AGENT_MODELS_MAX = 3

    /** 宿主 CPU 拒单阈值（§7.12：>85% 自动拒单避让 —— 接收侧自保门）。 */
    const val HOST_CPU_REJECT: Double = 0.85

    /** §6.7 `agent-artifact`：产物标识、展示名与 MIME。 */
    const val AGENT_ARTIFACT_ID = 64
    const val AGENT_ARTIFACT_NAME = 200
    const val AGENT_ARTIFACT_MIME = 128

    const val PK_GAME = 16
    const val PK_VALUE = 16

    /** 屏幕协助（protocol §8.3）。 */
    const val SCREEN_SESSION_MAX = 1
    const val SCREEN_REQUEST_TIMEOUT_MS = 60_000L
    const val SCREEN_CONNECT_TIMEOUT_MS = 15_000L
    const val SCREEN_FRAME_TIMEOUT_MS = 5_000L
    const val SCREEN_IDLE_TIMEOUT_MS = 10_000L
    const val SCREEN_MAX_FRAME_BYTES = 512 * 1024
    const val SCREEN_MAX_EDGE = 1920
    const val SCREEN_MAX_PIXELS = 2_073_600
    const val SCREEN_MIN_FRAME_INTERVAL_MS = 100L
    const val SCREEN_MAX_BYTES_PER_SECOND = 5L * 1024 * 1024
    const val SCREEN_REQUEST_INTERVAL_MS = 20_000L
    const val SCREEN_TERMINAL_TTL_MS = 120_000L
    const val SCREEN_TERMINAL_MAX = 64
}

/**
 * 群成员上限，对应 TS 侧 `GROUP_MAX_MEMBERS`。
 *
 * 协议规范是 `= 200`（需求 F-MSG-4：
 * 由 50 调至 200）。这里曾错写 256 —— 256 是「能力数组上限 16」那一类猜出来的数字，
 * 不是从源码读出来的。凡与本文件冲突处，以 TS 源码为准。
 */
const val GROUP_MAX_MEMBERS: Int = 200

/** scan-ranges 报文单包条目上限（CIDR + 元数据，保证 ≤ UDP_MAX_PAYLOAD）。对齐 TS protocol.ts */
const val SCAN_RANGES_PER_PACKET: Int = 10

/**
 * 头像预设值范围，对应 TS `isAvatarPresetValue`：整数且落在
 * [`AVATAR_LEGACY_INITIAL_VALUE`, `AVATAR_INITIAL_COLOR_MAX`] 内。
 * -1 是 legacy「初始头像」，0..[AVATAR_ANIMAL_MAX_VALUE] 是「底色 × 动物」，
 * [AVATAR_INITIAL_COLOR_BASE]..[AVATAR_INITIAL_COLOR_MAX] 是初始底色。
 */
const val AVATAR_LEGACY_INITIAL_VALUE: Int = -1
const val AVATAR_ANIMAL_MAX_VALUE: Int = 199
const val AVATAR_INITIAL_COLOR_BASE: Int = 200
const val AVATAR_INITIAL_COLOR_MAX: Int = 209

/** 时间参数（protocol §9）。测试里可注入更短的值。 */
data class Timings(
    val presenceInterval: Long = 30_000,
    val offlineAfter: Long = 90_000,
    val sweepInterval: Long = 10_000,
    val entryReplyJitterBase: Long = 2_000,
    val entryReplyJitterMax: Long = 8_000,
    val aliveDedupWindow: Long = 10_000,
    val probeTimeout: Long = 2_000,
    val legacyProbeTimeout: Long = 20_000,
    val profileProbeInterval: Long = 10_000,
    val directedReplyInterval: Long = 1_000,
    /** ACK 重试退避；耗尽后回退 TCP 一次。 */
    val ackRetrySchedule: List<Long> = listOf(1_000, 2_000, 4_000),
    /** TCP 回退等待 ACK 的超时（精确值，来自 messenger.ts:225-264）。 */
    val tcpAckTimeout: Long = 7_000,
    /** 离线补发队列 TTL。 */
    /**
     * 待发条目的存活时长。
     *
     * 7 天 → **3 天**：用户的取舍是「更短」。三天内回来的设备还能收到积压的消息；
     * 超过三天仍未出现的对端，那条消息对用户来说已经过期了。
     *
     * 这条只按时间淘汰，不知道「目标还在不在」—— 后者由
     * `FileQueueStore.pruneVanishedPeers` 补上（目标不在已知集合里 + 超时才删）。
     */
    val queueTtl: Long = 3L * 24 * 3_600_000,
    val queueMaxPerPeer: Int = 200,

    /**
     * 信封日志（`stores/messages.log`）的 TTL 与条数上限。
     *
     * 与 [queueTtl] / [queueMaxPerPeer] **分开取值**：队列是「必须送达的待发」
     * （每对端 200 条），日志是「供 `/v1/inbox?since=` 续读的只读回放」——
     * 后者没有理由留全量历史，但没有它就无法增量拉取。
     *
     * 两个上限任一触发就丢最旧的。7 天与队列同窗口，便于解释「为什么这条读不到了」；
     * 2 万条在真机流量下约 10–30 MB，够覆盖一次长时间的离线。
     */
    val messageLogTtl: Long = 7L * 24 * 3_600_000,
    val messageLogMaxRows: Int = 20_000,

    /** 去重窗口。 */
    val dedupTtl: Long = 24L * 3_600_000,
    /** 撤回窗口。 */
    val recallWindow: Long = 5 * 60_000,
)

val DEFAULT_TIMINGS: Timings = Timings()
