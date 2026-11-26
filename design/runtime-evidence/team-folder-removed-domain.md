# team folder 退场：批 2 · app 域层（逐文件核实 + 反向验证）

> 裁决：用户「全清，连协议字段（最彻底）」。本文只覆盖 **`:app` 域层 + app 测试 + 本证据**；
> `core` 协议层见批 1 证据 `team-folder-removed-protocol.md`，`composeApp` / `agentNode` /
> `androidApp` / UI 与自动化属批 3，本批没有触碰。
> 工作树 `refactor/ra-orch`（HEAD 序列 `d02a8c6a → e8b1e5cb → 2dca71de`），
> 与 `main` 同步起步，未新建 worktree、未合并 main。

## 1. 逐文件处置清单

### 1.1 整文件删除（9 个生产文件，逐个核实为 team 专属）

| 文件 | 核实结论 | 消费者核实 |
|---|---|---|
| `domain/TeamFolders.kt` | 全文件只做「群元数据 → team 折叠清单」 | `teamFoldersByConv` 在 app 生产 0 消费者；测试 `TeamFoldersTest` 同删 |
| `domain/model/TeamFolderUi.kt` | `TeamFolderUi` + `TeamMemberUi` 只服务上者 | app 生产 0 消费者 |
| `domain/TeamProfile.kt` | 团队档案模型 + `byTeamId` / `groupsReferencingTeam` / `teamDisplayName` | 仅被 `TeamProfileWritePath`（同删）和 `AgentTeamProjection`（同清理）使用 |
| `domain/TeamScaffold.kt` | AI 建队解析与回落模板 | 仅 `DesktopPaneActions.generateTeamScaffold` / `RelayController.teamScaffoldBridge` 引用（同清理）；**其中没有非 team 模型** |
| `domain/TeamExecutionPort.kt` | 端口本体是 team 专属，但**文件里混着 driver UI 模型** | 非 team 模型已搬出（见 §1.2），端口本体删除 |
| `domain/TeamProfileWritePath.kt` | 团队档案写路径；**文件里混着 `agentKindOf`** | `agentKindOf` 已搬进 `EmployeeProfileWritePath`（见 §1.2），其余删除 |
| `domain/TeamPromptRouting.kt` | team/member/team-name 派单解析；**文件里混着 bot 席位点名** | bot 部分已搬进 `AgentPromptTarget.kt`（见 §1.2），其余删除 |
| `domain/ExecutionMatrixProjection.kt` | 团队执行矩阵（每团队一行的 driver 配置） | 仅 `ExecutionMatrixProjectionTest`（同删） |
| `domain/AgentAssignmentProjection.kt` | 团队任职表（`isTeam` / `teamSize` / 组员角色） | 仅 `AgentHubDetailUi.assignments`（同清理）与自己的测试（同删） |

随删的 11 个纯 team 测试（126 个用例）：`AgentTeamProjectionTest`(17)、
`TeamDeclarationWritePathTest`(14)、`TeamFoldersTest`(12)、`TeamProfileWriteGuardTest`(2)、
`TeamProfileWritePathTest`(23)、`TeamPromptRoutingTest`(19)、`TeamScaffoldReuseTest`(6)、
`TeamScaffoldTest`(17)、`UnattachedTeamWakeTest`(1)、`ExecutionMatrixProjectionTest`(8)、
`AgentAssignmentProjectionTest`(7)。

### 1.2 混合文件里救出的**非 team**能力（只摘 team 分支，不整文件丢）

| 被删文件里的符号 | 去向 | 为什么必须保留 |
|---|---|---|
| `DriverRosterEntryUi` / `DriverAuthCheckUi` / `DriverAuthStateUi` / `DriverAuthEvidenceUi` / `DriverAuthRemediationUi` / `DriverAuthStateEntryUi` / `DriverModelOptionUi` / `DriverModelCatalogStateUi` / `DriverModelCatalogEntryUi` | 新文件 `domain/DriverAuthUi.kt`，字段/枚举一字未改 | `EmployeeDriverOptions.kt` 的员工登记页、工位端口读它们；删了员工登记与登录态展示全失效。这是「team 文件里住着工作区能力」的真身 |
| `agentKindOf(self, agentId)` | 搬进 `EmployeeProfileWritePath.kt` | 员工入驻派生默认名（`kind-职责`）的唯一来源，3 处调用 |
| `resolvePromptTarget` 的**席位点名分支** + `addressedAgentKey` | 新文件 `domain/AgentPromptTarget.kt`（`PromptTarget.Seat` / `Ambiguous`） | bot 身份/路由/判据层能力：`@` 席位名/agentId 的目标解析、跨席位重名 fail-closed。删了会重现「@ 了没反应」与「随机挑一个执行」两种真机故障 |
| `pendingCountByGroup` | 留在 `domain/AgentTeamProjection.kt`（该文件只摘 team 投影，不整文件删） | 会话审批 → 群的工作区归因；团队卡流退场后仍在账（用户明确点名的边界文件） |

