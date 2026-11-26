# team folder 退场：批 3 · UI / 原型 / 台账（删除清单 + 消费者核实 + 反向读数）

> 用户裁决「全清，连协议字段（最彻底）」。本文只覆盖 **`:composeApp` / `:agentNode` /
> `:androidApp` 截图夹具 + 原型 / 台账 / 逐键基线 + 本证据**；`core` 协议层见
> `team-folder-removed-protocol.md`，`:app` 域层见 `team-folder-removed-domain.md`。
> 工作树 `refactor/ra-orch`，起点 HEAD `d02a8c6a`（与 `main` 同步），未新建 worktree、未合并 main。
> 本序列处于 §7.2 的不可编译中间态终点：**只有本批末尾全仓编译恢复**。

## 1. 整文件删除（逐个核实为 team 专属）

| 文件 | 核实结论 | 消费者核实 |
|---|---|---|
| `feature/conversations/TeamFolderRows.kt` | `TeamBadge` / `TeamLabelRow` / `TeamMemberRow` 只服务 team 折叠行 | 唯一调用点 `ConversationListPanel` 的 team 分支（同清理） |
| `feature/conversations/TeamFolderProjection.kt` | `FeedRow.Session/TeamLabel/Member` + `foldTeamRows` 全部围 team 折叠构造 | 生产唯一消费者 `ConversationListPanel`；测试 `TeamFolderProjectionTest` 同删；工作区行有独立 `WorkspaceFeedRow`，不依赖本文件 |
| `ui/components/TeamRosterDialog.kt` | 团队花名册 + 执行档配置整屏 | 唯一调用点 `GroupInfoDialog` 的 team roster 分支（同清理）；测试 `TeamRosterDialogFormTest` 同删 |
| `ui/components/DriverModelPicker.kt` | 模型目录下拉只由 `TeamExecutionPort` 供给，批 2 删端口后生产 0 消费者（`rememberDriverModelCatalog` / `DriverModelPicker(` 全仓 grep 只有本文件声明） | 随文件删除；`DriverAuthUi` 的模型目录**模型**仍在 app，UI 入口已无通路 |
| `guards/TeamFolderWiringGuardTest.kt` / `guards/TeamRosterWiringGuardTest.kt` | 守卫对象已删，留着就是永远红的死测试 | 同删，换成 `TeamFolderRemovedUiGuardTest`（§5） |
| `TeamFolderProjectionTest.kt` / `TeamRosterDialogFormTest.kt` | 纯 team 测试 | 同删 |

## 2. 混合文件：只摘 team 分支，保留的能力逐项点名

| 文件 | 摘掉的 team 接缝 | 保留（核实） |
|---|---|---|
| `ConversationListPanel.kt` | `teamFoldersByConv` / `expandedTeamConvs` / `onToggleTeam` / `onMentionMember` 四个参数；`foldTeamRows(...)` 投影；`FeedRow.*` 四分支 | 现在直接 `itemsIndexed(feed)` 分派会话行与 `WorkspaceFeedRow`，工作区行、选中态、草稿预览、分割线、尾插槽逐字保留 |
| `ConversationRow.kt` | `teamSlot` 插槽与其 invoke | 会话行本体（含置顶/静音/草稿/密度的全部呈现）不变 |
| `ConversationsScreen.kt` / `DesktopConversationWidgets.kt` / `DesktopConversationsPane.kt` | 折叠态 holder、`initialExpandedTeamConvs` 截图接缝、四档侧栏的 team 透传 | 手机/桌面共用同一滚动体；工作区下钻、搜索、桌面四档布局不动 |
| `ChatScreen.kt` | 整队候选 / 队员候选两段投影、`isTeam` 传参 | 席位 @ 候选、`seatsMatchingToken` 判据、胶囊的工作区/会话绑定全保留 |
| `AgentContextCapsule.kt` | `CapsuleAgentInfo.isTeam` 与胶囊上的 Team 徽标 | 工作区选项、默认工作区、点击/键入/回复唤起状态机全保留 |
| `ChatScreenArgs.kt` / `ChatDialogs.kt` / `GroupInfoDialog.kt` / `SetGroupAgentWorkspacesDialog.kt` | `onSetTeamRoster` / `onAttachTeam` / `teamExecutionPort` / `teamProfiles` / `TeamAttachSection` / 团队徽标与名册按钮 | 入驻 / 去暴露 / 移除席位 / 项目目录指针 / 宿主目录端口 / **普通群成员长按 @**（`onMentionMember`）全部保留 |
| `App.kt` / `DesktopChatPane.kt` / `DesktopPreviewActions.kt` | 手机与桌面的 team 动作装配、预览空实现 | bot 工作区入口、`hostDirectoryPort`、`DesktopPaneActions` 其余方法不变 |
| `Common.kt` | 7 条 team 横幅的 `when` 分支与文案 import | 群 / 员工 / 工位 / 文件柜 / 审批横幅逐字保留 |
| `ChatBubbles.kt`（批 2 尾巴 1） | 旧 `NoticeKind.TeamMentionAmbiguous` 消费 | **改名**为 `NoticeKind.AgentMentionAmbiguous`；资源键同步 `chat_team_mention_ambiguous` → `chat_agent_mention_ambiguous`（中英两份 strings.xml），歧义提示能力不变 |
| `agentNode`：`RosterTools` / `RosterWritePort` / `ControlPlaneToolRoutes` | `team.create` / `team.update` / `team.roster.read` 三个动作、端口 team 方法、团队 404/审批/回执分支 | `employee.update` 的目录、参数校验、审批卡、前后值回执、档位读写**逐字保留**。删前核实：`examples/plugins` 与 port-invoke 契约 0 处 team 工具调用；`scripts/tenon-mcp-server.py` 只是通用透传（动作名现取宿主目录），无硬编码调用，因此不会让插件失败 |
| `agentNode/plugins/PluginManifest.kt` | `core:TeamMemberInfo` 悬空引用、`EntityTypes.SINGLE/TEAM` 悬空引用 | 本地 `PluginAgentRef(agentId,name,role)` 承载清单里的 bot 身份；`"team"` 只保留为**旧清单形态标签**（常量名 `LEGACY_COLLABORATIVE_TYPE`），它表示插件有多个可 @ 身份，与已退场的 team folder 不是同一个概念。KDoc 明确写了两者区别，避免未来误删。`leader` / `members` 是 bot senderId 的唯一来源，删了会重现「@ 了没反应」 |
| `agentNode/drivers/CliDriverCoverageGuardTest.kt` | 指向已删 `TeamRosterDialog.kt` 的反向钉 | 改成扫全部 composeApp 生产 UI：`"codex" ->` 这类手写驱动名分支只允许存在于 `DriverBrand.displayNameOf`，单测绿（防"第二份名表"的判据没被弱化） |

