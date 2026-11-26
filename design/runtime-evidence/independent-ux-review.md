# 独立界面交互 Review — 桌面 UI（im-agent-decouple）

> 审查人：`reviewer-ux`（独立界面交互 reviewer；只读，不改任何代码）。
> 时间：2026-11-21 06:22–06:46 +08:00。
> 被测：从当前 worktree HEAD `5976837f`（在 A3 修复 `5976837f` 之后）**现场重建**的 binary。
> - UI：`cd desktop-native/ui && npm run build`（dist 产物 hash 与仓库内一致：`index-Df6wuuc_.js` / `index-CIfWyKME.css`，说明 dist 已含 A3 修复）。
> - Native：`cd desktop-native && CARGO_TARGET_DIR=/private/tmp/ux-review-target cargo build`（BUILD_EXIT=0，34s；未清理/复用任何他人 target）。
> - binary：`/private/tmp/ux-review-target/debug/tenon-desktop-native`，44,050,344 B。
> - 对照：仓库里旧的 `/private/tmp/tenon-verify-final/debug/tenon-desktop-native`（44,047,928 B）**未用于取证**。

## 0. 方法与防假绿

- **只用真机交互**：`osascript` 读 `entire contents of window 1` 的 role/name/value/坐标；`AXPress` 真点；中文用 `pbcopy` + `Cmd+V` 粘贴绕过输入法；`screencapture -R` 截图人工看；`sqlite3` / `curl` 做落库与后端交叉核对。**没有以读代码代替点击**；代码只在定位成因时作为佐证。
- **每次读数前核对进程归属**：
  - 阶段 A（种子数据实例）：`pkill -f tenon-desktop-native` + `rm -f /Volumes/Work/tmp/tenon-native-release/instance.lock` 后启动 → PID **65073**，`lsof -nP -iTCP:8788 -sTCP:LISTEN` = 65073。
  - 阶段 B（空态实例，为测空态把 `TMPDIR` 指向 `/tmp/ux-empty-data`，新 ui.db 0 条）：PID **77683**，8788 = 77683。
  - 收尾：`kill 77683` → 8788 free，`pgrep` 无残留。**我起的进程已全部停掉。**
- 截图全部存 `/tmp/ux-*.png`，**不入库**；正文只写文字与读数。
- 环境噪声：1200px 截图右上角有 macOS「存储空间不足」系统通知，与被测 app 无关，不计缺陷。

---

## 1. 判据总表（先给结论，读数在后）

| 流程 | 结论 | 一句话读数 |
|---|---|---|
| 500/800/1200 三档导航形态 | **PASS** | 底导 / 主导航 / 左侧 rail 各 5 项，互不串档 |
| A3 原阻断项：composer 是否在窗内 | **PASS** | 500 y=773+31、800 y=819+32、1200 y=957+31，均 < 窗口底 |
| A3 原阻断项：rail 是否左侧竖排 | **PASS** | 1200 `侧边导航 x=640 y=247 w=56 h=751` |
| 首屏 / 空态出路 | **PASS** | 空态有「发现附近设备 / 邀请 bot」两按钮，点了真建会话 |
| 会话列表点选切换 | **卡住（不可用）** | 全树仅 1 行会话；UI 从不调用 `cmd_conversations`，点它无变化 |
| 输入 → 发送 → 消息进流 | **FAIL（阻断）** | 输入进得去、发送点了、输入框清空，但流里无消息、库 5→5、无任何成功/失败反馈 |
| 派活默认关 / 无 intent 只聊天 | **部分 PASS** | 初值 `AXCheckBox 派活=0`；但“只聊天”这条因上面的发送 FAIL 无法确证 |
| 勾选派活 → 建卡带徽标 | **PASS** | 勾选 0→1 后卡 5→6，新卡 `card-1795213783752269000 / open`，流里出现「派活」徽标 |
| 任务卡三态（开始/完成/重试/转人工/免审） | **PASS** | 五个动作都真改 status/rev，状态栏有 `已请求动作: … · rN` |
| 看板 5 列 / 3 种分组 | **PASS** | 5 列计数 2/1/0/2/1；按主题→all5+#bug1，按来源→group6 |
| 看板「跳回源消息」 | **FAIL** | 回到会话、状态写「已定位」，但目标消息 y=1402（窗底 998），无滚动无高亮 |
| #主题栏过滤 | **PASS** | 点 `#bug1`：卡 6→1，仅剩 `card-1795186624986` |
| 右栏活动与看板同源 | **PASS** | 正在运行1 / 待你处理3 / 本群Bot1，与库 `doing1, open2+blocked1, source{group}` 一致 |
| Bot / 插件 / 设置导航 | **FAIL（阻断）** | 1200px 下 Bot、设置页内容被塞进 56px rail 列，文字竖排、按钮出屏；800px 正常 |
| 主题 / 语言切换 | **PASS** | 浅/深全页 token 切换；中→英全页文案切换并强制子组件重渲染 |
| 键盘 Tab | **PASS** | 6 次 Tab 后「深色」按钮出现蓝色 focus ring |
| 深色小字对比度 | **FAIL（高）** | 成功色 ink/wash = 1.21:1（深色主题 1.05:1），「已完成」「任务已完成」几乎看不见 |
| 状态栏可读性 | **FAIL（高）** | 三档、凡有二级导航的页，状态文字被「群管理/传输」按钮压住前若干字 |
| 800px composer 按钮 | **FAIL（中）** | 「派活」「发送」被挤成竖排单字「派/活」「发/送」 |
| resize 重排 | **PASS（形态）/ FAIL（局部）** | 导航形态随宽度切换正确；但宽档特有的自定义元素页挤压在 resize 后出现 |

