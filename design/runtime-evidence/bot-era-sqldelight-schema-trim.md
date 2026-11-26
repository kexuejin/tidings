# bot 化时代 SQLDelight 表裁剪：判断裁定 + 影响清单 + 目标 schema

> 工作树：`refactor/ra-orch`（HEAD `e5cc12d38e825e12b8f4ee493f097f5f5e55fa76`）。
> 性质：**判断型增量（方案 + 清单 + 证据），未改任何生产 `.sq` / `.kt` / `.sqm`。**
> 前提：bot 化目标态（大脑归插件、平台只做 IM 底座 + 插件宿主）+ **全新项目假设**（不考虑迁移兼容，
> 目标 schema 直接改 `.sq`，不需要 `.sqm` / DROP 兼容）。
> 用户诉求原文口径：「根据新方案来确定 bot 后是不是都不需要」——本文件给出逐表裁定，不把问题问回去；
> 只在「既非纯大脑、也非纯玩法」的表上标 **需委托方确认** 并列出两种取舍后果。

---

## 0. 承重前提（已核实，不推翻）

| # | 前提 | 依据 |
|---|---|---|
| P1 | bot 化裁决：「agent 是 IM 里的 bot 角色，大脑归插件，平台只做 IM 底座 + 插件宿主」 | `docs/plans/BRAIN-TO-PLUGIN-FEASIBILITY.md:4,12`（im-agent-decouple 工作树的工作材料，已 gitignore） |
| P2 | AgentConsoleScreen / AutomationConsoleScreen / 智能体看板，bot 化后不再存在 | `docs/plans/2026-11-20-ui-design.md:152-153`；bot 入驻/详情/@bot/状态卡复用 IM + A2UI 卡片（同文件 `:143-150`） |
| P3 | 现在**不能删** `DesktopWorkerOrchestrator`：26 个消费点，自愈/台账/卡片补丁无插件接管 | `BRAIN-TO-PLUGIN-FEASIBILITY.md:16,155-174` |
| P4 | Quest 保留：主支线 LLD 是核心产品玩法（协议帧/状态机/幂等），不是 agent 大脑 | `docs/tenon-main-side-quest-detailed-spec-2026-11-14.md:1-5,36-98`；`QuestLedger` / `QuestSuspendedState` 保留 |
| P5 | 上一轮「删 4 张死表」结论被推翻：4 张 Agent 表是 PPE-1 **活表**（查询标签调用、三端工厂实例化） | `design/runtime-evidence/sqldelight-dead-tables-removal.md:5-10,30-45` |
| P6 | bot 身份与消息通道是平台基础能力，含 `VirtualAgentMember` / `AgentSenderId` / `bot-rpc` / `bot-stream` | `tools/platform-boundary-whitelist.json:43-47`；`design/runtime-evidence/2026-11-20-platform-boundary-gate.md:25` |

**表的实际数量口径**：任务书写「14 张」，磁盘真身是 **16 张物理表**（15 张普通表 + 1 张 FTS 虚表）。
上一轮证据的扫描清单也列了 15 张普通表（`sqldelight-dead-tables-removal.md:61-69`）。
本文件对 **全部 16 张** 逐张裁定，不因任务书的数量笔误漏掉任何一张。

---

## 1. 逐表裁定（16/16）

裁定三类：**①IM 底座必留** / **②bot 化后不需要（agent 大脑 + 编排调度）** / **③产品玩法保留**。
「可删」指**目标态 schema 里不再建表**，不等于「现在就能从当前工作树删掉」（见 §4 存活依赖、§6 诚实边界）。

### 1.1 ① IM 底座必留（3 张 + MessageEntity 字段级裁定）

