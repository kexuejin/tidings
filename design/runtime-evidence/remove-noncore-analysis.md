# 移除非核心 IM 能力（agent / orchestration）依赖分析 + 移除清单 + 分批策略

> **性质声明（必读）**：这是**分析，尚未执行移除**。工作树源码零改动；本文只提交这一份 md。
> 真要移除，必须按 §5 分批策略逐批**真跑编译/测试/门禁**验证；**B 类需先建 bot 通道替代，
> C 类需用户口径**，不得按本文直接开删。
>
> 基准：工作树 `refactor/ra-orch` @ `f48c4acb`（与 main 同步；本工作树
> `git rev-list --count HEAD` = 259，任务书「213 提交」的统计口径不同，不影响结论）。未跟踪文件
> `app/src/commonMain/kotlin/com/kapp/tenon/domain/PluginCatalog.kt`（112 行，另一任务在用）
> **未读、未改、未 git add**。
>
> **计数口径（与任务书略有差异，如实标注）**：`orchestration/src/main` 生产源码
> **87 文件 / 22190 行**（任务书 22204，差 14 行，取决于末尾换行统计）；
> `agentNode/src/main` **87 文件 / 22218 行**（与任务书一致）；
> `app/src` 下 `Agent*.kt` **33 文件**（13 个 main + 20 个测试），任务书「52 个」若把
> composeApp 的 agent UI 与全部测试计入则同量级。本文所有 file:line 均为本工作树磁盘实测。

---

## 0. 结论先行（诚实版）

1. **A 类可安全分批移除**：编排纯业务、agent/工作区 9 屏及其 Compose 实现、app 侧 agent 专属
   投影——这些不承载 IM 消息流。用户 2026-11-24 补充口径明确 9 屏**不保留、不改造成 bot 界面、
   不列 C 类**，本文照此判定（§3.1-A2）。
2. **orchestration 不能在「保持每批独立编译」的前提下按 A/B 拆批**：A 类大脑文件被 B 类装配
   `DesktopExtension` / `DesktopWorkerOrchestrator` 大量调用（实测 25 处符号引用，
   `BlindSpotPatrol` 被 5 个生产文件引用等，见 §3.1-A1 表下注）。要删编排，只能把整个模块作为
   **一个不可分割批次**处理（AGENTS §7.2 形态），并同步重写桌面装配。
3. **这整个批次当前不能安全执行**：bot 通道替代尚未接进产品——架构审视证据明确记着
   「core/app/composeApp 生产源码 0 处 import bot/port-invoke 契约，双向桥只在 agentNode 控制面 +
   测试里活，没有一行移动端产品代码因此改变行为」（`design/runtime-evidence/ARCHITECTURE-REVIEW-2026-11-24.md:34-35`）。
   在没有替代路径时移除 B 类，症状会是「用户 @bot 没反应 / 群里再没有 agent 回复」——本仓最贵的
   **静默丢失**类缺陷（`AGENTS.md` §3；`bot-era-sqldelight-schema-trim.md:271-273` 有同型警告）。
4. **C 类必须留人工口径**：bot 身份与消息通道是 baseCapabilities 明列项，但实现与 agent 命名混在
   一起；agentNode 模块同时装着插件运行时/驱动契约（底座）与 StageChain/ReviewPipeline（大脑）。
5. **还有门禁层面的硬依赖**：4 道 shadow parity 门的快照生产者住在 `:orchestration:test`
   （§4.6），`:orchestratorCutoverGate` 硬编码 `orchestration/src/main/...` 为源码输入。删除编排
   会让这些门失去输入（缺输入 = 没验到 = 红，AGENTS §2.7-3），必须同批改门禁并同步三处同源。

---

## 1. 判定基准：核心 IM 能力边界

### 1.1 权威来源（file:line）

| 来源 | 关键内容 | 位置 |
|---|---|---|
| `AGENTS.md` §2.1 `platformBoundaryGate` | 「基础能力只含 IM 协议/传输/存储/会话消息流/插件运行时/驱动契约/bot 身份与消息通道；Rust 核心与基础能力层出现工单编排/责任链/自愈循环/台账治理/规划推理或 `com.kapp.tenon.orchestration` 依赖即红」 | `AGENTS.md:134` |
| `tools/platform-boundary-whitelist.json` `ruling` | 「2026-11-20 用户裁决（FINAL-PLAN §1 能力边界 / §5 明确不做第一条）：只做基础能力；super-agent 大脑（工单编排/责任链/自愈循环/台账治理/规划推理）一律做插件，不进 Rust 核心与基础能力层」 | `tools/platform-boundary-whitelist.json:3` |
| 同文件 `note` | 判据实为**禁止标识黑名单**；`baseCapabilities` 是分类说明、只打印不参与机器判定；TaskCard 的工单语义不由基础能力承载；测试源码可引用编排做装配守卫 | 同文件 `:4` |
| `design/runtime-evidence/2026-11-20-platform-boundary-gate.md:5` | 裁决原文：「我们只做基础能力，super-agent（ds-bot/grok-bot/lobehub 式）一律做插件，不进核心」 | 证据文件 `:5`；Vision 原文所在 `docs/plans/` 是 gitignore 工作材料，不在本工作树，不能引用为断链 |
| `design/runtime-evidence/bot-era-sqldelight-schema-trim.md:16` | 转录裁决 P1：「agent 是 IM 里的 bot 角色，大脑归插件，平台只做 IM 底座 + 插件宿主」（原始出处 `docs/plans/BRAIN-TO-PLUGIN-FEASIBILITY.md:4,12`，工作材料已 gitignore） | 同文件 `:16` |
| `ARCHITECTURE.md:18` | 「基础能力与大脑分离：Rust 核心只做基础能力……工单编排、责任链、自愈循环、台账治理、规划推理等 super-agent 大脑归插件层。Kotlin `:orchestration` 当前冻结、不迁不删，另评」 | `ARCHITECTURE.md:18` |

> 诚实边界：`docs/plans/BRAIN-TO-PLUGIN-FEASIBILITY.md` / `FINAL-PLAN.md` 不在版本库（AGENTS §7 明令
> gitignore），所以本文不把它们当可点击证据；上面两份 runtime-evidence 是对裁决原文的逐字转录，
> 且 `whitelist.json:3` 的 `ruling` 是**在版本库里**的机器判据源。