---

## 2. 三档布局真机读数

取数：`osascript -e 'tell application "System Events" to tell process "tenon-desktop-native" to set size of window 1 to …'` + `osascript /tmp/ux-ax-dump.applescript` + `screencapture`。

### 500px（实际 500×700，窗口 640,167）
```
AXGroup | 底部导航          | 640,814,500,53      ← 贴窗口底 867
AXButton| 会话/看板/Bot/插件/设置                  ← 无主导航、无侧边导航
AXTextField | 消息输入框     | 709,773,362,31      → 底 804 < 867 ✓
AXButton| 派活 / 发送        | 974,533 / 1078,773（此档在 640 宽时读数；500 宽时同排）
AXStaticText | 本机 tenon-native-node · 对端 0 · 在线 0 | 656,254,228,15
AXButton | 群管理            | 656,253,56,25       ← 与状态文字同 y，压字
AXButton | 传输              | 717,253,45,25
```
截图 `/tmp/ux-500.png`：底导 5 项正常；会话列表、#主题栏、消息卡、派活/发送、composer 均在可视区；卡片在滚动容器内可滚（首卡 y=525，后续卡 y=707/916/… 超出需滚，符合预期）。**右栏活动按 `@media (max-width:599px)` 隐藏**，AX 中确无活动栏。

### 800px（实际 800×700）
```
AXGroup | 主导航            | 918,210,223,25      ← 顶导，无底导/侧导
AXTextField | 消息输入框     | 1018,819,165,32     → 底 851 < 867 ✓
AXHeading | 活动             | 1175,299,251,19     ← 右侧栏存在
```
截图 `/tmp/ux-800.png`：**顶导正常，但正文三列把聊天区挤成约 200px**（会话列表 320 + 右栏 280 + 间距）。后果见 §4 问题 #6：派活/发送按钮文字竖排；卡片 ID 折成 3 行；主题栏只露出 `#all4 #design0 #bug1`，「在看板查看」完全在横向滚动区外。

### 1200px（实际 1200×831，窗口底 998）
```
AXGroup | 侧边导航          | 640,247,56,751      ← 左侧竖排（A3 修复生效）
AXButton| 会话/看板/Bot/插件/设置 | x=640, y=247/276/305/334/363, w=56
AXTextField | 消息输入框     | 1085,957,406,31     → 底 988 < 998 ✓
AXButton | 发送              | 1498,957,49,31
AXHeading | 活动             | 1575,299,251,19     ← 右侧
```
截图 `/tmp/ux-1200.png`：聊天主屏与看板页视觉正常（见 `/tmp/ux-board.png`），卡片、进度条、重试/完成按钮可读。但 rail 文案是 `labels[name].slice(0,1)`，用户只看到「会 看 B 插 设」——**AX 有全名，肉眼没有**（见问题 #7）。