| 表 | 裁定 | 理由（依据） |
|---|---|---|
| `MessageEntity`（`.sq:2-55`） | **必留** | 聊天消息真身，IM 底座（`whitelist.json:19-23` 存储/`:25-29` 会话消息流）。字段级见 §1.4。 |
| `MessageFts`（`:66-71`） | **必留** | 全文检索索引；`AGENTS.md §2.3` 的 21GB 库不变量、三条触发器（`:88-103`）都挂在它上面。注意手机端无 FTS，是既成事实，不是删除理由。 |
| `ConversationSummary`（`:202-208`） | **必留** | 会话列表不依赖「内存全量消息」的底座投影（`:198-201` 注释、`15.sqm`）；`selectAllConversationSummaries` 供会话列表。 |

### 1.2 ② bot 化后不需要（agent 大脑那套 8 张 + 编排调度 3 张）

| 表 | 裁定 | 理由（依据） | 删除前的存活依赖 |
|---|---|---|---|
| `AgentApprovalEntity`（`:482-494`） | **②可删** | PPE-1 审批处置账；bot 化后审批是 A2UI 卡上的按钮（`ui-design.md:150`），不是智能体看板的审批行；大脑台账归插件（`whitelist.json:64-66` 台账治理）。 | `RelayControllerAgentComponent:877/929/1178/1220/1288`（组件随看板下线一起删）。 |
| `AgentTaskEntity`（`:498-506`） | **②可删** | PPE-1 任务排队（`:501` 注释），属大脑「派活」。 | 组件 `:945/958/1302`。 |
| `AgentRunEntity`（`:511-519`） | **②可删** | PPE-1 运行态，属大脑「执行怎么干」。 | 组件 `:991/1055`。 |
| `AgentGrantEntity`（`:561-569`） | **②可删（谨慎）** | PPE-1 宿主授权状态镜像，供看板的授权对话框；bot 的群授权事实在 `GroupMeta.virtualAgents[].allowedWorkspaces`（协议事实，`:618-625`），不在本表。**注意** B 类 `GrantDecision` 是 bot 消息通道的**决策**模型（保留），但决策模型不读这张落库镜像。 | 若桌面侧仍以 `loadGrants()` 校验「bot 是否被授权进群」，需先把判据切到群元数据协议事实（**需委托方确认**见 §1.5）。 |
| `AgentEventEntity`（`:463-473`） | **②可删（有存活依赖，须先换源）** | agent 事件流台账，服务智能体看板与会话历史；bot 事件在目标态直接以消息 + A2UI 卡落 `MessageEntity`。 | **`AgentEventForwarder`（orchestration B 类，IM 消息路由，须保留）的 `backfillMissingGroupForwards` / `backfillMissingAgentEvents` 读 `state.agentEvents`（`:486/572`），其内存态由本表恢复（`RelayControllerAgentComponent:804`）。删表前必须裁决：把补发源迁到 `MessageEntity`（agent-ev- 行已是协议事实）或随转发器整体下线。见 §4.1。** |
| `AgentSessionEntity`（`:422-459`） | **②可删（有存活依赖，须先换源）** | PPE-1 agent 会话台账（标题/kind/工作区绑定），服务智能体看板。**它不是 bot 身份存储**（见 §3）。 | 同上转发器补发时的标题/kind（`:522-525`）；`ConversationProjections:76` / `RelayUiState:425` 的 `lastEventAt`（Agent 在位状态）；`InboxWorkspaceUnits:540/584`。会话归属的协议事实另在 `MessageEntity.agent_session_id`。 |
| `AgentWorkspaceEntity`（`:531-553`） | **②可删** | 宿主工作区注册表镜像，服务看板的「工作区列表」；**bot 入驻群与工作区绑定走 `GroupMeta.virtualAgents`**（`GroupDeclarationWritePath:399/456/618-625`），不依赖本表。 | 唯一残留展示耦合：`GroupDeclarationWritePath:624` 用 `agentWorkspaces[].wsTitle` 填 `allowedWorkspaces` 的标题；目标态改读 `GroupMeta` 里 `GroupWorkspaceInfo.title` 即可（`core/.../GroupMeta.kt` 已带该结构）。 |
| `AgentArtifactEntity`（`:572-584`） | **②可删** | 产物台账，服务「产物柜 / 最近产物」看板（`AgentArtifactsCabinetSection.kt`、`AgentLatestArtifactGuardTest`）。查 `ArtifactTransfer.kt` / `ArtifactDelivery.kt` / `ArtifactPipe.kt` **没有**对 `loadArtifacts/saveArtifact` 的依赖；产物投递走文件消息 `MessageEntity.file_json`。 | 删产物柜 UI 即可；无底层通道依赖。 |
| `BoardCardRev`（`:744-748`） | **②倾向删，但需委托方确认（边界项）** | 卡面 rev 单调台账。`BRAIN-TO-PLUGIN-FEASIBILITY.md:36` 把「卡片补丁 / 翻面 rev 单调」列为 A 类大脑；但 `.sq:739-743` 记载它是「重启后卡片停在旧状态」的**消息投递正确性**防线，与「转发去重账属 IM 底座幂等」的裁决（同文档 `:57`）同类。 | **两种后果**：(a) 视为 IM 消息序幂等 → **保留**（bot A2UI 状态卡照样要 rev 单调，删了会复现「卡面永远停在旧状态、宿主无失败日志」）；(b) 视为大脑 → 卡片语义与 rev 全归插件，宿主只留通用 A2UI 投影 → 跟着 `MessageStore.loadBoardCardRev/saveBoardCardRev`、`RelayControllerMessagesComponent:656/675/694`、`RelayControllerAgentCardActions:241/289` 一起删。**未裁决前不要删这张表。** |
| `SchedulerTaskState`（`:760-767`） | **②倾向删，但需委托方确认（边界项）** | 调度中枢「上次跑/下次跑」台账，`BRAIN...:37` 列为 A 类触发/调度。但插件 manifest 已有 `triggers` 字段（同文件 `:37` 原话「宿主侧调度器是否该留是边界争议点」）。 | (a) 插件自有调度接管 → 删；(b) 宿主仍需保证「合盖休眠后的 missed-fire 补偿」（`.sq:756-759`）→ 留作平台定时能力。 |
| `TriggerEvent`（`:784-797`） | **②倾向删，但需委托方确认（边界项）** | 触发事件队列（webhook 验签 ACK 后持久），`BRAIN...:37` 同属 A 类；`TriggerEventDrain` 的崩溃恢复/幂等键（`:776-783` 注释）是大脑台账语义。 | (a) 插件自带 ingress 队列 → 删；(b) 宿主仍承担 webhook ACK 的持久网关（`SchemaSelfHeal.kt` 记载缺表会让 ACK 路径转 `503 persist-failed`）→ 留。 |