### 1.3 混合文件：只摘 team 分支（生产）

| 文件 | 摘掉 | 保留（核实） |
|---|---|---|
| `AgentTeamProjection.kt` | `AgentTeamUi` / `AgentTeamMemberUi` / `AgentTeamGroupRow` / `AgentTeamDetailUi` / `AgentTeamOrphanUi` / `agentTeams` / `agentTeamDetail` / `orphanTeams` / `teamDisplayName` | `pendingCountByGroup`（工作区审批归因） |
| `AgentHubProjection.kt` | `isTeam` / `teamSize` / `teamMembers` / `AgentHubTeamMemberUi` / `assignments` 及其装配 | `(hostNodeId, agentId)` 聚类、员工档案、工作区目录、审批两次归因、Urgent-First、产物——卡片流主体一字未动 |
| `GroupDeclarationWritePath.kt` | `SetTeamRoster` / `AttachTeam` / `DetachTeam` 命令与三个 `plan*`、`ROSTER_INVALID` / `TEAM_UNKNOWN` / `TEAM_PROFILE_BACKED`、`declarationRosterIssue`、审计摘要里的 team 形状 | `JoinSeat` / `LeaveSeat` / `UpdateSeat` / `AttachEmployee` / `DetachEmployee` 与 `planJoinSeat`/`planUpdateSeat`/…、`declarationTokenPool` 的席位名+agentId+参与者键三路、`baseRev` 并发判据、预算自检→落库→广播顺序、审计 |
| `RelayControllerGroupsComponent.kt` | `handleSetGroupTeamDeclaration` 入口、team dedup 维、prompt 目标里的 team/profile-team 分支 | 群成员/工作区主逻辑、`agentPromptRoute` 路由事实、`commitGroupMetaUpdate`、`groupMetaWithNicks`、带去重的补发（`freshRecipients` 保留 agent 维） |
| `RelayControllerMessagesComponent.kt` | 群模板配置桥 `onDelegationTeamConfig`、team/profile-team 目标解析 | 入站原子意图、追问/打断桥、快捷指令、`onAgentPrompt` 的 `mentionedAgentKey`（点名事实）、授权提示 |
| `RelayController.kt` | team 编制覆写、`teamExecutionPort` 覆写、`teamScaffoldBridge` / `generateTeamScaffold` / `teamScaffoldAvailable`、团队档案入口 | `saveEmployeeProfile` / `forgetEmployeeProfile` / `employeeMintWriter` / `hostDirectoryPort` / `agentWorkstationPort` / `onAgentPrompt` / `onAgentAbort` / `onAgentFollowUp` 全保留 |
| `SenderIdentity.kt` | `teamMembers` / `teamName` 进 `@` 池的两段 | 席位名 + agentId + 宿主 kind 三路 token、`representativeSeat` 判据、`groupParticipantRows` 候选行（bot @ 判据本体） |
| `RelaySettings.kt` | `teamProfiles` 字段与其 KDoc | `groups`、`employeeProfiles`、`profile.team`（`Limits.TEAM` 节点资料文本）、`LIMIT_TEAM`、全部工作区/消息偏好字段 |
| `BannerMessage.kt` | 7 条 team 横幅（`TeamRosterSaved` … `TeamProfileDissolved`） | 群/员工/工位/文件柜/审批横幅全保留，三处引用 team 横幅的 KDoc 同步改写 |
| `DesktopPaneActions.kt` | `setGroupTeamDeclaration` / `saveTeamProfile` / `dissolveTeamProfile` / `attachTeamToGroup` / `generateTeamScaffold` / `teamScaffoldAvailable` / `teamExecutionPort` | `addGroupAgent` / `removeGroupAgent` / `rebuildGroupSeatProjections` / `saveEmployeeProfile` / `forgetEmployeeProfile` / `employeeMintWriter` / `agentWorkstationPort` / `hostDirectoryPort` 全保留 |
| `model/MessageUi.kt` | `NoticeKind.TeamMentionAmbiguous` → 改名 `AgentMentionAmbiguous` | 歧义提示能力保留（席位多目标 fail-closed 仍会出这条 notice），只是不再带 team 品牌 |
| `QuickActions.kt` | `team config saved for this group: ` 回执识别 | status / diff / test 三族回执识别全保留 |
| `RelayControllerAgentInvokeComponent.kt` | `teamExecutionPort` 字段 | `agentWorkstationPort` / `hostDirectoryPort` / 驱动调用与派单端口全保留 |
| `ConversationDomainService.kt` | `onDelegationTeamConfig` 桥的声明与转发 | `onAgentPrompt` / `onAgentAbort` / `onAgentFollowUp` / `onQuickAction` / `diagnosticLogSink` 全保留 |
| `EmployeeProfileWritePath.kt` | —（只新增搬入的 `agentKindOf`） | 员工档案唯一写路径逐字未动 |
| `SelfIterationPolicy.kt` / `ChatInteractions.kt` / `InboxWorkspaceUnits.kt` | —（0 处 team 字样） | 工作区能力原样保留，未改一行 |

