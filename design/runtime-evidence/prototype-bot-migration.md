# 原型 bot 化收口 · 批1 证据（2026-11-25）

> 工作树 `refactor/ra-orch`，HEAD 1eb6e971（与 main 同步，未新建 worktree、未合并 main）。
> 只改 `prototype/relay.html` 与本证据；未改 Kotlin / Rust / 判据层 / 门禁断言 / 基线 / 配对台账。

## 1. 前提核实（动手前）

- `prototype/relay.html` 是 git 跟踪文件、未被 `.gitignore` 命中；`tools/design-screen-diff.py:59 DESIGN_SOURCES` 直接读它。
- 差异清单：`design/runtime-evidence/PROTOTYPE-BOT-DIVERGENCE-2026-11-25.md` §1/§4。
- 门禁**改前基线读数**：`python3 tools/design-screen-diff.py --root . --all --check` → `FAIL — 3 组差集比基线更大`：`d-home-more|font-weight|proto ['500']`、`d-nodes|font-weight|proto ['500']`、`d-settings|font-weight|proto ['500']`。原型 sha `f7b00d7091f1` 与基线 `generatedAt` 一致，所以这是**棘轮语义下的真实差集**，而不是 sha 保护触发的拒绝判定。

## 2. 删了什么（8 屏 + 连带数据）

### 2.1 SCREENS 数组里的 8 条屏定义

| id | 原 label | 代码落点现状（差异清单） |
|---|---|---|
| `m-agents` | 工作区看板 | `feature/agents/` 已删 |
| `m-agents-empty` | 工作区看板·空态 | 同上 |
| `m-agentdetail` | Agent 详情 | `AgentDetailView.kt` 已删 |
| `m-workspacedetail` | 工作区详情 | `WorkspaceDetailView.kt` 已删 |
| `m-session-detail` | 工作区·会话详情 | `AgentSessionDetail.kt` 已删 |
| `d-agents` | 工作区视图 | `DesktopView.Agents` 已删（现仅 4 值） |
| `d-agentdetail` | Agent 详情（桌面） | 同上 |
| `d-workspacedetail` | 工作区详情（桌面） | 同上 |

连同各自的说明注释一起删除，不在原型里留“已撤屏”的半截定义。

### 2.2 渲染函数与路由（不是只删数组条目）

- 删除 8 屏的专属渲染件：`screenAgents`、`screenAgentsEmpty`、`screenAgentDetail`、`screenWorkspaceDetail`、`screenSessionDetail`、`screenDAgentDetail`、`screenDWorkspaceDetail`；以及只被它们调用的 `agentDetailBody`、`workspaceDetailBody`、`wsRowHTML`、`agentOfflineHTML`。
- 删除本来就已死代码（0 调用点）且挂着 `go('d-agents'/'m-agents')` 的 `inboxWsTail()`。
- 删除桌面「更多」菜单里的「工作区」项、聊天页头的「打开工作区」动作、群信息页的「工作区看板 >」按钮；画廊 `GALLERY` 去掉两条对应 cell。
- 移动派发表 `SCREENFN` 去掉 5 条、桌面 `SCREENFN_D` 去掉 3 条；移动端派发从 81 条降到 73 条（73 个唯一 id，全部渲染函数有定义）。
- **保留** `screenDAgents()` 与 `sideWorkspaces()` 作为内部渲染件：它们仍被保留的 3 个桌面模糊屏 `d-createws` / `d-wsgrant` / `d-grantqr` 复用（modalMode 分支），并不意味着 `d-agents` 仍是一个顶层屏。其 `dwin(..., view:'agents')` 改成 `view:'chat'`（DVIEWS 已无 agents 档），侧栏三个下钻 `openAgentD` / `openWsD` / `openUnassignedD` 改落 `d-chat`，不再指向已删屏。
- 仍被保留屏调用的下钻函数改落到有效屏，避免悬空路由：`openAgentOf` → 节点详情（`d-nodes` / `m-nodedetail`）；`openWorkspace` / `openUnassigned` / `openSessionDetail` → 会话视图（`d-chat` / `m-chat`，`openWorkspace` 同时设置 `chatWsPinned`，并让 `screenDChat` 与 `screenChat` 一样读这个 pin）。

