<!-- SPDX-License-Identifier: GPL-3.0-only -->

# 协议覆盖表：每一种帧，要么处理，要么写明不做

上游协议里一共有 **17 种信封类型**（`entry` / `alive` / `exit` / `presence` / `profile` /
`peers` / `scan-ranges` / `msg` / `ack` / `file-ctl` / `group` / `avatar` / `update` /
`share` / `screen` / `agent-session` / `agent-event`）和 **5 种 `msg` 的 kind**
（`text` / `group-text` / `recall` / `nudge` / `pk`）。

本仓在 PPE-1 之上又扩了 **17 种** —— PPE-1 的 11 种（`agent-queue` / `agent-run` /
`agent-approval` / `agent-cancel` / `agent-ack` / `agent-artifact` / `agent-workspace` /
`agent-grant-request` / `agent-grant` / `agent-grant-list` / `agent-session-page`）、
身份恢复的 2 种（`recovery-req` / `recovery-data`，§六）、M4 跨端派单的 2 种
（`agent-invoke` / `agent-invoke-result`，cap `agi1`）与 M7-T2 任务委派的 2 种
（`agent-channel` / `agent-channel-result`，cap `agc1`）—— 合计 **34 种**，
就是下面这张表要覆盖的全集（`MsgTypes.KNOWN` 与它逐项对齐，由
`MsgTypeDispositionTest` 钉住"新增一种帧就要当场表态"）。

这份文档回答一个问题：**对端能发来的每一样东西，本端到底怎么处置？**

规矩是：**没有"没想过"这一档**。每一种要么有处理路径（写清在哪一层、哪一行），要么是
写明了理由的产品决策。这条规矩由
`core/src/commonTest/kotlin/com/kapp/tenon/core/protocol/MsgTypeDispositionTest.kt`
钉住：`MsgTypes.HANDLED` 与 `MsgTypes.UNHANDLED` 必须构成 `MsgTypes.KNOWN` 的一个划分。

代码里的权威名单：
`core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/MessageTypes.kt` 的
`HANDLED` / `UNHANDLED`（理由写在 `UNHANDLED` 的 KDoc 里）。

---

## 一、会处理的（39 种）

> 数量口径 = `MsgTypes.HANDLED` 的元素个数（下面的表按**帧族合并**成行，所以行数少于类型数）。
> `HANDLED` 与 `UNHANDLED` 必须构成 `KNOWN` 的一个**划分**，由
> `core/src/commonTest/kotlin/com/kapp/tenon/core/protocol/MsgTypeDispositionTest.kt` 钉住 —— 新增一种帧就要在那里当场表态。

> 2026-10-18 复核：本节标题原写「15 种」，是 agent 工作区/授权/分页与投屏/头像移入之前的旧数；表体内容当时已补全，只有数字没跟上。

