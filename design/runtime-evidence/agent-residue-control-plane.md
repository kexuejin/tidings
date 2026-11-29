# agent 残留清理 · 批 5：agentNode 控制面 + 收尾（2026-11-25）

> 工作树：`.agents/worktrees/refactor/ra-orch`，分支 `refactor/ra-orch`，基线 `86dc9324`（与 main 同点）。
> 未新建 worktree、未合并 main、未 rebase。来源证据：`AGENT-RESIDUE-AUDIT-2026-11-25.md` 桶 A-5 + 桶 C 裁决。
> 硬约束遵守情况：fail-closed 不造假绿、不刷无关基线；未动 wire key / 取值域 / bot 身份 /
> workspace / 员工 / driver / team-task-board / inboxWorkspaceUnits / Subagent 层级；
> `design/runtime-evidence/` 历史证据未改写；改动只落在 agentNode / agent-contract / bot-im /
> core（仅注释）/ composeApp（仅注释）/ tools（driver 真源校验器）/ scripts（MCP 工具）/ README_EN。

## 1. 结论与提交序列

A-5 三条全部完成，外加批 4 遗留的裸 KDoc 与 README_EN 收尾。桶 C 按用户倾向只标注不改代码。
判定标准始终是「**生产活代码有没有真实消费者**」，不看名字里有没有 `Agent`。

基线 `86dc9324` 起，一件事一条（每条独立可评审）：

| commit | 内容 |
|---|---|
| `68ae197c` | 多棒审查选人链摘除（保留身份卡静态 role 字段） |
| `b65a494c` | employee.update 工具面删除（含 MCP 两个 roster 工具） |
| `37bd0898` | core/Payloads 的 bot 前缀注释订正（core 范围内独立一条） |
| `6870c1c2` | bot-im / agentNode / composeApp 注释口径订正 |
| `d9f69690` | README_EN bot 口径对齐 |
| 本条 | 本证据落档 |

## 2. 任务 1 · 多棒审查选人链（删除清单）

核实口径：全仓 `.kt`/`.json`/`.py` grep（排除 `.agents/worktrees` 旧分支与 `build/` 产物），
区分活代码、KDoc 自引与只自证自己的测试。`platform-boundary-whitelist.json:74`
的 `deniedMarkers` 明禁「多棒审查」。

| 对象 | 处置 | 死性证据 |
|---|---|---|
| `BotProfiles.defaultWorkerKey` / `defaultReviewerKey` / `crossVendorReviewerNames` | 删 | 除定义行外零引用 |
| `BotProfiles.workerPreference` / `reviewerPreference` | 删 | 只被上面三个函数读 |
| `BotProfiles.Role`（`{WORKER, REVIEWER, BOTH}`）与 `Profile.defaultRole` | 删 | 消费者只剩 mapping 自身、`PluginRegistry` 传参与两个测试断言 |
| `CliDriverSpecs.workerKeys` / `reviewerKeys`（`:236-242`） | 删 | 唯一消费者是 BotProfiles 的两个 preference 与守卫断言 |
| `CliDriverSpecs.Spec.workerPriority` / `reviewerPriority`（`:203-242`） | 删 | 只被上面两条派生表与 JSON 投影读 |
| `DriverSpecRuntime` 两行 `o.integer("…Priority")`（`:69-70`） | 删 | 只喂被删的 Spec 字段；`integer()` helper 仍被 authProbe.exitCode 使用，保留 |
| `driver-specs.json` 七家 × 2 条 priority 字段 | 删（14 行） | 与 Kotlin 声明同步去掉；顶层 note 的「身份卡 10 字段」订正为 8 字段 |
| `tools/driver-spec-project.py` 的 `DRIVER_KEYS` 两项 + 取值校验循环 + selfTest 夹具 | 删 | 否则 `:driverSpecDrift` 会把去掉字段的真源判为「缺字段」——量具必须跟真源一起改，不是刷基线 |
| `CliDriverCoverageGuardTest` 两条「必须从身份卡派生 worker/reviewer」断言 | 删 | 断言对象已不存在；替换为反向钉（§6） |

**保留**（用户明令）：
- `BotProfiles` 本体：`registerProfile` / `unregisterProfile` / `knownKeys` / `profileOf` /
  `normalizeKey` / `resolveKey` / `vendorOf` / `EXTERNAL_PLUGIN_VENDOR` —— `PluginRegistry:75-80`
  动态档案、`ControlPlane.resolveCliDriver` 键归一仍在用。
- 按 lead 裁决（A 保守方案）保留 `CliDriverSpecs.Role` / `Spec.role` / JSON `role` /
  `driver-spec-project.py` 的 `ROLES` 必填校验与 selfTest 注入：`role` 是 `:driverSpecDrift`
  必填取值域，动它要改门禁量具 + 七家 JSON，风险大于收益。**如实标注：该字段现已无任何
  生产消费者，是无消费者零件，彻底清需单独一批改 JSON 取值域 + 门禁量具 + selfTest。**

## 3. 任务 2 · employee.update 工具面（删除清单）