### 1.3 ③ 产品玩法保留（2 张）

| 表 | 裁定 | 理由（依据） |
|---|---|---|
| `QuestSuspendedState`（`:837-844`） | **必留** | 主支线玩法 LLD 的挂起/超时 PAUSED 状态机（LLD §1 时序 `:68-79`，`QuestInterventionHub` 超时落库）；协议帧 + 状态机，不是 agent 大脑。 |
| `QuestLedger`（`:870-886`） | **必留** | QuestRunner 的持久注册表，重启后 in-flight 支线的 `confirmMerge` 与恢复扫描靠它（`:867-869` 注释）；LLD §1 全链路是核心产品玩法。 |

> 配套保留：`MessageEntity.quest_id` / `quest_rev` / `client_token`（`:49-54`）与
> `index_message_quest_id` / `index_message_client_token`（`:59-60`）是 Quest 玩法在消息上的投影，
> 随 Quest 一起保留。

### 1.4 MessageEntity 字段级裁定（关键：不要连字段一起删）

| 字段组 | 裁定 | 理由 |
|---|---|---|
| `id/conv_id/peer_id/sender_id/mine/text/timestamp/delivery/notice/notice_detail/file_json/screen_json/seq/client_token` | **必留** | 纯 IM 消息字段（client_token 兼作 Quest 幂等键）。 |
| `agent_session_id` / `agent_session_title`（`:20-30`） | **必留（bot 玩法字段，非大脑状态）** | 协议事实 `agentSessionId`/`agentSessionTitle` 随消息跨设备同步；聊天流「任务：xxx / 新会话」分段线靠 `sessionIdOf` 判。bot 化后 bot 任务仍有会话维度，删掉分段线会退化成「每条都是新会话」。 |
| `card_json` / `card_payload`（`:36-48`） | **必留（A2UI 卡片状态）** | bot 状态卡（进度/结果/审批按钮）= `ui-design.md:150` 明确保留的形态；`card_json` 首帧原文 + `card_payload` 原位刷新的两条语义被 `SqlDelightMessageStoreCardInPlaceTest` / `QuestCardRowFallbackTest` 钉住。 |
| `agent_state`（`:40-42`） | **必留（协议词表，单一真源）** | `agent-contract/entity-spec.json` 的 `Message.agentState`（domain=`messageAgentState`，Kotlin/TS/Rust 三栈 parity 由 `entitySpecParityGate` 守）；四态 accept/blocked/completed/failed 在协议层校验，宿主离线也回 `failed` 轻横幅（`AgentOfflineFeedbackTest`）。**这是 bot 消息字段，不是 agent 大脑状态。** |
| `quest_id` / `quest_rev` | **必留** | Quest 玩法投影（见 §1.3）。 |

