# 原型 → 产品口径差异清单（2026-11-25）

> 用户问"界面按新的原型改了吗"→"继续"。只读核实，未改任何代码/原型/文档。基线 main @ 06969d83。
> 核心矛盾：产品已 bot 化（编排/agent 全删、bot 插件为基），但原型 prototype/relay.html 停留在 agent 时代——照旧原型改界面会往回走。

## 0. 结论

**界面不能说"已按原型改完"**，理由有三：
1. 原型 81 屏里 8 屏是 agent 时代残留（代码落点已删）、7 屏口径模糊——基准本身过期；
2. designScreenDiffGate 当前 FAILED（三屏字重差）；
3. 桌面 36 屏缺 bot 化后的重新对账（旧结论是 Tauri 时代作废）。

## 1. 原型 81 屏精确分类（SCREENS 数组，relay.html:3245-3344）

**valid 66 屏（bot 时代语义有效，建议保留）**：移动 36（消息/会话18 + 节点/配对6 + 文件柜2 + 设置9 + 适配1）、桌面 30（会话/消息8 + 空态4 + 文件/传输5 + 节点1 + 屏幕协助3 + 截图2 + 设置5 + 宿主态2）。注：载体文案仍 agent 化（Agent 药丸 11 处 + "扩展与智能体"5564），属术语层非删屏层。

**agent 残留 8 屏（代码落点已全删）**：

| id | label | 落点 |
|---|---|---|
| m-agents / m-agents-empty | 工作区看板/空态 | feature/agents/ 已删 |
| m-agentdetail / d-agentdetail | Agent 详情 | AgentDetailView.kt 已删 |
| m-workspacedetail / d-workspacedetail | 工作区详情 | WorkspaceDetailView.kt 已删 |
| m-session-detail | 工作区·会话详情 | AgentSessionDetail.kt 已删 |
| d-agents | 工作区视图 | DesktopView.Agents 已删（现仅 4 值） |

这 8 屏恰好等于基线 signature 里全部 `|__error__|` 条目（代码落点不存在）。

**口径模糊 7 屏（需人裁决，不替产品决定）**：m-home-team-folder-open（团队折叠，代码活但语义是 agent 团队）、m-createws/d-createws（关联工作区建群，代码活）、m-chat-workspace（工作区协同群聊，代码活）、m-set-caps（能力声明，代码活）、d-wsgrant（工作区权限，代码活）、d-grantqr（工作区直通码，代码活）。workspace 沙箱仍是架构概念（ARCHITECTURE.md:309,318），删与留需裁决。

核对：66 + 8 + 7 = 81 ✓

## 2. 当前实现对账

- **导航口径差**：原型移动底导/桌面左栏均 5 项（含 agents），代码均 4 项（AppNavigation.kt:76-97 / DesktopShell.kt:105-110 已删 agents tab）。代码侧残留：`AppRoutes.AGENTS`(AppRoutes.kt:24)、`navBadges` AGENTS 徽标(RelayStateProjections.kt:63)、`DesktopView` KDoc"五视图"(DesktopShell.kt:98)。
- **设置页**：原型移动 10 子页全部有实现；代码多出 access/hostAuth/update/ime。桌面侧栏原型 10 项、代码 13 项（多 TrustedDevices/AccessChannel/Transfers/Update）。
- **代码有但原型无**：主支线/作战室/Subagent 白盒三层（AppNavState.kt / App.kt / DesktopShell.kt / ChatScreen.kt 均活），原型全文无 quest/subagent 屏。
- **门禁覆盖缺口**：81 屏中配对台账只覆盖 78；`m-set-plugins`/`d-settings-plugins`/`m-home-team-folder-open` 三屏不在台账，designScreenDiffGate 管不到。

## 3. 三屏 font-weight 差判定（designScreenDiffGate FAILED）

- 复现：d-home-more / d-nodes / d-settings 的 `font-weight|proto` 各新增 `['500']`。
- 500 落点（原型 CSS，均初始提交 8df483e8 就有）：`.sidehead .cnt`/`.btn`(900/433)、`.grphead .cnt`/`.btn`(176/433)、`.card>h3 .r`/`.dsg .nt`/`.li.ghost .t1`(163/1780/1782)。
- **判定：不是原型新增、不是落点指错**；原型 sha f7b00d7091f1 == 基线 generatedAt（原型自记基线后未变），三条 proto 键历史上从未进基线。本质是**基线记账缺口**：Batch A1 重记基线时有意剔除这三屏的 500（基线 reason / remove-batch-a1.md:48 自述"存量漂移、本批不接受"），棘轮现把同一旧值当"新增"报红。代码侧这三屏切片确无 Medium（700 来自 WorkspaceUnitCard.kt:187 Bold）。
- **两选项（产品视觉决策，未执行）**：(a) 三处代码落点补 `FontWeight.Medium`（改产品像素）；(b) 带 `--reason` 把 3 条 proto 500 重记进基线（接受存量漂移）。都不许裸刷。

## 4. bot 版原型调整建议（可判定，待裁决）

1. 删 8 屏（B 组全部 id）+ 连带导航数据（NAV.agents / DVIEWS.agents / TAB_SCREEN.agents / DVIEW_SCREEN.agents / sideWorkspaces / 派发表项）——与代码 4 项对齐。
2. 顺手修代码侧过期口径：AppRoutes.AGENTS / navBadges AGENTS 徽标 / DesktopView KDoc"五视图"。
3. 7 屏模糊项只改名/改语义不先删（workspace 沙箱仍活）：团队→bot 组？工作区→bot 工作目录？能力声明→bot 能力声明？直通码→bot 配对码？**由人定**。
4. 术语层统一：原型 11 处 Agent 药丸 + "扩展与智能体"(5564) 改 bot 口径；更深的数据模型术语债（isAgent/NID.agent/agentsOfNode）只标出不改。
5. 补原型缺失的已实现屏（access/hostAuth/update/trusted devices/transfers + 主支线/作战室/Subagent 三层）或裁决不要。
6. 补门禁覆盖：三屏加进配对台账，否则改完 Gate 也管不到。
7. 三屏字重按第 3 节二选一，不动基线除非走带理由流程。

## 5. 诚实边界

只读核对了导航项、设置子页、SCREENS 分类、8 个无落点屏、三屏字重证据；未逐屏真机验证 66 个 valid 屏的像素一致性；所有"需裁决"项未替产品做视觉决定；未改任何文件。