### 1.2 「核心 IM 能力」清单（判定基准 = baseCapabilities 七类）

| # | 能力 | 落点（来自 `whitelist.json`） | 判定含义 |
|---|---|---|---|
| 1 | IM 协议 | `core/.../protocol`、`crates/tenon-core-api`（`whitelist.json:7-11`） | 编解码/白名单/帧预算/golden 是底座，协议事实只有一份 → **必留** |
| 2 | 传输 | `core/.../transport`、`crates/tenon-front-door`（`:12-17`） | 发现/TCP/UDP/TLS 双向 pin，不含智能体语义 → **必留** |
| 3 | 存储 | `core/.../persist`、`app/.../db`（`:18-23`） | SQLDelight/FTS 不变量/信封日志 → **必留**（含 `.sqm` 历史迁移，见 §4.4） |
| 4 | 会话消息流 | `core/.../session`、`app/.../domain` 消息路径（`:24-29`） | 会话状态机与消息输出通道，bot 收发的必要条件 → **必留** |
| 5 | 插件运行时 | `agentNode/.../plugins`、`agent-contract` manifest 契约（`:30-35`） | manifest/sandbox/Seam/slot/事件总线；平台只提供接缝 → **必留**（实现边界见 C 类） |
| 6 | 驱动契约 | `agent-contract/driver-specs.json`、`agent-contract/.../drivers`（`:36-41`） | 只答「怎么跑 CLI」，不答「派什么工单」 → **必留** |
| 7 | bot 身份与消息通道 | `VirtualAgentMember` / `AgentSenderId` / `bot-rpc` / `bot-stream`（`:42-47`） | bot = 群成员、身份单一来源、两条传输帧 → **必留**（实现边界见 C 类） |

**反向清单（禁止进底座）**：`whitelist.json` `deniedMarkers` 列了包依赖
`com.kapp.tenon.orchestration`、中文概念「工单编排/责任链/自愈循环/台账治理/多棒审查/规划推理/
super-agent」、以及 30 个具体编排符号（`:58-77`；`symbols` 数组 `:67-77`，全文见 §3.1-A1）。注意
`benignCounterexamples`（`:78-81`）明确 **不误拒** `会话编排`（base capability）、`SchemaSelfHeal`、
`channelOrchestrator`（bot 消息输出通道）、`VirtualAgentMember` / `bot-rpc` / `bot-stream` 等——
这是「名字像编排但其实是底座」的官方反例集，是 C 类判定的直接依据。

### 1.3 判定规则（每条结论怎么来的）

1. **看真实引用不看名字/目录名**：本项目已有两次翻车——「4 张 Agent 表是死表」被
   SQLDelight 查询标签推翻（`bot-era-sqldelight-schema-trim.md:20` P5），
   `ticket-reducer`/`protocol` crate 曾按目录名误判为可删、实际是 A 类编译期依赖
   （`rust-strip-step3b-remaining-crates.md:46-48,143-156`）。
2. **剥注释与字符串只看活代码**：KDoc 里提到编排类型不是编译依赖；
   `platform-boundary-gate` 因此能保持绿（`2026-11-20-platform-boundary-gate.md:43-48`）。
3. **核实 SQLDelight 生成查询、反射/接口实现、依赖注入装配**：按 §4.4/§4.5 逐项做过。
4. **「目标态不需要」≠「现在能删」**：bot-era 方案 `:32,271-273` 明确区分两者。

---

## 2. 盘点与依赖方向

### 2.1 实测体量（生产源码）

| 模块 | 文件数 | 行数 | 统计命令 |
|---|---|---|---|
| `:orchestration` main | 87 | 22190 | `find orchestration/src/main -name '*.kt'` + `wc -l` |
| `:agentNode` main | 87 | 22218 | 同上 |
| `:composeApp` `feature/agents` | 22 | 12,019 | `wc -l`（单文件最大 `AgentConsoleScreen.kt` 1158；与 `bot-era...:157` 的 12,019 同量级） |
| `:composeApp` `feature/automation` | 3 | 787 | 同上 |
| `:app` `Agent*.kt` | 13 main / 20 test | — | `find app/src -name 'Agent*.kt'` |

### 2.2 模块依赖方向（编译期事实）

```
desktopApp ──implementation──> orchestration   (desktopApp/build.gradle.kts:31)
          ──implementation──> agentNode       (:28)
          ──implementation──> composeApp      (:20)
orchestration ──api──> agentNode (:43) ──api──> app (:45) ──implementation──> core (:88)
composeApp ──api──> app (composeApp/build.gradle.kts:62)
app / composeApp / core / agent-contract / cli  ──X──> orchestration（编译依赖为 0）
```

关键结论：**app/composeApp 方向上是被编排依赖，不依赖编排**；真正的编译边只有
`desktopApp/build.gradle.kts:31` 一条（外加 agentNode→app/core 的方向）。所以「orchestration 被
app/composeApp 引用」在**编译意义上不成立**，在**语义/装配意义上成立**（§4.1/§4.2 逐条核实）。

### 2.3 消费侧引用实测口径（任务书 app(3)/composeApp(2)/desktopApp(4) 的落点）

用剥注释/字符串脚本对 `app/src` `composeApp/src` `desktopApp/src` 非测试源码做
「orchestration 声明的类名」全集交叉匹配：

| 模块 | active-code import `com.kapp.tenon.orchestration` | 语义/装配引用 | 任务书计数的最可能落点 |
|---|---|---|---|
| app | **0** | 3 个端口契约被编排实现 + 3 个语义单源点 + 13 个文件的 KDoc 提及 | `app(3)` = 3 个被编排实现的端口 / 3 个语义耦合点（§4.1 全列） |
| composeApp | **0** | `ResourceUiTexts.kt` 的 25 个编排文案键 | `composeApp(2)` = 2 个 `strings.xml`（中英各 25 键）+ 1 个 Kotlin 访问器（§4.2 全列） |
| desktopApp | **4**（最多的那个模块） | 4 个 import + 使用点 | `desktopApp(4)` = 4 个 import，与任务书完全一致（§4.3 全列） |

