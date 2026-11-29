# 删除底导看板 tab —— 批2（原型 / 基线 / 证据）

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，起点 HEAD `46dd5979`，与 main 同 HEAD）。
未新建 worktree、未合并 main、未推送。批1 的代码侧删除（MobileTab 5→4、`feature/board`、`topicOf` 迁徙）
与其读数记在 `board-tab-removed-code.md`，**本文件不改写它，也不改写任何历史证据的 §6**。

## 1. `prototype/relay.html`：23 处逐一核实后的处置

改前 grep `board|看板` 共 23 行（其中 3 行各有 2 个匹配，共 26 个匹配）。
NAV（4 项：消息 / 文件柜 / 节点 / 设置）与 DVIEWS（4 项：会话 / 文件 / 文件柜 / 节点）
**本来就没有看板导航项**，故不动它们；被清的全是已删工作区看板（`AgentWorkspaceBoard` /
`AgentConsoleScreen`，Batch A1）与已删手机底导 BoardPane 的**残留注释与命名**。

| 改前行号 | 原文要点 | 分类 | 处置 |
|---|---|---|---|
| 272 | CSS 段头「工作区看板与会话卡片」 | 已删看板命名 | 改「工作区与会话卡片」；`.ws-block/.ws-head/.session-card` 等 CSS 仍在用（消息页/老端降级卡），**一条都没删** |
| 2045 | 无 `ag1` 的节点「也不进工作区看板」 | 已删看板注释 | 改「也进不了工作区列表」 |
| 2050 | 老端 agent「工作区看板上有它」 | 已删看板注释 | 改「工作区列表里有它」 |
| 2054 | 老端降级三分支之一「工作区看板：…一张 Agent 级卡」 | 已删看板注释；对应的 `agentFallbackCardHTML` 是消息页**活渲染件** | 改「工作区视图：…」，描述与保留的活卡一致 |
| 2201 | 聊天消息 `card:{type:'task-board', …}` | **bot 派单卡（保留）** | 一字未动，见 §2 |
| 2928 | 「与工作区看板上那一行同款落点」 | 已删看板注释 | 改「与工作区行同款落点」 |
| 2977–2978 | 「不是"全部、按结构"（…与工作区看板）」 | 已删看板注释 | 去掉「与工作区看板」，保留原句的量测说明 |
| 2993–2994 | 「与看板同款 `.grphead`；看板那个点进去是 Agent 详情」 | 已删看板注释 | 改「用 `.grphead`…消息页的组头只是分组标签」；`.grphead` CSS 与 `inboxGroupHead()` 保留 |
| 2997 | 「与看板组头同源」 | 已删看板注释 | 删该从句 |
| 2999 | 「与看板组头同一个数」 | 已删看板注释 | 改「这台设备上报过几个工作区」 |
| 4995 | `Icons.Filled.KeyboardArrowDown` | **误命中**（Key**board**） | 一字未动 |
| 5018 | 「工作区看板与会话详情（雷达看板 + …）」 | 已删看板命名 | 改「会话详情（当前会话选择 + …）」；`activeSessionOf()` 保留 |
| 5100–5102 | `?solo=` 钩子「把工作区看板收到一个节点」+ `let wsBoardSolo` | 已删看板命名；钩子仍被**桌面左栏** `sideWorkspaces()` 消费 | 注释改「桌面左栏工作区分组」，标识符 `wsBoardSolo`→`wsSolo`，行为不变 |
| 5104 | 「会让工作区看板与桌面左栏凭空多出一张工作区卡」 | 已删看板注释 | 改「会让桌面左栏…」 |
| 5107 | 「看板上那一行的计数就是这么来的」 | 已删看板注释 | 删该括号 |
| 5148–5152 | `boardGroups()` 与「工作区看板画哪几个节点」 | 已删看板命名；函数仍被 `sideWorkspaces()` 调用（:6657） | 改名 `workspaceGroups()`、注释中性化，`allNodes().filter(agentCount>0)` 与 `wsSolo` 过滤逐字保留 |
| 5668 | 文件柜夹具 `n:'board.png'` | **无关语义**（同事柜子里的一个文件名） | 一字未动 |
| 6657 | `const groups = boardGroups();` | 命名残留 | 改 `workspaceGroups()` |
| 7423–7424 | `?solo=` 钩子说明「把工作区看板收到一个节点」 | 已删看板注释 | 改「桌面左栏工作区分组收到一个节点」，钩子链 `:7440` 保留 |
| 7440 | `wsBoardSolo = soloQ` | 命名残留 | 改 `wsSolo = soloQ` |

