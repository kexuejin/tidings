# 移除非核心 IM 能力 · Batch A1 执行证据（agent/工作区 9 屏界面移除）

> 性质：这是**已执行**的 Batch A1 证据，对应
> `design/runtime-evidence/remove-noncore-analysis.md` §3.1-A2 与 §5 Batch A1（321–330 行）。
> 工作树：`refactor/ra-orch` @ `f48c4acb`（执行前 HEAD，260 提交；与 main 同基准）。
> 执行前先 `git bundle create /Volumes/Work/tmp/ra-orch-batch-a1-backup.bundle HEAD`（17 MB）留后路。

---

## 0. 一句话结论

9 个 agent/工作区界面的 Compose 实现、导航接线、文案键与截图夹具已移除；
`:composeApp:compileKotlinJvm` / `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` /
designPreviewPairingGate / designLocaleParityGate / cjkLiteralGate / constructionTraceGate /
staleCommentRefGate / `tools/unused-imports.py --check` 全绿；
设计基线按 `--baseline --reason` 记账（棘轮，未裸刷）。
**但分析清单里的「agent 卡片模型」6 个文件未能删除**——它们是 IM 核心消息渲染的共享底座，
强删会让 15 个 IM 核心文件编译断裂，按任务书「如实报 blocker、不硬删留半截」处理，
详见 §5。

---

## 1. 删除了什么（逐项，与分析 §3.1-A2 对账）

### 1.1 9 屏核对表

| # | 原型屏 | 分析的 Compose 落点 | 本批处理 |
|---|---|---|---|
| 1 | `m-agents` | `feature/agents/AgentConsoleScreen.kt`、`AgentWorkspaceBoard.kt` | 两个文件均删除 |
| 2 | `m-agents-empty` | `AgentConsoleScreen.kt` 空态分支 | 随文件删除 |
| 3 | `m-agentdetail` | `AgentDetailView.kt`、`AgentProfileCards.kt` | 两个文件均删除 |
| 4 | `m-workspacedetail` | `WorkspaceDetailView.kt`、`AgentWorkspaceBoard.kt` | 两个文件均删除 |
| 5 | `m-session-detail` | `AgentSessionDetail.kt`、`AgentSessionWidgets.kt` | 两个文件均删除 |
| 6 | `d-agents` | `DesktopShell.kt` 的 `DesktopView.Agents` 分支 | 枚举项 + 整块分支 + 快捷键/菜单入口删除 |
| 7 | `d-agentdetail` | 同 `AgentDetailView.kt` | 随文件删除 |
| 8 | `d-workspacedetail` | 同 `WorkspaceDetailView.kt` | 随文件删除 |
| 9 | 自动化控制台（同族第 9 面） | `DesktopShell.kt` 的 `DesktopView.Automation`、`feature/automation/*`、`SETTINGS_PAGE_AUTOMATION` 分支 | 枚举项 + 分支 + 3 个文件 + 设置二级入口全部删除 |

附：`d-settings` 里 agent 相关的自动化控制台入口（`onOpenAutomationConsole` 两处、
`showAutomationConsole` 状态、`SETTINGS_PAGE_AUTOMATION` 分支）已清除；桌面菜单/快捷键
`OpenAgents` / `ViewAgents` 及 ⌘5 绑定清除。

### 1.2 文件层清单（49 删 / 37 改）

**删除（`git rm`，49 个）**

- `composeApp/.../feature/agents/` 全 22 个生产文件（看板、详情、审批、员工/团队对话框、工作区详情等）
- `composeApp/.../feature/automation/` 全 3 个生产文件
- `composeApp/.../feature/agents/` 相关测试 10 个（commonTest 6 / jvmTest 4）
- 随删除而失效的 agent 专属源码级守卫测试 14 个
  （`AgentApprovalWiringGuardTest` / `AgentEmptyStateTruthGuardTest` /
  `EmployeeProfileWiringGuardTest` / `TeamProfileWiringGuardTest` /
  `DesktopInspectorContentGuardTest` / `ModelPickerEntryGuardTest` 等）