> 这不推翻任务书，而是把它拆成「编译依赖」与「语义依赖」两种口径。逐条清单在 §4，三种口径都覆盖。

---

## 3. 候选移除对象分层（A / B / C）

### 3.1 A 类：纯 agent/编排业务，无 IM 消息流依赖 → 可整块移出

判定方法：对 whitelist 30 个禁止符号逐个找声明文件，再扫该文件是否出现
`NodeRuntime` / `sendGroupText` / `controller.send*` / `RelayController` 等**消息输出**标记。
只读协议类型（`GroupMeta` / `QuestStatus` / `newId` 等）不算消息流耦合。

#### A1 — orchestration 纯大脑（`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/`）

| 文件（行） | 证据：无消息输出 | 判定 |
|---|---|---|
| `TeamPlanRefiner.kt`(201)、`TeamPlanner.kt`(323) | 0 个 IM 标记；规划/择优 | A |
| `AutoMergeGate.kt`(48)、`AutoMergeReviewer.kt`(130)、`LowRiskReviewer.kt`(91) | 0 个 IM 标记；审查分级 | A |
| `BlindSpotPatrol.kt`(106)、`PitfallLedger.kt`(148)、`AgentHealthLedger.kt`(76) | 0 个 IM 标记；巡检/台账 | A |
| `TicketVerification.kt`(290)、`TicketPatchLedger.kt`(121) | 0 个 IM 标记；工单校验/补丁账 | A |
| `WorkflowPluginEngine.kt`(320)、`TeamScaffoldGenerator.kt`(74)、`DelegationTeamStore.kt`(219) | 0 个 IM 标记 | A |
| `HealSteering.kt`(74)、`SessionExemptLedger.kt`(208)、`TeamBuilderLlm.kt`(163) | 0 个 IM 标记；自愈/授权豁免/LLM | A |
| `StageChainGate.kt`(121)、`TeamExecution.kt`(630) | 只读 `GroupMeta`/`isTeam`/`TeamMemberInfo`（`TeamExecution.kt:7-15`），无 send* | A（team 语义依赖只读协议类型） |
| `QuestRunner.kt`(698)、`QuestAutomationExecutor.kt`(126)、`SelfIterationPromoter.kt`(74) | 只读 `QuestStatus`/`AssistantQuestNotice`/`newId`（`QuestRunner.kt:5-9` 等）；Quest 是产品玩法（bot-era `:19` P4），但 Runner 属编排执行体 | A（移 Runner，不动 Quest 协议帧/台账） |

> 这些文件**在编排模块内部被 B 类消费**（`DesktopExtension.kt` 25 处、`DesktopWorkerOrchestrator.kt`
> 引用 `BlindSpotPatrol`/`TicketVerification`/`PitfallLedger`/`AgentHealthLedger`）——所以 A1 不能
> 单独成批，见 §5 的不可拆性说明。

#### A2 — agent/工作区 9 屏 + 其 Compose 实现（用户 2026-11-24 口径：不保留、不改造成 bot 界面、不列 C 类）

原型屏幕注册表 `prototype/relay.html:3285-3295,3317-3321` 中 agent/workspace 族共 8 个显式 id，
加上 agent 专属自动化控制台这一同一族 UI 面（用户口径中的「9 屏」按此口径覆盖）：

| 原型屏 | 注册表行 | Compose 实现（可移除） |
|---|---|---|
| `m-agents` | `prototype/relay.html:3285` | `feature/agents/AgentConsoleScreen.kt`(1158)、`AgentWorkspaceBoard.kt`(895) |
| `m-agents-empty` | `:3289` | `AgentConsoleScreen.kt` 内空态分支 |
| `m-agentdetail` | `:3292` | `AgentDetailView.kt`(519)、`AgentProfileCards.kt`(288) |
| `m-workspacedetail` | `:3294` | `WorkspaceDetailView.kt`(1089)、`AgentWorkspaceBoard.kt` |
| `m-session-detail` | `:3295` | `AgentSessionDetail.kt`(496)、`AgentSessionWidgets.kt`(581) |
| `d-agents` | `:3317` | `DesktopShell.kt:124` `DesktopView.Agents` + 上面同一实现 |
| `d-agentdetail` | `:3320` | 同 `AgentDetailView.kt`；下钻 `prototype/relay.html:5321,7178` |
| `d-workspacedetail` | `:3321` | 同 `WorkspaceDetailView.kt`；下钻 `prototype/relay.html:5328,7183` |
| 自动化控制台（同族第 9 面） | `DesktopShell.kt:127` `DesktopView.Automation` | `feature/automation/{AutomationConsoleScreen,AutomationTaskEditDialog,SelfIterationPolicyDialog}.kt`(787) |

配套移除（同一族，不是 C 类）：
- 导航接线：`navigation/AppNavState.kt:68,74,79,85`（四个 agent 详情状态）、
  `App.kt:1394`、`ui/desktop/DesktopShell.kt:59-78,124,127,394,510-521,596-620`、
  `ui/desktop/MobileNavigation.kt:72`（注释明确入口不在底导）、`ui/desktop/DesktopNavigation.kt`。
- 卡片模型：`feature/chat/AgentCardModel.kt`(174)、`AgentCardParse.kt`(295)、
  `AgentCardParts.kt`(1007)、`AgentCards.kt`(1687)、`AgentCardLogic.kt`(498)、
  `ChatAgentSessionState.kt`（聊天内 agent 会话态）。
- 其余 agent 专属声明/审批/团队 UI：`feature/agents/` 全 22 文件
  （`AgentApprovalCards.kt` 1117、`AgentTeamCards.kt` 1074、`TeamProfileDialog.kt` 735 等）。
- 测试夹具：`androidApp/src/screenshotTest/.../ScreenshotPreviewsAgents.kt`(m-agents/m-workspacedetail)、
  `ScreenshotPreviewsDesktopPanes.kt:582`(d-agents)、`ScreenshotPreviewsR2Remote.kt:32-311`(d-agents)。

> **残留提示（不是 C 类、但需随批记账）**：`MessageEntity.card_json / card_payload / agent_state`
> 是 bot A2UI 状态卡的协议字段（`bot-era-sqldelight-schema-trim.md:75-76` 判必留），删掉通用
> agent 卡渲染后若产品仍要 bot 卡，需要一个最小通用渲染器；这属于「bot 通道替代」的工程项，
> 不是把 9 屏留下来的理由。