核实：`rosterWriter` 生产代码零赋值，唯一赋值在 `RosterToolRouteTest` 的 `FakeRosterPort`；
`DesktopMinimalHosting` 不装配该端口 ⇒ 三条路由在生产恒 503（详情见审计 A-5）。

| 对象 | 处置 |
|---|---|
| `RosterTools.kt`（动作名 `employee.update` / brief / 参数校验 / Call） | 文件改名 `RosterWritePolicy.kt`，只留档位策略类 |
| `RosterWritePort.kt`（`RosterEmployeeSnapshot` / `RosterWriteResult` / `RosterDenial`） | 整文件删除 |
| `ControlPlaneToolRoutes.kt`（`listTools` / `listToolEmployees` / `invokeTool` + 审批卡 + 前后值回执 + 503/404/403 分支） | 整文件删除 |
| `ControlPlane.rosterWriter`、`rosterApprovalTtlMs` 两个构造参数 | 删除（唯一消费者是上面已删的路由） |
| `ControlPlane` 三条路由：`GET/POST /v1/bot/tools`、`GET /v1/bot/tools/employees` | 删除 |
| `RosterToolRouteTest.kt`（6 条只覆盖 503 死面与假端口） | 删除 |
| `RosterToolsTest.kt` → `RosterWritePolicyTest.kt` | 删 5 条工具目录/参数校验用例，保留 1 条档位 fail-closed 判据 |
| `scripts/tenon-mcp-server.py` 的 `tenon_roster_tools` / `tenon_roster_call`（头部说明 + 两个 tool schema + 两个 handler + HANDLERS 注册） | 删除（lead 同意，避免 503 死面换 404 死面）；其余 MCP 工具不动 |
| `TeamToolRemovedGuardTest` | 改为「工具面退场反向钉 + live 保留项 + bot 身份存活钉」 |

**保留**（用户明令）：`RosterWritePolicy`（`RosterWriteTier` 取值来自 `:core` 单一源；
设置界面 `DesktopRosterWriteSection` / `DesktopTrustedDevicesPanel` live）、
`EmployeeProfileProjection`（bot 席位/工作区数据 live）。两者均未改逻辑；
`RosterWritePolicy` 的 KDoc 去掉「agent 写档位」和 HTTP 写路由的不实说法，只读文件语义不变。

## 4. 注释修正（任务 3）

| 文件 | 修正 |
|---|---|
| `bot-im/.../BotMessageBridge.kt:152` | 去掉已删 `agentSenderIdFor`；写清 `BotSenderId.of` 产出 `bot:<hostNodeId>:<botKey>` |
| `core/.../Payloads.kt:172-174` | 三个生产点/两个消费点的旧口径改 `BotSenderId.of` / `parse`；保留 801/113 历史读数，补「无兼容层」；（独立 commit `37bd0898`，严格在 core 范围） |
| `agentNode/.../ControlPlanePluginGateway.kt:339-342` | 去掉已删的 `AgentInvokeExecutor` desktopApp 实现说法 —— 第二调用方是 `UserScheduleRunner`；接口在 `:app/commonMain`，由 `RelayController.invokeExecutor` 持有；顺带订正同文件 `onHostCardAction` 的悬空 desktopApp 引用（:737） |
| `agentNode` 三处 `CognitiveFlow`（`ControlPlane` / `ReadOnlyToolPolicy` ×2 / 其测试） | 改「派单侧注入的纯函数白名单」，不再点名已删符号 |
| `composeApp/.../DesktopShell.kt:175`（批4 裸 KDoc） | 去掉已删 `AgentHubDetailUi` 引用，改中性实体视角描述 |
| `composeApp/.../MarkdownMessage.kt` / `RosterWriteSection.kt`（连带） | 前者 `agent:` 形态与 `agentSenderIdFor` 引用改 `bot:` / `BotSenderId`；后者去掉已删 `/v1/bot/tools` 的说法 |

## 5. README_EN 对齐（任务 4）

只改 `README_EN.md`：标题 `Private Agent Collaboration Platform` → `Private Bot Collaboration
Platform` 并点明 bot 一等群成员/编排归插件；`Builtin 5 CLI Agents` → `Builtin CLI Drivers`
（架构定位 §5 与关键特性 §2）；badge `Agents` → `Bots`；`@Agent routing` → `@bot routing`；
模块结构里 agent-contract/agentNode 的描述去「Agent 控制面」字眼。
**保留**模块名 `agentNode` / `agent-contract`、`PPE-1 Agent extension`（协议名）、`AGENTS.md`
文件名与 gradle 任务路径 —— 这些是「agent = bot 同义」的正确表述，不是 agent 时代功能宣传。

## 6. 桶 C · 按用户倾向只标注不改代码

1. **brain 契约簇**（`agent-contract/brain-contract-spec.json` + `brain-contract-types.md` +
   gate/selfTest + AGENTS §1 清单 + spike/example）：冻结保留。**无生产消费者；`:brainContractGate`
   只验 spec↔typed 文档对拍，不提供防重引入能力；真正的防御由
   `platform-boundary-whitelist.json` 的 deniedMarkers 承担**（扫根含 agentNode/src/main）。
   之前把它说成「防御性保留」不准确，此处如实更正。
