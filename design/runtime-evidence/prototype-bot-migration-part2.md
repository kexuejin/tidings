# 原型 bot 化收口 · 批2 + 批3 证据（2026-11-25）

> 工作树 `refactor/ra-orch`，起点 HEAD `1eb6e971`（批1 提交，与 main 同步）。未新建 worktree、未合并 main。
> 只改 Kotlin 代码、`tools/design-screen-diff-baseline.json`（带 `--reason` 重投影）与本证据；
> 未改 bot 身份/路由/判据层 Rust/生产 decider，未改任何门禁断言，未裸刷基线。

## 1. 前提与改前读数

- 差异清单：`design/runtime-evidence/PROTOTYPE-BOT-DIVERGENCE-2026-11-25.md` §1/§2/§3；批1 证据：`prototype-bot-migration.md`。
- 改前门禁读数：`python3 tools/design-screen-diff.py --root . --all --check` → **FAIL（sha 保护）**：
  基线 `generatedAt=f7b00d7091f1`，当前原型 `1ffaacbb0b7b`，量具拒绝拿旧稿尺子量新稿，提示「确认新稿是权威源后 `--baseline --reason` 重投影」。用户已裁决「彻底 bot 化」= 新原型即权威源（已冻结）。
- 改前差集快照（在内存里读，未写文件）：`collect()` 得 78 行 / 384 组差集；三条 `font-weight|proto ['500']` 在 `d-home-more` / `d-nodes` / `d-settings`，另有 8 条 `|__error__|` 从「落点不存在：…」变成「原型派发表里没有这一屏」（批1 删屏所致）。

## 2. 批2 · 代码侧 agent 导航残留清理

逐个核实生产者/消费者后处理，清单如下：

| 位置 | 核实结论 | 处置 |
|---|---|---|
| `app/.../navigation/AppRoutes.kt:24` `AGENTS = "agents"` | 全仓 `.kt` 引用仅两处：`RelayStateProjections.kt:63`（徽标 put）与 `NavChromeTest.kt:50`（断言），另有 1 处截图测试注释；无生产消费者 | 删除常量 |
| `app/.../domain/RelayStateProjections.kt:63` `if (agentPending>0) put(AppRoutes.AGENTS,…)` | 该函数唯一产出 AGENTS 徽标的地方 | 删除分支与 `agentPending` 计算；KDoc 改为「只有会话一项」，说明页签撤销、后三个入参仅为兼容既有调用形状而保留 |
| `agentPeers()`（同文件 :26） | **活功能**：`AgentHubProjection.kt:466` 与 `RelayStateProjectionsTest.kt` 仍在用 | 保留，未动 |
| `app/.../NavChromeTest.kt:50` `assertEquals(2, navBadges(...)[AppRoutes.AGENTS])` | 该用例 `unreadByPeer` 默认为空，删徽标后 `navBadges` 返回 `emptyMap()`，不存在可改成 1 的值；lead 已裁决「删除该用例，作废原任务书的『改成 1』」 | 删除 `agentBadgeCountsOnlyAgentsNotPeople` 整条用例及其 `MsgTypes` import；保留会话未读徽标 = 5、零值不出徽标两条（断言未弱化）；零值用例注释同步去掉 `agents: 0` |
| `app/src/jvmTest/.../RelayStateProjectionsTest.kt:62` 注释「pending 也要算进 Agent 徽标」 | 徽标已删，注释过期 | 改为「徽标分支已删，这里只走投影形状」 |
| `composeApp/.../DesktopShell.kt:98` KDoc「桌面五视图 … 工作区平权」 | `DesktopView.entries` 实际只有 Conversations/Files/Cabinet/Nodes 四项 | 改「四视图」，去掉工作区，注明原第五档随 agent 残留屏撤销 |
| `composeApp/.../DesktopNavigation.kt:58-74` `desktopNavBadges` KDoc「三个视图 / 待审批工作区 / `DVIEW_BADGE.agents`」 | 函数体只剩 conversations 未读与 files 待处置两个 put；`DVIEW_BADGE.agents` 已被批1 从原型删除 | 改「两个视图」，删待审批条目，注明第三档随 agent 残留屏撤销 |
| `androidApp/.../ScreenshotPreviewsTablet.kt:222` 注释引用 `AppRoutes.AGENTS` | 常量已删，注释会变成悬空符号引用 | 改述为「旧的 agents 路由（该路由常量已随 agent 残留屏删除）」；截图帧本身未动 |
| 全仓其它 `AGENTS` 命中 | 逐条核对均为 `AGENTS.md` 文档引用（`AGENTS §2.6` 等）或 `GateListSyncGuardTest` 读文档名的变量名，不是已删屏的常量/断言 | 保留 |