**批 2 尾巴 2（`team-task-board`）未按字面改名——用户裁决 sanction 的处置**：生产者仍在
`app/domain/AgentInvokeBoardCard.kt` 与 `RelayControllerAgentInvokeComponent.kt`（以及 core 测试夹具），
本批硬约束「不动 app/core」。只改消费端会让新 UI 认不出旧卡，正是 AGENTS §3 的**静默丢卡**形态。
按 lead 裁决：composeApp 继续认旧串，证据如实标注「需 app/core 同版本改名，超出本批硬约束」。
同类保留的还有 `TEAM_NOT_IN_GROUP` / `attachTeamId`（app 生产 decider 的 blocked 卡契约）和卡片占位
label `"Team"`（无生产发射者，删掉会让历史卡多出一行冗余步骤）；它们不是 team 名册/档案/派单能力。

## 3. 原型 / 台账 / 基线

- `prototype/relay.html`：删屏定义 `{id:'m-home-team-folder-open', …}`、渲染函数
  `screenHomeTeamFolderOpen()`、派发表项 `'m-home-team-folder-open': screenHomeTeamFolderOpen`。
  原列表上的团队药丸仍在（像素不变，故其它屏的取值集合不受影响），但其点击目标改为
  `m-home-recent`，不再指向已删屏。
- `prototype/shoot-relay.py` / `shots-manifest.json`：删 `m01d-team-folder` 拍摄项与清单项，
  `frame_count` 117 → 116。
- **gitignored 台账** `docs/plans/2026-10-10-relay-screen-pairing-ledger.md`：删
  `m-home-team-folder-open` 对应行（未 force-add）。
- 基线：`tools/design-screen-diff-baseline.json` 带 reason 重投影（`designScreenDiffBaseline`）。
  逐键 diff 如下，证明**只删该屏的 5 个键**：

  ```
  before 396 keys / after 391 keys；rowCount 75 → 74
  removed: m-home-team-folder-open|font-size|proto
           m-home-team-folder-open|font-weight|proto
           m-home-team-folder-open|radius|proto
           m-home-team-folder-open|spacing|code
           m-home-team-folder-open|spacing|proto
  added:   0
  changed: 0
  generatedAt 94bfe489f105 → 586832f5a271（原型 sha 随之变化）
  ```
- `design/design-spec.json`：手写的 `componentSpecs.TeamRosterDialog` 条目删除、
  `DesktopInspectorPane.previews` 去掉已删的 `DeskAgentsWidePreview`；易变字段用投影器 `--write`
  刷新（只更新 sites / 行号，书写段未动），`designSpecDrift` 绿。

## 4. 既有债顺带清（lead 裁决并入本批）

`androidApp` 截图夹具里 `DesktopView.Agents` 已在批 2 的 agent 残留屏收尾中从生产枚举删除，
但 `ScreenshotPreviewsDesktop.kt` / `ScreenshotPreviewsTablet.kt` 仍引用它 ⇒ HEAD 上
`:androidApp:compileDebugScreenshotTestKotlin` 本就红。为达成「全仓编译恢复」硬指标：
- 删 `agentsView` 预览槽与六个引用该槽的帧函数
  （`desk-agents-{expanded,wide,medium,compact}` / `tablet-agents-land{,-dark}`）；