---

## 3. 交互流程逐条读数

### 3.1 首屏 / 空态（阶段 B，空库 0 条，PID 77683）— PASS
```
AXStaticText | 还没有会话。发现附近设备，或邀请 bot 一起协作。
AXButton     | 发现附近设备
AXButton     | 邀请 bot
AXStaticText | 选择左侧会话开始聊天
```
截图 `/tmp/ux-empty-1200.png`：左侧空态有两枚出路按钮，右侧说明「选择左侧会话开始聊天」。点「发现附近设备」后真建会话：
```
AXStaticText | 正在发现附近设备（局域网）…
AXButton     | 附近的设备 等待发现…
AXTextField  | 消息输入框
```
→ 空态不是死胡同，**PASS**。

### 3.2 会话列表点选 — 卡住
阶段 B 点「附近的设备 等待发现…」：点前后 AX 完全一致，列表始终 **1 行**，`会话` 标题与聊天区不变。阶段 A 种子库同样只有 `nearby-device` 一个会话。成因（代码佐证）：`desktop-native/ui/src/main.ts:210-244` 的 `refresh()` 只调 `cmd_messages({conversationId: selected})`，**整个 UI 源码没有任何 `cmd_conversations` 调用**（grep 结果：NOT CALLED），所以列表永远只有一个会话。用户无法在会话间切换，“点选切换”这条无法真正演练。

### 3.3 输入 → 发送 → 消息进流 — **FAIL（阻断）** [问题 #1]
阶段 A，1200px：
```
BEFORE: sqlite3 select count(*) from messages;  → 5
printf '交互测试普通消息UX1' | pbcopy
AXFocus AXTextField[消息输入框] → FOCUSED
Cmd+V → AXTextField value = 交互测试普通消息UX1      ← 输入成功
AXPress AXButton[发送] → PRESSED
sleep 1.5
AFTER:
  sqlite3 count(*) → 5                              ← 没落库
  AX 全树 grep '交互测试普通消息UX1' → 无             ← 流里没有
  状态栏 → 仍是「本机 tenon-native-node · 对端 0 · 在线 0」，无成功/失败/错误
```
不是 dylib 环境问题，而是**两个存储各写各的**（代码佐证）：
- `crates/control-plane/src/native.rs:159-184`：`POST /v1/send` 把消息 push 到 `state.messages`（进程内存队列），返回 `{"status":"queued"}`；
- `desktop-native/ui/src/main.ts:386-393`：`onWorkspaceSend` 调 `cmd_send_message` 后只 `refresh()`；
- `refresh()`（`main.ts:210-244`）用 `cmd_messages` 读 `tenon_ui_data::Store`（ui.db）。
`curl http://127.0.0.1:8788/v1/inbox` 证实消息**在控制面内存里**（`seq=1 … "text":"交互测试普通消息UX1"`），但 ui.db 里没有 → 界面永远读不到。用户视角：打了字、点了发送、输入框清空、屏幕什么也没发生。即使把 `libluciola` 装上，这条本地回环路径依然不通。

### 3.4 派活 checkbox — 部分 PASS [问题 #9]
```
初始 AXCheckBox | 派活 | 0
AXPress → 1
勾选后粘贴「UX派活测试A」→ 发送：
  task_cards 5 → 6；新卡 card-1795213783752269000 | UX派活测试A | open
  AX 出现「我 / 派活 / UX派活测试A」消息与任务卡
```
建卡与徽标 **PASS**。但“默认关时只聊天不建卡”这条只在发送 FAIL 的前提下“没建卡”，无法确证“出了聊天徽标”——因为普通发送根本不入流。另外 `chat-stream.ts:196-205` 的 `submit()` 从不重置 `dispatchOn`，**派活一旦打开会一直保持**，后续普通消息会被静默建成任务卡（粘性开关无自动复位）。