### 1.5 标「需委托方确认」的三张表——两种取舍后果汇总

| 表 | 取舍 A | 取舍 B |
|---|---|---|
| `BoardCardRev` | 留：作为 IM 消息序幂等（bot A2UI 卡 rev 单调不丢）；代价是保留一个编排时代的表名与 3 处调用。 | 删：卡片语义/rev 全归插件；代价是宿主失去「重启后卡面不停在旧状态」的防线，插件必须自带跨重启 rev 台账，否则复现 `.sq:739-743` 的静默缺陷。 |
| `SchedulerTaskState` | 留：宿主承担 missed-fire 补偿；代价是平台含调度语义，与「大脑归插件」口径有张力。 | 删：插件 manifest 的 `triggers` + 插件自有调度；代价是合盖休眠后的触发窗口记忆归插件，插件不落地就等于没有定时任务。 |
| `TriggerEvent` | 留：宿主承担 webhook ACK 持久与崩溃恢复；代价是平台含 ingress 队列语义。 | 删：插件自带事件队列；代价是 webhook 侧 ACK 成功的 durability 由插件保证，宿主网关若仍回 200 而插件没落盘 → 「静默丢失」类缺陷。 |

---

## 2. 特别核实：AgentSessionEntity / AgentWorkspaceEntity / AgentArtifactEntity 是否属大脑

结论：**三张都属 PPE-1 的「agent 一等公民」 era 落库（②类），但「有 1-2 个查询标签引用」不等于「可以被上一轮那种死表逻辑删」**——
它们通过查询标签被真实读写，且各有存活依赖，必须按 §4 先换源。

| 表 | 引用实况（生产 `commonMain`） | 是否存 bot 身份 | 裁定 |
|---|---|---|---|
| `AgentSessionEntity` | `insertAgentSession` (`SqlDelightMessageStore.kt:692`)、`selectAllAgentSessions` (`:625`)、`selectAgentEventSessions`（事件侧 `:666`）；`RelayControllerAgentComponent:158/309/366/760/809` | **否**。bot 身份在 `GroupMeta.virtualAgents`（`core/.../GroupMeta.kt:60,198-199`，`whitelist.json:45`），会话归属在 `MessageEntity.agent_session_id`。 | ②可删（先给转发器 backfill 与在位投影换源）。 |
| `AgentWorkspaceEntity` | `insertAgentWorkspace` (`:844`)、`selectAllAgentWorkspaces` (`:793`)；组件 `:203/248/812` | **否**。bot 入驻群/工作区绑定是群元数据协议事实（`GroupDeclarationWritePath:399/456/618-625`）。 | ②可删（仅改一处 wsTitle 展示取值）。 |
| `AgentArtifactEntity` | `insertAgentArtifact` (`:919`)、`selectAllAgentArtifacts` (`:774`)；组件 `:809/1095` | **否**。bot 产物走 `MessageEntity.file_json` / A2UI 卡。 | ②可删（随产物柜 UI 下线）。 |

