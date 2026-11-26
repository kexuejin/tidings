# 本地 Agent 协同协议扩展规范 v1（PPE-1）

> 目标：在**保持与局域网点对点通信既有帧完全兼容**的前提下，为 榫卯 (Tenon) / `agentNode` / 宿主 Agent 插件
> 提供 **Agent 会话 · 任务 · 事件 · 审批 · 工作区** 等原生协同语义规范。

---

## 1. 结论先行：扩展是安全的，但"沉默"不是

上游对**未知 message type** 的处理链已逐行核实：

| 位置 | 代码 | 行为 |
|---|---|---|
| `src/main/net/codec.ts:63` | `const KNOWN_TYPES = new Set<string>(Object.values(MSG_TYPES))` | 已知类型全集来自上游常量表 |
| `src/main/net/codec.ts:517` | `const known = KNOWN_TYPES.has(raw.type)` | 未知 type → `known=false`，**不抛错** |
| `src/main/net/codec.ts:457` | `validatePayload` 的 `default:` 分支返回 `isRecord(payload)` | 未知 type 的 payload 只校验"是对象"，字段不校验 |
| `src/main/net/messenger.ts:71-72` | `this.udp.on('envelope', (env, known, rinfo) => { if (known) this.handle(env, rinfo) })` | **未知 type 直接不进 handle** |
| `src/main/net/messenger.ts:159` | `if (!result.ok \|\| !result.known) return false` | 不发 ACK、不入队、不落库 |

**推论（决定整个扩展策略）**

1. 新节点发 `agent-*` 给老节点 → 老节点**解码成功、静默丢弃、不崩溃**。vertical extension 安全。
2. 反向同样成立：新节点能读全部既有 15 个已知类型。**没有单向锁死**。
3. 代价是**不可见**：老节点不会告诉发送方"我不认识"。发送方无法区分"对方还没处理"和"对方根本不认识"。
   → 必须由**发送方自己**做能力协商（§4）与降级文案（§10），不能指望对端回报。

---

## 2. 三条铁律

1. **绝不向 `Envelope` 加字段。** `hasOnlyKeys` 多一个键即整帧丢弃（已实测，`group-text` 多出 `type` 键是 golden suite 唯一的失败用例）。信封恒为 `{v, type, id, from, ts, payload}`，`v === 1`。
2. **绝不把长期 agent JSON 塞进 `group-text` / `text`。** 这类"借用"在 7 天补发队列、离线同步、`messages.seq` 单调递增序列里都会变成技术债，且无法表达游标语义。人类可读的通知才走 `text`（§3 优先级 1）。
3. **绝不在 `agentNode` 里写第二套编解码器。** headless `agentNode` 与移动端共用同一个 `:core` codec 模块；差异只落在平台契约层。

> 规范声明：本规范是**协议行为**的独立描述，实现方 clean-room 独立实现。

---

## 3. 语义承载的三级优先级

| 级 | 手段 | 何时用 | 老节点可见性 |
|---|---|---|---|
| 1 | 既有 `text` / `group-text` | 需要对方**看得见**的人类可读通知（如"Agent 已离线，指令将在其上线后送达"） | ✅ 正常显示 |
| 2 | 新 `agent-*` 类型 + `caps` | 机器语义：会话、游标、任务、审批、产物 | ❌ 静默丢弃（预期行为） |
| 3 | 既有 `file-msg` | 产物**二进制体**、大文本溢出 | ✅ legacy 下走 TCP 17879；加密数据面下走同一条加密信道（§15） |

第 1 级不是妥协，是**有意的双写**：通知走 `text` 让老节点用户知情，语义走 `agent-*` 让新节点可机读。
禁止只用第 1 级承载机器语义（人类解析 JSON 是错的设计），也禁止只用第 2 级承载用户必须知道的告知。

---

## 4. 能力协商（caps）

沿用上游 caps 键风格（`tw1`/`mrec1`/`fd1`/`tbl1`/`gr1`/…）。本仓追加的键如下（`ag1` 是原先漏记的既有实现）：

| 键 | 含义 | 解锁能力 |
|---|---|---|
| `ag1` | **agent 节点身份标记**（已有实现，本表原先漏记） | 不携带任何帧语义，只用于在节点列表/会话列表里把 agent 节点与人对端区分开（`MsgTypes.CAP_AGENT`、`Profile.isAgentNode()`）。它**不能**替代 `agn1` 做帧能力协商 |
| `agn1` | **agent 会话语义基线**（必选前置） | 任何 `agent-*` 帧发送给新节点前，必须先确认对方声明了 `agn1` |
| `agq1` | 任务队列 + 审批语义 | `agent-queue`、`agent-run`、`agent-approval`、`agent-cancel`、`agent-ack` |
| `age1` | 可恢复事件流 / 游标语义 | `agent-event` 批量投递、`GET /v1/inbox?cursor=`（**仍未声明**，见下） |
| `aws1` | 工作区身份与宣告帧（D1/D2/D3） | `agent-session` 的四个可选键 + `agent-workspace` 帧（见 `docs/PROTOCOL-AGENT-WORKSPACE.md`） |
| `agr1` | 授权回路（D7） | 三张 grant 帧；**宿主在投递 agent 帧前按策略过滤** —— 没授权 = 没数据，沉默 ≠ 拒绝 |
| `agp1` | 会话分页（D8） | `agent-session-page`：设备向宿主要一页历史会话（与 `agn1` 是两个方向的能力） |
| `atr1` | 免批规则读撤（本端增补） | `agent-tool-rules-request` / `agent-tool-rules-list` 两帧：设备读宿主免批表快照、按身份四元组逐条撤销。免批表是**节点本地事实**（与 grant 家族同一先例，节点就地应答）；撤销是收紧方向（让宿主重新开始问），不设授权闸 |
| `agi1` | **跨端派单网道**（M4） | `agent-invoke` / `agent-invoke-result` 两帧（§6.13）；action 请求只发给声明了 `agi1` 的宿主；被误指名的对端也会应答一帧诚实的拒绝结果，而不是沉默 |
| `att1` | agent 事件附件卡片（task-45） | 发送方据此决定要不要在 `agent-event` 里带 `attachment`；**不声明就只发文本占位** |
| `gta1` | 带扩展键的群文本 | 发送方据此决定群文本带不带 `senderId` / `agentSessionId`+`agentCursor` / `agentIntent` / `agentState` / `card`；**不声明就发同 id 的裁剪版**（只含上游白名单字段，见 §6.10–§6.12） |
| `lnk1` | 长连接下行（K1/K2） | 由**主机**声明；手机据此决定要不要拨号（见 `ARCHITECTURE.md` §5.4） |
| `fch1` | 文件**字节**能从加密信道推给我（见 §15.2） | 双方都声明才走新数据面；不声明 ⇒ 继续 legacy 拨号拉取 |
| `scr1` | 投屏**画面**能经一条独立加密会话推给我（见 §15.2） | 双方都声明**且**对端档案里有 `screenPort` 才走；否则继续 legacy |

> 兼容规则不变，但补一条**主动**保障：新字段只在「对端声明了对应 cap」时才发。`att1` 就是这么用的 —— 不靠"指望旧端恰好宽容"，而是先看 caps 再决定带不带。

规则：

- caps 是**协商标记**，不是授权。上游不会、也不需要替我们执行权限检查；安全边界仍由 Bearer token + 本地监听范围承担。
- 未声明对应 cap ⇒ **禁止**发送该类帧。发送方在应用层拦截并走降级路径（§10），不得"先发再说"。
- **`agentNode` 不得无条件宣告 caps。** 移动端基线是 `tw1` + `mrec1`；caps 只能**在实际实现对应能力后**逐个追加。这是 caps 机制的固有风险（声明了却没实现 = 老用户被静默吞帧），因此实现顺序必须与 §12 分期严格一致。
- `agn1` 命名沿用上游"能力名 + 版本号"惯例，v1 后不兼容变更一律开新键（`agn2`），**不改旧键语义**。

---

## 5. 载荷规范

- **扁平结构**，禁止嵌套对象、禁止 `@SerialName` 多态判别（多态 `type` 判别字段正是 golden 失败用例的成因）。
- `@Serializable`，模块级 `encodeDefaults = false`（默认值不落到线上）。
- 键名短、可读、camelCase；时间一律 **epoch 毫秒整数**（不用 ISO-8601 字符串，每事件省 ~14 字节）；枚举用短码字符串。
- UUID 过长时允许使用**缩写 id**（见 §7 字节预算）；缩写表由发送方在 `agent-session` 中一次性声明，其余帧引用。
- 每个类型的 payload 字段集合是**严格白名单**（与上游 `hasOnlyKeys` 对称），实现时必须逐一列出 `EXPECTED_KEYS` 常量并被 golden 用例覆盖。

---

## 6. 消息类型（PPE-1 八种；§6.13 是 M4 跨端派单的两帧）

全部为扁平 payload；`agent-*` 前缀确保不与上游 15 个已知类型冲突。

### 6.1 `agent-session` — 会话宣告 / 状态变更（cap: `agn1`）

会话是"某台 agent 机器上的一次运行中会话"的可见投影。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | ✅ | 会话稳定标识（宿主分配，非每次重连重生成） |
| `alias` | string | | 展示名，如 `refactor runner` |
| `agentKind` | string | | `codex` / `claude` / … （宿主自定义） |
| `state` | string | | `idle` \| `busy` \| `done` \| `error` \| `archived` \| `closed` |
| `title` | string | | 会话标题（工作区首行或用户命名） |
| `startedAt` | int | | epoch ms |

```json
{"v":1,"type":"agent-session","id":"…","from":"<nodeId>","ts":1737000000123,
 "payload":{"sessionId":"s-1a97a6f3","alias":"refactor runner","agentKind":"codex","state":"busy"}}
```

### 6.2 `agent-event` — 事件流条目（cap: `agn1` + `age1`）