### 2.3 导航 5→4（与代码对齐）

- `NAV`：`conversations / cabinet / nodes / settings`（4 项，删 `agents`）。
- `DVIEWS` 与 `DVIEW_SCREEN`：`chat / files / cabinet / nodes`（4 项，删 `agents`）。
- `TAB_SCREEN`：`conversations / cabinet / nodes / settings`（4 项，删 `agents`）。
- 对齐口径：代码侧 `AppNavigation.kt:76-97` 与 `DesktopShell.kt:105-110` 均已删 agents tab。本批**只改原型**，代码侧的 `AppRoutes.AGENTS` / `navBadges` AGENTS 徽标 / `DesktopView` KDoc“五视图”留给后续批次。

## 3. 7 屏模糊项改名（**id 保留，语义文字更新**）

workspace 沙箱仍是架构概念，故只改可见文案，不改 id（改 id 会破坏配对台账与门禁台账的键）。

| id（不变） | 原 label | 新 label |
|---|---|---|
| `m-home-team-folder-open` | 消息·团队折叠（展开） | 消息·bot组折叠（展开） |
| `m-createws` | 关联工作区建群 | 关联bot工作目录建群 |
| `d-createws` | 关联工作区建群（桌面） | 关联bot工作目录建群（桌面） |
| `m-chat-workspace` | 工作区协同群聊 | bot协同群聊 |
| `m-set-caps` | 设置·能力声明 | 设置·bot能力声明 |
| `d-wsgrant` | 工作区权限与协同管理（桌面） | bot工作区权限与协同管理（桌面） |
| `d-grantqr` | 工作区直通码（桌面） | bot配对码（桌面） |

同时更新对应屏内可见文案：建群弹窗标题与入口链接、协同群标签与正文、能力声明的入口/页头/提示/桌面侧栏项、两处直通码按钮、桌面协同管理弹窗标题、桌面 bot 卡片区头。其余“工作区”字样保留（沙箱仍是架构概念，本批不替产品决定全面改名）。

## 4. 术语层（只改可见文案）

- 11 处 Agent 药丸/标题统一为 bot：原 `2889 / 3058 / 4075 / 4169 / 4422 / 4598 / 6713 / 6859 / 6915 / 7490 / 7537` 全部由 `Agent` 改为 `bot`；另把列表行动态药丸、节点详情「Agent 宿主」、会话筛选 chip、三处桌面 `badge` 一并改为 bot 口径。
- 设置首页 `扩展与智能体` → `扩展与 bot`（原 5564）。
- 计数/入驻卡等用户可见文案里的「个 Agent」「入驻智能体 (Agents)」「核心协同 Agent」同步改 bot。
- **未动**：JS 变量名与数据模型（`isAgent` / `NID.agent` / `agentsOfNode` / `CAP_WORDS` / `agentKind` 等），以及 CSS 类名（`.tag.agent`、`badgeCls:'agent'`）——前者是更深一层术语债，后者是量具取值来源，改了会制造与原型功能无关的门禁漂移。
- 注释里残留的 Agent 历史叙述不是可见文案，除与已删屏 id 直接相关的那几段外未改。

## 5. 关键验证

### 5.1 结构自检

| 检查 | 结果 |
|---|---|
| 8 个已删 id 在 `prototype/relay.html` 全文命中数 | 8 个全部 **0**（含注释、GALLERY、派发表、路由） |
| 7 屏 label bot 化 | 7/7 命中（见 §3） |
| 导航项 | `NAV` 4、`DVIEWS` 4、`DVIEW_SCREEN` 4、`TAB_SCREEN` 4 |
| 派发表 | 73 个唯一 id，73 个渲染函数全部有定义 |
| 字面量 `go('…')` 目标 | 全部落在 73 个派发键内（其余为模板变量/注释占位符） |
| `node --check`（抽取 HTML 内 `<script>`） | **通过**（Node v26.13.1，退出码 0） |
| DOM stub 逐屏渲染（73 屏 + 画廊） | **73/73 渲染成功，0 处「渲染失败」**；画廊 0 处失败 |