#### A3 — app 侧 agent 专属投影/装配（随 UI 下线）

`app/src/commonMain/kotlin/com/kapp/tenon/domain/` 下：
`AgentHubProjection.kt`（`hubAgents` 只被 `feature/agents/*` 消费，见 §4.1）、
`AgentAssignmentProjection.kt`、`AgentTeamProjection.kt`、`AgentProjections.kt`(agentSessions/
agentEvents/agentRuns/agentArtifacts 投影)、`AgentInvokeBoardCard.kt`、`AgentInvokeLease.kt`、
`AgentPromptAdmission.kt`、`AgentWorkstationPort.kt`(22)、`TeamExecutionPort.kt`(19)、
`AgentStore.kt`(28-90) 及其 3 端 `InMemoryAgentStore` 实例化——**注意 `AgentStore` 是 B 类边界
（IM 路由读内存态，见 §3.2），只在 B 类替代就位后随批删除，不能按 A 类先删**。

### 3.2 B 类：与 IM 消息流深度耦合 → 移除会破坏 IM 功能，须先建 bot 通道替代

| 对象（file:line） | IM 耦合实证 | 移除后果 / 替代 |
|---|---|---|
| `orchestration/.../AgentEventForwarder.kt`(870) | `:127` `handleRecordEvent`；`:294`、`:539` `rt.sendGroupText(...)`；`:482` `backfillMissedGroupForwards`；`:566` `backfillMissingAgentEvents`；类 KDoc `:31-34`「agent 事件 → 群聊」 | 删掉 = agent 的回复/进度不再进群，静默丢失。替代：由 bot-rpc/bot-stream 通道把 agent 产出按 bot 身份发群消息（baseCapabilities #7），替换后再删转发器与补发 |
| `orchestration/.../DesktopWorkerOrchestrator.kt`(4177) | `:1541,1543,1550,1552` `controller.broadcastAgentSpeech/sendDirectAgentSpeech`；`:281` `broadcastChainCard`；`:2524` `announceDispatchFailure` | 这是 agent 在 IM 里说话的主路径；随编排整批移除，但必须先在 bot 插件路径实现同等「谁来说、发到哪个群、幂等」语义 |
| `orchestration/.../DesktopExtension.kt`(2005) | `:612,615,643` 向 `RelayController` 注入 3 个端口；挂载 `ControlPlane`/`ChannelOrchestrator`/`AgentEventForwarder`/调度器；`desktopApp/Main.kt:125-150` 是它的装配点 | 桌面宿主的总装配；删除 = 桌面端控制面 + 派单 + 端口注入全断。替代：按 bot 通道重建最小装配（只留插件运行时/驱动契约/会话消息流） |
| `orchestration/.../GrantDecision.kt` + `desktopApp/.../DesktopTrustedDevicesPanel.kt:40,64,69,92,137,165,176,181` | `:59` 明示实现是 `DesktopExtension.sendGrantReply → ControlPlane.sendGrantReply`「发帧只有那一份实现」；`:76-85` 记着「用户点设为我的设备，手机侧状态不动」的真机缺陷 | 授信设备的 `agent-grant` 帧是 bot 身份授权写入路径（base #7），不能随 UI 一起删；要迁到 bot 授权通道，否则回退真机缺陷 |
| `app/.../AgentStore.kt`(28-90) + `RelayControllerAgentComponent` 恢复段(`:793-850`) | `agent-tables-removed-memory-store.md:38-45` 实证：`AgentEventForwarder` 补发只读 `state.agentSessions/agentWorkspaces/messages`，由 `InMemoryAgentStore` 供数；8 张 Agent 表已删但内存态仍是 IM 路由的输入 | 随 B 类替代一起切源；单独删会让转发器启动即空态 |
| `composeApp/.../feature/chat/ChatAgentSessionState.kt`、`AgentCards.kt` 等聊天内 agent 投影 | 在会话流里显示 agent 会话/卡片；删除会直接改变聊天内容呈现 | 用户 2026-11-24 口径是 agent 界面一起移除，故归 A2 可移除；但**「agent 消息从聊天里消失是否是用户想要的结果」仍需用户确认**（§6.1） |
| `BotShadowTakeover` / `TicketReducerShadowTakeover` / `AutoMergeRiskShadowTakeover` / `QuestLifecycleShadow*` 生产者 | 4 道 shadow parity 门的快照来源（§4.6） | 随 B 类整批移除，同时删门禁 + 三处同源；不能只删生产者让门静默 SKIP |

### 3.3 C 类：边界模糊，需人工口径（不自动移除）

| 对象 | 为什么模糊 | 需要的口径 |
|---|---|---|
| `agentNode/.../ChannelOrchestrator.kt` | 名字叫 Orchestrator，但 whitelist `benignCounterexamples`（`whitelist.json:78-81`）明确它是 **bot 消息输出通道、属基础能力**；实现是资源锁/租约/幂等的 channel 委派接收宿主（`:11-53`） | 保留功能，是否改名/拆出底座由人定；**不能按类名删** |
| bot 身份实现：`core/.../GroupMeta.virtualAgents`、`AgentSenderId`、`VirtualAgentMember.allowedWorkspaces`、`bot-rpc`/`bot-stream` | baseCapabilities #7 明列必留（`whitelist.json:42-47`），但实现命名与 agent 混用；`bot-era...:104-117` 实证 bot 身份的协议真身在群元数据，不在 Agent* 表 | 平台继续承载 bot 身份；是否把实现迁到独立 bot 包由人定 |
| `:agentNode` 模块整体 | 同一模块既有底座（plugins/ 14 文件、drivers/ 21 文件、ControlPlane* 路由 = 插件运行时+驱动契约）又有大脑（`StageChain.kt`、`ReviewPipeline.kt`、`StepDecider.kt`、`DelegationPlan.kt`、`EscalatingStepDecider.kt`） | 需要先做「谁拥有什么」地图（架构审视 P5，`ARCHITECTURE-REVIEW-2026-11-24.md:46-47`），不能整模块删 |
| 3 张边界表 `BoardCardRev` / `SchedulerTaskState` / `TriggerEvent` | `bot-era...:54-56,79-85`：可能是 IM 消息序幂等/webhook 持久网关（留），也可能是大脑台账（删）；两种取舍后果已列 | 用户裁决前**不删**；且现有库有 24 个 `.sqm`，删表要加迁移、放弃回滚（AGENTS §2.3） |
| `Rust` 的 `protocol` / `ticket-reducer` crate | 曾被按判据层误判可删，实为 `transport`/`control-plane`/`effect-executor` 的编译期依赖（`rust-strip-step3b-remaining-crates.md:24,39,46-48,143-156`） | 最终裁决是**保留**（同文档 `:152-156,193-194`）；不得借本次「去 agent」顺手删 |