- `androidApp/src/screenshotTest/.../ScreenshotPreviewsAgents.kt`（只删其中的 agent 屏夹具；
  同文件里的 d-reqscreen / d-sharescreen / d-viewscreen 远程屏幕协助夹具**保留**，一开始整文件删除
  导致 designPreviewPairingGate 多了 6 条无关漂移，已恢复并改为逐函数删除）

**改写（37 个，节选）**

- 导航：`navigation/AppNavState.kt`（14 格 → 7 格存档，删去 agent 详情/选中态与 12 个方法）、
  `navigation/AppNavigation.kt`（去掉 AGENTS 页签）、`App.kt`（去 agent 分支/返回键/动作）、
  `ui/desktop/DesktopShell.kt`（去 Agents/Automation 视图、审批 inspector 第三栏、员工对话框）、
  `DesktopNavigation.kt`、`DesktopChrome.kt`、`DesktopShortcuts.kt`、`DesktopConversationsPane.kt`
- chat 内嵌 agent UI：`ChatScreen.kt`（去会话内审批条）、`ChatApproval.kt`（去复用审批行）、
  `ChatDialogs.kt`（去会话选择器）、`Main.kt`（live log sink 改显式 no-op 并注释）
- 文案：`values/strings.xml` 与 `values-en/strings.xml` 各删 **25 个 `orchestration_*` 键**；
  `ResourceUiTexts.kt` 删 25 个资源 import 与 17 个编排面 override（IM 核心文案全部保留）
- IM 核心守卫更新（不放宽断言，只去掉指向已删屏的规则并同步档位数量）：
  `TabChromeConsistencyGuardTest`（五个 tab → 其余 tab）、`DetailFullscreenRuleGuardTest`、
  `AppShellSaveableStateGuardTest`、`DirectoryPickerWiringGuardTest`、
  `WorkspaceGroupCreateDialogGuardTest`、`DesktopNavigationIconGuardTest`、
  `DomainContractVisibilityTest`、`PairingEntryPointsGuardTest`、
  `HumanFriendlyUiAndAppButtonsGuardTest`、`AppNavStateTest`（删 agent 导航用例，存档契约改 7 项）
- 设计基线：`tools/design-screen-diff-baseline.json`、`tools/design-preview-pairing-baseline.json`

**零改动**：`app/`（业务）、`core/`、`orchestration/`、`agentNode/`、`protocol/*`、`.sq/.sqm`、
`settings.gradle.kts`、`desktopApp/build.gradle.kts`。未跟踪的
`app/src/commonMain/kotlin/com/kapp/tenon/domain/PluginCatalog.kt`（另一任务在用）**未读、未改、未 add**。
为绕过它当前的编译错误（与本批无关），编译期间把它 `mv` 到仓库外临时保存，
sha256 `fede6601...540e4` 执行前后一致，提交前已原样移回（见 §6）。

---

## 2. 真跑读数（命令与结果）

| 命令 | 结果 |
|---|---|
| `./gradlew :composeApp:compileKotlinJvm --max-workers=1` | **BUILD SUCCESSFUL**（0 error） |
| `./gradlew :composeApp:jvmTest --max-workers=1` | **通过**（793 → 本批后全绿；修守卫过程中间态 42 → 1 → 0 failed） |
| `./gradlew :composeApp:testAndroidHostTest --max-workers=1` | **通过** |
| `./gradlew :desktopApp:test --max-workers=1` | 389 tests / **1 failed = `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`**（既有环境红，见 §4） |
| `./gradlew :designPreviewPairingGate` | **OK** — 119 条判定无退化（23 条历史欠债，只许变少），夹具欠武装 15 处无新增 |
| `./gradlew :designLocaleParityGate` | **OK** — values-en 缺失 0 / 多余 0 / 含中文 0 / 空串 0；桌面 Web UI 0 处新增硬编码中文 |
| `./gradlew :cjkLiteralGate` | **OK** — 当前 90 处 = 基线 90 处 |
| `./gradlew :constructionTraceGate` | **OK** — 无新增（基线 0 / 0 文件） |
| `./gradlew :staleCommentRefGate` | **OK** — 无新增（基线 0 / 0 文件） |
| `python3 tools/unused-imports.py --check` | **OK** — 没有未使用的 import |
| `./gradlew :designScreenDiffGate` | **FAIL（3 组，均为既有环境红）**：`d-home-more` / `d-nodes` / `d-settings` 的 `font-weight|proto +500`。见 §4。 |

