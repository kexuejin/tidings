# 删除 composeApp 底导「看板」tab —— 代码批证据

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，起点 `e64bd226`，与 main 同 HEAD）。
未新建 worktree、未合并 main、未推送。用户裁决「连看板 tab 一起删」。

## 1. 删除清单（逐个核实后操作）

| 位置 | 处置 | 核实依据 |
|---|---|---|
| `MobileNavigation.kt` | `MobileTab` 5→4（删 `Board`）；图标映射删 Board 分支（ic_list 随之不再被底导引用）；`when(tab)` 删 Board 分支；`BoardPane`/`BoardCard` 两个函数整段删除；相关 import 全清 | `MobileTab.Board` 全仓仅在本文件与守卫测试出现 |
| `MobileTabScreen` 签名 | 删除只服务 BoardPane 的 `messagesByConversation` 与 `onOpenConversation` 两个参数；`DesktopShell.kt` 两处调用点同步删实参 | 改前全仓 grep：这两个实参只出现在两处 `MobileTabScreen` 调用；`chatSlice` 在壳里另有大量消费，未受影响 |
| `feature/board/BoardProjection.kt`（89 行） | 整文件删除（`BoardEntry`/`BoardColumn`/`projectBoard`/`groupByColumn`/`boardEntriesForColumn`/`boardEntriesForTopic`/`boardTopics` 一并消失） | 唯一活引用是底导 BoardPane 与 `BoardProjectionTest`；`topicOf` 例外，见 §3 |
| `jvmTest/.../feature/board/BoardProjectionTest.kt`（93 行） | 随投影整文件删除；其中主题取数的 4 个场景已在 `feature/chat/MessageTopicTest.kt` 等价重建 | 见 §3 |
| `strings.xml` 中英各 6 键 | 删 `mobile_tab_board`、`mobile_board_empty_title`、`mobile_board_empty_hint`、`mobile_board_group_by`、`mobile_board_group_by_state`、`mobile_board_group_by_topic`；注释「五视图」→「四视图」 | 改前逐键 grep：这些 key 的 Kotlin 引用全在 `MobileNavigation.kt` 被删的代码里；`mobile_board_group_by` 是另外两键的子串，实际无独立消费 |

`MobileNavigation.kt` 310→201 行；`MobileTabScreen` 只剩会话（壳 pane 已画）/ Bot / 插件 / 设置四分支。

## 2. 一个字节都没动的卡类型（关键边界）

`task-board` / `team-task-board` 是**聊天里的 live bot 派单卡徽标**，不是底导看板：

- `feature/chat/AgentCards.kt:793` 的 `"task-board" -> stringResource(Res.string.card_type_task_board)`；
- `feature/chat/AgentCards.kt:807` 的 `"team-task-board" -> stringResource(Res.string.card_type_team_task_board)`；
- `card_type_task_board` 另被 `feature/conversations/ConversationRow.kt` 消费。

因此 `card_type_task_board` / `card_type_team_task_board` 两条文案（中英各一）**保留**；
`AgentCards.kt` / `AgentCardLogic.kt` / `AgentCardPolicyTest` / `AgentCardTypeCoverageTest`
以及 `app` 域层的 `AgentInvokeBoardCard.kt` / `BoardCardRev` 台账 / bot 身份与 wire key /
判据层 Rust / 生产 decider / 自动化：`git diff --name-only` 中一个都没有。
删 tab ≠ 删卡类型 —— 卡在聊天会话里照常显示。

另外 9 个 `workspace_board_*` 文案属于**已由 Batch A1 删除的桌面工作区看板**残留，
不是本次手机底导 tab 的资源；本批不动，留待独立的字符串清理批次。

## 3. `topicOf` 的去向（不能因删投影让聊天编译不过）

`ChatScreen.kt` 在筛选（主题 chip）与派生 `GroupTopicBar` 选项时真实调用 `topicOf`
（改文件前后分别位于 276/870 与 275/869 行），**不是残留 import**。

处置：`topicOf` 与私有 `TOPIC_IN_TEXT` 正则从 `BoardProjection.kt` **逐字迁到**
`feature/chat/MessageTopic.kt`（同包，故删掉 `ChatScreen.kt` 的 `feature.board.topicOf` import）。
逻辑不变：卡片 payload 的 `topic` 优先并去 `#`，退回正文 `#tag`，空值不吞正文主题。
新建 `MessageTopicTest.kt` 4 例覆盖：卡片优先、正文回退、普通消息无主题、空白卡片 topic
不盖掉正文主题。守卫新增 `chatKeepsItsTopicFilterAfterTheBoardFeatureIsRemoved`：
聊天屏不得再 import `feature.board`，且 `MessageTopic.kt` 必须继续提供 `fun topicOf(`。

## 4. 两屏共用组件的退化（用户裁决 A：保守）