### 3.5 任务卡状态 — PASS
对每个动作读 `task_cards` 与状态栏（种子库 6 卡）：
```
开始: card-1795186624986708000  open→doing, rev 1→3; 状态「已请求动作: start · r3」
完成: card-1795184401528278000  doing→done,  rev 3→5; 「done · r5」
重试: card-1795184349368716000  rev 5→7（仍 blocked）; 「retry · r7」
转人工(blocked 上): 同卡 rev 7→9（映射 delegate）; 「delegate · r9」
本次免审: 同卡 rev 9→11（takeover）; 「takeover · r11」
```
AX 状态徽标同步变化（已阻塞/进行中/已完成），状态栏反馈真实。

### 3.6 看板 — PASS（分组/列）/ FAIL（跳回源消息定位）[问题 #4]
```
点侧栏「看板」→
  AXGroup 看板分组: 按状态=1 / 按主题=0 / 按来源=0
  AXHeading 待办 2 / 进行中 1 / 待审批 0 / 已完成 2 / 已阻塞 1   （2+1+0+2+1=6 ✓）
  6 个 AXButton[跳回源消息]
点按主题 → all 5 / #bug 1；点按来源 → group 6。分组是真过滤，PASS。
```
**跳回源消息 FAIL**：把 6 个 jump 按钮逐一映射（DB `source_message_id`），第 2 个跳向 `msg-1795213783752271000`（对应流里最后一张卡）。点后：
```
状态栏: 已定位源消息: msg-1795213783752271000
目标文本「UX派活测试A」仍在 y=1402（窗口底 998）
六张卡 y 依次 412/594/803/985/1181/1377 —— 与跳转前逐像素相同
```
截图 `/tmp/ux-jump-target.png`：屏幕仍停在流顶部，目标消息在窗底之外、无高亮。`main.ts:380-384` 的 `jumpToMessage` 只切屏 + 写状态，**没有 scrollIntoView / 定位标记**。用户被告知“已定位”却什么也看不到。

### 3.7 #主题栏 — PASS
```
点 #bug1 → 流内卡 6 → 1，仅 card-1795186624986（#bug）
topic bar: #all5 / #design0 / #bug1 / #release0 / #chat0 / 在看板查看
```

### 3.8 右栏活动与看板同源 — PASS
```
活动: 正在运行: 1 / 待你处理: 3 / 本群 Bot: 1 / 订阅主题: #design,#bug,#release,#chat
库: doing=1, open=2, blocked=1 → 待你处理=3; source 集合={group} → Bot=1
```
数字一致，且随 3.5 的动作实时更新。

### 3.9 Bot / 插件 / 设置 — **FAIL（阻断）** [问题 #2]
1200px（wide）逐一真点并截图：
- `/tmp/ux-settings.png`：「设置」标题、主题/语言/运行环境/关于四行全被压进最左 ~56px 列，文字竖排成「设/置」「主/题」「语/言」「运/行/环/境（只/读）」「关/于」；顶栏「榫卯 Tenon」被挤到中部，主题按钮飘到最右；rail 被推到窗口下部（y≈817 起）。设置按钮仍能被 AX 点到，但**肉眼不可读、不可用**。
- `/tmp/ux-bot.png`：群管理整段说明竖排成一条从窗顶垂到窗底的字符柱，「添加 bot 插件 / 邀请成员」两枚出路按钮完全出屏。**空态有按钮但用户看不到 = 没有出路。**
- `/tmp/ux-plugins.png`：插件页内容本身居中可读、空态按钮在屏内，但整页被滚动，顶栏与 rail 第一项被切掉（顶端只剩二级导航残影）。
800px 对照 `/tmp/ux-settings-800.png`：设置页四行完整、按钮横向排开、状态栏在内容下方——**完全正常**，证明这是 wide 档专属回归。