| 类型 | 在哪一层处理 | 做什么 |
|---|---|---|
| `entry` | `core/.../transport/Discovery.kt` `handleEntry` | 入节点表；回 `alive`（带抖动与去重） |
| `alive` | `Discovery.kt` `handleAlive` | 入节点表并采纳全量资料 |
| `exit` | `Discovery.kt` `onDatagram` → `PeerRegistry.markOffline` | 立即判离线，不等 90 秒 presence 超时 |
| `presence` | `Discovery.kt` `handlePresence` | 续期；`profileRev` 与本地不一致时单播一条 `entry` 换回全量资料（节流：同一节点 10 秒） |
| `profile` | `Discovery.kt` `handleProfile` | 采纳更新的资料（不传 `confirmed`：采纳与否交给 `PeerRegistry` 的新旧判据） |
| `msg` | `composeApp/.../app/RelayController.kt` `onInbound` | 五种 kind 见下节（`text` / `group-text` / `recall` / `nudge` / `pk`）|
| `ack` | `core/.../transport/Messenger.kt` `handleReliable` | 结清投递状态、推进离线补发队列 |
| `file-ctl` | `core/.../transport/NodeRuntime.kt` → `TransferManager` | 文件与文件夹传输状态机 → 文件卡片（`RelayController.onTransfer`）与断点续传 |
| `group` | `RelayControllerMessagesComponent.kt:291`（`RelayController` 的逐类型内联分派） | 群元数据 `op:"info"`/`op:"need"`：进本地群列表、回快照、群会话管理 |
| `agent-session` | `RelayControllerMessagesComponent.kt:238`（cap `agn1`） | Agent 会话宣告 → Agent 控制台；四个可选键（`agentId`/`wsId`/`wsTitle`/`wsPath`，cap `aws1` 门控）持久化至数据库 |
| `agent-event` | `RelayControllerMessagesComponent.kt:242` | 会话事件 → 控制台，按 cursor 去重、`takeLast(200)` |
| `agent-queue` / `agent-run` / `agent-approval` / `agent-cancel` / `agent-ack` | `RelayControllerMessagesComponent.kt:246`–`:262`（cap `agq1`） | 队列任务 / 执行状态 / 审批请求与处置 / 取消 / 回执，独立分表跨重启留存；审批的处置结果由 `agent-ack` 推进，**未确认 ≠ 已送达** |
| `agent-artifact` | `RelayControllerMessagesComponent.kt:266`（cap `agn1`） | 只收**元数据**（`fileId` 指向已发过的 `file-msg`），不自动下载二进制；M7-T3 起额外收 `sha256`/`summary`（cap `agf1` 门控，只对声明它的对端出现），两列入库留存 —— 下载校验与重启后重拉的凭据 |
| `agent-workspace` | `RelayControllerMessagesComponent.kt:272`（cap `aws1`） | 工作区宣告 → 工作区看板；覆盖「工作区存在但零会话」场景（`declaredOnly`） |
| `agent-grant-request` / `agent-grant` / `agent-grant-list` | 收：`RelayControllerMessagesComponent.kt:280` / `:288`（cap `agr1`）；执行：agentNode `ControlPlane.resolveAgentTarget` 投递前过滤 | 设备申请 / 宿主决定 / 宿主回清单。四档状态（未申请/待批/已授权/已拒绝）+「申请查看」；**撤销不回收历史**（只拦未来投递） |
| `agent-session-page` | 发：`RelayController.kt:522` `requestAgentSessionPage`（cap `agp1`）；收后排队：agentNode `AgentSessionPageStore`；应答：宿主插件 | 设备向宿主要**一页**历史会话（`wsId`/`offset`/`limit`）。宿主用已有的 `agent-session` 逐条回填，触发点是按需打开工作区 |
| `agent-tool-rules-request` / `agent-tool-rules-list` | 收：agentNode `ControlPlane.observeInboundToolRules`（免批表在节点里，**就地应答**，cap `atr1`）；发：`RelayController.requestToolRules` / `revokeToolRule`；收：`RelayControllerMessagesComponent` → slice | 设备读宿主免批表**全量快照**、按身份四元组（规则归属设备 + agentKey + wsId + tool）逐条撤销；撤销是收紧方向（让宿主重新开始问）。快照整键覆盖（合并会复活宿主刚撤掉的行）；**空快照的 `rules` 键必在**（payload 无默认值 —— 省键 = 设备永远拿旧表，§3 的静默丢失家族） |
| `avatar` | `RelayController`（cap `av1`） | 自定义头像获取与广播：`op:"get"`、`op:"data"`、`op:"miss"`，SHA-256 缓存 |
| `agent-invoke` / `agent-invoke-result` | 收：`RelayControllerMessagesComponent.kt` → 域层网道 `RelayControllerAgentInvokeComponent`（cap `agi1`）；发：同组件（发起方派单 / 结果回传） | 跨端派单 RPC：`task` 进执行门禁（core 的 `AgentExecAuthorizer`，可信设备放行）→ 本机插件执行（`executePluginTask` 唯一实现）；`action` 进卡片动作原子台账（首个判定生效、晚到点击幂等丢弃）。结果帧落租约终态、看板卡以**新帧**上群；两帧都在 `RELIABLE` —— 结果丢失会让发起方把「已完成」误判成超时（键表与 op 互斥见 `PROTOCOL-EXTENSION.md` §6.13） |
| `agent-channel` / `agent-channel-result` | 收：`RelayController.onInbound` → `RelayControllerAgentInvokeComponent.handleOnAgentChannel`（手机回诚实 `no-executor`；桌面壳把编排器接到 `channelOrchestrator` 桥，授权门复用 grants 执行面）；发：agentNode `POST /v1/agent/channel`（cap `agc1` 门，对端未声明 ⇒ 409 帧不构造） | 跨宿主任务委派（M7-T2）：`assign`/`transfer` 两态、`resources` 声明式互斥（执行点 = 接收宿主 `ChannelOrchestrator`：FIFO 串行 + channelId 幂等 + 租约超时出队）、结果帧复用 `InvokeResultStates`。手机声明 `agc1` 只承诺「解得动」；桌面端暂不声明（caps 16/16 满额，D-017 修订）。键表与互斥语义见 `PROTOCOL-EXTENSION.md` §6.14 |
| `stream-sub` / `stream-chunk` / `stream-cancel` | 收：`RelayController.onInbound` → `QuestStreamHub`（宿主角色：补档 + 实时泵 + 多订阅者注册表；订阅角色：seq 去重 + 环形缓冲）；发：`NodeRuntime.sendStreamFrame`（唯一出口：LinkServer 下行 / LinkClient 上行 / luciola 信道，全部 fail-closed） | 支线日志流（Phase 1）：作战室实时终端日志。**无 cap**（16/16 满额，探测窗降级如实显示「不可用」）；**不入离线队列**、不入 messageStore（`stream-` 前缀豁免）—— 过期订阅/积压块的重放是垃圾流量；丢失容忍是设计语义（终局走通知帧）。键表与双刀钳制见 `PROTOCOL-EXTENSION.md` §6.15 |
| `quest-dispatch` / `quest-notice` | 收：`RelayControllerQuestWire`（配对清单 fail-closed）；发：`NodeRuntime.sendQuestDispatch/Notice` | 便签派发与通知回执（主支线跨设备，Phase 2）：便签按 clientToken 原地翻面；投递语义 = fail-closed-no-queue |
| `quest-sync-req` / `quest-sync-resp` | 收：`RelayController.onInbound` → 对账三件套（宿主侧 `handleQuestSyncReqInternal` 只回更新档位、按 rev 升序装箱分页；订阅侧 `handleQuestSyncRespInternal` 经 `updateCardContent` rev 乐观锁原位推进 + `hasMore` 续拉）；发：`RelayController.questSyncPull`（亮屏触发，按宿主分组、10 对/帧分页） | 多端状态增量对账（Phase 2）：离线交替使用后卡片 rev 落后的脑裂收口。**可靠不入队**（recovery-req 同族）、**不拉聊天历史**（FTS 不动）、对账不发现新单（新单走在线期状态帧）。键表与分页语义见 `PROTOCOL-EXTENSION.md` §6.16 |
| `share` | 传输层 ACK，业务层**只有壳** | 共享文件柜：`share` ∈ `RELIABLE_TYPES` ⇒ 入站帧在传输层被 ACK，业务层不发 `share:list` |
| `scan-ranges` | `RelayControllerCidr` | CIDR 网段扫描探活与手动网段配置 |
| `screen` | 投屏与桌面镜像（cap `rv1`/`rvs1`） | 桌面捕获/推流与屏幕会话展示 |