说明：`navBadges` 的 `agent`/`node`/`settings` 三个入参在删徽标后不再被读取，但截图预览与 `App.kt` 有几十处按四参形状调用；改签名属于跨模块重构，超出本批硬约束范围，故保留形状并在 KDoc 明示「本函数只读 `chat`」。

## 3. 批3 · 三屏切片补 `FontWeight.Medium`

### 3.1 先确认量具命中哪些 composable（不瞎补）

直接调 `design-screen-diff.py` 的 `collect()` / `landing_slices()` 读出每个屏的真实切片，而不是按文件名猜：

| 屏 | 台账落点 | 量具实际选中的切片（节选） | 改前字重集合 |
|---|---|---|---|
| `d-home-more` | `ui/desktop/DesktopShell.kt` | `DesktopShell.kt::DesktopShell.kt`（整文件兜底）、`DesktopShell`、`DesktopChrome.kt::DesktopTitleBar` / `Toolbar` / `ToolbarOverflowPanel`、`DesktopStatusBar.kt::DesktopStatusBar`、`DesktopNodesPane.kt::NodesPane`、`DesktopFilesPane.kt::FilesPane` 等 14 片 | proto `[500,600]` / code `[600,700]` → `onlyProto [500]` |
| `d-nodes` | `ui/desktop/DesktopNodesPane.kt / NodesPane` | `NodesPane`、`NodeList`、`NodeCountLine`、`NodeListRow`、`NodeDetailPane`、`Common.kt::AppBanner` 等 7 片 | proto `[500,600]` / code `[600]` → `onlyProto [500]` |
| `d-settings` | `DesktopSettingsChrome.kt / SettingsScreen.kt` | `SettingsScreen`、`SettingsHomeScreen`、`DesktopSettingsTitleBar`、`DesktopSettingsSidebar`、`DesktopSettingsChrome`、`SettingsWidgets.kt::SettingsGroupBlock` / `SettingsNavRow` 等 12 片 | proto `[500,600,700]` / code `[600,700]` → `onlyProto [500]` |

原型 500 的 CSS 落点（已逐行核对）：`.sidehead .cnt`（relay.html:900）、`.grphead .cnt`（:176）、`.btn`（:433）、`.card>h3 .r`（:163）、`.dsg .nt`（:1780）、`.li.ghost .t1`（:1782）。

**关键排除**（这就是「先读切片逻辑」的收益）：
- `SettingsWidgets.kt::SettingsGroupBlock` / `SettingsNavRow`、`SettingsHomeScreen.kt::SettingsHomeScreen` 同时被 `m-settings` 切片命中，而 `m-settings` 的 proto 字重集合**没有 500**：在那里补 Medium 会给 `m-settings` 凭空造出「只代码 500」，是拿一个新红换一个绿。故未补。
- `TopBars.kt::LargeTitleBar` / `Common.kt::PeerAvatar` 被 22 屏共享，其中 `m-settings` / `m-nodes-empty` 等 4 屏无 proto 500，同样排除。
- 任务书提示的 `WorkspaceUnitCard.kt:187 Bold` 与 d-home-more 的真实切片不符：量具的 `VIEW_CALL` 正则只认 `View|Pane|Screen|Dialog|Shell|Overlay|Window|Host` 结尾的调用名，`WorkspaceUnitCard` / `ConversationSidebar` / `FilesSideHead`（后者**已经**有 `FontWeight.Medium`）都进不了切片。这是量具的可见性缺口，已如实记录为诚实边界，未为此改工具或刷基线。