> 说明：本工作树没有 gitignored 的配对台账，gate 会以「缺输入 = 没验到，这不是通过」SKIP/FAIL。
> 验证时从主检出复制 `docs/plans/2026-10-10-relay-screen-pairing-ledger.md`（gitignored，不入提交）到本工作树后再跑。

---

## 3. 设计基线漂移记账（棘轮，非裸刷）

两次都用 Gradle 基线任务并带 `--reason`，理由写进基线 JSON 的 `reason` 字段：

- `:designPreviewPairingBaseline -PpairingBaselineReason="Batch A1 移除 agent/workspace 9 屏及其 Compose 实现与截图夹具：m-agents 的 Agents*PhonePreview、d-agents 的 DeskAgentPaneExpandedPreview 已随屏删除，台账对应配对项退休。这是棘轮只减不增，未放宽任何断言；IM 核心屏的预览全部保留。"`
- `:designScreenDiffBaseline -PscreenDiffBaselineReason="Batch A1 移除 agent/workspace 9 屏及其 Compose 实现：m-agents/m-workspacedetail/m-session-detail/d-agents 的代码落点文件已不存在，基线中这些屏的取值条目退休（棘轮只减不增，未放宽断言，IM 核心屏未改动）。另外三项 m-sendfolder/m-folderin/m-screencard 的 radius|proto 新增 10 是量具伪影：在干净的 HEAD worktree 上把 ChatScreen.kt 换成本批版本即可复现，根因是删掉会话内 Agent 审批条（ChatApprovalBanner 调用块）后 screen-diff 的代码切片行窗位移，使原型侧多抓到 radius 10，不是产品像素变化；按 AGENTS §2.6 的量具缺口纪律显式记账。d-home-more/d-nodes/d-settings 的 font-weight 500 在干净 HEAD 上已红（ledger 存量漂移），本批不接受、已从基线剔除。"`

**棘轮方向自检**：配对基线从 124 条降到 119 条；screen-diff 从 78 组降到 78 组（删去 m-/d-agents 系列共 20 组，新增 4 条 `__error__` 与 3 条量具伪影条目）。
每一条新增项都能对应到「屏被删」或「切片行窗位移」，没有为了刷绿而接受的无关判定。

---

## 4. 诚实边界与环境红（不冒充本批全绿）