事件流的**原子条目**。批量投递由 §7 定义；单帧也可只带一条。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | ✅ | 归属会话 |
| `cursor` | int | ✅ | 事件流单调游标（epoch ms 生成，**只在同一 (node,session) 内比较**） |
| `eventType` | string | ✅ | `session.started` / `tool.started` / `tool.failed` / `artifact.ready` / `assistant.text` |
| `summary` | string | | 一行摘要（原型 Agent 屏"事件流"用） |
| `body` | string | | 正文，可长；超预算时必须走 `file-msg` |
| `ref` | string | | 关联 id（runId / artifactId / toolName） |

### 6.3 `agent-queue` — 任务入队 / 出队（cap: `agq1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `taskId` | string | ✅ | 任务 id |
| `sessionId` | string | | 为空表示"待分配到新会话" |
| `op` | string | ✅ | `enqueue` \| `dequeue` |
| `prompt` | string | | 指令正文（`enqueue` 时） |
| `queuedAt` | int | | epoch ms |

### 6.4 `agent-run` — 执行状态（cap: `agq1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | ✅ | |
| `runId` | string | ✅ | 单次执行 id |
| `state` | string | ✅ | `running` \| `succeeded` \| `failed` \| `cancelled` |
| `at` | int | | epoch ms |
| `note` | string | | 失败摘要 |

### 6.5 `agent-approval` — 审批请求（cap: `agq1`）⚠️ 关键控制路径

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `approvalId` | string | ✅ | |
| `sessionId` | string | ✅ | |
| `tool` | string | | 待审批工具名 |
| `summary` | string | | 一句话说明 |
| `expiresAt` | int | ✅ | epoch ms；过期后双方均视为失效 |
| `choices` | string | | CSV，回答「对端可以怎么答」：`allow,deny` / `allow,deny,always`。宿主省略时填 `allow,deny,allow_session,always`（见下） |

> 审批**不得**降级为"已送达"（§10）。

**`choices` 省略时宿主填什么**：`allow,deny,allow_session,always`（四档，即这台宿主
真正能兑现的全部处置）。理由：这个字段问的是「**对端可以怎么答**」，而某一档能不能兑现是
宿主的本事 —— `always` 要落宿主的免批表、`allow_session` 要走宿主的回执应用点，插件两样都
不掌握，让它来声明等于让不知道的人替有本事的人写菜单。插件**显式声明**时一律以插件为准
（含它只想给两档的情况），那是它的决定权。

> **词汇分叉（已收口，S4-2f，2026-10-31 拍板）**：这一栏历史上是 `allow,deny`（插件、
> `scripts/run-live-dsh-flow.py`、各测试夹具都这么写），而宿主兜底曾用**回执 `kind` 的词汇**
> `approved,denied` —— 一个照文档实现、去读 `allow`/`deny` 的第三方，会把宿主的
> **明确声明**读成**沉默**。现宿主兜底改说生态词：`allow,deny,allow_session,always`
> （CSV 单一来源在 core 的 `defaultApprovalChoicesCsv()`，与 `AgentAckKinds` 同文件；
> 回执 `agent-ack.kind` 的取值域不动，词汇分叉只收在 `choices` 这一个字段上）。
> 客户端消费面（只按词比 `always`，两种写法同名）不受影响。

> 对端只画它认识的值：旧客户端忽略多出来的 token，不会因此拒帧 —— 这一栏是**能力声明**，
> 不是白名单。

### 6.6 `agent-cancel` — 取消（cap: `agq1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | ✅ | |
| `runId` | string | | 省略 = 取消整个会话 |
| `reason` | string | | |

> 禁止复用 `file-msg.ctl` 的 accept/decline/cancel —— 那三个值语义是**文件领取**，不是任务控制。

### 6.7 `agent-artifact` — 产物元数据（cap: `agn1`）

**只描述产物，不传二进制。** 二进制走 `file-msg`。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | ✅ | |
| `artifactId` | string | ✅ | |
| `fileId` | string | | 指向已发送的 `file-msg.id` |
| `name` | string | ✅ | 如 `report.md` |
| `bytes` | int | | 文件大小 |
| `mime` | string | |
| `sha256` | string | | M7-T3（cap `agf1` 门控）：发送方对产物文件**实测**的哈希，恰好 64 个小写 hex（`isSha256Hex`）；接收方下载转正后实测比对，不符重试（≤3 次）、绝不静默接受 |
| `summary` | string | | M7-T3（cap `agf1` 门控）：一行人话摘要，≤200 B（`AGENT_SUMMARY`，卡片标题槽的量） |

### 6.8 `agent-ack` — 队列 / 审批回执（cap: `agq1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `ackOf` | string | ✅ | 被确认的 `msgId` |
| `kind` | string | ✅ | `queued` \| `approved` \| `denied` \| `cancelled` \| `received` |
| `at` | int | | epoch ms |

### 6.9 `group` 的 `memberNicks`（可选键，**纯展示**）

**背景**：群成员在每台设备上只有 nodeId。要让成员列表显示真名，只能靠"自己发现过那个节点"
（同网段 mDNS / 曾经直连）。跨网时不成立 —— 真机现场：红米走蜂窝加入群，成员列表里
`demo-mac-97` 正常（配对过），另外两人只显示 `f6a7b8c9` / `a7b8c9da` 这样的前 8 位；
**而桌面端四个都正常**，因为它同一时刻在局域网里认识所有人。同一个群两端显示不一致。

**做法**：`group{op:"info"}` 的 `group` 对象里加一个可选键：

```json
{"op":"info","group":{
  "groupId":"…","name":"…","members":["A","B","C"],"rev":3,"updatedBy":"A","updatedTs":1789…,
  "memberNicks":{"A":"demo-mac-97","B":"panda"}
}}
```

| 方面 | 约定 |
|---|---|
| 类型 | 对象，`nodeId → 昵称` |
| 必填 | **否**。旧端不发 ⇒ 成员行退回 nodeId 前 8 位（与以前一致，不更差） |
| 键约束 | **必须属于 `members`**；越界键 ⇒ 整帧不合法 |
| 值约束 | `Limits.NICK`（32 字符）；超长/非串 ⇒ 整帧不合法（不截断） |
| 空对象 | 等同"没带" ⇒ 解码为 null |
| 语义 | **只用于显示**。不参与成员判定、不参与权限 —— 成员身份永远只认 `members` / `ownerId` / `adminIds`，伪造昵称没有任何特权收益 |
| 发送侧 | 只填**本机确实知道**的昵称（自己的 + 认识的对端）；不知道的不编，由接收方自己补或降级 |
| 接收侧优先级 | 自己 > 本机认识的对端 > `memberNicks` > nodeId 前 8 位（本机知识更新鲜） |

**为什么越界键要拒整帧而不是丢弃那个键**：前端拿到 `memberNicks` 会把它们当"群成员"显示，
一个越界键等于让对端往我的成员列表里塞一个不存在的成员。拒整帧比"悄悄丢掉一个键"
更容易在联调时暴露问题。

测试：`core/src/commonTest/.../GroupProtocolTest.kt` 的 `memberNicks*` 五条
（往返 / 缺省为 null / 越界键拒帧 / 形状与长度拒帧 / 空对象为 null）。

### 6.10 群文本的 `senderId` / `reasoning`（可选键，**纯展示**）

**背景（两个用户可见缺陷，同一条根因）**：agent 事件由桌面端转发进群时，信封 `from` 永远是
**桌面这台设备**，而这条话其实是 agent 说的；同时转发只带**剥掉思考块之后的正文**，
思考过程只落在桌面自己的库里。于是同一个群：

1. 手机端把 agent 的话显示成「桌面端发的」，桌面端显示 `agent:DSH` —— 两端发送者不一致，
   用户以为群里多了一个人。

**做法**：`msg`/`kind:"group-text"` 的载荷加一个可选键：

```json
{"kind":"group-text","text":"1509 项测试全部通过。","groupId":"…","groupRev":7,
 "senderId":"bot:6f9a2b7c8d01…:dsh"}
```

| 方面 | 取值 |
|---|---|
| 类型 | 字符串，`Limits.ID`（64 字符）、非空 |
| 必填 | 否（不发 ⇒ 接收方按信封 `from` 处理，与以前一致） |
| 取值 | 真人 = nodeId；bot = `bot:<hostNodeId>:<agentId>`（`BotSenderId.of` 的**完整形态**，写侧只产这一种；`agentId` slug 化后 ≤ 23 字符。老形态 `agent:<kind>` 只存在于旧端/历史消息里，硬切后读侧连 `agent:` 前缀都不认，无兼容层） |
| 语义 | **只用于显示归属**，不参与鉴权 |
| 超长 | 拒帧 |

**⚠️ 加可选键必须同步加进 `CodecMsg.GROUP_TEXT_KEYS`。** 群文本走的是**严格字段白名单**
（多一个键整帧丢弃，golden vector `neg-group-text-extra-field` 守着这条）。
`senderId` 第一版就踩了这个坑：键加进了 data class 与编码器，**漏进白名单**，
于是 agent 转发进群的每一条都被对端判成 extra-field 丢掉 ——
发送侧编码成功、本地落库成功、`SendOutcome.SENT`，接收侧一条都没有。

**能力门控（`gta1`）：白名单只解决「本仓两端都升级」。** 对**不是本仓**的接收端，多一个键就是
整帧丢弃：上游茶话间 0.61.2 的 `group-text` 白名单逐字只有
`kind / text / groupId / groupRev / mentions / resend / replyTo`（`validatePayload`，多键返回 `false`）。
所以从 `gta1` 起，这些扩展键按**逐成员的能力**发：

- 声明了 `gta1` 的成员收**带键**的那一份；没声明的收**同一信封 `id`、同一 `ts`** 的裁剪版；
- 同一 id 是硬约束 —— 两个变体若换 id，同一条话会在群里出现两次，撤回也只能撤其中一份；
- 队列按 `(peerId, msgId)` 分行，各存**各自那份** JSON；扇出预算到点的重放也用各自那份（不能
  给 legacy 成员塞回带键版本）；