---

## 4. 逐依赖核实（每处 file:line，覆盖 app(3) / composeApp(2) / desktopApp(4)）

### 4.1 app（3 个被编排实现的端口契约 + 3 个语义单源点 + 13 个 KDoc 提及）

**编译依赖 = 0**（剥注释/字符串后 app/src 非测试源码无任何 `com.kapp.tenon.orchestration`
import，也无 orchestration 独有类型的 active-code 引用；全文交叉匹配结果见 §2.3）。
但以下装配/语义依赖是真实的：

| # | 引用点 | 性质 | 移除时需要什么 |
|---|---|---|---|
| 1 | `app/.../AgentWorkstationPort.kt:22`（接口声明）；文档 `:10-11` 明说实现住 `:orchestration` | 端口契约（被编排实现） | `orchestration/DesktopAgentWorkstationPort.kt:44` 实现消失 → app 侧接口成死契约；随 A3 删 |
| 2 | `app/.../AccessChannelPort.kt:29`（接口声明）；`:21-22` 明说事实在 agentNode/orchestration | 端口契约 | 实现 `orchestration/DesktopAccessChannelPort.kt:32` 消失 → 桌面「接入与通道」页降级为不画（接口注释 `:24-27` 已给 null 语义） |
| 3 | `app/.../TeamExecutionPort.kt:19`（接口声明）；`:14-15` 明说实现在 orchestration | 端口契约 | 实现 `orchestration/DesktopTeamExecutionPort.kt:44` 消失 → 团队执行配置 UI 降级为只读（注释 `:16-17` 已给 null 语义） |
| 4 | `app/.../TeamPromptRouting.kt:193` KDoc `[com.kapp.tenon.orchestration.TeamExecutionResolver]` | **注释**，不是编译依赖；但它是「单源判据」说明——路由层与编排层的 prompt 判定必须一致 | 编排删除后这条「单源」失去一端；若 bot 通道要复用路由判据，须把该判据留在 app/core 并改注 |
| 5 | `app/.../RelayUiTexts.kt:124` 「编排面文案：:orchestration 只声明语义，措辞在 strings.xml」 | 语义契约（接口方法 `adjustOrNewTaskPrompt` 等，`:126-...`） | 随 9 屏下线删这些方法 + 25 个文案键（§4.2） |
| 6 | `app/.../AgentDomainService.kt:68` `onQuestIntervention`（「orchestration 接线；null = 本机没有 runner」） | 可空回调，null 已是合法降级 | QuestRunner 删除后保持 null，无需替代（但 UI 不能画出可点的干预入口） |
| 7-19 | 其余 13 个文件的 `:orchestration` 提及全部是 KDoc/行注释：`DispatchBlockedCode.kt:12`、`SchedulerStore.kt:22`、`AgentWorkstationPort.kt:11`、`AccessChannelPort.kt:21`、`TeamExecutionPort.kt:15`、`TeamProfileWritePath.kt:118`、`TicketDedupStore.kt:12`、`QuickActions.kt:31`、`RelayUiTexts.kt:124`、`RelayController.kt:886,1438`、`AgentDomainService.kt:64,105`、`RelayControllerAgentInvokeComponent.kt:216,1101` | **纯注释**，gate 剥注释不误拒（`2026-11-20-platform-boundary-gate.md:43-45`） | 随相关代码删除时同步改注，避免 staleCommentRefGate；不影响编译 |

补充核实：`RelayController.kt:1420-1473` 是 3 个端口的 setter（`teamExecutionPort` /
`agentWorkstationPort` / `accessChannelPort`），真实赋值点在
`orchestration/DesktopExtension.kt:612/615/643`（**手工注入，没有 Koin**：全仓 grep `koin` 零命中）。
这是「依赖注入装配」的核实结论：删编排时这 3 个 setter 留在 app 也无害（默认 null），但装配点消失
会导致桌面端对应 UI 降级。

### 4.2 composeApp（2 个 strings.xml + 1 个 Kotlin 文案访问器）

| # | 引用点 | 性质 | 移除时需要什么 |
|---|---|---|---|
| 1 | `composeApp/src/commonMain/composeResources/values/strings.xml`：`orchestration_*` **25 键** | 资源定义 | 随 9 屏/编排文案删；`designLocaleParityGate` 中英对账须同步 |
| 2 | `composeApp/src/commonMain/composeResources/values-en/strings.xml`：`orchestration_*` **25 键** | 资源定义（英文） | 同上，不能只删中文侧（门禁会对拍） |
| 3 | `composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/ResourceUiTexts.kt:8-32` 导入 25 个 `orchestration_*` 资源；`:118` 注释「内容语义由 `:orchestration` 声明」；`:121-191` 逐个 `getString` | 文案访问器，实现 `app/.../RelayUiTexts.kt:124-...` 的语义方法 | 随 A2 删 9 屏后这些方法无消费者，整段删；`cjkLiteralGate` / `unused-imports` 会抓残留 |
| — | composeApp 非测试源码 **0 处** `import com.kapp.tenon.orchestration.*`（交叉匹配 240 个编排类名，命中全是 `TransferState.Completed` 等同名枚举误报） | 编译依赖 = 0 | 说明 composeApp 不需要「降级」处理，只需删自己的 agent UI 与文案 |

### 4.3 desktopApp（4 处 import，全部 active code）