### 3.2 实际补的三处

| 屏 | 文件 / 函数 | 补法与理由 |
|---|---|---|
| `d-home-more` | `composeApp/.../ui/desktop/DesktopChrome.kt::DesktopTitleBar` 副标题 `Text` | 显式 `fontWeight = FontWeight.Medium`，注释写明对齐原型 `.sidehead .cnt` 的 500 档；该切片只被 `d-home-more` 命中，不会外溢 |
| `d-nodes` | `composeApp/.../ui/desktop/DesktopNodesPane.kt::NodeCountLine` 的「N 个节点 · M 在线」计数 `Text` | 显式 `FontWeight.Medium`（新增 import），对齐 `.grphead .cnt{font-weight:500}`；该切片只被 `d-nodes` 命中 |
| `d-settings` | `composeApp/.../ui/desktop/DesktopSettingsChrome.kt::DesktopSettingsSidebar` 的 `nav.note` 次级标注 `Text` | 显式 `FontWeight.Medium`，对齐 `.li.ghost .t1` / `.dsg .nt` 的 500 档；共享它的 `d-settings-desk` 同样有 proto 500，不会退化 |

只补显式 `FontWeight.Medium`，没有改 baseline 里的任何 font-weight 值：基线原本就没有这三条 proto 键，是**代码补 Medium 让实时解析的 code 侧含 500**。`d-settings-desk|font-weight|proto ['500']` 也随之消失（同一侧栏共享带来的附带改进）。

## 4. 台账 withdrawn + 带 reason 重投影

1. 定位：工具 `tools/design-screen-diff.py:60` `LEDGER_REL = "docs/plans/2026-10-10-relay-screen-pairing-ledger.md"`；`:1384-1414` 的 `read_ledger()` / `withdrawn()` 判据是**末列以「已撤」开头**的行跳过差集（不删行，保留「曾经存在过」的记录）。基线是 `:61` 的 `tools/design-screen-diff-baseline.json`（git 跟踪）。
2. 把批1 删掉的 8 屏 `m-agents` / `m-agents-empty` / `m-agentdetail` / `m-workspacedetail` / `m-session-detail` / `d-agents` / `d-agentdetail` / `d-workspacedetail` 的台账末列改为 `已撤（原型 bot 化批1：8 残留屏删除；批2 标记 withdrawn）`。台账有效行 78 → 70。
3. 带理由重投影（**不是裸刷**）：
   ```
   python3 tools/design-screen-diff.py --root . --all --baseline \
     --reason "原型 bot 化：删 8 agent 残留屏、导航 5→4、术语改 bot；8 屏按 withdrawn 标记已撤；三屏字重由代码补 Medium 对齐"
   ```
   结果：基线 `generatedAt f7b00d7091f1 → 1ffaacbb0b7b`、`rowCount 78 → 70`、signature `381 → 372` 组，reason 原文落在基线 JSON 的 `reason` 字段。
4. 修绿：`python3 tools/design-screen-diff.py --root . --all --check` → `[screen-diff] OK — 372 组差集无扩大（共 889 个对不上的值；基线 372 组，本轮改进 0 组）`；`./gradlew :designScreenDiffGate` → BUILD SUCCESSFUL。

## 5. 反向读数（证明量具测的是像素，不是被基线掩盖）