- 判据**只看 caps**，不看版本号、不拿 `agn1` 当代理：老版节点可能声明了 `agn1` 却不认识这两个键。

不做门控的现场后果不是「显示少一点」，而是**桌面端一条都收不到**（发送侧编码成功、本地落库成功、
`SendOutcome.SENT`）。测试：`GroupTextCapabilityGatingTest`（6 条：模拟上游 7 键白名单、两变体同
id/ts、legacy 成员无键、真实扇出逐成员、队列两行各存各的、群重发仍保持门控与原 id）。

**`reasoning` 键已整体退场（本仓裁决：CoT 禁止进群聊）**。思考过程留在桌面本地
（`MessageUi.reasoning`），不再随群帧广播；`GROUP_REASONING_BYTES` / `clampGroupReasoning`
与配套测试同批删除，其 24 KiB 预算位由 §6.12 的 `card`（`Limits.CARD_BYTES`）顶替。

**安全边界**：这个键只影响显示。任何群成员本来就能在群里说任何话，把 `senderId` 写成别人的
nodeId 只会让那条气泡挂在别人名下（本协议不防冒名，群内成员互信）。
所以只校验长度形态，不做归属校验。

### 6.11 群文本的 `agentSessionId` / `agentCursor`（可选键，**纯展示分段**）

| 键 | 类型 | 上线条件 |
|---|---|---|
| `agentSessionId` | string（≤ `Limits.ID`） | 与 `agentCursor` **成对**出现 |
| `agentCursor` | 非负整数 | 同上 |

**解决什么**：聊天流里那条「任务：xxx / 新会话」会话分段线，此前只有桌面端画得出来。
判据绑在消息 id 前缀 `agent-ev-` 上 —— 那是桌面端**本地构造**消息时写进 id 的，转发进群时
并没有把这个事实带过去；手机端落库用的是信封 UUID，于是 `extractSessionId` 恒 null。
会话归属是**事实**，应该由协议携带，而不是靠 id 字符串猜。

**成对强制**：只给 `agentSessionId` 而不给 `agentCursor` 的帧**整帧拒收** ——
与 `recall` 的 `groupId`/`groupRev` 同一条纪律。接收端要么猜、要么忽略，两种都不如直接拒：
拒收可诊断，猜错不可诊断。

**与 `gta1` 的关系**：两个键都属于扩展键，走同一个能力位门控 —— 对端没声明 `gta1` 就发
同 id 的裁剪版（只含上游白名单字段）。**旧节点不认识新键 ⇒ 整帧丢弃**，两端需同版本。

**安全边界**：纯展示分段，不参与鉴权、不参与成员判定。

测试：`CodecTest.kt` 的 `groupTextWithSessionSurvivesInboundValidation`
（**回归：走解码而不是只断言 JSON 里有键**）、`groupTextWithoutSessionKeepsTheOldShape`、
`aSessionWithoutCursorIsRejected`。

测试：`core/src/commonTest/.../CodecTest.kt` 的
`groupTextWithSenderIdSurvivesInboundValidation`（**回归：走解码而不是只断言 JSON 里有键**）。

---

### 6.12 群文本的 `agentIntent` / `agentState` / `card`（可选键，意图与声明式卡片）

| 键 | 类型 | 语义与约束 |
|---|---|---|
| `agentIntent` | 对象 | **单帧原子意图**（人类 → 插件）：`{agentId, wsId?, resumeSessionId?, mode}` 随正文一次发出，宿主原子化「开会话 + 派单」，乐观发送零等待；`validateMsg` 校验对象形态 |
| `agentState` | 字符串 | 执行状态（插件 → 全群）：限 `accept` / `blocked` / `completed` / `failed` 四态，越界拒帧 |
| `card` | 对象 | **声明式卡片**（插件定义，IM 原生渲染）：`{type, version, cardId, rev, …}`；渲染只认 7 类受限原子组件（Banner / Progress / StepList / DiffViewer / ButtonGroup / ArtifactList / OptionList）；`type` 是建议层不是白名单（未知 type 不拒帧，UI 按数据里的块走）；`options`（`ask_question` 反向多选卡，升级稿 §7.9）= `[{label, recommended?}]`，点选回传 actionId = 选项文本；UTF-8 字节 ≤ `Limits.CARD_BYTES`（24 KiB） |

**动作标签的跨端文案约定**（卡内 `actions`/`subActions` 每项）：发出方给稳定键
`labelKey`（如 `card.action.start_task`，键跨语言不变、发布后不许改语义）+ 插值参数
`labelArgs`（字符串数组，可选），`label` 恒保留。渲染端取词优先序：本端认识的
`labelKey` → 已知系统动作的端上词条 → `label` → `actionId`，**任何一档都不许渲染成空白**。
这是卡内约定不是协议白名单键：键不认识不拒帧，回退 `label`。旧端（只读 `label`）看到
的是发送方的兜底措辞；旧卡（只有 `label`）在新端逐字同旧行为。

**卡片预算三处同源**：发送（宿主驱动校验，超限**拒绝**并回错误事件给插件）、接收（bad-payload
判拒）、队列重放（`decodeTcp` 同一份校验）。**截断的 JSON 解不了——「截断后发出去」等于产出
注定被拒的帧**，所以超限一律拒绝、绝不截断；信封数学与 §7.1 一致（正文 32 KiB + 卡片 24 KiB +
开销 < 64 KiB 整帧硬上限）。

**卡片原位刷新（T-2d 单卡槽，升级轮 §6.2/§7.2-2 改版）**：一个任务恒占 **1 个槽位**——
rev 推进 = **同一行原位替换**（`card_json` 列保持首帧原文、`card_payload` 列携带最新载荷，
行数不涨、不进 FTS），不再是追加式新行（旧语义作废）。宿主广播的 rev 推进帧对本端与远端
成员都是同一份替换语义（本机落库也走原位替换，与入站拦截对称）。UI 与存储只读
「最新载荷」这一份（首帧锚 vs 最新由 `renderCard` 一处收口）；「不刷屏」从 UI 折叠
**下沉为存储语义**（表行数恒等由测试钉住）。审批判定（`decidedBy`/`decidedActionId`）
随 rev 推进原位上屏；判定的幂等台账在宿主的 action 台账（首个判定生效），不在消息行数上。

**能力门控与旧端行为**：三键都在 `gta1` 的逐成员门控清单里（§4）；不认识这些键的旧端整帧丢弃
（本仓裁决：两端同版本，不做兼容）。

---

### 6.13 `agent-invoke` / `agent-invoke-result` — 跨端派单网道（cap: `agi1`，M4）

群文本的 `agentIntent`（§6.12）把**意图**送进本群宿主；跨端派单回答的是另一件事：
A 的 Leader 要把子任务派到 B 的插件上执行、拿回结果 —— 走 P2P 点对点（「地下铁」），
**主群聊里一条跨设备交接文本都不产生**，全群人类只看一张汇总的看板卡。它与
`agent-run`（执行状态宣告帧）职责不同：一个是请求-响应式的任务派发 RPC，一个是对端
单向宣告 —— 路由对账裁定（为什么不扩 `run` 而新开两帧）记录在执行追踪器 M4 节。

**严格白名单**（与 `group-text` 同一条宪法：多一键整帧拒收）。

`agent-invoke`（请求，发起方 → 目标宿主）：

| 键 | 约束 |
|---|---|
| `invokeId` | string，≤ 64（`Limits.AGENT_RUN_ID`） |
| `op` | `task` \| `action`（封闭集合；**两态字段互斥**，混写拒帧） |
| `agentId` | string，≤ 64 —— 派给哪个 agent |
| `requestedBy` | string，≤ 64 —— 发起方 nodeId |
| `deadlineMs` | 正整数，**必填** —— 租约期限；没有期限的派单等于永远等 |
| `prompt` | 仅 `task`：非空，UTF-8 ≤ 4096（`AGENT_PROMPT`）；带 `actionId` / `cardId` / `cardRev` / `decidedBy` 之一 ⇒ 拒帧 |
| `actionId` / `cardId` / `decidedBy` | 仅 `action`：必填（哪颗按钮、哪张卡、谁批的）；带 `prompt` ⇒ 拒帧 |
| `cardRev` | 仅 `action`：非负整数 |
| `sessionId` / `groupId` / `groupRev` / `wsId` / `at` | 可选 |

`agent-invoke-result`（应答，目标宿主 → 发起方）：

| 键 | 约束 |
|---|---|
| `invokeId` | 回指请求 |
| `ok` + `status` | 必须自洽：`ok` 为真 ⟺ `status == "done"` —— 一帧自相矛盾的结果比丢帧更糟（发起方会把失败当成功记进看板） |
| `status` | `done` \| `denied`（目标节点授权门禁拒绝）\| `no-executor`（声明了 `agi1` 但没有执行器 —— 手机被误指名时的诚实应答）\| `no-plugin`（目标节点上没有这个 agentId 的插件）\| `timeout`（目标侧租约先到期）\| `error`（执行中出错） |
| `card` | 仅 `done` 时允许；对象，UTF-8 ≤ `Limits.CARD_BYTES`（24 KiB）—— 被拒的派单不该带执行卡片 |
| `summary` | 可选，≤ 2000 字符（`AGENT_INVOKE_SUMMARY`）；进发起方拼装的看板卡 |
| `error` | 可选，≤ `Limits.AGENT_NOTE`（200） |
| `at` | 可选 |

**两帧都在 `RELIABLE` 里**：请求丢了靠重传兜底；**结果帧丢了，发起方会把「已经完成」
误判成「超时中断」—— 比丢请求更糟**。