| # | 引用点 | 类别 | 移除时需要什么 |
|---|---|---|---|
| 1 | `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/Main.kt:9` `import ...DesktopExtension`；使用点 `:31-32`（KDoc）、`:125-150`（构造）、`:257`（`extensionRef`） | B（总装配） | 必须在同批提供新的桌面最小装配：只保留插件运行时/驱动契约/会话消息流的启动；否则桌面 daemon 无法工作 |
| 2 | `desktopApp/.../DesktopTrustedDevicesPanel.kt:40` `import ...GrantDecision`；使用点 `:64,69,92,137,165,176,181,260` | B（bot 授权帧） | 迁到 bot 授权通道；不能只删 import——`:76-85` 记着「手机侧状态纹丝不动」的真机缺陷会回归 |
| 3 | `desktopApp/.../DesktopWindow.kt:59` `import ...DesktopExtension`；`:76` 函数参数 | B（装配） | 同 #1 |
| 4 | `desktopApp/.../DesktopWindow.kt:60` `import ...RelayLog`；`:1051` `recentLogLines = RelayLog.lines()` | B（诊断） | 诊断包「过程节」会少一段；需改用 bot 通道诊断源或如实留空（不能伪造内容） |
| 补 | `desktopApp/.../DesktopServices.kt:159` KDoc `[com.kapp.tenon.orchestration.RelayLog.lines]` | 注释 | 随 #4 改注 |
| 补 | `desktopApp/build.gradle.kts:31` `implementation(project(":orchestration"))`；`settings.gradle.kts:76` `include(":orchestration")` | 真实编译边 | 这是唯一要改的 Gradle 依赖；删后需 `:desktopApp:compileKotlin` 验证 |

### 4.4 SQLDelight 生成代码（历史教训逐项核实）

| 核实项 | 实测结果 | 结论 |
|---|---|---|
| `.sq` 里的 Agent 表 | `grep -n "CREATE TABLE Agent" app/src/commonMain/sqldelight/.../RelayDatabase.sq` = **0** | 8 张 Agent 表已在 `agent-tables-removed-memory-store.md:14-24` 真删 |
| 生成的 query 方法 | `app/build/generated/sqldelight/.../RelayDatabaseQueries.kt` 中 `insertAgent*` / `selectAllAgent*` = **0**；生产源码调用 = **0** | 上一轮踩过的坑（`bot-era...:269-270`「按表名 grep 判死表是假信号」）**已经填平**；不能再以「还有生成方法」为由阻塞本次分析，但**也必须按查询名再验一次**（本条就是验的结果） |
| 历史 `.sqm` | **14 个**迁移文件仍含 Agent 表 DDL（2/4/5/6/7/8/9/11/12/16/17/18/19/23.sqm）；24 个 `.sqm` 总数，`ScreenHistoryRecordTest.kt:228` 写死 `assertEquals(25L, RelayDatabase.Schema.version)` | **不能顺手删这些迁移**：删了会降版本/破坏老库升级，且触发版本断言；Agent 表在老库里是无害孤儿（`agent-tables-removed-memory-store.md:77-80`）。agent/orchestration 移除与 `.sqm` 无关，别把两件事混在一起 |
| `MessageEntity` 的 bot 字段 | `agent_session_id` / `agent_state` / `card_*` 必留（`bot-era...:74-77`） | 不受本次移除影响 |

### 4.5 接口实现与依赖注入（防「只 grep 类名」漏项）

- 全仓 `koin` 零命中；本仓装配是**手写**：`desktopApp/Main.kt:125` 构造
  `DesktopExtension` → `DesktopExtension.kt:612/615/643` 把 3 个 `Desktop*Port` 塞进
  `RelayController` → UI 通过 `controller.*Port`（`RelayController.kt:1420-1473`）读取。
  删除编排时若不重写这段，三个端口会静默变 null，UI「降级为不画」——这不是编译错误，
  属于 AGENTS §3 那类「没有异常、只是少东西」的风险。
- `GrantReplySender` 是 `desktopApp/.../DesktopTrustedDevicesPanel.kt:56-72` 的**函数式接口**，
  生产实现绑在 `DesktopExtension.sendGrantReply`（`:59` 注释）——删 `GrantDecision` 类时
  接口本身可留但实现要换，否则 `NotWired` 出口会让所有按钮报 `grant-reply-not-wired`（`:66-70`）。
- `AgentEventForwarder` 不是接口实现，但它的 `currentRuntime()` / `registryRef()` 是从
  `DesktopExtension` 注入的取值器（类 KDoc `:41-48`），没有第二份状态——不能复制一份状态来
  「绕过」删除装配。

### 4.6 门禁/测试装配耦合（删编排前必须同批处理）

| 门禁 | 耦合点 | 后果 |
|---|---|---|
| `botShadowParityGate` | `tools/bot-shadow-parity-gate.py:5,125`：快照由 `BotShadowPluginGatewayTest` 经 `:orchestration:test -Dtenon.botShadow.export.out=...` 导出 | 生产者消失 → 门 SKIP/FAIL；要删门 + SelfTest 并同步 AGENTS §1 / README / ci.yml 三处同源 |
| `ticketShadowParityGate` | `tools/ticket-shadow-parity-gate.py:5,123`（`TicketReducerShadowPluginGatewayTest`） | 同上 |
| `autoMergeShadowParityGate` | `tools/auto-merge-shadow-parity-gate.py:5,124`（`AutoMergeRiskShadowPluginGatewayTest`） | 同上 |
| `questShadowParityGate` | `tools/quest-shadow-parity-gate.py:5-6,14,153`（`QuestLifecycleShadowPluginGatewayTest`，跑真 QuestRunner） | 同上；该门自己声明「orchestration 未下线、开开关需人工决策」，删编排时要连这个前提一起裁决 |
| `orchestratorCutoverGate` | `tools/orchestrator-cutover-gate.py:19`：`STATE_SRC = ROOT / "orchestration/src/main/kotlin/com/kapp/tenon/orchestration"` | 硬编码源码输入消失 → 缺输入=红（AGENTS §2.7-3）；要改输入源或删门并同步三处同源 |
| `platformBoundaryGate` | `tools/platform-boundary-whitelist.json:58-77` 的 30 个符号虽指向已删类，但 SelfTest 是**注入文本**，注入仍会红；`scanRoots`（`:49-...`）不含 orchestration | 门本身不因类消失而红；但判据清单会变成「禁止不存在的符号」，应在同批清理清单并跑 SelfTest 确认仍判红（不能放钝） |
| 设计门禁（screen diff / preview pairing） | `tools/design-screen-diff-baseline.json`、`tools/design-preview-pairing-baseline.json` 含 `m-agents` / `d-agents` / `m-agentdetail` / `d-agentdetail` / `m-workspacedetail` / `d-workspacedetail` / `m-session-detail` 条目 | 删 9 屏后基线会漂移；按 AGENTS §2.6 的量具缺口纪律：**逐字确认是删屏导致**再 `--baseline --reason` 记账，不许直接刷基线掩盖 |
| `entitySpecParityGate` | 真源 `agent-contract/entity-spec.json`，Kotlin 投影在 app/composeApp | 不随编排删除；但要确认 `Message.agentState` 四态仍在（§4.4） |