| 反向动作 | 预期 | 实测 |
|---|---|---|
| 把三处 `FontWeight.Medium` 及其 import 临时移除 | 三屏差集再现 | **FAIL — 4 组差集比基线更大**：`d-home-more`/`d-nodes`/`d-settings`/`d-settings-desk` 各新增 `font-weight|proto ['500']`；恢复后回到 OK（372 组） |
| 把台账换回未标 withdrawn 的副本 | 已撤 8 屏重新进入差集 | **FAIL — 8 组差集比基线更大**：8 个 `|__error__` 各新增 `['原型派发表里没有这一屏']`；恢复 withdrawn 后回到 OK |
| `--self-test` | 量具本身没被改钝 | 自检通过（九种情形判定全部正确） |

## 6. 验证

| 项 | 结果 |
|---|---|
| `./gradlew :designScreenDiffGate` | 绿（见 §4） |
| AGENTS §1 门禁全集（38 项，`--continue --max-workers=1`） | **BUILD SUCCESSFUL**（78 tasks，50 executed / 28 up-to-date）；`orchestratorCutoverGate` 仍是诚实 SKIP，不是通过 |
| `python3 tools/unused-imports.py --check` | OK，无未使用 import |
| `python3 tools/check-design-palette.py --css-vars` | OK，原型与桌面 Web UI 均无死引用/深色漏覆盖 |
| `python3 tools/design-screen-diff.py --self-test` | 通过 |
| `./gradlew :composeApp:jvmTest :composeApp:testAndroidHostTest --max-workers=1` | 绿（无失败用例） |
| `./gradlew :cli:test :agent-contract:test --max-workers=1` | 绿 |
| `./gradlew :core:jvmTest :app:jvmTest :agentNode:test :desktopApp:test --continue --max-workers=1` | **红，全部为既有/环境基线红，与本批无关**（详见下） |

基线红逐条如实标注：
- `core:jvmTest` 10 条（`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6）：`UnsatisfiedLinkError` / `NoClassDefFoundError`，本机缺 luciola 原生库（配置期已打印 `TENON_LUCIOLA_NATIVE=…` 提示）；本批未动 core。
- `app:jvmTest` `OfflinePatchBundleTest` 1 条、`agentNode:test` `AgyAuthProbeTest` 1 条、`desktopApp:test` `LuciolaNativeDirResolutionTest` 1 条：任务书点名的既有基线红。
- `designDupFrameGate`：`0 张参考图` → FAIL（截图 reference PNG 是环境产物，非本批输入；单独跑设计门时如实失败，未用 `--allow-empty` 掩盖）。

## 7. 诚实边界与需人裁决

1. **台账是 gitignored 的工作材料**（`.gitignore:3 /docs/plans/`），`withdrawn()` 读的正是这个文件。本机能绿是因为本地台账已标 8 屏「已撤」；别人 clone 下来默认没有该台账时，工具按 `AGENTS §2.7-3` 打印 `SKIP — 缺输入 = 没验到，这不是通过` 并退出 0 —— **门禁被静默降级成「没验到」而不是失败**。若对方持有一份未标 withdrawn 的旧台账，则 8 条 `|__error__` 会重新判红。**这是机制问题，不是本批能修的**：要不要把台账变成入库真源、或让 withdrawn 状态从原型/基线自动推导，需人裁决。本批未 force-add 台账、未改门禁工具、未拿 SKIP 冒充绿。
2. 只做了源码级/差集级验证，没有浏览器真机截图目视；三处 Medium 的像素级等价（尤其是 d-home-more 落在标题栏副标而非字面 `.sidehead .cnt` 计数件）未经真机确认，属量具可见性缺口下的折中，已在上文标明。
3. `navBadges` 三个不再读取的入参为保持调用形状而保留；`NavChromeTest` 删除了测已撤销功能的那条用例，其余断言未放宽。
4. 未改 bot 身份/路由/判据层 Rust/生产 decider；未合并 main；未改门禁断言；未裸刷基线，基线重投影全程带 reason 且做了两组反向钉。