改后全文件只剩 3 处 `board` 字样：:2201 bot 卡、:4995 `KeyboardArrowDown`、:5668 `board.png` 文件名；
`看板` 与 `boardGroups` / `wsBoardSolo` 全树 0 命中。

`prototype/shoot-relay.py:84-86`：核实对应帧 `m11i-agents-solo` 的屏 `m-agents` 早已从
`relay.html` 的 SCREENS 与派发表删除（bot 化批1 的 8 屏删除），该帧**已不可渲染**。
按「帧已删、注释随之清理」撤掉两行看板分组注释与该拍摄项；`shots-manifest.json`
同步删 `m11i-agents-solo` 帧并把 `frame_count` 116→115，避免 `--verify-only` 报孤儿帧。
其余 5 条仍引用 `m-agents`/`m-agents-empty` 的拍摄项不是看板专用，属另一笔存量欠账，未动。

## 2. 为什么 bot 派单卡必须保留

`relay.html:2201` 的 `type:'task-board'` 出现在**聊天消息夹具**里，与代码侧
`feature/chat/AgentCards.kt` 的 `"task-board" -> card_type_task_board` 是同一件事：
它是 live bot 派单卡在会话里的徽标与卡片展示，不是底导 tab、也不是已删桌面工作区看板。
批1 证据 §2 已经钉过「删 tab ≠ 删卡类型」；本批只清注释/命名，卡数据、卡渲染、
`task-board` / `team-task-board` 文案与 bot 身份/wire key/判据层 Rust/生产 decider/自动化
一个字节都没动（`git diff --name-only` 只有 4 个文件：relay.html、shoot-relay.py、
shots-manifest.json、design-screen-diff-baseline.json）。

## 3. 基线：sha 保护 → 带 reason 重投影 → 逐键 diff

- 改前：原型 sha `6f1c7b1516fe`，基线 `generatedAt` 相同；391 组签名键、74 行台账。
- 改稿后先跑 `python3 tools/design-screen-diff.py --root . --check`，如实报红：
  「基线是拿**另一个版本的原型**记的，两边不可比」。**没有裸刷基线**。
- 用工具自带入口带理由重投影（未直接编辑基线 JSON、未 force-add 任何被忽略文件）：

  ```
  python3 tools/design-screen-diff.py --root . --baseline --reason "批2 原型清理：删除指向已删工作区看板/手机底导看板 tab 的注释与命名（boardGroups→workspaceGroups、wsBoardSolo→wsSolo），保留聊天 task-board 派单卡、KeyboardArrowDown 与文件柜 board.png 文件名；重投影前逐键 diff 证明 391 组差集键与取值零变化，仅原型 sha 变化；台账 9 屏已撤签字为先批存量，本次无新增键消失。"
  ```

- **逐键 diff（重投影前，以 HEAD 基线为旧值）**：391 键 → 391 键；
  **删除 0 键、新增 0 键、取值变化 0 键**（脚本对 `signature` 全量集合与逐键数组做比较）。
  重投影后再与 HEAD 基线比对：`signature` 整块**逐字节相同**（`json` 对象相等），
  `rowCount` 74→74。基线文件 diff 里只多出 `generatedAt`（`6f1c7b1516fe`→`ea03c1554254`）、
  工具的规范 `note` 文本、`reason`，以及新版工具自动带的 `rowIds`（74 个在册屏，
  与 `rowCount` 一致）——这些是量具自身字段，不是手改判据。
  因此既没有需要「已撤」签字的新键消失，也没有取值变大；新判据
  （键消失/覆盖率塌缩需签字）下 `合法退休签字 0 键`、`台账 74 屏 / 基线 74 屏`。

## 4. 台账处置

`docs/plans/2026-10-10-relay-screen-pairing-ledger.md`（gitignored 工作材料）中
`m-agents`、`m-agents-empty`、`m-agentdetail`、`m-workspacedetail`、`m-session-detail`、
`d-agents`、`d-agentdetail`、`d-workspacedetail` 8 屏连同 `m-nodemenu` 共 9 行，
**末列早已标「已撤」**（bot 化批1 / 先批），与原型已删屏完全对上。
本批没有新增/删除台账行，也没有把「已撤」冒充通过；未 force-add 该台账。

## 5. 验证读数（fail-closed）