---

## 3. 关键核实：bot 身份与消息需要哪些持久化（不要误删 bot 底座）

**裁决：bot 身份/会话绑定不依赖任何一张 Agent* 表，删除 8 张 Agent 表不会删掉 bot 底座。**

| bot 能力 | 持久化落点（必留） | 是否在本轮裁剪范围 |
|---|---|---|
| bot 入驻群（identity + 团队字段） | 协议事实 `GroupMeta.virtualAgents`（`core/.../GroupMeta.kt:60,198-199,281-308`），随 `group.info` 广播，由群元数据 JSON store 持久化；`GroupDeclarationWritePath` 是统一写路径（`:399`）。 | **否，必留** |
| @bot / 身份单一来源 | `AgentSenderId` / `DeclaredAgentLookup` / `AgentIdentityMatch`（`core/.../protocol/`）；`AGENTS §2.4` 的 `agentSenderIdFor()` 铁律。 | **否，必留** |
| bot 消息通道（两条帧） | `bot-rpc` / `bot-stream`（`whitelist.json:45-46` 基础能力）；消息落 `MessageEntity`。 | **否，必留** |
| bot 状态卡（进度/结果/审批按钮） | `MessageEntity.card_json` / `card_payload` / `agent_state`（A2UI 渲染，`ui-design.md:150`）。 | **否，必留** |
| bot 的会话维度（「任务：xxx」分段线） | `MessageEntity.agent_session_id` / `agent_session_title`（协议事实，随消息跨端）。 | **否，必留** |
| bot 的群授权范围 | `VirtualAgentMember.allowedWorkspaces`（`GroupMeta.kt:378-379`，`GroupDeclarationWritePath:620-625`）。 | **否，必留** |
| **agent 大脑状态（可删）** | `AgentSession/Event/Approval/Task/Run/Workspace/Grant/Artifact` 的**本地镜像台账**：服务的对象是「智能体看板」（P2 已裁决下线），不是 bot 身份。 | **是，②类** |

> 这条区分是本轮的核心判断：**「bot 是群成员」的证据在群元数据里；「agent 是一等公民」的证据才在 Agent* 表里。**
> 前者是平台最小承载面（`whitelist.json:43-47`），后者是 P2 要下线的看板。两者同名叫 agent，但不是同一份事实。

**交叉印证（同批工作材料，im-agent-decouple 工作树）**：
- `docs/plans/FINAL-PLAN.md:23` 重述能力边界；`:108` 明确 S7 =「A2UI 卡片；删智能体控制台」。
- `docs/plans/2026-11-20-im-as-plugin-platform-architecture.md:166-171`：`StorageSeam` 给**插件私有存储**、
  `MessageSeam` 才「以 bot 身份发消息 / 产出 card」、`UiSeam` 发 A2UI —— 即 agent 大脑状态应落在插件私有存储，
  不是平台 SQLDelight 的 Agent* 表；`:179-184` 明确 A2UI 是**会话内卡片**（bot 在聊天流里表达自己），
  手机只有 A2UI，slot 只是桌面插件页面 —— 与 §1.4「card_* 必留、Agent* 可删」完全同向。
- 同文档 `:299`「热加载状态丢失 → 状态由 Seam 持久化，不由进程内存持有」进一步说明：
  大脑状态的持久化责任在插件侧，平台侧 8 张 Agent 镜像表没有存在必要。
- 同文档 `:120` 把「触发器（TriggerRegistry）」列为「已插件化/有接缝」，支持 §1.5 的 ② 倾向；
  但宿主侧调度器去留的边界争议（`BRAIN...:37`）仍未被任何材料裁决，故保持「需确认」。

---

## 4. 关联 Kotlin 代码影响清单

口径：文件行数来自工作树 `wc -l`；「可安全删」= 该功能随 P2 看板一起下线即可整块移除；
「破坏存活功能」= 仍有 B 类 IM 底座/协议事实消费点，删除前必须换源或明确一起下线。