**HTTP 入口（当前）**：`POST /v1/bot/hook/dispatch`（`:agentNode` 的
`ControlPlaneHookRoutes`，本仓唯一派单入口），body 的 `agentKey` / `prompt` 必填、
`wsPath` 可选；缺必填字段 ⇒ 400 `bad-request`，无匹配 CLI 驱动 ⇒ 404 `no-driver`，
受理 ⇒ 202 后异步执行。**历史** `POST /v1/agent/invoke`（及其 503 `invoke-not-wired`
解包装配）已删除，历史见 `b1-orchestration-removed.md` —— 上面两帧仍是合法协议帧，
但不要再照旧 HTTP 入口接线。

**已知边界（如实）**：宿主**拒绝**一条跨端意图时，目前只落宿主本机台账，发起端
**没有回执** —— 发起端要看到「为什么没执行」，需要一条宿主 → 发起方的拒绝回执，
尚未实现（见 `PROTOCOL-COVERAGE.md` §五）。

**旧节点行为**：不认识这两帧 ⇒ 静默丢弃（未知类型）。派单照发、租约照走：旧端会
ACK 后丢弃，租约到期给出如实的超时卡 —— 比发送侧静默猜强。

**仲裁反馈与审计（Phase 3 增补，零新帧）**：并发输家收到
`agent-invoke-result(status=denied, error="action … rejected: … (currentRev=N)")`
—— First-Wins 台账拒绝不再沉默。群主覆决（`override-quest` 动作）的资格判定
在宿主 `mayDriveCard` 的覆决分支（ownerId / creatorId），**先于**执行策略：
授权设备但非群主照样拒。判定广播的卡片载荷原子附着 `decidedAt` 与
`auditTrail[]`（`{actor, action, at}`，上限 10 条），由宿主单锁串行（同卡
跨动作并发不再竞争 rev）。

测试：`core/src/commonTest/.../AgentInvokeCodecTest.kt`（键表、op 互斥、结果自洽、
卡片只在 done、预算）；`app/src/jvmTest/.../TwoNodeAgentInvokeTest.kt`（双节点全回路：
到达 / 零刷屏 / 断连超时 / 审批防重）；`app/src/jvmTest/.../HostArbitrationConcurrencyTest.kt`
（并发意图恰好一次落地 / 输家显式拒绝 / 覆决资格门 / 审计原子附着）。

### 6.14 `agent-channel` / `agent-channel-result` — 跨宿主任务委派（cap: `agc1`，M7-T2）

agent ↔ agent 的结构化协作原语：`assign`（子任务委派、**所有权保留**、调用方挂起等
结果）与 `transfer`（完整移交、**所有权转移**、调用方退出）。与 `agent-invoke`（M4）
的分工是「两种职责不共用一帧」的既定裁定：invoke 是人类 Leader → 插件的派单 RPC，
channel 是 agent 之间的委派原语；资源互斥（`resources` 声明式串行化）也只在这族帧里
表达。判法照抄 `CodecInvoke`：op 两态互斥混写拒帧、result 的 `ok ⟺ status==done` 自洽。

**取值域单一来源**（防「键在、值不在」的整帧拒收）：`ChannelOps`（两值封闭）、
`ChannelTags.isWellFormed`（标签形状）、`ChannelResources.isWellFormed`（`browser` /
`gpu` 固定 token + `workspace:<绝对路径>` 前缀族）——校验器（收端）、构造器（发端）、
编排器（互斥台账）三处引用同一份谓词。

`agent-channel`（请求，发起方宿主 → 接收方宿主，单播 P2P）：

| 键 | 约束 |
|---|---|
| `channelId` | string ≤ 64；幂等键 + 结果回指 |
| `op` | `assign` \| `transfer`（封闭；两态字段互斥） |
| `fromAgent` | string ≤ 64 —— 调用方 agent |
| `toAgent` / `targetTag` | **恰一**（指名 vs 按标签路由，M7-T4）；`transfer` 只许 `toAgent` |
| `task` | 非空，UTF-8 ≤ 4096 |
| `expectedResult` | 仅 `assign`（做成什么样算完）；`transfer` 禁（验收标准归新所有者） |
| `resources` | 可选 JSON 数组 ≤ 8，每项过 `ChannelResources.isWellFormed` —— 声明式互斥 |
| `sourceMessageIds` | 可选数组 ≤ 8 —— 任务出处的群消息回指 |
| `deadlineMs` | **仅 assign 必填**（租约；排队 + 执行全程计租）；`transfer` 禁 |
| `sessionId` / `groupId` / `groupRev` / `at` | 可选 —— 归属与溯源 |

`agent-channel-result`（应答，接收方 → 发起方）：

| 键 | 约束 |
|---|---|
| `channelId` | 回指请求 |
| `ok` + `status` | 自洽：`ok` ⟺ `status == "done"` |
| `status` | **复用 `CodecInvoke.InvokeResultStates` 词汇**（不另立第二份结果状态机） |
| `summary` / `error` | 可选（≤ 2000 / ≤ 200） |
| `artifactIds` | 可选数组 ≤ 8 —— 只回执引用不回执内容（产物走 `agent-artifact` + 按需拉取） |
| `at` | 可选 |

**互斥的执行点**：接收方宿主的 `ChannelOrchestrator`（agentNode）—— `workspace:<路径>`
与 `browser`/`gpu` 都是宿主本地命名空间，宿主本地互斥即全局互斥。每个资源一把锁、
多资源原子获取（声明序拿、逆序放）；同 `channelId` 重投幂等；排队中的 assign 超过自身
`deadlineMs` 回 `timeout` 并出队（不静默吞）。

**声明语义（D-017 修订）**：手机声明 `agc1` = 「解得动这族帧」——被误指名时回一帧
诚实的 `no-executor`，不沉默到对端租约超时；**桌面端（`RelaySettings.caps()`）暂不声明**
—— caps 预算 16/16 满额（`Limits.CAPS=16`，多一项整份 profile 被对端拒收），且桌面↔桌面
网道当前没有消费者，激活等用户裁决。`agentNode` 的编排器（承接执行）经 domain 桥装配；
历史发起入口 `POST /v1/agent/channel` 已删除（历史见 b1-orchestration-removed.md），当前派单入口见本节上文与 `POST /v1/bot/hook/dispatch`。

**旧节点行为**：不声明 `agc1` ⇒ 发送侧连帧都不发（门控在调用方）；违规发出的帧会被
整帧拒收 + 队列重传 —— 这正是门控要拦住的事故。

测试：`core/src/commonTest/.../AgentChannelRoundTripTest.kt`（双节点线上回路）+
GoldenVectorTest 的 channel 向量（键序 / op 互斥负例）；
`agentNode/src/test/.../ChannelOrchestratorTest.kt`（互斥 FIFO / 幂等 / 租约出队 /
诚信回执）；`agentNode/src/test/.../AgentChannelGateTest.kt`（HTTP 409 门）；
`app/src/jvmTest/.../ChannelHonestRejectionTest.kt`（手机误指名回 no-executor）。

### 6.15 `stream-sub` / `stream-chunk` / `stream-cancel` — 支线日志流（Phase 1，无 cap）

设备订阅 quest 宿主上正在运行的支线任务的 stdout/stderr 合批日志（「作战室看滚动
日志」）。**不占用 caps 广播位**（caps 已 16/16 满额，fch1/scr1 曾把广播撑到 18 项
整份拒收）—— 与 `recovery-req` 同一先例：老节点对未知类型解码通过、known=false、
静默忽略，发送侧以「sub 的发送结果」作探测窗，调用方如实落「日志流不可用」。

**通道纪律（三条硬约束）**：

1. **只走加密通道**：出站口唯一（`NodeRuntime.sendStreamFrame`），按持有连接实况
   择路 —— 接听侧下行走 `LinkServer.send`（等 msg-ack，作探测窗）；拨号侧上行走
   `LinkClient.sendEnvelope`（逐帧写出）；两者皆无时走 luciola 信道
   （`SecureChannelTransport.send`，未配对返回 false，无明文回退）。三路都摸不到 =
   不发。**严禁 UDP datagram 与 17879 逐帧回退** —— 32 KiB 的合批块 1200B 单包
   装不下，小帧也不许从明文路径漏出去。
2. **绝不入离线队列**：过期的订阅/积压块被 TTL 重放出去是垃圾流量，还会挤占
   200 条/对端的队列额度（与 `recovery-data` 的 Q5 裁决同族）。
3. **丢失容忍是设计语义**：与 `AgentEventKinds.EPHEMERAL` 同一条 T-G3 纪律 ——
   实时 stdout 是增量不是事实，终局走通知帧；日志块不入库（NodeRuntime 的
   messageStore 跳过清单按 `stream-` 前缀豁免）。

| 帧 | 方向 | 键 | 约束 |
|---|---|---|---|
| `stream-sub` | 订阅端 → 宿主 | `questId` / `sinceSeq?` | `questId` ≤64；`sinceSeq` ≥0 缺省 0（从宿主环形缓冲最早一批补）。注意：dial 侧 `sendEnvelope` 不等 ACK——sent=true ≠ 宿主已收到；宿主旧版静默丢帧时订阅端如实显示不可用 |
| `stream-chunk` | 宿主 → 订阅端 | `questId` / `seq` / `text` | `seq` 从 1 起单调（兼去重与续传游标）；`text` 非空、UTF-8 ≤ 32 KiB（`Limits.STREAM_CHUNK_BODY`） |
| `stream-cancel` | 订阅端 → 宿主 | `questId` | 仅摘除发送方这一路；最后一个订阅者退订宿主才停泵 |

**发送侧双刀钳制**（`NodeOutbound.clampStreamChunkText`）：第一刀无条件按 32 KiB 卡
body（接收侧同一份数值，超限整帧 bad-payload）；第二刀按编码后帧长收敛（终端输出
引号/控制符密集，JSON 转义逐字符翻倍，「字节数达标」的 body 照样可能编出超帧 ——
ARP-17 同一形状）。截点落在码点边界，绝不产出 U+FFFD（`clampUtf8` 与
`AssistantNoticeClamper.safeSubstring` 同一条纪律）。