- `:designScreenDiffGate`：`OK — 391 组差集无扩大（共 937 个对不上的值；基线 391 组，本轮改进 0 组，合法退休签字 0 键；台账 74 屏 / 基线 74 屏）`。
- `:designPreviewPairingGate`：`OK — 112 条判定无退化`（基线 8 条历史欠债持平；夹具欠武装 15 处无新增）。
- `:designFormPairingGate`：`OK — 形态对账无退化（基线 4 条，当前 4 条）`（4 条是 A1 删帧的历史欠债，未新增）。
- 门禁全集（3 个设计配对门 + AGENTS §1 的 37 项，共 40 个任务，`--continue`）：`BUILD SUCCESSFUL in 50s`（81 actionable tasks，46 executed）。
  `orchestratorCutoverGate` 仍按既有约定**诚实 SKIP**（守卫对象不存在，需人签字退役/改指向），
  本批未退役、未改指向、未切灰度。
- `:composeApp:jvmTest`：807 tests / 154 classes，**0 failures / 0 errors**，不回退；
  `:app:jvmTest`、`:cli:test`、`:agent-contract:test`、`:composeApp:testAndroidHostTest` 同批绿。
- `check-render.mjs`：屏数 74，渲染通 74；`tools/unused-imports.py --check` OK；
  `check-design-palette.py --css-vars` OK；`shoot-relay.py --self-test` OK（6 例）。
- `:designConvergeGate` / `:designIconGate` 有「设计源 sha 变化」警示但判 OK；
  icon 的「clock 复用 / 资源 291→292」警示在改稿前已存在，非本批引入。

## 6. 反向钉（删掉的看板元素注回 → 红；恢复 → 绿）

- 把 :272 的段头注回成 `/* ===== 工作区看板与会话卡片（现代协同工作台风格） ===== */`，
  原型 sha `ea03c1554254`→`1b8d47791ceb`；
  `design-screen-diff.py --check` 报 `FAIL — 基线是拿**另一个版本的原型**记的，两边不可比`
  （`:designScreenDiffGate` 同步红）。
- 逐字改回 `工作区与会话卡片` 后 sha 回到 `ea03c155425468df…`（与基线 `generatedAt` 一致），
  同命令 `OK — 391 组差集无扩大`、`:designScreenDiffGate` `BUILD SUCCESSFUL`。
  证明 sha 保护不是摆设，且恢复是**逐字节**的。

## 7. 诚实边界与预存红（没有造假绿）

- **非像素等价、未真机**：本批只改原型注释/命名与基线元数据，没有重拍参考图、
  没有在 Android / desktop 真机比对新旧画面；「看板 tab 已删」的产品事实靠批1 的
  代码与守卫证明，本批只保证原型不再声称它存在。
- `:designDupFrameGate` 预存红：`FAIL — 0 张参考图`（`androidApp/src/screenshotTestDebug/reference`
  下没有 PNG）。在改稿前的干净 HEAD 单跑同样红，是基线缺输入，不是本批引入；未补图、未刷基线。
- `:designDpDebtGate` 预存 `SKIP — 产物不存在`（台账产物未生成），打印「没验到，不是通过」。
- `python3 prototype/shoot-relay.py --verify-only` **改前已红**：manifest 的 `source_sha`
  停在 `d337d299…`，而 HEAD 原型已是 `6f1c7b1516…`，116 帧全部过期（bot 化批1 改稿未重拍）。
  本批删除其中已撤的 `m11i-agents-solo` 帧，剩余 115 帧仍是这笔预存欠账；未全量重拍、
  未把「改稿未重拍」伪造成绿（重拍需 Chrome，约 2 分钟，属独立批次）。
- `check-contrast.mjs` 在本机报 `ReferenceError: SCREENS`（改稿前干净 HEAD 同样报），
  是本机浏览器/CDP 取页面的问题；未把它算作通过。
- 全量八条测试任务串行跑时 `:core:jvmTest`（10 例）、`:agentNode:test`（1 例）、
  `:desktopApp:test`（1 例）红：分别为缺 `libluciola_uniffi.dylib`、环境里装了 `agy`
  使 `missingAgy…` 期望不符、`LuciolaNativeDirResolutionTest` 的变异敏感性断言。
  把本批 4 个改动 stash 掉后在干净 HEAD 重跑，**同样这 3 个任务红**，确认与本批无关；
  stash 已 pop、改动逐字恢复。未改任何 Kotlin / 构建脚本去掩盖它们。
- 提交范围只含上面 4 个文件；未动 bot 身份/wire key/判据层 Rust/生产 decider/自动化，
  未合并 main，未推送。