### 4.1 破坏存活功能（先换源，不能跟表一起鲁莽删）

| 文件 / 符号 | 行数 | 存活依赖 | 换源动作 |
|---|---|---|---|
| `orchestration/.../AgentEventForwarder.kt` | 870 | **B 类 IM 消息路由，须保留**（`BRAIN...:45`）。`:486/:572` 的 backfill 读 `state.agentEvents`，由 `AgentEventEntity` 恢复。 | 把补发源迁到 `MessageEntity` 的 agent-ev- 行；或裁决「bot 事件不再需要群补发」后连 backfill 函数一起删（保留实时路由与去重）。 |
| `app/.../domain/RelayControllerAgentComponent.kt`（会话/事件恢复段 `:793-850`） | 1431（该段约 60） | 同上恢复入口 `loadSessions/loadEvents`。 | 随事件源切换；若整组件下线，须确认 backfill 已不依赖 `state.agentEvents`。 |
| `app/.../domain/SqlDelightMessageStore.kt` 的 `SqlDelightAgentStore`（`:611-950`） | 1259（该段约 340） | `MessageStore` 主体（消息 + FTS + Quest + 卡片）**必须保留**；只删 agent-store 那部分。 | 精删类与 `queries.*Agent*` 调用，勿误删 `insertMessage` / FTS 触发器语句 / Quest 查询。 |
| `MessageEntity` 的 `agent_session_id` / `agent_state` / `card_json` / `card_payload`（`RelayControllerMessagesComponent:656/675/694`，`SqlDelightMessageStore.kt:136-153`） | — | bot A2UI 卡 + entity-spec parity（`§1.4`）。 | **不删**。 |
| `BoardCardRev` 的 3 处调用（`RelayControllerMessagesComponent:656/675/694`、`RelayControllerAgentCardActions:241/289`、`MessageStore.kt:139-142`） | — | 卡片 rev 单调（§1.5 取舍 A）。 | 若裁决取舍 B，须由插件给 rev 台账；否则保留。 |
| `app/.../db/SchemaSelfHeal.kt` | — | 老宿主库缺 `BoardCardRev`/`TriggerEvent`/`SchedulerTaskState` 的补建清单（真机 202MB 库现场）。 | **新项目无老库 → 整个自愈模块可随迁移兼容一起不做**；这是「全新项目假设」的直接红利。 |
| Quest 相关（`QuestLedger`/`QuestSuspendedState` 的 store 与 `MessageEntity.quest_*`） | — | P4 产品玩法。 | **不删**。 |

### 4.2 可安全删（功能随看板下线）

| 文件 / 符号 | 行数 | 说明 |
|---|---|---|
| `app/.../domain/AgentStore.kt` | 177 | 整个接口 + `InMemoryAgentStore`。 |
| `app/.../domain/RelayControllerAgentComponent.kt` | 1431 | 整个组件（PPE-1 生命周期：审批/排队/运行态/授权/工作区/产物），前提见 §4.1 换源。 |
| `app/.../domain/AgentDomainService.kt`（agentCtl 构造段）、`RelayController.kt`（`agentCtl` 暴露） | 199 / 3770（各取局部） | 只删 agent 装配，控制器主体保留。 |
| 三端工厂 `MessageStore.jvm.kt:56` / `MessageStore.android.kt:56` / `MessageStore.ios.kt:156` | 61 / 61 / 172（各改 1 行） | 去掉 `SqlDelightAgentStore` 实例化。 |
| `composeApp/.../feature/agents/`（22 个文件，含 `AgentConsoleScreen.kt` 1158） | ~12,019 | P2 明令下线的智能体看板整族。 |
| `composeApp/.../feature/automation/`（`AutomationConsoleScreen.kt` 等 3 个文件） | ~787 | P2 明令下线。 |
| `composeApp/.../feature/cabinet/AgentArtifactsCabinetSection.kt`、`feature/chat/ChatAgentSessionState.kt` 等 agent 专属投影 | 局部 | 随产物柜/会话态看板下线；通用 A2UI 卡片渲染（`AgentCards.kt` / `AgentCardParse.kt`）**保留**。 |
| `app/src/jvmTest/.../AgentStorePersistenceTest.kt` 等 agent-store 测试 | 696（单文件）+ 约 33 个 `*Agent*Test.kt` | 随生产代码删；保留 FTS / Quest / 消息 store 的回归测试。 |
| `SchedulerStore.kt`（261）、`orchestration/.../Trigger*.kt`（112+226+329+93）、`DesktopHostScheduler.kt`（327） | ~1,348 | **仅在 §1.5 取舍 B（插件接管调度）成立时删**；否则属于 ② 但需留宿主侧。 |