**两端必须同版本**：stream 帧发进旧版本对端等于发进黑洞（无 cap 门控、无队列重试），
后果是 UI 的探测窗落空显示「日志流不可用」—— 降级如实、无害、不更糟。

测试：`core/src/commonTest/.../StreamFrameBudgetGuardTest.kt`（双刀钳制 / 预算 /
无 U+FFFD / 发送侧 require）；`core/src/jvmTest/.../QuestStreamLinkE2ETest.kt`
（双运行时长连接：sub/cancel 上行 + chunk 下行 + 无通道 fail-closed 零 UDP 泄漏）；
`app/src/commonTest/.../QuestStreamHubTest.kt`（枢纽双角色：合批 / 补档 / 多订阅者 /
seq 去重 / 环形缓冲封顶 / 对账落账）；GoldenVectorTest 的 stream 向量（键序 + 负例）。

### 6.16 `quest-sync-req` / `quest-sync-resp` — 多端状态增量对账（Phase 2，无 cap）

多台设备长时间离线交替使用后，quest 卡片的 rev 落后于宿主现役档位（脑裂）。对账
不拉聊天历史：设备亮屏时**报本地已知档位**，宿主仅下发更新的快照，收端经
`updateCardContent` 的 rev 乐观锁（SQL `quest_rev < :rev`）原位推进 —— 重复/迟到
快照幂等丢弃，FTS 不动。

**投递语义**：可靠但**不入队**（`sendReliableNoQueue`，`recovery-req` /
`group{op:"need"}` 同族）—— 过期对账被 TTL 重放毫无意义；ACK 不到 = 对端旧版或
离线，等下一次亮屏。**无 cap**（与 stream 三帧同一裁决）。

| 帧 | 方向 | 键 | 约束 |
|---|---|---|---|
| `quest-sync-req` | 设备 → 宿主 | `quests[]` / `cursor?` | 清单 ≤10 对（发送端分页）；单帧 ≤ 1 KiB（`QUEST_SYNC_REQ_BUDGET`）；rev ≥ 0；cursor = 上一页页尾 `"questId@rev"`（per-quest，同 rev 的 quest 不会被全局游标吞掉——review #7） |
| `quest-sync-resp` | 宿主 → 设备 | `snapshots[]` / `hasMore?` / `cursor?` | 快照 = `{questId, rev, cardPayload, agentState}`（载荷整包 ≤ 24 KiB）；按 (rev, questId) 升序装箱，总载荷 ≤ 32 KiB（`QUEST_SYNC_RESP_BUDGET`）；`hasMore=true` 必带游标（= 页尾 `"questId@rev"`） |

**分页装箱**（`CodecQuestSync.packSnapshots`）：判据 = **逐张实测编码长**（JSON
转义膨胀照算），不是字符数估算；单张快照自己超预算时构造期响亮失败（不产出
「永远装不下」的页）。

**对账不发现新单**：请求只报已知档位，宿主只回清单内的更新 —— 新 quest 的发现走
在线期的 agent 状态/卡片帧（对账解决的是「见过但落后」，不是「没见过」）。

测试：`core/src/commonTest/.../QuestSyncBudgetGuardTest.kt`（条数/预算/分页装箱/
游标续拉语义）；`app/src/jvmTest/.../QuestSyncMultiDeviceTest.kt`（双节点真实
UDP 回环：落后设备一次 pull 推进到宿主现役 rev，且**不追加聊天行**）；
GoldenVectorTest 的 quest-sync 向量（键序 + 负例）。

---

## 7. 传输预算与批量上限

> 本节全部是**应用层信封**（`Envelope` 里的 JSON / 文本）的预算。加密信道里搬运文件字节的二进制块帧是另一套上限（256 KiB），见 §15.3 —— 两者不要互相套用，也不存在「一个放宽了另一个也跟着放宽」的关系。

| 事实 | 值 | 来源 |
|---|---|---|
| UDP 单包硬上限 | **800 字节** | `TEXT_UDP_LIMIT` |
| TCP 文本上限（单聊 `kind:"text"`） | 4096 字节 | `TEXT_TCP_LIMIT`；核心层 `clampDirectText` 是唯一执行点（旧口径只在 app 输入框里卡，见 ARP-18⑤） |
| TCP 文本上限（**群文本** `kind:"group-text"`） | **32 KiB** | `Limits.GROUP_TEXT_TCP_LIMIT`，见 **§7.1** |
| `stream-chunk` 帧体（`text` 键） | **32 KiB** | `Limits.STREAM_CHUNK_BODY`，见 **§6.15**；发送侧双刀钳制（body + 编码帧长） |
| `quest-sync-req` 清单 | ≤10 对 / **1 KiB** | `Limits.QUEST_SYNC_MAX_QUESTS` / `QUEST_SYNC_REQ_BUDGET`，见 **§6.16**；发送端分页 |
| `quest-sync-resp` 快照 | **32 KiB** | `Limits.QUEST_SYNC_RESP_BUDGET`，见 **§6.16**；宿主按 rev 升序装箱（`packSnapshots`） |
| 上限判定单位 | **UTF-8 字节数**，不是字符数 | 已对上游源码核实 |
| 超限行为 | 自动由 UDP 回退 TCP（4 字节大端长度前缀）。**legacy 下这条 TCP 就是 17879；加密数据面下走加密信道，17879 已退役**（§15.5） | 本项目实测 |

实测样本（原型 Agent 屏同款内容）：

| 样本 | 字节 |
|---|---|
| 单条 `agent-event`（完整 UUID + 中文） | 281 B |
| 同上，缩写 id | 218 B |
| 批量 K=1 | 211 B |
| 批量 K=2 | 280 B |
| K=3 / K=4 / K=5 | 349 / 418 / 487 B |

拟合：`bytes ≈ 142 + 69·K`（K ≥ 1，缩写 id 前提）。

据此定批量上限：

| 通道 | 公式上限 | **本规范取值** | 余量 |
|---|---|---|---|
| UDP 17878 | K ≤ 9（763 B） | **K = 5** | 约 1/3，留给真实 body 变长 |
| TCP（legacy 17879 / 加密信道） | K ≤ 57（4075 B） | **K = 50** | 同上 |

> 这些数字来自**单一样本拟合**，不构成上界证明。真实事件的 `body` 可任意长。
> 因此 §11 的 golden budget 用例必须用**最坏样本**（最长 `body`、最长 `summary`）跑，而不是用上面的样本。

### 7.1 群文本在 TCP 上的上限从 4096 抬到 32 KiB（`GROUP_TEXT_TCP_LIMIT`）

| 通道 | 旧上限 | **新上限** | 说明 |
|---|---|---|---|
| UDP 17878 | 800 B | 800 B（不变） | 防 IP 分片，仍按调用方给的 800 卡死 |
| TCP / 链路（legacy 17879 或加密信道） | 4096 B | **32 KiB** | 与 `agent-event.body` 同一档思路（那边早就放宽到 64 KiB） |
| 单聊 `kind:"text"` | 4096 B | 4096 B（不变） | 用户手打的字，4096 足够，不跟着放大攻击面 |

**为什么必须抬（真机数据，不是推测）**：`TEXT_TCP_LIMIT = 4096` 是 UDP 时代的产物
（UDP 800 防分片，TCP 翻 5 倍而已），但 agent 的长回复动辄 4000+ 字节。实测桌面端库里
**140 条群消息**超过 4096 字节（最大 9902 字节）。接收侧一律
`utf8ByteLength(text) > textLimit` → `bad-payload` 拒收，而**发送侧看不到这件事**：
它只看到「没等到 ACK」，于是继续留在队列里重试。

反证很干净：手机侧**没有任何一条**超过 4096 字节，最大一条恰好 **3970 字节**。
不是「偶尔丢」，是「到 4096 就整齐地断掉」。用户明确问的那条「全部完成。」
（2530 字 / **4239 字节**）只超了 143 字节。

**拒收 ≠ 立刻丢：它会先变成「队列里的一条待发」**（这正是这条缺陷难查的地方）。
真机上量到的完整形态：红米上有三条 >4096 的群消息，信封 `ts` 是 18:35 / 18:38 / 19:03，
而**落库时刻全是 19:57:06** —— 它们是红米换上新构建之后，被发送侧**补发**过去的。
所以「用户当时没收到」与「库里最终有这条」**同时成立**，只看信封时间戳会把结论读反。
（对照：红米当时的旧构建本身确实按 4096 拒收 —— 它的 `TcpFrames.decodeObject` 传的是
`4096`，`CodecMsg.validateMsg` 拿 `textLimit` 比较。）

> 补发的另一半是**旧发送端的队列重放**：它用 `Codec.decode`（UDP 那套）读落盘信封，
> 于是一条 4239 字节的群消息在重放时被判成坏帧、紧接着 `queueStore.remove` ——
> 那条才是**真的没了**。两条一起改完，长消息才既收得下、又补得回。

**为什么是 32 KiB 而不是 65536**：一帧的硬上限是 64 KiB（`Link.MAX_FRAME_BYTES`），
而群文本还可以同时带 §6.12 的 `card`（`Limits.CARD_BYTES`，24 KiB）—— 正文必须先给它们留出余量。

**两条配套纪律**（缺一条就还会静默丢）：

1. **发送侧截断**（`NodeOutbound.clampGroupText`）：让「发送侧永远不产出注定被拒的帧」
   成为不变量，而不是「希望 agent 别写太长」。
2. **队列重放按 TCP 上限解码**（`Messenger.flushQueue` / `requeue`）：队列里存的是
   *已经发过一次*的信封，重放走链路/TCP，不是数据报。原来用 `Codec.decode`（UDP 那套）
   读它，会把长群消息判成坏帧然后 `queueStore.remove` —— 比「发不出去」更糟：**它被删了**。

> 兼容性：旧接收端仍按 4096 卡，长消息照样收不到 —— 与改动前一样，不是新退化。
> 两端需同版本。

### 7.2 `avatar` 的 `op` 键与 `data` 预算