> **2026-10-18 复核**：本表「在哪一层处理」这一列原先写着 `onAgentSession` / `onAgentEvent` / `onAgentArtifact` /
> `onAgentWorkspace` / `onGroupControl` / 各 `handleOnAgent*` —— 这些函数名**在代码里并不存在**（真实实现是
> `RelayControllerMessagesComponent.kt` 里逐类型的**内联 `if (envelope.type == …)` 分派**，行号已按今天的位置改正）。
> **待复核**：这一列的其余单元格（`Discovery.handle*` / `Messenger.handleReliable` / `TransferManager` 等）我逐个抽查过存在，
> 但**没有**逐格核对「做什么」的描述是否仍然准确 —— 需要时再按源码复核一遍。

## 二、`msg` 的 kind（5 种）

| kind | 处置 | 说明 |
|---|---|---|
| `text` | 收发都有 | 严格校验 |
| `group-text` | 收发都有 | 群文本是 `msg` 的一个 kind，**不是** `group` 报文。收端按 `groupId` 归到 `group:<groupId>` 会话、并把**发言人**存下来 —— 优先用载荷里的 `senderId`（设备可能在代别人说话：DSH 事件由桌面端转发进群，`envelope.from` 只是那台发送设备），没带才退回 `envelope.from`（`PROTOCOL-EXTENSION.md` §6.10），发端一个信封扇出 N 份逐成员单播（采用群聊 v0.3 简化策略：不做按成员回执）。`mentions` 里的本机 nodeId 与保留值 `"@all"` 都算"点到我了"，只影响提醒、不影响投递（协议 §3、`:176`、`:584`）；本端没有 @ 入口，从不产生 `mentions` |
| `recall` | 收发都有 | 自己 5 分钟内的文本**和媒体**都能撤回；媒体要求发出的 `offer` 带过 `msgId`，撤回时先取消进行中的传输再发 `recall`，本地隐藏原消息（不删用户已落盘的文件）。收到对端撤回 → 隐藏原消息、留一行提示；乱序到达会挂起等原消息入库 |
| `nudge` | 收发都有 | 仅单聊、可靠 ACK、**不入离线队列**；限流同一对端 60 秒 2 次、相邻 ≥15 秒。**收端**：限流通过后除了写本地提示行，还会发系统通知并把界面定位到该会话（`focusRequest`），静音时段内不打扰（`shouldNotifyNudge`）。通知本身**可点**（Android 挂 `PendingIntent` + `launchMode="singleTop"` + `onNewIntent`，点开直接落在那个会话；iOS/桌面收下参数但不生效）。已知未解决：应用在后台被系统冻结时戳不到（协议不允许排队，所以没有 ACK 就没有通知） |
| `pk` | 收发都有 | 猜拳/骰子消息：发端 `Codec.pkPayload(game, value[, groupId, groupRev])`，收端 `RelayControllerPkComponent` 处理并产出结果卡（`game`∈{rps,dice}；rps `value`∈{rock,paper,scissors}；dice `value`∈1..6）。`Codec.validatePk` 按 `PK_KEYS` 六键白名单严格校验（**无 `text` 键**），坏形状整帧拒收，见 `PROTOCOL-RATIONALE.md` 的 `pk-strict` |