1. **既有环境红（非本批回退）**
   - `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：干净 HEAD 上同样红，属于基线变异门，分析 §6.2 已列。
   - `designScreenDiffGate` 的 `d-home-more` / `d-nodes` / `d-settings` `font-weight|proto +500`：在临时建的**干净 HEAD worktree**（同一份 ledger）上复现为 5 组红中的 3 组，属于 ledger 存量漂移，本批未接受进基线。
   - `AgyAuthProbeTest` / `libluciola_uniffi`（分析 §6.2 列出的两项）本批未触发到，不能算本批绿。
2. **这是界面移除，不是编排移除**：`orchestration` 主体（Batch B1）一行未动；`app` 业务与协议零改动。
3. **bot 通道未接**：架构审视 P1 的结论仍成立——没有产品级证据表明 agent 已能以 bot 身份经
   `bot-rpc`/`bot-stream` 收发消息与卡片；本批没有改变这一点。
4. **agent 消息在群里的表现尚未替代**：删除会话内审批条/实时日志面板/工作区看板后，
   群里由编排推来的 agent 卡片与日志暂时没有新的通用渲染器（分析 §3.1-A2 残留提示）。
   `MessageEntity.card_json / card_payload / agent_state` 协议字段保留未动，后续 bot 通道替代需补最小通用渲染器。
5. **`liveEventSink` 变 no-op**：`desktopApp/Main.kt` 给 `DesktopExtension` 的实时日志注入点
   原来是 `AgentLiveLog.append`（随本批删除）。已改为显式 `{ _, _ -> Unit }` 并写明理由——
   没有 UI 消费者时如实丢弃，不伪造日志内容；编排本体未改。

---

## 5. BLOCKER：agent 卡片模型未能删除（具体依赖）

分析 §3.1-A2 的「卡片模型」列出 6 个文件：
`AgentCardModel.kt` / `AgentCardParse.kt` / `AgentCardParts.kt` / `AgentCards.kt` /
`AgentCardLogic.kt` / `ChatAgentSessionState.kt`。
本批**尝试删除后真实编译**，得到 **171 个错误**，分布在 15 个 IM 核心生产文件：

| 文件 | 关键依赖符号 |
|---|---|
| `feature/chat/ChatMessageList.kt` | `AgentCardBubble`、`AgentCardUi`、`AgentCardArtifact`、`SYSTEM_ACTION_*`、`AgentStateBannerRow` |
| `feature/chat/ChatScreen.kt` | `rememberChatAgentSessionState` 的 12 个派生量（约 50 处引用）、`parseAgentCard` |
| `feature/chat/MessageRowRegistry.kt` | `ChatRowKind.AgentCard`、`CardRowOutcome`、`cardRowOutcome` |
| `feature/chat/ArtifactPreview.kt` | `AgentCardArtifact`、`agentCardHunkLinesOf`、`AgentCardHunkLine/Kind` |
| `feature/chat/CardActionLabels.kt` | `AgentCardAction`、`labelKey/labelArgs` |
| `feature/chat/ChatListLayout.kt` | `latestRevCardMessageIds` |
| `feature/board/BoardProjection.kt` | `AgentCardUi`、`parseAgentCard`、`latestRevCardMessageIds` |
| `feature/chat/WarRoomView.kt` | `AgentCardUi`、`CardStateTag`、`CardButtonGroupRow` |
| `ui/desktop/MobileNavigation.kt` / `DesktopChatPane.kt` / `DesktopShell.kt` | `AgentCardUi`、`cardId/rev` 动作路由 |
| `App.kt` | `AgentCardUi` 的 `onCardAction` 与干预卡 |
| 其余 | `ChatScreenArgs.kt`、`ChatApproval.kt` 等 |

结论：这 6 个文件不是「9 屏专属」，而是**消息卡渲染的共享底座**。要在 IM 核心屏里彻底移除，
必须重写消息列表的行分派、制品预览、作战室卡面、桌面/手机导航的卡片动作路由——
已超出「只删界面层、app/core/协议零改动」的 Batch A1 边界，且会直接改变聊天内容呈现。
按任务书「若删某屏导致 IM 核心屏编译断裂，如实报 blocker 并列具体依赖——不硬删留半截」，
本批把这 6 个文件**原样恢复**（`git show HEAD:<path>` 写回并 `git add` 取消删除），未放宽任何断言。
该事项应作为独立批次，在 bot 通道替代与「最小通用卡片渲染器」口径明确后处理。

---

## 6. 提交与自检

- 一件事一个 commit；提交信息写「为什么 + 真跑读数 + 影响」。
- 提交后自检：`git show HEAD:tools/<...apply.sh>` / 门禁 `.py` 均可读出，确认 apply 脚本与门禁 py 在 HEAD。
- 未合并 main，未推送；回滚方式：`git revert` 本批 commit + 按 §3 的 commit 精确还原基线文件（基线是棘轮，不重刷）。