- 删无注解、无帧的死函数 `RemoteViewErrorViewerPhonePreview`；
- 台账里没有这六帧的对应行（grep 0 处），故无台账改动；
- **没有**改 `design-preview-pairing-baseline.json` 的其它条目，也没有用它做掩盖：
  `designPreviewPairingGate` 报 `OK — 112 条判定无退化`。

## 5. 验证读数（不造假绿）

| 项 | 读数 | 说明 |
|---|---|---|
| 8 模块 `jvmMainClasses/jvmTestClasses/classes/testClasses --continue` | **BUILD SUCCESSFUL** | 本批硬指标；起点 HEAD 有 100+ 条悬空引用错误（见 §1/§2 删除清单） |
| 八模块串行测试（`--max-workers=1`） | core 1101/10 红、app 1190/0、cli 6/0、agent-contract 27/0、composeApp jvm 807/0、composeApp androidHost 399/0、agentNode 723/1 红、desktopApp 200/1 红 | 两个 composeApp 源集、app、cli、agent-contract 全绿；红项全是下列既有环境/基线红，`CliDriverCoverageGuardTest` 已按 §2 适配后复跑绿 |
| 反向钉（UI） | 注入 `expandedTeamConvs` 到 `ConversationListPanel` 活代码 ⇒ `TeamFolderRemovedUiGuardTest.noTeamFolderSeamSurvivesInUiProductionCode` 红并报出文件；删掉探针 ⇒ 绿 | 2 用例 |
| 反向钉（agentNode） | 注入 `fun createTeam()` 到 `RosterWritePort` ⇒ `TeamToolRemovedGuardTest.noTeamRosterPortMethodSurvivesInLiveCode` 红；恢复 ⇒ 绿 | 3 用例，其中一条钉住 bot 清单 leader+members 的 senderId 仍在 |
| `designScreenDiffGate` / `designPreviewPairingGate` / `designFormPairingGate` / `designIconGate` / `designConvergeGate` / `designDpDebtGate` | 绿 | 逐键 diff 见 §3 |
| 门禁全集（§1 清单 36 项） | 绿（`designSpecDrift` 经 §3 修正后复跑绿） | `--continue` |
| `tools/unused-imports.py --check` / `tools/check-design-palette.py --css-vars` | OK | 无未使用 import、无新色值 |
| `designDupFrameGate` | **红（基线，非本批引入）** | `androidApp/src/screenshotTestDebug/reference` 下 0 张 PNG；本批不补参考图、不 `--allow-empty` |

**基线红（如实标注，均未改校验、未拿未校验 dylib 补绿）**：
- `:core:jvmTest` 的 10 条 luciola native 用例（`SecretlessPairingAdmissionTest` 6 +
  `DeviceTrustPolicyStoreTest` 4，`UnsatisfiedLinkError` / `NoClassDefFoundError`）；
  `desktopApp:verifyLuciolaNative` 本轮实测 85 checksum MATCH，不是 checksum 漂移。
- `:agentNode:test` 的 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：
  本机 PATH 上有 `agy` ⇒ 与「不存在」的合成前提冲突，环境依赖型既有红，本批不动探针。
- `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （200 条里 1 条红）：源码变异探针在本机的既有红，与本批 UI 删除无关。
- `:designDupFrameGate` 0 图（见上）。

## 6. 诚实边界

1. **协议/卡片串保留项**：`team-task-board`、`TEAM_NOT_IN_GROUP`、`attachTeamId`、占位 label
   `"Team"`、`settings.team`（用户资料「团队」字段）、`AgentContextCapsule` 注释里的历史
   `@e2e-team` 读数——前四类受「不动 app/core + 不静默丢卡」约束，后两类是资料字段/历史注释（§6）。
2. **agentNode 的 `"team"` 形态标签**：只作旧清单兼容值，KDoc 已说明不是 team folder；
   删除它会让存量 `examples/plugins/echo-team-plugin` 与构建期门禁夹具注册失败。
3. **脚本描述陈旧**：`scripts/tenon-mcp-server.py` 的 MCP 工具描述仍提到「create a team」，
   但它是通用透传（动作名现取宿主目录），不影响插件功能；脚本超出本批硬约束未改。
4. **原型团队药丸仍在**：只删除目标屏与派发表项，未改其像素，以保证其它屏逐键 diff 为 0。
5. **提交序列**：只许按 §7.2 理解——本序列末尾那条才是全仓编译恢复点；中间提交各自记录
   一个独立的删除/清理动作，不冒充独立可编译交付物。
6. **提交后自检**：`tools/*-apply.sh`（bot-contract / plugin-adapter / plugin-port-invoke /
   plugin-write-scope）、`tools/design-converge-apply.py` 与各 `tools/*-gate.py` 仍在 HEAD 且未被
   本批改动；未 force-add 被忽略的台账；未合并 main。