## 二·附、`agent-ack` 的 kind（8 种）

`kind` 是**一个键、一组取值**，不是一个自由字符串。取值域只有一份：
`core/.../protocol/MessageTypes.kt` 的 `AgentAckKinds`，编解码校验（收得下吗）与
控制面入口白名单（认得吗）都引用它。

| kind | 语义 | 出处 |
|---|---|---|
| `queued` | 收到排队请求 | §6.8 正文 |
| `approved` / `denied` | 单条批准 / 拒绝 | §6.8 正文 |
| `cancelled` | 收到取消 | §6.8 正文 |
| `received` | 仅确认收到 | §6.8 正文 |
| `allow_session` | 本会话免审（此后同类请求不再询问） | 本端增补 |
| `revoke_session` | 撤销本会话免审 | 本端增补 |
| `always` | 这个 **tool** 以后免审（宿主落免批表） | 本端增补 |

增补值全部复用 `kind` 这一个键 —— **不新增帧、不新增键**。旧宿主不认识某个值时只会
停在原来的处置状态（不推进、也不放行），与它今天的行为一致。

> **一条真实踩过的坑（2026-10-30 修）**：校验白名单曾经写死正文那五个值，而客户端
> 早在发 `allow_session` / `revoke_session`。发送侧 `sendAgentAck` 只拼帧、不校验，
> 接收侧 `validatePayload` 整帧退回 —— 于是「本次免审」点了、界面显示已生效、
> 宿主台账一直停在 `pending`。既有测试没抓到，是因为它把 `makeEnvelope` 直接交给
> `recordInbound`，**绕过了编解码那一层**。判据现在补在编解码上
> （`AgentFramesTest.everyApprovalDecisionKindSurvivesTheWire`），白名单外的值仍然整帧拒收。

`always` 的落地在宿主侧：`AgentToolApprovalStore` 按 **(设备, agent, tool)** 三维记规则，
`POST /v1/agent/approval` 命中时直接记 `approved` 并回 `status=auto-approved`
（**不是** `sent` —— 那一帧根本没出门），对端不再被打扰。

**这一档得先能被点到**：客户端只在审批请求的 `choices` 含 `always` 时画那颗按钮。
`choices` 是**插件填的**字段（`PROTOCOL-EXTENSION` §6.5），而仓内 `examples/`、`plugins/`
里没有任何插件填过它 —— 曾经因此出过一次「按钮画好了、真机上永远不出现」。现在宿主在
插件**没声明**（缺省/空白）时补 `allow,deny,allow_session,always`（S4-2f 收口：前两档
**生态词**，CSV 单一来源 `defaultApprovalChoicesCsv()`，与 `AgentAckKinds` 同文件），
插件显式声明时一律以插件为准 —— 兜底不许盖掉它的
决定权。**改的是出站帧上的值、不是键**，旧客户端忽略未知值不受影响。

**回收口**：免批表在桌面「设置 → 可信设备」的「免批规则」块里可看、可逐条撤销
（`revokeExactly`，三元逐字相等）。撤销只影响**之后**的请求。跨端撤销（手机上看/撤宿主
的规则）没做，见 §五。