> 全删 8 张 Agent 表涉及的生产 Kotlin 体量粗估：接口/实现/组件/装配 ~2,200 行 + UI ~12,800 行 +
> 调度/触发 ~1,348 行（有边界条件），测试 ~数 k 行。**与 `BRAIN...:15` 的「84 文件 / 21,990 行」同量级**——
> 这再次说明「bot 化后是不是都不需要」的答案是：Agent* 表确实不需要了，但代价是配套下线一整套看板与编排，
> 不是改一行 `.sq`。

---

## 5. 裁剪后的目标 schema（全新项目 `.sq`，无迁移）

以下是建议保留的 `RelayDatabase.sq` 骨架（**仅示意，不改真实文件**）。全新项目直接建这些表，
不写 `.sqm`，不需要 schema 自愈模块，也不需要版本断言（P5 上一轮的迁移纪律在本假设下不适用）。

```sql
-- ① IM 底座：消息 + FTS + 会话摘要
CREATE TABLE MessageEntity (
    id TEXT NOT NULL PRIMARY KEY,
    conv_id TEXT NOT NULL,
    peer_id TEXT NOT NULL,
    sender_id TEXT,
    mine INTEGER NOT NULL,
    text TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    delivery TEXT,
    notice TEXT,
    notice_detail TEXT,
    file_json TEXT,
    screen_json TEXT,
    seq INTEGER,                        -- 游标分页的唯一排序依据（会话内单调）
    -- bot 玩法字段：协议事实随消息跨端，A2UI 卡片状态
    agent_session_id TEXT,              -- @bot 会话分段线
    agent_session_title TEXT,
    card_json TEXT,                     -- A2UI 首帧原文
    agent_state TEXT,                   -- entity-spec.json messageAgentState 四态
    card_payload TEXT DEFAULT NULL,     -- (cardId, rev) 原位刷新的最新载荷
    -- Quest 玩法投影（P4 保留）
    quest_id TEXT DEFAULT NULL,
    quest_rev INTEGER NOT NULL DEFAULT 0,
    client_token TEXT DEFAULT NULL
);
CREATE INDEX idx_message_conv_time ON MessageEntity(conv_id, timestamp);
CREATE INDEX idx_message_peer ON MessageEntity(peer_id);
CREATE INDEX index_message_quest_id ON MessageEntity(quest_id);
CREATE INDEX index_message_client_token ON MessageEntity(client_token);
CREATE UNIQUE INDEX message_conv_seq ON MessageEntity(conv_id, seq);

CREATE VIRTUAL TABLE MessageFts USING fts5(
    text, content='MessageEntity', content_rowid='rowid', tokenize='trigram'
);
-- 三条 FTS 触发器（含 WHEN old.text IS NOT new.text）与 insertMessageDropStaleIndex 保持原样
-- （AGENTS §2.3 不变量；新项目同样要遵守，否则第一天就吃 21GB 的亏）。

CREATE TABLE ConversationSummary (
    conv_id TEXT NOT NULL PRIMARY KEY,
    last_message_id TEXT,
    last_text_preview TEXT,
    last_message_at INTEGER NOT NULL,
    last_message_is_mine INTEGER NOT NULL
);

-- ③ 产品玩法：Quest（P4）
CREATE TABLE QuestSuspendedState (
    quest_id TEXT NOT NULL PRIMARY KEY,
    conv_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL,
    rev INTEGER NOT NULL DEFAULT 0,
    suspended_at INTEGER NOT NULL
);
CREATE TABLE QuestLedger (
    quest_id TEXT NOT NULL PRIMARY KEY,
    branch TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    main_workspace TEXT NOT NULL,
    conv_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    agent_key TEXT NOT NULL DEFAULT '',
    client_token TEXT DEFAULT NULL,
    auto_merge INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);

-- 【条件保留，取决于 §1.5 裁决】
--   BoardCardRev / SchedulerTaskState / TriggerEvent：
--   取舍 B（插件全接管）→ 三张都不建；
--   取舍 A（宿主保留消息序幂等 / webhook 持久网关）→ 按 `.sq:744-797` 原样建。
--
-- 【不进目标 schema】8 张 Agent* 表 + 它们全部查询标签
--   （insert/selectAll AgentSession/Event/Approval/Task/Run/Workspace/Grant/Artifact、clearAllAgentData、
--    cleanupDirtyDshSessions、deleteProbeSessions/deleteProbeWorkspaces）。
```