成因（代码佐证）：A3 修复把原来的通用选择器
`.shell > :not(header):not(.status):not(.rail):not(.bottom-nav) { grid-row:3 }`
换成只认 `div` 与 `relay-board` 的
`.shell > div:not(.shell):not(.body), .shell > relay-board { … }`（`main.ts:163`），并在 wide 档把 `header/status/body/relay-board/div` 全部指派到 `grid-column:2`（`main.ts:171-175`）。于是 `<relay-settings>` / `<relay-groups>` / `<relay-transfers>` 这些**自定义元素既不碰 div 规则也不在 white-list 里**，被 CSS Grid 自动投放；wide 档 column1/row1 恰好空着（header 被强制到 column2），它们就落进 56px 的 rail 列。同一次修复还引入/保留了状态栏重叠（见问题 #3）：

### 3.10 主题 / 语言 — PASS
800px 设置页真点：
- 「浅色」→ 截图 `/tmp/ux-light.png` 全页近白底深字，主题按钮文案「主题：浅色」；「深色」→ `/tmp/ux-dark.png` 全页深底浅字。token 全量切换。
- 语言下拉：`AXPopUpButton[语言]` → ↓ + Enter → 值变 `English`，全页 `Settings / Theme / Language / Runtime (read-only) / About`，状态栏 `Language selected en`；切回显示 `语言已选择 zh-CN`。截图 `/tmp/ux-en.png`。

### 3.11 交互细节
- **Tab 可达**：设置页连按 6 次 Tab，`/tmp/ux-tab-focus.png` 显示「深色」按钮出现 2px 蓝色 focus ring → 键盘可达，PASS。（AX `focused` 属性在 WebView 子元素上不可读，改以截图为准。）
- **hover**：会话行有 `:hover` 样式（代码），本轮未做逐元素 hover 截图，未验到，不判 FAIL。
- **错误态（断网 / 控制面挂）**：控制面与 UI 同进程、`cmd_healthz` 走进程内 dispatch，无法在不改代码/杀进程的前提下制造“控制面挂但 UI 还在”的状态，**未验到**。
- **深色小字对比度**：FAIL，见问题 #5（有像素读数）。
- **resize 重排**：500→800→1200 连续 resize，导航形态每次正确切换；但宽档专属挤压（问题 #2）与状态栏重叠（问题 #3）在每个档都出现。

---

## 4. 问题表（按严重度）