核实结果：这些组件注释里的「两屏」指**桌面工作区看板 `AgentWorkspaceBoard`**，
不是本次删除的手机底导 BoardPane；该桌面看板早在 `f48c4acb`（Batch A1）已删除，
`InboxUnitRow` / `UnassignedSessionsRow` / `WorkspaceUnitCard` 全树 0 调用点，
`showActiveSession` 没有任何传 `false` 的调用者 —— 是为已消失的清单页保留的死参数。

按裁决 A 处置（保留组件文件本体，整文件删除属另一件事）：

- `WorkspaceUnitCard`：删 `showActiveSession` 参数、删不可达的 `!showActiveSession` 收敛分支
  （`if (session != null && !showActiveSession) … else if (session != null)` → `if (session != null)`），
  消息页实际走的那条分支一字未改；私有 `BoardCount` 改名 `UnitCount`；
  把「看板原来就用…」「两屏差异」等注释中性化为当前消息页口径。
- `InboxWorkspaceSection`：删 `showActiveSession` 转发参数，KDoc 去掉对已删看板的引用。
- 副作用：`agent_detail_ws_session_count` 文案因死分支删除失去唯一消费方；
  保留文案键（不在本批资源清理范围），`design/runtime-evidence/agent-residue-orphan-strings.md`
  此前把它列作「有消费方」，后续字符串清理批需把它改判为孤儿键。

## 5. 守卫同步

- `MobileNavigationGuardTest`：底导/枚举测试 5→4；枚举 regex 去掉 Board 并加
  `assertFalse("Board(" in body)` 作反向钉；删除整段「看板必须走 projectBoard / 不许另造模型 /
  支持 #主题」测试；共享空态计数 2→1；删除对已不存在的看板 `DispatchBadge` 的断言；
  新增 §3 的 topic 归属守卫。
- `TabChromeConsistencyGuardTest`：核实 6 条规则里**没有**看板标题栏规则，故不动判据；
  仅把 KDoc 里「五个 tab / AgentConsoleScreen 的 WorkspaceBoardTitleBar」等指向已删屏的叙述中性化。
- 导航/壳层注释：`DesktopNavigation.kt`（五项→四项、读屏「共 5 个」→「共 4 个」）、
  `DesktopShell.kt`（底导五项→四项、旧工作区看板下钻说法）、`App.kt`（审批三参不再说「复用看板那一行」）、
  `MobileNavigation.kt` KDoc 同步中性化。

## 6. 验证读数（fail-closed，不刷基线）

- `:composeApp:jvmTest` + `:composeApp:testAndroidHostTest --continue --max-workers=1`：
  `BUILD SUCCESSFUL`（52 tasks）。最终状态复跑同样绿。
- 门禁全集（`--continue`）：除下列两项外全绿，包括 `cjkLiteralGate`（51=基线 51）、
  `constructionTraceGate`、`staleCommentRefGate`、`designSpecDrift`、`designTokenUsageGate`、
  `designStateSlotGate`、`designLocaleParityGate`（中英缺失/多余/中文/空串均 0）、
  `designScreenDiffGate`（391 组差集无扩大）、`designIconGate`、`designConvergeGate`、
  `designFormPairingGate`（4 条基线欠债持平）、`designPreviewPairingGate`、`jlinkModulesGate`
  及全部契约/量具自检。
  - **baseline red（如实标注）**：`:designDupFrameGate` 报「0 张参考图：
    `androidApp/src/screenshotTestDebug/reference` 下没有任何 PNG」。在**未改动的干净检出**
    （同一 `e64bd226`）单跑该门禁同样红，确认是基线缺失输入，不是本批引入；未补图、未刷基线。
  - **诚实 SKIP**：`:designDpDebtGate` 因台账产物不存在而 SKIP 并打印「不是通过」。
  - `designIconGate` / `designConvergeGate` 有「设计源 sha 变化」警示但判 OK；该 sha 变化非本批产生。
- `python3 tools/unused-imports.py --check`：初次抓出 `agent_detail_ws_session_count` 的悬挂
  import（死分支删除后遗留），删除后复跑 `OK`；`python3 tools/check-design-palette.py --css-vars` `OK`。
- **反向钉**：把 `MobileTab.Board` 连枚举 + 图标 + 内容分支一起注回（用现有 string 保证编译过），
  `:composeApp:jvmTest --tests '*MobileNavigationGuardTest'` → `5 tests completed, 1 failed`，
  `mobileTabEnumHasExactlyFourEntries` 在 `MobileNavigationGuardTest.kt:55` 报
  「底导看板 tab 已裁决删除，MobileTab 不许把它注回来」；恢复文件（逐字节相同）后同上命令
  `BUILD SUCCESSFUL`。第一次只注入枚举项时编译因 `when` 不穷尽先红，已重做完整注入以证明**守卫本身**判红。
- 提交范围核查：`git diff --name-only` 无 Rust / 协议 / SQLDelight / bot 身份 / 自动化文件；
  未合并 main、未推送。