## 2. 批 1 悬空引用清理核对

批 1 从 core 删除的符号，在 app 里的全部引用已清零（逐符号 `grep` + 两次编译读数）：

| 已删 core 符号 | 批 2 前的 app 引用 | 处置 |
|---|---|---|
| `VirtualAgentMember.entityType` | 10+ 生产点、`AgentHubProjection` 等 | 随 team 投影/写路径摘除；测试构造点同步去掉该实参 |
| `VirtualAgentMember.teamMembers` | 生产 12+ 点 | 同上；`@` token 池保留席位名/agentId 两路 |
| `teamId` / `teamName` | 档案投影与写路径 | 随 `TeamProfile*` / `AgentTeamProjection` 删除 |
| `TeamMemberInfo` / `TeamMemberDraft` | 名册模型与命令入参 | 随 team 文件删除；无残留在签名里 |
| `VirtualAgentMember.isTeam` | 4 个生产文件 | 全摘；席位点名改用 core 保留的 `seatsMatchingToken` |
| `EntityTypes`（整文件） | 2 个生产文件 + 11 个测试 | import 与实参全清；取值域单一定义随字段一起退场 |
| `resolveTeamMention` / `resolveTeamNameMention` / `resolveTeamMemberToken` / `occupiedTeamMentionSpans` | `TeamPromptRouting`（已删）与其测试 | 全清 |
| `TeamRosterValidation` | `GroupDeclarationWritePath` / `RelayControllerGroupsComponent` | 全清；写路径校验改走保留的 token 池与 `declarationFor` |
| `CodecGroup` team 校验 | app 无直接调用 | 无改动 |

**反向核对**：批 1 特别保留的符号一个都没动——`agentId` / `hostNodeId` / `name` /
`allowedWorkspaces` / `defaultWsId` / `employeeId` / `employeeName`、`Limits.TEAM`
（节点资料 `profile.team`）、`seatsMatchingToken`（已搬进 `GroupMeta.kt`，bot @ 判据要用）、
`GroupMerge.memberMayRedeclareSelf`（普通成员 bot 工作区授权主路径）。守卫测试
`TeamFolderRemovedDomainGuardTest.botSeatAndWorkspaceCapabilitiesSurviveTheRemoval` 钉住
这些符号仍在。

## 3. 验证读数（不造假绿）