两条都是**发送侧自己能保证的事**，不改任何取值域，所以不需要两端同版本。

**① `op` 必须上线**。`AvatarGet/Data/Miss` 三个类型的 `op` 都是「带默认值的参数」，
而 `wireJson` 是 `encodeDefaults = false` —— 不特别处理时 `op` 会因「等于默认值」被整键省略，
线上只剩 `{hash}` / `{hash,data}`，而接收侧 `validateAvatar` 第一句就是
`o["op"] ?: return false`。也就是说三条 `avatar` 帧**全部**会被判 `bad-payload` 整帧丢弃。
现在三个类型都标了 `@EncodeDefault`，判据是 `AvatarPayloadOpKeyTest`
（「自家的 builder 造出来的载荷，自家的校验认不认」——两端唯一共享的那份契约）。

**② `data` 的预算 = 整帧上限 − 信封余量**（`Limits.AVATAR_DATA_B64` = 64 KiB − 1 KiB = 64512 字符）。
旧值是 `65536`，与整帧硬上限**同值** ⇒ 「字段合法」等于「信封必然超帧」。Base64 全是 ASCII、
JSON 里一字符一字节且不转义，所以可以按字符数直接算预算。发送侧超限**不发**（改发 `miss`），
接收侧超限**拒收**，两侧读同一个常量。

---

## 8. 控制面与插件对齐

`agentNode` 的 HTTP 控制面需要两处明确化：

### 8.1 `POST /v1/send` 扩 kind，而非新增编解码

`kind` 增加 `agent-event` / `agent-approval` / `agent-cancel` 等取值；**沿用同一套 JSON over HTTP**。
不引入二进制通道，不引入第二套 codec。

> 注：P0 验收命令 `curl -X POST localhost:8788/v1/send -d '{"to":"电脑IP","text":"hi"}'`
> **缺少 `kind` 字段**，与协议的正式 schema 不一致。实现时以本节 schema 为准，并同步修正验收命令。

### 8.2 `GET /v1/inbox` 引入 cursor，与 `since` 并存

`since=<ts>` 是**时间戳**语义；`agent-event.cursor` 是**事件流游标**语义。两者混用会产生"同 ts 多事件丢失"或重复投递。

- 保留 `?since=<ts>`（老用法不变）
- 新增 `?cursor=<int>`（事件流续读）
- 两者互斥；同时出现返回 400

### 8.3 宿主 agent 插件

插件继续是 **JSON HTTP 客户端**：不实现发现、编解码、ACK、文件分片。
它做的是把宿主 agent 的会话事件翻译成 `agent-event`，把审批翻译成 `agent-approval`，
并在**能力不匹配时**（§10）拒绝发送而不是静默丢弃。

---

## 9. 存储模型

**明确禁止**把 agent 事件写进 `messages` 表：

- 会污染 IM 本地单调递增的 `messages.seq`
- 会污染未读计数与按日期分组
- 游标语义与 `dedup(msg_id, peer_id)` 完全不同

新增三张表（SQLDelight，需写 migration）：

```sql
CREATE TABLE agent_sessions (
  node_id   TEXT NOT NULL,
  session_id TEXT NOT NULL,
  alias TEXT, agent_kind TEXT, state TEXT, title TEXT, started_at INTEGER,
  PRIMARY KEY (node_id, session_id)
);

CREATE TABLE agent_events (
  node_id TEXT NOT NULL, session_id TEXT NOT NULL, cursor INTEGER NOT NULL,
  ts INTEGER NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL,
  PRIMARY KEY (node_id, session_id, cursor)
);

CREATE TABLE agent_approvals (
  id TEXT PRIMARY KEY, node_id TEXT NOT NULL, session_id TEXT NOT NULL,
  tool TEXT, summary TEXT, expires_at INTEGER NOT NULL, state TEXT NOT NULL
);
```

- 原 7 张表（`peers`/`conversations`/`messages`/`dedup`/`send_queue`/`transfers`/`groups`）保持不变。
- 「人话通知落进会话」是**显式的转换动作**（`agent-event` → 一条 `messages` 行），不是自动副作用。

---

## 10. 降级原则与文案

| 情形 | 判定 | UI 文案方向 |
|---|---|---|
| 对方未声明 `agn1` | **降级**（不是失败） | "对方版本不支持 Agent 会话，已改为普通消息送达" |
| 草稿超 800 B | 透明 | 沿用现有"将自动改走 TCP"提示（原型已实现） |
| 审批 / 取消**无法送达** | **未送达** | 必须显示"未送达"，**禁止**显示"已送达"或任何成功暗示 |
| 结果待确认 | 未确认 | "待确认"优于"已送达" |

判定原则：**能力声明保守，文案更保守。** 任何一个"已送达"都必须有真实回执
（`agent-ack`、或 `send_queue` 确认入队）支撑。

---

## 11. Golden Vector 护栏

位置（**以实际实现为准**）：`core/src/commonTest/kotlin/app/relay/core/protocol/`
下的两个 Kotlin 文件 —— `GoldenVectorsData.kt` 存向量本身，`GoldenVectorTest.kt` 跑断言。
向量是 Kotlin 源码里的字符串常量，不是 `resources/golden/NN-<type>.json` 那种外部文件；
这样它们参与编译期检查、也不需要额外的资源加载路径。

向量分三组，**全部通过**才允许注册新的 Kotlin message type：

| 组 | 条数 | 来源 | 断言 |
|---|---|---|---|
| `GOLDEN_VECTORS` | 14 | TypeScript 参考实现（teahouse 0.61.1）生成，**不要手改** | parity：同一信封两侧逐字节相同；`known` / `decodes` / `reason` 与 TS 结论一致 |
| `OLD_NODE_EXTENSION_VERDICTS` | 2 | 同一次生成的字节，但记的是**老节点**对 `agent-session`/`agent-event` 的结论 | accept：老解码器返回 `known=false`、**不抛错**（对应 §1 的 `codec.ts:517` + `messenger.ts:159`），同时断言本端现在会**拒收**这两个老形状（§5 白名单生效） |
| `EXTENSION_VECTORS` | 5 | 本仓维护（TS 侧生成不出来） | 收发形状逐字节 + 反例（多一个键、错类型）+ 一条**仍未实现**的类型（`agent-queue`）继续守未知类型契约 |

budget 类断言（最坏样本落在 UDP 800 / TCP 4096 内）在
`AgentFramesTest.kt` 的 `aTypicalEventFitsInOneUdpDatagram` / `aMaxSummaryEventMustGoOverTcp` /
`bodyIsBoundedByTheChannelNotByAFieldLimit` 三条用例里。

**群文本是另一条预算**（§7.1）：`CodecTest.groupTextOverTheOldTcpLimitNowDecodes` /
`groupTextOverTheNewLimitIsStillRejected` / `directTextKeepsTheTcpLimit` 三条钉住
「TCP 放宽到 32 KiB、UDP 仍 800、单聊不跟着放宽」；
`GroupTextClampTest` 另外钉住发送侧截断与「正文 + 思考仍在 64 KiB 整帧内」。

保留既有的"意外序列化字段"golden 覆盖（即 `group-text` 多出 `type` 键的失败用例），
它是 §2 铁律一的活体守卫。

---

## 12. 反模式清单

| 反模式 | 为什么错 |
|---|---|
| 往 `Envelope` 加 `projectId` / `sessionId` | `hasOnlyKeys` 整帧丢弃 |
| 把长期 agent JSON 塞进 `group-text` | 污染 IM 序列与补发队列，无游标语义 |
| 复用 `file-msg.ctl` 表达任务取消 | 那是文件领取语义 |
| `agentNode` 里写第二套 codec | 双实现必然漂移 |
| 未声明 caps 就发 `agent-*` | 老节点静默吞帧，用户零感知 |
| 无回执却显示"已送达" | 违反 §10 |
| agent 事件写入 `messages` 表 | 污染 seq / 未读 / 日期分组 |

---

## 13. 文件夹传输扩展与自定义头像（av1）

### 13.1 文件夹传输扩展（Folder Transfer）

为兼容桌面端与移动端的文件交互，当用户通过文件夹选择器发送目录时：
1. **信封载荷**：在既有 `file-ctl offer` 帧增加可选字段 `isFolder: Boolean? = null`（默认省略）。
2. **元数据**：
   - `rootName`：根目录名称（或多文件聚合名 `${basename(paths[0])} 等 ${fileCount} 个文件`）；
   - `fileCount`：包含的条目总数；
   - `files` 数组中每项包含相对路径 `path` 及 `isDir: Boolean?`，目录条目 `size` 记为 0；
   - 所有入站 `path` 必须经过 `sanitizeRelativePath` 净化，杜绝路径穿越。
3. **落盘规则**：
   - 接收侧自动归档在：`{下载根目录}/{上传者显示名}/` 子目录下，保持内部相对层级；
   - 界面展现为单张聚合卡片，不展开完整子树，目录条目大小显示 `—`。

### 13.2 自定义头像能力（av1）

1. **能力声明**：节点在 Profile `caps` 中声明 `av1`（`MsgTypes.CAP_AVATAR`）。
2. **协议报文**：
   - 请求头像：`{ "type": "avatar", "payload": { "op": "get", "hash": "<sha256>" } }`（UDP 可靠帧，回送 ACK）；
   - 响应数据：`{ "type": "avatar", "payload": { "op": "data", "hash": "<sha256>", "data": "<base64_webp>" } }`；
     - 图片规范：WebP 编码，尺寸 ≤ 192×192，字节数 ≤ 32 KiB；
     - 接收侧比对 SHA-256 哈希值无误后落盘持久化缓存；
   - 响应未命中：`{ "type": "avatar", "payload": { "op": "miss", "hash": "<sha256>" } }`。
3. **架构处置**：
   - `AVATAR` 正式移入 `MsgTypes.HANDLED`，提供跨平台完整支持。

---

## 附录：类型索引