**`choices` 的词汇分叉（已收口，S4-2f）**：这一栏历史上写 `allow,deny`（插件、
`scripts/run-live-dsh-flow.py`、各夹具），宿主兜底曾填回执 `kind` 词汇
`approved,denied,allow_session,always`。2026-10-31 拍板：宿主兜底改说生态词
`allow,deny,allow_session,always`；当前消费面（只按词比 `always`，同名）不受影响，
回执 `agent-ack.kind` 取值域不动。详情见 `PROTOCOL-EXTENSION.md` §6.5 的注。

## 三、协议层有意不处理的（2 种）

这 2 种属于**局域网 P2P 点对点基础协议层面的信封类型**。本端没有对外声明对应的 cap（如 `upd1`），所以对端不会按"你能收"的方式发过来。
**特别澄清**：协议层的 `update`（`upd1`）特指**局域网 P2P 桌面二进制安装包（.exe/dmg）分发中继**，与**本客户端自身的软件版本检测与升级（App Update）**是两回事；本客户端在应用层提供独立的版本检查与更新引导通道。

| 类型 | 协议层为什么不处理的理由 | 代价与平台定性 |
|---|---|---|
| `update`（局域网 P2P 更新源，cap `upd1`） | **协议机制**：局域网 P2P 分发桌面版安装包（.exe/dmg）。移动端为兼容原版伪装为 linux，若声明 `upd1`，局域网 Windows 电脑会强推桌面 exe 安装包，且移动端沙盒/App Store 严禁静默覆盖安装。<br>**应对**：应用自身的软件升级通过标准应用层通道（「设置」→「检查更新」与 Release 下载）实现，不依赖局域网 P2P 推送。 | 协议层不向别人推更新包，也不接受对端的桌面二进制包；客户端自身的版本升级走独立应用层通道。 |
| `peers`（gossip 节点摘要） | 手机端是叶子节点，为省电不参与全网洪泛扩散；入站摘要有显式分支丢弃。 | 节点表依赖 `entry`/`alive` 与 mDNS/扫码，不主动参与 gossip 多跳路由（技术上可单向被动吸收）。 |

**这两种都有显式代码分支**（`Discovery.onDatagram` 里 `MsgTypes.PEERS -> Unit`；
`RelayController.CHAT_INBOUND_TYPES` 只留 `MSG`，而 `update` 靠 `MsgTypes.UNHANDLED` 与核心层的 `handleReliable` 兜住）。
`group`、`scan-ranges`、`screen`、`avatar` 已移入 [HANDLED] 并在业务层闭环；`share` 也在
[HANDLED] 里，但它的依据只是**传输层会 ACK 它**（`RELIABLE_TYPES`）—— 业务层只有壳、入站帧被
`CHAT_INBOUND_TYPES` 丢弃，见 §三那一行与 §五。

## 四、能力声明（caps）

**声明的（`MsgTypes.MOBILE_CAPS` 常量 + `RelaySettings.caps()` 按平台能力追加）**：
`tw1`（传输排队/wait 帧）、`mrec1`（媒体撤回）、`agn1`（agent 会话帧）、`tbl1`（表格图片文字视图）
是常量里固定的四位；`rv1`/`rvs1`（投屏，见 §5 与 `ACCEPTANCE.md` 的 A17）由
`RelaySettings.caps(remoteView, remoteShare)` 动态追加。`ag1`（身份）只有 agent 节点声明。
`tw1`/`mrec1` 各有一个设置开关，关掉即从 caps 里移除。
**实测**：手机实际广播的 caps 曾是
`["tw1","mrec1","agn1","tbl1","rv1","rvs1","shr1"]`；`shr1` 其后**停止声明**（裁决见 §五与
下面的不声明注）。注意 **`av1` 从未在其中**（自定义头像至今不声明，见下面的不声明列表）。

`tbl1` 的**发送侧**也已支持：`POST /v1/send-file` 接受 `tableText`，并且按协议只向声明了 `tbl1`
的对端附带它（对端没声明回 409 `peer-unsupported`）。

**两块加密数据面的能力位 `fch1` / `scr1` 不在上面两份清单里**：它们由壳按「数据面是不是真的起来了」条件声明
（`RelaySettings.caps` 的 `fileOverChannel` / `screenOverChannel`），语义是「文件**字节**可以经加密信道推给我」
与「投屏**画面**可以经一条独立加密会话推给我」。派发规则是**双方都声明**才走新数据面（`scr1` 还要求对端
档案里带 `screenPort`），任一条件不满足就整体退回 legacy —— 所以它们是**灰度开关**，不是「我有这个功能」
的广告位。与 `fd1`（要不要弹接收确认）、`rv1`/`rvs1`（会话能不能建立）是三件事，对照表在
`PROTOCOL-EXTENSION.md` §15.2。