---

## 5. 分批移除策略（每批独立编译 + 测试 + 可回滚）

前提纪律：每批**单独一个 commit**，提交信息写「为什么 + 真跑读数 + 老端/老库会怎样」
（AGENTS §7.1）。删除不可逆，每批前先 `git bundle create` 备份或至少记录可 revert 的 HEAD。

### Batch 0 — 前置（不删代码，只做保护性验证与口径冻结）

- **做什么**：按 §6.1 拿到用户对 B/C 口径的明确答复；记录当前全量基线（AGENTS §1 八模块测试 +
  门禁全集，`--continue --max-workers=1`），确认 `:orchestratorCutoverGate` 等门当前是绿的；
  把 `docs/plans` 里的裁决原文抄进版本库证据（如果能拿到），避免断链。
- **验证**：基线测试全绿（已知环境红逐条记录，如 `AgyAuthProbeTest`、`libluciola_uniffi`）。
- **回滚**：无代码变更，无需回滚。

### Batch A1 — agent/工作区 9 屏 + Compose 实现（A2，用户已给口径）

- **移除什么**：§3.1-A2 全部；导航状态/入口；agent 卡片模型；screenshot 夹具；
  2 个 `strings.xml` 的 `orchestration_*` 25 键与 `ResourceUiTexts.kt:8-32,118-191`。
- **影响面**：composeApp / desktopApp 的导航与文案；设计门禁基线。app/core/协议零改动。
- **真跑验证**：`:composeApp:compileKotlinJvm`、`:composeApp:jvmTest`、
  `:composeApp:testAndroidHostTest`、`:desktopApp:test`；`designScreenDiffGate` /
  `designPreviewPairingGate` / `designLocaleParityGate` / `cjkLiteralGate` /
  `tools/unused-imports.py --check`（基线漂移按 §4.6 方式记账，不许直接刷）。
- **回滚**：`git revert` 该 commit + 恢复基线文件；基线是棘轮，回滚要用 commit 精确还原而非重刷。

### Batch A2 — app 侧 agent 专属投影与死契约（A3）

- **移除什么**：`AgentHubProjection` / `AgentAssignmentProjection` / `AgentTeamProjection` /
  `AgentProjections` / `AgentInvoke*` / `AgentPromptAdmission` 等只服务已删 UI 的文件；
  §4.1 的 13 个 KDoc 提及同步改注；`RelayUiTexts` 编排面方法删除。
- **保留**：`AgentStore` / `AgentDomainService` 中 B 类部分、`MessageEntity` bot 字段、
  3 个端口契约（若桌面装配尚未删，先留接口避免编译断）。
- **真跑验证**：`:app:jvmTest --max-workers=1`、`:app:compileKotlinJvm` /
  `:app:compileAndroidMain`、`:domainComposeFreeGate`、`:platformBoundaryGate` +
  `:platformBoundaryGateSelfTest`（SelfTest 必须仍逐条判红）、`:unused-imports`。
- **回滚**：`git revert`。

### Batch B1 — 整块编排 + 桌面装配重写 + bot 通道替代（A1+B，不可分割）

- **为什么必须合并成一批**：§0.2 的实测耦合——A1 大脑文件被 `DesktopExtension`(25 处) /
  `DesktopWorkerOrchestrator` 消费；把 A/B 拆成两个 commit 会产生**不可编译的中间态**。
  按 AGENTS §7.2，若坚持切分必须在提交信息里明说「只有本序列最后一条是绿的」。
- **移除什么**：`settings.gradle.kts:76` 的 `include(":orchestration")`、
  `desktopApp/build.gradle.kts:31` 的依赖、整个 `orchestration/` 模块、4 处 desktopApp import
  与装配点、§4.6 的 4 道 shadow 门 + `orchestratorCutoverGate`（含三处同源同步）、
  `platform-boundary-whitelist.json` 里指向已删符号的判据（改后 SelfTest 仍须判红）。
- **必须先建成（同批或前一批）**：bot 通道替代——让 agent 以 bot 身份经 `bot-rpc`/`bot-stream`
  收发消息与卡片，覆盖 `AgentEventForwarder`（事件进群）、`DesktopWorkerOrchestrator`（回复进群）
  、`GrantDecision`（授权帧）、`RelayLog`（诊断行）四条路径。**这是当前最大的障碍**：
  架构审视 P1（`ARCHITECTURE-REVIEW-2026-11-24.md:34-35`）证明替代尚未接进产品。
- **真跑验证**：八模块测试全集；门禁全集（重点 `botContractGate*` / `brainContractGate*` /
  `pluginPortInvokeGate*` 仍绿、shadow 门已按规矩删除并从三处清零）；`:desktopApp:compileKotlin`；
  真机判据：@bot 有响应、群里有 bot 回复、授信设备切换手机侧状态同步——任一不成立即回滚。
- **回滚**：`git revert` 整批；若有 `.sqm` 变更（本批**不应有**，见 §4.4）则按 AGENTS §2.3
  换设备验证，不能装回旧包假装回滚成功。

### Batch C — 人工口径（不自动执行）

C 类四项（§3.3）只输出裁决材料与「谁拥有什么」地图，不删代码。用户裁决后再开新批次：
agentNode 拆分、bot 身份实现是否改名/迁包、3 张边界表去留、Rust crate 维持保留。

### 批次可判定性自检