「协议层」= 进了 `MsgTypes.KNOWN`、`Codec` 有白名单校验、golden 向量覆盖；
「接收接线」= 控制器分派 + 界面显示（移动端还包含声明对应 cap）；「发送接线」= 本端有发出入口。

| type | cap | 字节量级 | 老节点行为 | 协议层 | 接收接线 | 发送接线 |
|---|---|---|---|---|---|---|
| `agent-session` | `agn1` | ~250 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-event` | `agn1` | ~210 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-queue` | `agq1` | ~230 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-run` | `agq1` | ~200 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-approval` | `agq1` | ~280 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-cancel` | `agq1` | ~170 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-artifact` | `agn1`（校验增量 `agf1`） | ~240 B（带 agf1 两键最坏 ~530 B） | 静默丢弃 | ✅ | ✅（收元数据） | ✅ |
| `agent-ack` | `agq1` | ~150 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-workspace` | `aws1` | ~300 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-grant-request` | `agr1` | ~180 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-grant` | `agr1` | ~180 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-grant-list` | `agr1` | ~200 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-session-page` | `agp1` | ~180 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-tool-rules-request` | `atr1` | ~130 B（读）/ ~200 B（撤） | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-tool-rules-list` | `atr1` | ~250 B + 行×~120 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-invoke` | `agi1` | ~200 B + prompt | 静默丢弃 | ✅ | ✅ | ✅ |
| `agent-invoke-result` | `agi1` | ~150 B（+ 卡片 ≤24 KiB） | 静默丢弃 | ✅ | ✅ | ✅ |
| `avatar` | `av1` | ~100 B~32 KB | 静默丢弃 | ✅ | ✅ | ✅ |
| `recovery-req` | —（pin 认证） | ~80 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `recovery-data` | —（pin 认证） | ≤24 KiB/批 | 静默丢弃 | ✅ | ✅ | ✅ |
| `stream-sub` | —（探测窗） | ~120 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `stream-chunk` | —（探测窗） | ≤32 KiB/批 | 静默丢弃 | ✅ | ✅ | ✅ |
| `stream-cancel` | —（探测窗） | ~110 B | 静默丢弃 | ✅ | ✅ | ✅ |
| `quest-sync-req` | —（探测窗） | ≤1 KiB | 静默丢弃 | ✅ | ✅ | ✅ |
| `quest-sync-resp` | —（探测窗） | ≤32 KiB/页 | 静默丢弃 | ✅ | ✅ | ✅ |

---

## 14. Phase 2.0 协议规范增补

### 14.1 远场通信与智能候选池（IPv6 + SPKI Pinning）
1. **URI 规范**：`relay://[2001:...]:17878?pin=sha256:...&cands=...`
2. **地址识别**：纯 Kotlin 位运算严格过滤 IPv6 GUA（全球单播 `2000::/3`），坚决剔除 Link-Local（`fe80::/10`）。
3. **安全锁定**：支持基于自签 ECDSA P-256 证书的公钥指纹恒定时间比对，杜绝中间人劫持。

### 14.2 思考流增量与计时解耦
1. **载荷解耦**：思考过程增量通过 `thought_delta` 独立派发，正文回答增量通过 `token_delta` 派发。
2. **界面折叠**：手机端通过 `ThinkingBlock` 展示耗时并支持聚合折叠。

### 14.3 人机回环审批流（HITL）
1. **三级风险**：`agent-approval` 载荷扩展 `riskLevel`（L1 只读、L2 修改、L3 高危）。
   取值域单源 = 协议内 `AgentRiskLevels`（值外整帧拒收）；驱动默认档与 UI 确认判定都引用它。
2. **Diff 详情**：`agent-approval` 载荷扩展 `diff` 字段，用于移动端展示待修改代码或入参差异；
   上限 `Limits.AGENT_DIFF` = 16 KiB（信封数学：16 KiB + 包装 < 64 KiB 整帧硬上限；超限**拒绝不截断**，
   更长的差异走文件产物信道）。
3. **5分钟超时保护**：审批挂起超过 300 秒无响应自动转为 `expired` 并在宿主端安全截断。

### 14.4 工作区感知与会话分段
1. **工作区扩展**：`agent-session` 扩展 `gitBranch` 与 `segmentId`（追加在尾键，可选）。
   两键都在 `CodecAgent.AGENT_SESSION_EXPECTED_KEYS` 里，长度上限分别为 `Limits.AGENT_GIT_BRANCH = 200`
   与 `Limits.AGENT_SEGMENT_ID = 64`（与 `strOrNull` 同口径的 UTF-16 码元数，空串/超长整帧拒）。
   值由宿主经控制面 `/v1/agent/session` 或 `/v1/agent/hook/session` 请求体透传，缺键不猜。
   **两端同版本发布**才能端到端生效：旧接收端在未知键预算内不会整帧拒收，但会忽略这两键。
2. **分段重置**：切换工作区或会话分段时，宿主物理重置 Prompt 上下文，移动端保留完整滚动历史。

### 14.5 群聊多 Agent 协同（Chief Pattern）
1. **虚拟群成员**：`GroupMeta` 扩展 `virtualAgents: List<VirtualAgentMember>`（**当前形态**：`agentId`/`hostNodeId`/`name`/`entityType`/`teamMembers`/`allowedWorkspaces`/`defaultWsId`；`wsId`/`role` 已退场；**本机绝对路径不进协议**，只广播 wsId 与标题）。
   - **收端校验与发送侧预算**（团队创建方案 P0-0.3）：`validateGroup` 对 `virtualAgents` 做**形状/条数/逐字段长度/组员预算**校验，越界拒绝整帧（bad-payload）——坏条目不再走解码侧 `mapNotNull` 静默消失。三条刻意的不加严与 group 帧既有裁决同源：不加字段白名单；`entityType` 未知取值不拒帧（展示字段非动作指令，消费方按 core `EntityTypes.normalized` 归一到 `single`）；`allowedWorkspaces` 只校验键与长度。新增预算常量（单一定义在 `Limits`）：`TEAM_ROLE=32`、`TEAM_MEMBERS_MAX=8`、`GROUP_MAX_VIRTUAL_AGENTS=48`、`GROUP_MAX_TEAM_MEMBERS_TOTAL=64`；同一 `(hostNodeId, agentId)` 至多一条团队。发送侧 `CodecGroup.validateGroupMeta`（编码后走同一判据）——**发送侧不产出注定被拒的帧**。
   - **团队编制的生产者**（P0-1）：`handleSetGroupTeamDeclaration`（定位键 `(groupId, defaultWsId)`，本机主权；roster null/空 = 关闭团队）与工作区授权共用提交收口 `commitGroupMetaUpdate`（发送侧预算自检 → 落库 → need 游标登记 → 广播前经 `groupMetaWithNicks` 重建并回填团队字段）。保存时同一 agent 的其它席位一律清成单兵（一 agent 每群最多一个团队，收端校验兜底）。`entityType` 的取值域单一定义在 core `EntityTypes`（agentNode 的 `PluginRegistration.TYPE_*` 引用它）。
   - **团队执行（v2，`team-execution-final-plan.md`）**：group 帧**无新增键**——组员名
     （ASCII slug）成为宿主本地可路由的 `@` token，不是协议字段；执行配置（driver/model）
     只存席位宿主本地 `team-execution.json`，不进群帧。旧发送端发 `@组员` 纯文本时，
     新宿主仍能从群元数据解析执行；新发送端 + 旧宿主不执行（如实降级）。
   - **合并语义变更**（P0-0.2，**兼容性代价必须写清**）   - **合并语义变更**（P0-0.2，**兼容性代价必须写清**）：`GroupMerge` 新增「宿主自声明主权」分支——普通成员只改写 `hostNodeId == updatedBy` 的声明（除 `virtualAgents` 外其余字段与本地完全一致；外来声明按规范形多重集合比较，增删改都不行）可通过收端权限矩阵。**旧版本节点没有这条分支，仍会拒收成员发起的 rev+1**：团队声明的可见性依赖组内成员版本一致；混合版本窗口内编辑者需是群主/管理员，或等对方升级。这是**语义变更**不是新增字段，不适用「可选键零风险」口径；另有一条已知混合版本行为——旧版本管理员改群资料时会重编码出不含这两个字段的整份元数据，团队声明被静默清空（现状如此，非本次引入）。
2. **精确路由**：群聊内遵循 `@Agent` 唤醒或 Chief 编排，未被唤醒时不消耗 Token。
3. **工作态广播**：群内通过 `GroupProgress` 广播当前正在执行的任务状态。

---

## 14. 身份恢复 L2（`recovery-req` / `recovery-data`）

> 来源：身份与数据恢复方案 §6.3（Q5 / Q11 裁决）。两端的**协议**层在 `MsgTypes.KNOWN`，
> 但**没有 cap 协商**——能力由 TLS pin 认证隐式表达：恢复方持有旧身份（pin 不变）才有资格
> 发起，对端认 pin 不认 cap。

| type | 方向 | 载荷（严格白名单） | 字节量级 | 老节点行为 |
|---|---|---|---|---|
| `recovery-req` | 恢复方 → 持有副本的对端 | `{}`（空对象） | ~80 B | 静默丢弃（未知类型） |
| `recovery-data` | 持有副本的对端 → 恢复方 | `batch`(≥0) + `more`(bool) + `messages`(消息实体数组) | 每批 ≤ 24 KiB | 静默丢弃（未知类型） |

三条投递纪律（全部是裁决，不是实现偏好）：

1. **fire-and-forget + 不入队**（Q5）：`recovery-req` 走「可靠但不排队」的 ACK 窗口——
   ACK 不到 = 对端是旧版（把未知类型静默丢掉）或离线，放弃；`recovery-data` 走
   不可靠 TCP，重复帧由接收侧去重表挡住。**严禁进离线补发队列**：恢复方版本落后时，
   队列重试会把请求变成第 7 种「没收到」。