| 项 | 读数 | 说明 |
|---|---|---|
| `:app:compileKotlinJvm` | 绿 | 编译通过是本批硬指标（批 1 留下的跨模块中间态） |
| `:app:jvmTest --max-workers=1` | **1190 tests / 0 failed** | 末次全量绿（含新增 2 条守卫；见下观测预算偶发，共 9 跑 4 次偶发红） |
| 测试源码 `@Test` 数 | 1324 → 1191（净 −133） | 删 11 个纯 team 测试文件（126 例）+ 从混合测试摘掉 9 个 team 用例 + 新增 2 个守卫例；既有工作区/bot/员工断言一条没回退 |
| 反向钉 | 注入 `teamId` 到生产活代码 → 守卫红并报出文件名；删掉探针 → 绿 | `TeamFolderRemovedDomainGuardTest.noTeamSymbolRemainsInAppProductionCode` |
| `:cjkLiteralGate` / `:constructionTraceGate` / `:staleCommentRefGate` | 绿 | 无新增硬编码中文 / 注释无日期 IP 私人路径 / 无腐坏行号引用 |
| `:domainComposeFreeGate` / `:commonJvmApiGate` / `:envDependentTestGate` | 绿 | 域层仍零 Compose；common 源集仍无 JVM 专有 API |
| `python3 tools/unused-imports.py --check` | OK | 无未使用 import |
| `python3 tools/check-design-palette.py --css-vars` | OK | 未触及设计 token |

**观测预算偶发（如实标注）**：`OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte`
（真 UDP 传输 + 30s 等待上限）在本轮多次全量里**间歇性失败**：共 9 次全量跑中
4 次因它红，单跑 3 次里 1 次红；末次全量 `--rerun-tasks` 1190 全绿。失败信息是
`等了 30000ms 仍未发生：B 收到 patch.diff 并传完`（`Await.kt` 的等待上限，不是断言），
与批 1 证据里 `LinkK1Test` 同类，属 AGENTS §2.7-6 的观测预算偶发，且与本批 team 删除
无关（该用例不动任何 team 符号）。未改断言、未放宽预算、未把它算作持续失败，也未把它
当作「一次绿就证明没缺陷」。

**基线红（非本批引入）**：`:testStabilityGate` 连跑 3 轮均失败，失败全在 `:core:jvmTest`
的 10 条 luciola native 用例（`SecretlessPairingAdmissionTest` 6 条 +
`DeviceTrustPolicyStoreTest` 4 条，`UnsatisfiedLinkError` / `NoClassDefFoundError`），
与批 1 证据 §7 的读数逐条一致；第三轮另有一次 `QuestStreamLinkE2ETest` 超时（观测预算类）。
本批不改校验、不拿未校验 dylib 补绿。app 侧三轮中无持续失败。

## 4. 诚实边界（如实报，不硬删）

1. **跨模块残留留给批 3**：`composeApp` / `agentNode` / `androidApp` / `desktop-native/ui` /
   设计文档里的 team 消费者本批一律未碰（硬约束）。因此本批提交 1/2 处于 §7.2 的
   「不可编译中间态」序列中，**只有本批末尾 `:app:jvmTest` 是绿的**；全仓编译要等批 3 完成。
2. **`AgentTeamProjection.kt` 文件名保留**：按用户预核实「只能摘 team 分支，不能整文件删」，
   该文件现在只含 `pendingCountByGroup`。文件名带 team 是历史包袱，改名会牵动批 3 的
   UI 导入，故本批不改文件名，只清符号（守卫按符号判定，不按文件名）。
3. **`NoticeKind.AgentMentionAmbiguous` 改名需要批 3 跟进**：app 域层已改名，`composeApp`
   仍按旧名引用，批 3 需同步。旧名是 team 品牌，留着违反「全清」，故本批改域层并如实记账。
4. **一张卡片 type 字面量 `team-task-board` 暂留**：在
   `RelayControllerAgentInvokeComponent.kt` 的标签工单看板卡片里，它是给 UI 的卡片类型串，
   改它等于改卡片契约、需要 UI 同版本发布；本批不动生产 decider/自动化，留给批 3
   随 UI 一起改名。它不是协议字段，也不是 team 名册/档案/派单能力。
5. **没有拿不准的字段硬删**：每一处边界（driver 模型、`agentKindOf`、bot 席位点名、
   `pendingCountByGroup`、`memberMayRedeclareSelf`）都按「删了会让工作区授权或 bot @ 失效
   就保留」判据处理并在 §1.2/§2 给出证据；没有为凑「全清」牺牲能力。
6. **提交后自检**：`tools/*-apply.sh`（bot-contract / plugin-adapter / plugin-port-invoke /
   plugin-write-scope）、`tools/design-converge-apply.py` 与各 `tools/*-gate.py` 仍在 HEAD
   且未被本批改动（本批只写 `app/src/**` 与本文）。