2. **ChannelOrchestrator / `/v1/bot/channel`**：良性休眠（bot 通道幂等接收/租约），
   `ControlPlane.channelOrchestrator` 默认 null、生产零注入。语义正确，**保留并标注接线缺口**
   （接线启用或删除需单独裁决）。
3. **InboxInjectionTrace**：`ControlPlane.inboxTrace` 有写入、`snapshot()` 无生产读取消费者
   （只有测试读）。语义正确，**保留并标注接线缺口**（非 agent 残留）。
4. **team-task-board / `ATTACH_TEAM_ACTION_PREFIX`**：live bot 派单卡 wire 类型与动作前缀
   （`AgentCards.kt:1123` live 消费），名字不动。
5. **原型专有名词**（`Anthropic Agent SDK` / `Echo Mock Agent` 等）与
   `ScreenshotPreviewsAgents.kt` 文件名：保留（改文件名会动配对台账键）。

## 7. 反向钉与验证读数

反向验证（真红真恢复，剥注释源码守卫）：

| 守卫 | 注入 | 红读数 | 恢复后 |
|---|---|---|---|
| `CliDriverCoverageGuardTest.reviewSelectionChainStaysRemoved` | 往 `BotProfiles` 注回 `defaultWorkerKey` | `tests=1 failures=1`，message「不许复活选人链零件：defaultWorkerKey」 | `tests=1 failures=0` |
| `TeamToolRemovedGuardTest.theToolSurfaceIsGoneFromLiveCode` | 生产源码注 `const revive = "employee.update"` | `tests=1 failures=1`，message「工具面零件复活：employee.update」 | `tests=1 failures=0` |

两条守卫都扫活代码（`GuardSourceScan.stripComments`），不会因说明性注释提到旧符号而假红；
`reviewSelectionChainStaysRemoved` 还扫 `driver-specs.json` 真源，防止 priority 字段从 JSON 复活。

门禁（AGENTS §1 全量 34 条，`--continue`）：**BUILD SUCCESSFUL in 1m 38s**，零红。
含 `:driverSpecDrift` / `:driverSpecSelfTest` / `:botContractGate` /
`:platformBoundaryGate`（deniedMarkers 明禁「多棒审查」）等全部门禁。
`:staleCommentRefGate` / `:constructionTraceGate` / `:cjkLiteralGate` 通过
（CJK 当前 51 = 基线 51，未新增）；`tools/unused-imports.py --check`、
`python3 -m py_compile scripts/tenon-mcp-server.py`、`tools/check-design-palette.py --css-vars` OK。

## 8. 验证读数与诚实边界

八个测试任务串行（`--continue --max-workers=1`，最终版跑在全部代码改动落盘之后）：

| 任务 | 读数 | 判定 |
|---|---|---|
| `:cli:test` / `:agent-contract:test` / `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` | 通过 | — |
| `:core:jvmTest` | 1101 tests / 10 failed / 34 skipped | 既有基线：`UnsatisfiedLinkError: libluciola_uniffi.dylib`（DeviceTrustPolicyStoreTest ×4、SecretlessPairingAdmissionTest ×6），本机缺原生库 |
| `:app:jvmTest` | 1144 tests / 1 failed | 既有基线：`OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte` 30s P2P 超时 |
| `:agentNode:test` | 711 tests / 1 failed / 1 skipped | 既有基线：`AgyAuthProbeTest…`（本机装了已登录的 agy，用例假设缺二进制 ⇒ UNKNOWN） |
| `:desktopApp:test` | 200 tests / 1 failed | 既有基线：`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` |

- **基线红（未修、未重刷、如实标注）**：上表四条全部与本次删除无因果关系
  （两处 luciola 原生库、一处 agy 本机安装、一处 P2P 30s 超时）。未改断言、观测预算或基线。
- **role 字段是有意留下的无消费者零件**（§2），不声称「选人链颗粒无留」；彻底清需另起一批。
- **桶 C 全部只标注未改代码**（§6），没有借本批做接线启用或契约退役。
- **注释边界**：调查中还发现 `composeApp/ChatMessageList.kt`、`core/DeclaredAgentLookup.kt`
  与 `Payloads.kt:71/74` 等处仍有 `agent:` 形态的旧注释；本批只改任务点名处与同文件明显悬空引用，
  其余未在清单内，未越界扩散，留待后续批次统一订正。
- **历史证据未改写**：`team-folder-removed-ui.md`、`agent-to-bot-batch-d-routes.md`、
  `agent-residue-domain-cleanup.md` 等仍按当时事实描述（含当时的目录/路由/工具面），
  按 §6 冻结；本文件是新证据，不回改历史。
- 未合并 main、未 rebase、未新建 worktree、未改基线、未动 wire/身份/员工/driver/team 派单/inbox/Subagent。