2. **全量重发 + id 幂等合并**（Q11）：消息 id 无序、时间戳有时钟偏差，首版不做水位增量；
   接收侧按消息 id 合并（已有去重机制），批内 `peerId` 与请求方会话键对不上的条目丢弃。
3. **单批字节预算**：每批实体序列化总量 ≤ 24 KiB（64 KiB 整帧硬上限内的保守值），
   发送侧切批；批间 100 ms 节流。

历史数据**只走应用层消息实体**，不存在裸库文件传输（SQLite schema 版本错位与
FTS 索引崩毁，方案 §5.6）。


---

## 15. 加密数据面（luciola）：两个档案键、两个能力位、两块二进制帧族、一条控制帧

消息与文件的**字节**不再只有「Envelope + 明文 TCP」一条路。加密数据面把这件事拆成四件必须一起读的东西：档案键（§15.1）说明端口在哪、能力位（§15.2）说明对方认不认、线格式（§15.3）说明字节长什么样、控制帧（§15.4）说明陌生端怎么自证。缺任何一条，得到的都是「一端在推、一端在等」—— 两侧各自看起来都正常。

### 15.1 两个可选 Profile 键：`luciolaPort` / `screenPort`

| 键 | 语义 | 缺省 |
|---|---|---|
| `luciolaPort` | 本机**加密信道**（消息与文件字节）的 TCP 监听端口。对端按这个端口发送，**不要**拿发现层上报的端口去拨 —— 发现端口可能是引擎的临时端口，与信道端口不是一回事 | `null` = 本节点不提供这条数据面 |
| `screenPort` | 本机**投屏画面独立加密会话**的监听端口。为什么不复用 `luciolaPort`：信道层一次 `listen` 只接一条会话，消息/文件那条已经把它占住，画面要另开一条才谈得上「投屏不挤占消息与文件」 | `null` = 本节点没有画面信道，对端继续走 legacy |

**取值与校验**：两个键都是整数、**1..65535**。

- 信封里的 `profile` 由 `validateProfile` 逐字段校验（缺键跳过、显式 `null` 判非法）。
- 发现层解码 `peer.extra`（native 引擎给的原始 JSON）**不经过** `validateProfile`，所以消费端另有一道范围护栏。理由：越界端口不会被拒，而是原样进 registry、再被端口类型静默截断成另一个端口 —— 表现是「发不出去，也没有任何错误」。
- 这是**拨号目标**，不是展示字段：校验缺失的症状在本仓属于最贵的那一类（发送侧成功、接收侧什么都没有）。

**兼容性**：可选键，老端不认（`validateProfile` 是逐字段校验、不是整帧白名单），读了会忽略、不会整帧拒收；`null` 就是老版本的行为，一字不变。

### 15.2 两个能力位：`fch1` / `scr1`

| 键 | 说的是什么 | 走新数据面的条件 | 不满足时 |
|---|---|---|---|
| `fch1` | 文件**字节**能从加密信道推给我（不是「能不能收文件」，那是既有 `file-msg` 的事） | **双方**都声明 | 继续 legacy：接收侧拨 17879/17881 拉取 |
| `scr1` | 投屏**画面**能经一条独立加密会话推给我（不是「能不能投屏」，那是 `rv1`/`rvs1` 的事） | **双方**都声明 **且** 对端档案里有 `screenPort`（且 1..65535） | 继续 legacy：17879 明文 / 17882 跨网 TLS |

- **不对称能力位就是灰度开关**：只有一方认这条数据面时，协商必然不通过、整体退回 legacy。于是「一端升级、另一端没升级」不会出现「发送端推、收端等」—— 那正是这条能力位存在的唯一理由。
- 声明必须**如实**：只有数据面真的起来（信道可用 / 画面监听真的绑上）才能把对应的位放进 caps。声明了却收不了，对端会一直推或一直等握手，而两侧都看不到错误。
- 与 `fd1` 的区别：`fd1` 管「要不要弹接收确认」，`fch1` 管「字节走哪条路」。混用会让老端收到它读不懂的字节帧。
- 两个键**不进** `MsgTypes.KNOWN`：caps 是字符串数组，加键零成本；它们不是信封类型。

### 15.3 两块二进制帧族（不是 Envelope）

文件字节以**裸帧**走加密信道，不做 base64、也不套 `Envelope`（身份与信任由信道握手负责，帧本身不认证）。选二进制而不是 JSON 的理由是膨胀：base64 多 33%，JSON 再叠一层。

```text
块帧   TDCH | ver u8 | tidLen u16 | tid | offset u64 | len u32 | payload
确认帧 TDCA | ver u8 | tidLen u16 | tid      | ackedUpTo u64
```

| 常量 | 值 | 含义 |
|---|---|---|
| `MAX_PAYLOAD_BYTES` | **256 KiB** | **一块**的载荷上限（不是一条消息、也不是一整次传输） |
| `MAX_TID_BYTES` | 128 | 传输 id 的字节上限 |
| `chunkSize` 默认 | 64 KiB | 每块多大 |
| `windowChunks` 默认 | 32 块 | 未确认在途的窗口 |

- **确认是连续前缀**：`ackedUpTo` 一旦前进就代表「这之前的字节都到了」。发送侧超时从 `ackedUpTo` 整窗重传，接收侧按 `offset` 写 —— 重传天然幂等。
- 两块帧的 magic 不同（`TDCH` / `TDCA`），画面数据面用的是另一条信道实例、另一套判据；一条信道上的帧不会被另一条误认。
- ⚠️ **两套上限不要混成一个**：`AGENTS.md` §2.2 的 UDP 800 B / TCP 4096 B / 群文本 32 KiB / 卡片 24 KiB（`CARD_BYTES`）/ agent-event 64 KiB / 整帧 64 KiB 是**应用层信封**的预算（一条消息能有多长）；256 KiB 是**信道内一块二进制帧**的上限（一次搬运多少字节）。前者既不约束后者，后者也不放宽前者。

### 15.4 传输层控制帧 `TLPAIR1`（配对自证）

luciola 的入站回调只报**对端指纹**，不报公钥；而信任账本要公钥。所以「扫码配对的设备如何自证」需要一条**传输层控制帧**：

```text
TLPAIR1{"nodeId":"…","pk":"<base64 32B>","secret":"<base64>","name":"可选"}   → 请求
TLPAIR1{"ok":true|false,"reason":"…"}                                        → 应答
```

**三条准入判据，缺一不可**：

1. 帧里公钥的指纹 **==** 这条会话握手出来的指纹（防冒名：不能让 A 拿着 B 的公钥来配对）；
2. 帧里的配对密钥与本机二维码里那段做**常量时间**相等比较（证明对方真的扫过码，而不是撞上来的）；
3. **落信任成功**。落盘失败按拒绝处理 —— 否则重启后它就消失了，对端以为配对成功。

任一条不过：先回拒绝帧（带原因）**再**断开。顺序不能反 —— 立刻断开会把排队中的拒绝帧丢掉，对端只能看到「超时」，而超时无法诊断。

- **窗口**：陌生入站会话等配对帧的上限默认 **30 秒**（`pendingPairingTimeoutMs`）。窗口内它**一帧业务数据都不许进应用层**，超时即断开 —— 否则一条陌生连接就能把一次只接一条的 accept 循环占死。
- **不进 Messenger**：控制帧在传输层被分流。`Envelope` 解码会把它整条判成坏帧，所以它既不进消息流、也不需要进任何白名单；App 层看不到它，聊天记录里也不会多出一条。
- **配对密钥不进发现广播**：它只随二维码出去，重启后仍有效；换掉它等于强制所有已扫码设备重新配对。

### 15.5 legacy 三个监听口的退役

| 端口 | legacy 用途 | 加密数据面开启后 |
|---|---|---|
| 17879 | 明文 TCP 帧（长文本、文件状态机与拉取、投屏首帧） | **不创建监听** |
| 17881 | 跨网文件 | **不创建监听** |
| 17882 | 跨网投屏 | **不创建监听** |

- 消息与文件统一走 `luciolaPort` 那条加密信道；画面另开一条独立会话（端口在领域层取 `udpPort + 10`，刻意避开上面三个）。
- **legacy 模式下一字不变**：开关关着时，17879/17881/17882 与 legacy 发现照旧。所以凡写「走 17879」的地方，都应读成「**legacy 模式下**走 17879」。
- **老对端的表现是「发现不到」，不是「静默丢消息」**：数据面开着时 legacy 发现不启动，未升级的老客户端与本机互相发现不到 —— 节点表里没有它，也就没有「发送」这件事。回退路径只有一条：关掉开关并**重启节点**，或让那台设备升级到同一版本。


## quest-dispatch / quest-notice（主支线便签跨设备派发，Phase 2）

两个本仓自有帧型（不在上游 0.61.1 的 KNOWN_TYPES 内——旧节点按 `known=false`
静默忽略，发端便签如实留存，优雅降级）：

| 帧 | 类型 | 键（白名单） | 预算 | 语义 |
|---|---|---|---|---|
| 便签派发 | `quest-dispatch` | `clientToken`(≤ID) / `prompt`(≤通道预算) | 随通道（TCP 4096） | 机主助理便签 → 执行端；幂等键 = clientToken。**投递语义 = fail-closed-no-queue**（离线便签如实留存，不走离线队列重试） |
| 轻量通知 | `quest-notice` | questId/title/status/summary/convId/rev 必填；clientToken/questionText/questionKind/diffStats/patchSha256 可选 | ≤650 B（clamper 保证） | 执行端 → 派单端，便签按 clientToken 原地翻面 |

**能力协商不进广播 caps**（桌面档 16/16 满额，D-018 同款）：两端以
`RelaySettings.questPairNodes`（对称配对清单，空 = 双向 fail-closed）显式承担——
发端只发给名单内的对端，收端只收名单内的发端（发端不在名单 = 回 FAILED 通知，
派单端便签翻面成失败卡，绝不静默）。`status` 取值域 = QuestStatus 枚举名
（CodecQuest 校验，§3 第 7 种的收口）。