### 5.2 门禁读数（含与三屏字重存量漂移的区分）

**改后直接跑门禁**（两次都是同一个原因失败，不是差集变大）：

```
python3 tools/design-screen-diff.py --root . --all --check
  FAIL — 基线是拿**另一个版本的原型**记的，两边不可比：
    · 基线记于原型 sha f7b00d7091f1
    · 当前原型   sha 1ffaacbb0b7b
./gradlew :designScreenDiffGate
  > Task :designScreenDiffGate FAILED（同一条 sha 不一致）
```

这是量具的**第四十五个洞**：`tools/design-screen-diff.py:2095` 规定原型 sha 一旦变化就拒绝逐键比较，要求人确认新稿冻结后用 `--baseline --reason` 重投影。**本批按硬约束没有重记基线**，所以这两条门禁在改后呈 FAIL，状态如实上报；它对任何原型编辑都会触发，不是本批把差集改大了。

**不改基线、不改台账的等价比对**（分析脚本只在内存里把 baseline 的 `generatedAt` 归一化到当前原型 sha，不写任何文件；台账用本机已有的 gitignored 副本）：

- 用**当前台账**（8 屏仍登记为在册）：差集变大 11 组——`m-agents|__error__` 等 8 组从「落点不存在：…」变成「原型派发表里没有这一屏」，加上 3 组字重。**这 8 组不是原型退化**，而是台账尚未把已删屏标记为「已撤」。
- 用**分析性临时台账**（把那 8 行的末列改成「已撤」，对应 `tools/design-screen-diff.py:1387-1414` 的 `withdrawn()` 机制；临时文件在 `/tmp`，仓内台账一字未动）：差集变大**只剩 3 组**：

```
WORSE 3:
  d-home-more|font-weight|proto ['500']
  d-nodes|font-weight|proto ['500']
  d-settings|font-weight|proto ['500']
```

即：**删 8 屏没有让任何其余屏的差集变大**；8 条 `|__error__|` 在台账按设计标记为「已撤」后即消失。这 3 组字重是**改前就红的存量漂移**——基线 `reason` 自述 Batch A1 有意剔除它们，`PROTOTYPE-BOT-DIVERGENCE-2026-11-25.md` §3 判定为基线记账缺口，批3 会用代码补 `FontWeight.Medium` 修。**不归本批、未为它刷基线。**

## 6. 诚实边界

- 未改 Kotlin / Rust / 生产 decider / 任何门禁断言；未合并 main；未重记 `designScreenDiffBaseline`。
- 未改 gitignored 的配对台账；§5.2 的「已撤台账」只存在于 `/tmp` 的临时副本，用于证明差集方向，**不是**交付物。要让正式门禁重新可比，仍需人先冻结新原型、按 `withdrawn()` 机制处理台账、再带 `--reason` 重投影基线。
- `?agent=` / `?wsd=` / `?solo=` 等截图验证钩子保留：它们只设置选中态，未引用任何已删屏 id；其说明注释里对已删屏的历史叙述仍在（注释不是可见文案，删了反而会丢掉拍档来由）。
- 仍被桌面 3 个模糊屏复用的 `screenDAgents` / `sideWorkspaces` 保留了“工作区/智能体”的内部名称与部分卡面文案；这是内部实现名与工作台语义，不是顶层导航项，本批未做破坏性重写。
- 原型的 DOM stub 渲染覆盖了全部 73 屏与画廊，但没有做浏览器真机截图目视；像素级一致性不在本批验证范围。