| # | 严重度 | 文件 / 元素 | 真机现象 | 影响 | 建议 |
|---|---|---|---|---|---|
| 1 | **阻断** | `crates/control-plane/src/native.rs:159-184` + `desktop-native/ui/src/main.ts:386-393,210-244` | 发送后流里无消息、ui.db 5→5、无任何反馈；消息只进控制面内存 `/v1/inbox` | 核心“聊天”完全不可用；用户以为发出去了其实没有 | 让 `cmd_send_message` 同时写 `tenon_ui_data::Store`（或让 `refresh()` 合并控制面 inbox），并在刷新后再补一条“已写入本机队列”反馈，不要被 `refresh()` 覆盖 |
| 2 | **阻断** | `desktop-native/ui/src/main.ts:163,171-175`（`.shell > div:not(…)` 选择器） | 1200px 下设置页/Bot 页内容挤进 56px rail 列、文字竖排、出路按钮出屏；800px 正常 | 用户无法阅读或操作设置与群管理；空态“有按钮但看不见” | 把规则改回通用子元素选择器（如 `.shell > :not(header):not(.status):not(.rail):not(.bottom-nav)`），或把每个自定义屏（relay-settings/relay-groups/relay-transfers/relay-plugin-page）显式列入 grid 指派，并为 rail 保留独立列 |
| 3 | **高** | `desktop-native/ui/src/main.ts:282`（`.status`）+ `:163`（`.shell > div:not(…)`）；二级导航 `:295/:314/:324` | 三档、凡有二级导航的页，状态文字与「群管理/传输」按钮同为 y≈253 且 x 起点相同（如 1200px 两者 x=712），前若干字被盖住；`已请求动作: start · r3` 实际显示成「…start · r3」 | 所有操作反馈（发送、动作、定位）首段被遮挡，用户读不到完整提示 | 给 `.status` 更明确且更高优先的 grid-row（或把二级导航移出状态行），用 `grid-row:2` 固定状态条；复核 selector 优先级（`:not()` 会计入特异性） |
| 4 | **高** | `desktop-native/ui/src/main.ts:380-384`（`jumpToMessage`） | 点「跳回源消息」后状态写“已定位”，目标消息仍在 y=1402（窗底 998），无 scrollIntoView、无高亮 | 用户被误导，找不到源消息 | 切屏后于渲染完成时对 `[data-message-id=…]` 调 `scrollIntoView({block:'center'})`，加临时高亮 class；定位成功后再写状态 |
| 5 | **高** | `desktop-native/ui/src/theme.css:35,53` + `chat-stream.ts:37-39,30-33`（`.banner.ok`/`.badge.done`） | 深色下 `--relay-success-ink=#1B4332` 未随主题覆盖，落在 `--relay-success-wash`：system dark 混合为 `#24322A` → **1.21:1**；`data-theme=dark` 为 `#253E30` → **1.05:1**（WCAG 小字需 ≥4.5:1）。截图 `/tmp/ux-contrast.png` 中「已完成」「任务已完成」几乎不可见 | 深色模式下任务完成态无法阅读 | 在 `:root[data-theme=dark]` 与 `@media (prefers-color-scheme:dark)` 两处都覆盖 `--relay-success-ink` 为浅色（如 `#A7E8C0`），并重跑 wcagContrastGate 与实测 |
| 6 | **中** | `desktop-native/ui/src/chat-stream.ts:162` + `main.ts:151` | 800px 下聊天主列仅约 200px（320 列表 + 280 右栏），composer「派活」「发送」被折成竖排单字「派/活」「发/送」；卡片 ID 折 3 行 | 按钮标签不可读、点击目标小；聊天区的主次失衡 | 800px 档收窄右栏（如 200px）或隐藏右栏/会话列表其一，并给 composer 按钮 `white-space:nowrap; flex:none` |
| 7 | **中** | `desktop-native/ui/src/main.ts:279-280`（`labels[name].slice(0,1)`） | 1200px rail 只显示「会/看/B/插/设」；AX 有 aria-label 全名，肉眼没有 | 新用户不知道每项是什么 | rail 用图标 + tooltip，或加宽到能放 2 字并给 `title` 属性；至少在 hover/focus 时显示全名 |
| 8 | **中** | `desktop-native/ui/src/main.ts:210-244`（`refresh()` 仅 `cmd_messages`，UI 从不调 `cmd_conversations`） | 会话列表恒为 1 行，点选无任何切换；多会话/多节点场景根本无法呈现 | “会话列表”名存实亡，核心导航能力缺失 | `refresh()` 先用 `cmd_conversations` 建列表，再按选中项取消息；空态“发现/邀请”也应把新会话并入列表而不是替换 |
| 9 | **中** | `desktop-native/ui/src/chat-stream.ts:196-205`（`submit()` 不重置 `dispatchOn`） | 派活开关一旦打开保持按下，之后每条消息都会静默建卡 | 用户可能误派活、污染看板 | 发送后把 `dispatchOn` 复位为 false（或在 composer 显式提示“当前为派活模式”） |
| 10 | **低** | `desktop-native/ui/src/main.ts:390`（send 后 `refresh()` 覆盖 status） | 发送成功/失败文案被紧随的 `refresh()` 立刻改回“本机…” | 无持久回执 | 把成功文案放在 `refresh()` 之后写，或使用独立、不被刷新的 toast 区 |
| 11 | **低** | `desktop-native/ui/src/chat-stream.ts:113,124`（主题栏 `overflow-x:auto`） | 800px 下只露出前 3 个主题，「在看板查看」在可视区外且无滚动提示 | 快捷入口难发现 | 加渐变/箭头滚动提示，或窄档把「在看板查看」移出主题栏单独放置 |

---

## 5. 截图所见描述（全部 `/tmp`，未入库）