| 批 | 可独立编译 | 可独立测试 | 前置条件 |
|---|---|---|---|
| A1 | ✅（只删 UI/资源） | ✅ | 用户 9 屏口径（已给） |
| A2 | ✅（保留 B 类所需投影） | ✅ | A1 已完成 |
| B1 | ✅（作为**一个** commit） | ✅ + 真机 | bot 通道替代就位（**当前未就位**） |
| C | — | — | 用户裁决 |

---

## 6. 风险与诚实边界

### 6.1 即使分析完也**必须用户确认**的点

1. **B 类功能移除后 IM 里的 agent 消息消失，是不是用户想要的？** `AgentEventForwarder` /
   `DesktopWorkerOrchestrator` 删除会让群里不再出现 agent 回复、进度、卡片；这与「agent 是 bot
   角色」的愿景相容，但**产品层是否接受这段时间的空白**必须由用户回答。
2. **bot 通道替代的验收口径**：由哪个插件/哪条帧发 agent 回复，@bot 与群消息如何归因
   （`AGENTS.md` §2.4 的 `agentSenderIdFor()` 单一来源铁律），审批按钮走哪条路径——这些是
   产品口径，不是分析能定的。
3. **C 类四项**（§3.3）：尤其 `BoardCardRev` 删除会让「重启后卡面停在旧状态」的静默缺陷复现
   （`bot-era...:54,83`）；`SchedulerTaskState`/`TriggerEvent` 牵涉合盖 missed-fire 与 webhook ACK
   的 durability。用户不裁，就不动。
4. **聊天内 agent 卡片/AgentCardModel 的删法**：用户已明确随 agent 界面移除（不列 C 类），
   但若产品仍要 bot A2UI 状态卡，需要确认「最小通用渲染器」是否在本轮范围内（§3.1-A2 残留提示）。
5. **9 屏的精确清单口径**：原型注册表显式列出 8 个 agent/workspace 屏
   （`prototype/relay.html:3285-3295,3317-3321`），用户口径说 9 个；本文按
   「8 个注册屏 + 同族自动化控制台」覆盖，若用户所指第 9 屏是别的
   （如 `d-createws`/`d-wsgrant` 工作区建群族），执行前须逐屏对账——**这一条只影响范围核对，
   不改变「agent 界面不保留、不列 C 类」的判定**。

### 6.2 不可逆性与已知环境边界

- 删除不可逆；`.sqm` 一旦再改就放弃回滚（AGENTS §2.3）——本分析明确**不在编排移除批碰 schema**。
- 本文是静态源码核实，**没有跑全量真机**，也没有在删除后的树上跑过编译/门禁；所有「真跑验证」
  都是**执行时必须补做**的动作，不是本文已经取得的绿。
- 已知基线环境红：`libluciola_uniffi` 缺失导致 `:core:jvmTest` 部分失败、
  `AgyAuthProbeTest`（本机装了 agy）、`LuciolaNativeDirResolutionTest`（基线变异门）——
  它们的红不能算作移除造成的回退，也不能靠它们掩盖真回退（逐条归属见
  `rust-strip-step3b-remaining-crates.md:95-109,342-353`）。
- 历史证据里的旧类名/旧表数（「4 张表」「84 文件」等）是历史读数，不代表当前 HEAD；
  本文所有计数都按 §0 口径重新实测。

### 6.3 如果要求「一次性全移除」——具体障碍清单

1. bot 通道替代未接进产品（P1，`ARCHITECTURE-REVIEW-2026-11-24.md:34-35`），B 类无替代。
2. 编排模块内部 A/B 强耦合，`DesktopExtension` 25 处引用，无法按类拆成可编译小批（§0.2）。
3. 桌面装配唯一入口 `desktopApp/Main.kt:125` 与 3 个端口注入点必须同时重写（§4.5）。
4. 4 道 shadow 门 + `orchestratorCutoverGate` 的输入在编排里，删编排必须同批改门禁 + 三处同源
   （§4.6）；这不是「顺手删测试」而是拆掉一整套判据设施。
5. 设计门禁基线里 7 个 agent 屏条目要按量具缺口纪律逐字核对后记账（§4.6）。
6. 14 个 `.sqm` 里的 Agent 表 DDL + 写死的 schema version 25 断言（§4.4）——不能因为「agent 表
   已删」就顺手清理迁移，那会毁掉老库升级路径。

> **最终判断**：不是「移除 agent/编排会让 IM 核心功能大面积破坏到无法分批」——
> A 类（含 9 屏，用户已给口径）可以安全分批移除；**但编排模块整体属于「当前无法安全移除」**：
> bot 通道替代未就位、装配与门禁耦合未解，贸然全删会以静默丢失的形式破坏 IM 消息流。
> 先把 A 类分批做完，B 类等替代路径有产品级证据后再开批，C 类等用户裁决。

---

## 7. 证据索引（本文引用的在库文件）

- `AGENTS.md:134`（§2.1 边界门禁）、`AGENTS.md` §2.3/§2.4/§2.7/§7.1/§7.2（迁移/命名/可复现/提交纪律）
- `tools/platform-boundary-whitelist.json:3-4,7-47,58-81`（裁决/七类能力/禁止标识/良性反例）
- `ARCHITECTURE.md:18`（基础能力与大脑分离）
- `design/runtime-evidence/2026-11-20-platform-boundary-gate.md:5,15-35,43-53`（Vision 转录/判据/不误拒）
- `design/runtime-evidence/bot-era-sqldelight-schema-trim.md:12-26,42-56,69-85,104-128,137-166,265-284`（逐表裁定/存活依赖/历史教训）
- `design/runtime-evidence/agent-tables-removed-memory-store.md:14-28,32-50,69-84`（8 表真删与内存态换源）
- `design/runtime-evidence/ARCHITECTURE-REVIEW-2026-11-24.md:34-47`（P1 地基未接产品 / P3 编排深嵌 / P5 边界模糊）
- `design/runtime-evidence/rust-strip-step3b-remaining-crates.md:16-48,143-156,193-194`（按真实消费者判定、防误伤先例）
- `prototype/relay.html:3285-3295,3317-3321`（9 屏族注册表）
- 源码 file:line 见 §2.2、§3、§4 各表（全部为本工作树实测）