**自洽性检查**：
- 所有保留的具名查询（消息 CRUD/分页/FTS/Quest 卡翻面/摘要）引用的列都在保留表内；
- 被删的 Agent* 查询标签没有出现在保留查询里（`clearAllAgentData` 是独立语句，一并删除）；
- 条件表不影响 IM 主链路：消息收发、FTS、Quest 不读 `BoardCardRev`/`SchedulerTaskState`/`TriggerEvent`；
- bot 身份、@bot、A2UI 卡、Quest 的持久化需求全部有落点（§3）；
- 无 `.sqm`、无版本断言、无 `SchemaSelfHeal` 补建清单——与「全新项目」假设一致。

---

## 6. 诚实边界（必须随方案一起读）

1. **这是判断方案，不是已执行。** 本轮零生产代码改动；真实删表发生在另一个「bot 化功能下线」增量里，
   需要按 §4 顺序先换源/下线功能，再改 `.sq`、生成查询与调用点。
2. **不要重蹈上一轮覆辙。** P5 已证：按表名 grep 判死表是假信号；SQLDelight 调用走查询标签。
   真执行时按查询标签逐个核对（`insertAgent*` / `selectAllAgent*` / `clearAllAgentData`）。
3. **orchestration 26 消费点无插件接管（P3）。** 本方案的 ② 类裁定是「目标态不需要」，不是「现在可以删」。
   在替代方案（brain 插件 typed 契约 + 台账/自愈/翻卡接管，`BRAIN...:131-152`）就位前全删，
   症状会是「用户 @bot 没反应」或「卡能出但自愈/追问消失」——本仓最贵的那类静默缺陷。
4. **三张边界表未硬判。** `BoardCardRev` / `SchedulerTaskState` / `TriggerEvent` 的取舍取决于产品口径
   （§1.5 两种后果）；在委托方裁决前，目标 schema 中把它们标为「条件保留」，不擅自删。
5. **bot 身份判定是基于当前代码的静态结论。** 当前 `GroupMeta.virtualAgents` 是 bot 身份的协议真身；
   若目标产品把 bot 身份改成插件私有状态（不进群元数据协议帧），§3 的结论需重新核实——
   但那属于「改协议」而非「裁剪 schema」，不在本增量范围。
6. **本方案是全新项目假设。** 若将来要在现有库上做同样裁剪，则 `.sq` DDL 改动必须配 `.sqm`、
   版本断言、自包含迁移、FTS 不变量复核（`AGENTS §2.3`），且「加 `.sqm` 等于放弃回滚」。
   这些纪律在新项目上不适用，但不能因此说它们在本仓不成立。
7. **门禁影响未实测。** 本轮不改代码，因此未跑 `:platformBoundaryGate` / `:entitySpecParityGate` /
   `:app:jvmTest`。真执行删表时，这些门禁与 `tools/unused-imports.py --check` 必须重跑，
   并同步 §4 里点名的源码级守卫测试（它们是「多处必须一致」的钉子，删实现时不能只删一半）。