上面那两份「实测手机上广播的 caps」读自**未启用加密数据面**的构建；数据面可用时还会追加 `fch1`（文件字节）
与 `scr1`（画面），见 §五关于老端的边界。

> **这两块数据面的帧不是信封类型**：文件字节是 `TDCH`/`TDCA` 裸帧、配对准入是 `TLPAIR1` 控制帧，两者都
> **不进** `MsgTypes.KNOWN`，因此本文件开头的「28 种」不因它们而变，也不需要在处置表里为它们写行 —— 它们由
> `:core` 的加密信道在传输层分流，不经过 `Messenger`（`PROTOCOL-EXTENSION.md` §15.3 / §15.4）。

**不声明的**（能力位键名以点对点协议规范为准：`docs/protocol.md` 里的 `grp1` 在实现里叫 `gr1`，
而文档里的 `img1` 在实现里根本没有这一位 —— 见 `README.md` 的「能力声明（caps）」一节）：
`gr1`（群子集已落地，完整 RBAC 含管理密码路径没做，见 §5）、`img1`（实现里不存在的键；图片仍作为
文件收，≤20MB 自动接收、气泡里有内联预览；**群聊图片上限 10MB**，超限退化成手动领取——协议写的是
"拒绝"，本端选择退化成手动领取，因为拒收会让一条本来能收的图彻底收不到）、`av1`、`upd1`、
`dp1`（只实现了应答半，没实现发起半）、
`fd1`（**只读不声明**：读对端的 `fd1` 决定要不要在 `offer` 后补 `file-ctl direct`，
自己不承诺免确认写存储）、`age1`（agent 事件流批量投递/游标续读，PPE-1 P1.5）。

> `shr1` **已进**这份「不声明」名单（裁决：协议侧只有壳 —— 入站 `share` 帧业务层丢弃、本端从不发
> `share:list`，宣告即假承诺）。`isShareEnabled()`/`shareRoot` 保留，只管本机柜面的本地上传记录，
> 不再影响广播。此前「声明了却没有对应实现」的不对等就此消除（原列于 §五）。

**投屏已从「不声明」移出**：`rv1`/`rvs1` 现在**都广播**（实现已落地并双向验收通过，见 §5 的投屏行与 `ACCEPTANCE.md` 的 A17）。实测手机 caps 为
`["tw1","mrec1","agn1","tbl1","rv1","rvs1"]`（`shr1` 已停止广播，见上）。声明与实现的联动点是
`RelaySettings.caps(remoteView, remoteShare)`（`composeApp/.../RelaySettings.kt:203-214`）：
只有投屏受支持时才追加这两位。

**2026-10-18 新增的五位**（都在 `RelaySettings.caps()` 里显式拼出，`composeApp/.../RelaySettings.kt:300-340`）：

| 键 | 谁声明 | 含义 |
|---|---|---|
| `lnk1` | **只有承载 agent 的主机**（随 `ag1`） | 本机可接受一条长连接。手机**不**声明（拨号侧是手机） |
| `att1` | 手机 | 能把 agent 事件的附件元数据渲染成卡片；发送方据此决定要不要在 `agent-event` 里带 `attachment` |
| `aws1` | 手机 | 工作区身份四键（`agentId`/`wsId`/`wsTitle`/`wsPath`）与 `agent-workspace` 帧 |
| `agr1` | 手机 | 授权回路三帧 + **投递前按策略过滤**（沉默 = 未授权） |
| `agp1` | 手机 | 认识 `agent-session-page`（向宿主要一页历史会话） |

**2026-10-30 起常量又多了三位，上面「固定的四位」的计数已落后于代码**（以
`MessageTypes.MOBILE_CAPS` 为准）：`att1`（附件卡片，task-45）、`gta1`（群文本扩展键：
归属/会话分段/意图/状态/卡片 —— 手机收发都可能带键，不声明会对自家宿主也退化成
裁剪版）、`agi1`（M4 跨端派单网道：手机要能点宿主插件卡片上的按钮，被误指名派单时
也应答一帧诚实的 `no-executor` 拒绝，见 `PROTOCOL-EXTENSION.md` §6.13）。