| 文件 | 所见 |
|---|---|
| `/tmp/ux-500.png` | 深色，底导 5 项；会话列表 + #主题栏 + 消息卡 + composer 纵向叠放，派活/发送一排在底部；状态文字被「群管理/传输」压住开头。 |
| `/tmp/ux-800.png` | 深色，顶导 5 项居中；左 320 会话列表、中约 200 聊天、右 280 活动栏；派活/发送竖排单字；卡片 ID 折行；主题栏右侧被截断。 |
| `/tmp/ux-1200.png` | 深色，左侧 56px rail 单字竖排；中部聊天卡完整可读（完成卡墨绿徽标/横幅几乎看不清）；右侧活动栏；composer 在底边内侧。 |
| `/tmp/ux-contrast.png` | 放大后「已完成」徽标与「任务已完成」横幅文字为深绿压深绿，肉眼几乎不可辨；下方「已阻塞」红徽标白字清晰——对比差异明显。 |
| `/tmp/ux-board.png` | 看板 5 列（待办2/进行中1/待审批0/已完成2/已阻塞1），卡带来源/主题/进度/源消息按钮；排版正常。 |
| `/tmp/ux-jump-target.png` | 状态写「…msg-1795213783752271000」，但屏幕停在流顶部，目标「UX派活测试A」在窗底之外，无高亮。 |
| `/tmp/ux-settings.png` | 1200px 设置页崩坏：所有设置项挤进最左 56px 列竖排，标题与主题按钮错位，rail 被推到下部。 |
| `/tmp/ux-bot.png` | 1200px 群管理整页文字竖成一条字符柱，两枚出路按钮完全出屏。 |
| `/tmp/ux-plugins.png` | 插件页内容居中、空态按钮可见，但整页滚动导致顶栏与 rail 首项被切。 |
| `/tmp/ux-settings-800.png` / `/tmp/ux-light.png` / `/tmp/ux-en.png` | 800px 设置页三态：深色正常、浅色全量切换、英文全量切换，均可读。 |
| `/tmp/ux-tab-focus.png` | 深色设置页，「深色」按钮有蓝色 focus ring，Tab 可达。 |
| `/tmp/ux-empty-1200.png` / `/tmp/ux-empty-after-discover.png` | 空态两枚出路按钮；点「发现附近设备」后左列出现「附近的设备 等待发现…」，状态条写发现中。 |

---

## 6. 诚实边界 / 未验到

- **未改任何代码/测试/配置**；只新建本报告。构建产物在 `/private/tmp/ux-review-target`，未碰他人 target；截图仅 `/tmp`。
- **会话切换**无法真机演练：UI 根本不取 `cmd_conversations`，列表恒 1 项（这是问题 #8，不是“没点到”）。
- **普通发送的“聊天徽标”**无法确证：发送本身是问题 #1 的死路；只确证了“没建卡”。
- **hover 反馈**未逐元素截图；**错误态**因控制面与 UI 同进程、无法在不杀进程的前提下单独挂掉，未验到；两者不判 FAIL。
- 中文输入全部走剪贴板粘贴（AX `set value` 对 Lit 组件无效），符合题面提示；`AXPress` 为真实点击路径。
- 1200px 截图右上角系统存储通知为环境噪声，与 app 无关。

## 7. 总结

A3 修复**确实修好了它声称的两件事**：composer 回到可视区、rail 移到左侧竖排，三档导航形态也正确。但**它引入/留下了一个更严重的回归**：wide 档 grid 规则不再覆盖自定义元素屏，导致**设置页与 Bot 页在 1200px 下完全不可用**（阻断）。此外，本轮真机交互还抓到一条独立的**核心聊天发送死路**（消息只进控制面内存、不入 ui.db，用户零反馈）、一条**“跳回源消息”假定位**、一条**状态栏被二级导航压字**、以及**深色成功色 1.21:1 的低对比**。

这些不是“看起来能点但没反应”的猜测，而是带 PID 归属、AX 坐标、截图与 sqlite/curl 交叉读数的真实交互结果。**之前验收里 PASS 的项，凡本轮真点发现问题的，已如实判 FAIL。**

建议 lead 的修复优先级：问题 #2（设置/Bot 宽档阻断）→ #1（发送死路）→ #3/#4（反馈被遮挡、假定位）→ #5（对比度）→ 其余中低。