> **守卫**：core 侧有一条台账测试钉住「每个 cap 常数要么被 profile 清单声明、要么在台账里带**理由**豁免（`fd1` 只读 / `ams1` 预埋 / `shr1` 停止声明 / `rv1`·`rvs1`·`av1` 由壳按条件声明）」，另有源码级守卫断言新加的 cap 必须同步进台账：
> `core/src/commonTest/kotlin/com/kapp/tenon/core/protocol/CapabilityDeclarationTest.kt` 与 `core/src/jvmTest/.../CapabilityDeclarationSourceTest.kt`。

## 五、还没做的（明确列出来，不含糊）

| 项 | 现状 | 说明 |
|---|---|---|
| 内联预览与大图查看 | 图片与语音已有内联预览，**图片点击放大全屏查看已支持**（`ImageViewerDialog` 支持居中缩放、保存/分享导出）；**视频没有**（落回文件卡） | 视频需要解码器与首帧抽取，暂不引入大体积依赖 |
| 共享文件柜的协议侧（`shr1`） | **已停止声明**（裁决：补齐浏览/拉取/权限校验之前，宣告即假承诺）：入站 `share` 帧仍在业务层被 `CHAT_INBOUND_TYPES` 丢弃（只回传输层 ACK）、本端从不发 `share:list`、`isShareEnabled()` 只管本机柜面的本地上传记录 | 桌面全功能节点支持该能力；哪天本端补齐了协议侧，再恢复声明。`e2e_share.py` 的断言已改判为「`shr1` 永不出现」（见 §三） |
| 群文件（群图 / 群文件发送） | **已全面打通**：群文本、群图片与群文件收发均已实现，发送侧支持逐成员扇出广播、首个传输卡片归集至群会话、收端按 `groupId` 归集，UI 层附件入口与撤回完全可用 | 底层 `NodeRuntime.offerFiles` 支持透传 `groupId`/`groupRev`，`RelayControllerTransfers` 负责扇出与状态同步 |
| 群管理的其余部分 | 已做：建群、群列表/成员、群会话、按群归位、发言人署名、`op:info`/`op:need` 同步、角色矩阵（只有群主与管理员能改群，普通成员只能只增不减地邀请） | 未做：管理密码路径（`adminSecretHash`/`adminHint` 只透传）、群头像、群简介/公告编辑、owner/admin 的完整 RBAC 界面、离组重邀的按步重放。手机端没有群管理界面，把 `canApplyRemoteInfo` 那 130 行全搬过来，大半分支永远走不到 |
| 投屏接线（`rv1`/`rvs1`） | **已全面落地并双向验收通过**：`screen` 四个 op 逐字校验（`sessionId` 必须 UUIDv4、`accept` 的 `token` 必须 32 位小写 hex），TCP 四个帧与裸 JPEG 数据面全通；手机既能当 Sharer（MediaProjection 采集）也能当 Viewer（全屏渲染器 + 画质下拉）。实测广播 `rv1` 与 `rvs1` | 验收步骤见 `ACCEPTANCE.md` 的 A17。**已知未做**：桌面端 GUI 没有「发起投屏」入口（只能应答入站邀请），`permission-denied` 这条 reason 至今没有生产代码路径（失败一律发 `capture-failed`） |
| Agent 事件与会话状态 | **bot 化后为内存态**：agent 会话/事件/审批等状态由 `InMemoryAgentStore` 在进程内保存，不再落 SQLDelight 的 8 张 `Agent*` 表；IM 身份与群/工作区绑定走 `GroupMeta.virtualAgents` 协议事实，从协议重建，不依赖本地大脑表。**状态不跨重启持久化**（bot 化预期） | 删表与换 store 的读数见 `design/runtime-evidence/agent-tables-removed-memory-store.md`；消息/FTS/Quest 表与字段保持不动 |
| `age1` 批量投递/游标续读 | 不支持；`GET /v1/inbox` 只按 `since` | PPE-1 §12 的 P1.5；现在靠 ACK + 去重兜底 |
| **跨网屏幕协助** | **未实现**：投屏/协助仍要求两端在同一局域网 | 跨网只做**文件**传输；屏幕的采集/渲染链路假定低延迟同网，跨网要先解决抖动与授权（见 `docs/cross-network-file-screen-design.md`） |
| **云推送** | **设计已交付、未实现** | `docs/cloud-push-design.md`；当前后台唤醒靠 Android 前台服务（`remoteMessaging`）+ 离线增量游标同步 |
| **附件「点开下载」** | **未实现**：agent 事件附件只带 `attachmentId`，缺 `fileId`/路径 | 卡片能渲染，点开落盘要等协议补 `fileId` |
| **跨端拒绝回执** | **未实现**：宿主拒绝一条跨端派单或 `@agent` 意图时，只落宿主本机台账，发起端**没有回执** | 发起端要看到「为什么没执行」，需要一条宿主 → 发起方的拒绝回执帧；当前发起端只能靠租约超时才知道事情没成（跨端派单的 `agent-invoke-result` 有 `denied` 态，但群文本意图路径没有对应回执） |
| **免批表的跨端可见性** | **未实现**：规则只在宿主侧可看/可撤（桌面「设置 → 可信设备」）。手机上按完「始终允许」之后，看不到本机设备有哪些规则，也撤不回 | 表本身只存在于跑 agent 的宿主进程里（手机发的 `always` 只是把决定送过来），所以手机要读它得新开一条控制面路由 —— 属协议面，未开。当前回收路径是「去宿主那台机器的设置里撤」；不能撤的后果是收紧方向（多问一次），不是多放行 |
| **外部来源配对确认** | **已实现**（task-54）：deep link 与 debug 广播注入都只登记，用户在确认框上点「允许」才落盘；拒绝零副作用 | 理由：把外部输入的密钥存成信任根是不可逆的信任建立。测试 `androidApp/src/test/.../ExternalPairingGateTest.kt`、`composeApp/src/jvmTest/.../ExternalPairingPreviewPurityTest.kt` |
| **未升级的老客户端与加密数据面** | **无权参与**：不声明 `fch1`/`scr1`、档案里也没有 `luciolaPort`/`screenPort` ⇒ 一律继续走 legacy 路，本机不会向它推字节 | 反过来也成立：本机开着数据面时不启动 legacy 发现 ⇒ 双方**互相发现不到**（节点表里没有它，因此不是「消息丢了」）。回退 = 关掉开关并重启节点，见 `PROTOCOL-EXTENSION.md` §15.5 |

---

## 附：验证与核心测试覆盖

```sh
./gradlew :core:jvmTest --tests 'app.relay.core.protocol.MsgTypeDispositionTest' \
  --tests 'app.relay.core.transport.DiscoveryProfileRefreshTest' \
  --tests 'app.relay.core.transport.TransferAutoAcceptTest' \
  --tests 'app.relay.core.transport.TransferOfferGroupRefTest' \
  --tests 'app.relay.core.transport.TransferOfferTableTextTest' \
  --tests 'app.relay.core.transport.TransferOfferFieldsTest'
./gradlew :composeApp:jvmTest --tests 'app.relay.app.NudgeNotificationTest'
```

- `MsgTypeDispositionTest`：处置划分完整、不自相矛盾，且声明的能力都落在"会处理"那一半。
- `DiscoveryProfileRefreshTest`：`profile` 帧采纳更新版本；`presence` 版本失配时单播 `entry` 换回全量资料。
- `TransferAutoAcceptTest`：私聊 20MB / 群聊 10MB 两条自动接收上限。
- `TransferOfferGroupRefTest`：发端把 `groupId`/`groupRev` 写上帧，且不传时这两个键不出现（严格对齐键集合校验规则）。
- `TransferOfferTableTextTest`：发端把 `tableText` 写上帧、超 4096B 时按 UTF-8 边界截断并置 `tableTextTruncated`，未截断时不增加冗余键。
- `TransferOfferFieldsTest`：`groupId`/`groupRev`/`tableText`/`tableTextTruncated` 四个可选字段穿过组装过程不丢。
- `NudgeNotificationTest`：戳一戳帧生成带有发送者上下文的通知（`focusPeerId` = 发件人），点击直接定位至目标会话。
- 媒体撤回（`mrec1`）：手机长按自己发出的图片触发撤回，对端收到 `file-ctl {"op":"cancel"}` 与 `msg {"kind":"recall","targetId":…}`，收发双向均有完整单测与端到端链路覆盖。


---

## 六、身份恢复 L2（2026-10-25 新增）

`recovery-req` / `recovery-data` 已进 `HANDLED`（方案 §6.3）：请求方恢复身份后向持有
双边副本的对端要历史，对端分页回消息实体。投递纪律与安全边界见
`PROTOCOL-EXTENSION.md` §14。老节点把两张帧当未知类型静默丢弃——这是设计（Q5），
不是缺陷；`MsgTypeDispositionTest` 钉住划分。
