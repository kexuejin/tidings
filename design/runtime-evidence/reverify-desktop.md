# 独立重验证据 — 域 A：桌面界面最终形态（2026-11-21）

> 验收人：`verifier-desktop`（独立验收者，非 U2/U3/U5 实现者）。
> 被测 binary：`/private/tmp/tenon-verify-final/debug/tenon-desktop-native`（44,052,936 B，含 U5 UI，**非**实现者的 `/private/tmp/tenon-native-target/`）。
> 判据来源：`docs/plans/FULL-REVERIFICATION-PLAN.md` 域 A + `docs/plans/UI-VISUAL-BASELINE.md` + 本轮任务下发的 A1–A9 细则。
> 方法：真机启动 + osascript 读 `entire contents of window 1`（AX 树）+ `screencapture -R` 截图人工比对 + `sqlite3` 读本机落库。截图只存 `/tmp`，不入库。
> 主线：`2bd1e7af`（含 U5 界面基准对齐）。

---

## 0. 防假绿：进程归属（每次读数前复核）

| 时刻 | `ps` | `lsof -nP -iTCP:8788 -sTCP:LISTEN` |
|---|---|---|
| 验收开始前 | **PID 47539** `/private/tmp/tenon-native-target/debug/tenon-desktop-native`（实现者 target，占着 8788） | 47539 ← **旧的，不算** |
| 清理 | `pkill -f tenon-desktop-native` → 无残留；`rm -f /Volumes/Work/tmp/tenon-native-release/instance.lock` | — |
| 启动后至收尾（多次复核） | **PID 47803** `./tenon-desktop-native`，cwd `/private/tmp/tenon-verify-final/debug` | **47803** `10.0.0.1:8788 (LISTEN)` ✓ |

启动日志：
```
[N4A-LOCK] /Volumes/Work/tmp/tenon-native-release/instance.lock
[N4A] control bound 8788 (flavor release, no JVM)
```
System Events 中唯一的 tenon 进程为 `tenon-desktop-native pid=47803`，窗口名 `Tenon Native`。**本文件全部 AX 读数与截图均来自 47803。**

> 注意：一次把窗口设为 800 时读到 539×629 的瞬态，已重新设定并确认 `800,700` 后再取证；宽档窗口实际高度被屏幕钳到 827（`1200,827`），断点只由宽度决定。

---

## 1. 判据总表

| # | 判据 | 结论 | 关键读数 |
|---|---|---|---|
| A1 | 导航项数三档 | **PASS**（AX 判据）／见 §4 视觉缺陷 | 500 `底部导航` 5 项无其他；800 `主导航` 5 项；1200 `侧边导航` 5 项且无 `主导航` |
| A2 | 顶栏视觉 | **PASS**（顶栏本体） | 中性浅色画布 + 1px 发丝描边；茶绿仅在选中项/焦点，未铺满顶栏 |
| A3 | 会话主屏 | **FAIL** | AX 三态卡与按钮齐全、点开始真变色；但**会话主屏视觉布局崩坏**（内容被挤进 320px 列、卡片/composer 落到窗口外、活动栏压在会话上） |
| A4 | 派活默认关 | **PASS**（建卡判据）／聊天徽标部分未验到 | checkbox 初值 0；无 intent 发送卡数 4→4；勾选后 4→5 且新卡带“派活”徽标 |
| A5 | 看板 | **PASS** | 5 状态列、3 分组、卡带 `来源:group`+`#bug`、跳回源消息切回会话并显示定位 |
| A6 | #主题栏 | **PASS** | 主题栏带活跃数（#all4/#bug1…）；点 #bug 卡数 5→1 |
| A7 | 右栏投影 | **PASS** | 待你处理 3 = 看板待办 2 + 已阻塞 1；正在运行 1 = 进行中 1；同源 task_cards |
| A8 | 三档自适应 | **PASS**（AX 形态，见 A1） | 500/800/1200 导航组各不相同且无多余导航 |
| A9 | 深色 + i18n | **PASS** | 浅/深 token 全量切换；中→英全页文案切换（Settings/Theme/Language/About） |
| — | **跨判据阻断缺陷** | **FAIL** | 三档布局均不可用，详见 §4；这是“界面与效果图不符”的直接原因 |

环境性说明：本机未在被测 binary 目录找到 `libluciola_uniffi.dylib`（`DYLD_LIBRARY_PATH` 为空），发送侧消息落库行为可能降级；凡因此无法取证的标“未验到”，不计 FAIL。其它 java 进程与被测 app 无关，未纳入。

---

## 2. 三档 AX 读数（原始）

取数命令：
```
osascript -e 'tell application "System Events" to tell process "tenon-desktop-native" to set size of window 1 to {500, 700}'
osascript /tmp/axread.applescript        # entire contents of window 1，逐元素 role/name/value
```

### 500px（实际 500×618）
```
AXGroup | name=[底部导航]
AXButton | name=[会话] / [看板] / [Bot] / [插件] / [设置]
```
整棵树中 **无** `主导航`、**无** `侧边导航`。→ 底导 5 项、无其他导航。

### 800px（实际 800×700）
```
AXGroup | name=[主导航]
AXButton | name=[会话] / [看板] / [Bot] / [插件] / [设置]
AXGroup | name=[会话二级视图]   ← 二级视图，非导航
```
整棵树中 **无** `底部导航`、**无** `侧边导航`。→ 顶导 5 项。

### 1200px（实际 1200×827）
```
AXGroup | name=[侧边导航]
AXButton | name=[会话] / [看板] / [Bot] / [插件] / [设置]
```
整棵树中 **无** `主导航`、**无** `底部导航`。→ 侧边导航 5 项且无主导航。

**A1/A8 按题面“导航项数 + 导航组形态”判据 PASS。** 但 1200 档的“侧边导航”视觉上不是左侧 rail，见 §4。

---

## 3. 逐项真实读数

### A2 顶栏视觉 — PASS（顶栏本体）
截图 `/tmp/tenon-topbar.png`（800px，浅色，`screencapture -R100,171,800,130`）：
- 顶栏底色近白（中性画布 `#FAFAF8` 量级），下方 1px 发丝描边；标题“榫卯 Tenon”为深中性色。
- 主导航居中：`会话 看板 Bot 插件 设置`，仅当前选中“设置”带茶绿 wash + 绿字；其余为中性灰。
- 右侧“主题：浅色”按钮为中性描边，未使用茶绿。
- 结论：**茶绿只在选中项/焦点**，没有整条顶栏铺绿，符合基准 §0/§3。
- 轻微偏差（不判 FAIL）：会话头像方块为深绿色（基准允许“产品化可换彩色头像”）。

### A3 会话主屏 — FAIL（视觉布局）/ 功能读数 PASS
AX 读数（三态卡齐全）：
```
card-1795184275899  [已完成]  “任务已完成”
card-1795184349368  [已阻塞]  “任务阻塞，需要动作”  + 重试 / 转人工 / 本次免审
card-1795184401528  [待处理]  + 开始 / 转人工；后另有 [进行中]
card-1795186624986  [待处理]  + 开始 / 转人工
```
交互真变化（AXPress + 复读 AX）：
- 点 `开始`：`card-1795184401528` **待处理 → 进行中**，`进度 0.0 → 25.0`，按钮由“开始”变“完成”。状态栏出现 `已请求动作: start · r3`。
- 点 `重试`：`card-1795184349368` rev `3 → 5`，状态仍 `已阻塞`（重试只加 rev，未解除阻塞；题面只需“开始或重试”之一真变化，已由“开始”满足）。

**但会话主屏视觉不可用，构成 FAIL**，见 §4。

### A4 派活默认关 — PASS（建卡判据）
```
AXCheckBox | name=[派活] | value=[0]        ← 初始未勾选
```
- 勾选前：向输入框粘贴“早上好别干活”（Cmd+V 绕过中文输入法）→ 按 `发送` → 卡数 **4 → 4**（未建卡）。`ui.db` messages 仍 4 条，全部 `agent_intent=invoke_agent` 的 task-card。
- AXPress 勾选后：`value=[1]`；粘贴“帮我查crash根因”→ 发送 → 卡数 **4 → 5**，新卡 `card-1795195458263`，其消息行徽标为 `[派活]`。
- 落库复核：`sqlite3 .../tenon-ui-data-release/ui.db` → `task_cards` 4→5 条；新消息 `msg-1795195458263687000 | agent_intent=invoke_agent`；新卡 `card-1795195458263682000 | status=open | title=帮我查crash根因`。
- **未验到**：无 intent 发送后“聊天徽标”是否在会话流出现——发送后 AX 未见新消息文本、`ui.db.messages` 未新增（疑似缺 `libluciola_uniffi.dylib` 导致传输降级）。**“不建卡”已确证，“出聊天徽标”未确证。**

### A5 看板 — PASS
AXPress 侧边导航 `看板` 后：
```
AXGroup [看板分组]: AXCheckBox [按状态]=1, [按主题]=0, [按来源]=0   ← 3 种分组
5 张卡 / 5 个 [跳回源消息] 按钮
AXHeading [待办 2] [进行中 1] [待审批 0] [已完成 1] [已阻塞 1]      ← 5 状态列
卡内容含 [来源] [:] [group]、[#bug]、[进度]
```
点 `跳回源消息`：屏幕切回 `会话二级视图`，状态栏 `已定位源消息: msg-1795186624986710000`。

### A6 #主题栏 — PASS
```
AXButton [#all4] [#design0] [#bug1] [#release0] [#chat0]   ← 带活跃数
AXButton [在看板查看]
```
点 `#bug1`：AX 中卡片数 **5 → 1**，仅剩 `card-1795186624986`（其 topic 为 #bug）。过滤生效。

### A7 右栏投影 — PASS
```
活动: 正在运行: 1 / 待你处理: 3 / 本群 Bot: 1 / 订阅主题: #design, #bug, #release, #chat
```
与看板同源核对：`待你处理 = status∈{open,blocked} = 待办2 + 已阻塞1 = 3`；`正在运行 = doing = 进行中1`；`本群 Bot = source 集合大小 = 1`。一致。

### A9 深色 + i18n — PASS
- 顶栏 `切换主题` 循环：跟随系统 → 浅色 → 深色。截图 `/tmp/tenon-light.png`：`主题：浅色`，画布近白、发丝描边；`/tmp/tenon-dark.png`：`主题：深色`，画布 `#121413` 量级、文字 `#E8E8E6` 量级。**token 全量切换已见**。
- 设置页 `AXPopUpButton [语言]`：向下键+回车选 `English` 后，全页变 `Settings / Theme / Language / Runtime (read-only) / About / English`，状态栏 `Language selected en`（截图 `/tmp/tenon-en.png`）；再切回 `简体中文`，状态栏 `语言已选择 zh-CN`。**文案变化已见**。

---

## 4. 阻断性视觉缺陷（FAIL — 会话主屏三档布局均不可用）

### 4.1 客观 AX 坐标（1200px，窗口屏幕范围 y=171…998）
```
AXGroup [侧边导航]        x=100  y=857  w=1200 h=141   ← 在窗口底部、横向铺满，不是左侧 rail
AXButton [会话]           x=100  y=857  w=1200 h=25    ← 标签被压成单字 会/看/B/插/设
AXGroup [会话二级视图]     x=100  y=282  w=320  h=113
AXHeading [会话]          x=420  y=282  w=879  h=53
AXButton [nearby-device]  x=420  y=335  w=879  h=60
AXHeading [活动]          x=155  y=409  w=251  h=19    ← 压在会话内容上的活动栏
card-...                  x=175  y=552 / 982 / 1637 / 2097   ← 第 3、4 张卡已在窗口下方
AXTextField [消息输入框]   x=158  y=2526                      ← composer 完全在窗口外
```
用户实际看到（截图 `/tmp/tenon-1200.png`）：
- 左侧约 320px 窄列里塞着会话卡碎片（`#all`、`我/派活/fix crash`）；
- `活动` 面板以带描边的大块覆盖在这条窄列上（正在运行0/待你处理3/本群Bot1/订阅主题）；
- 中部偏下出现一条横贯全宽的浅色带，里面是竖排单字 `会 看 B 插 设`（本该是左侧 rail 的 5 项）；
- 右侧超过一半面积是纯黑空白；
- 看不到可输入的 composer，也看不到完整会话流。

500px（`/tmp/tenon-500.png`）与 800px（`/tmp/tenon-800.png`）同样：`活动` 面板盖住会话，消息卡被切在左边缘；800px 顶导虽正确，但正文布局同样不可用。

### 4.2 成因（源码佐证，非自报）
`desktop-native/ui/src/main.ts`：
```
151: .body { flex:1; display:grid; grid-template-columns: 320px 1fr; min-height:0; }
157: .shell { display:grid; grid-template-columns:1fr; grid-template-rows:auto auto 1fr; }
160: .shell > :not(header):not(.status):not(.rail):not(.bottom-nav){ grid-column:1; grid-row:3; }
164: .shell[data-tier="wide"] .rail { display:flex; flex-direction:column; }
```
- `.body` 只有 2 列，却放了 3 个网格子项（`.secondary-nav`、`relay-conversation-list`、`relay-chat-workspace`）→ 第三个换行到第二行第 1 列（320px），会话工作区被挤成窄列并纵向溢出。
- `.rail` 在 `wide` 档被 `display:flex` 启用，但**没有任何 `grid-column`/`grid-row` 指派**，被自动排到末行、横向铺满 → 单字竖排出现在窗口中下部。
- `.rail` 按钮文案 `labels[name].slice(0,1)`（第 269 行）在 1200px 下也被截成单字，与基准“侧边 rail”不符。

### 4.3 结论
A3 判为 **FAIL**：虽然 AX 树里三态卡、按钮、交互状态变化都真实存在，但“会话主屏”真机视觉不可读、不可操作（composer 在窗口外），且与 `UI-VISUAL-BASELINE.md` §2 的四列/双栏形态严重不符。A1 的 wide 档“侧边导航”虽然 AX 组名与项数达标，视觉上也不是左侧 rail，此缺陷归并到本条。

---

## 5. 命令清单（可复现）

```
# 防假绿 / 启动
ps -axo pid,command | grep -i tenon-desktop-native
lsof -nP -iTCP:8788 -sTCP:LISTEN
pkill -f tenon-desktop-native
rm -f /Volumes/Work/tmp/tenon-native-release/instance.lock
cd /private/tmp/tenon-verify-final/debug && nohup ./tenon-desktop-native > /tmp/tenon-verify-final.log 2>&1 &

# 改窗口 / 读 AX
osascript -e 'tell application "System Events" to tell process "tenon-desktop-native" to set size of window 1 to {500, 700}'
osascript -e 'tell application "System Events" to tell process "tenon-desktop-native" to get {position of window 1, size of window 1}'
osascript /tmp/axread.applescript      # entire contents → role/name/value
osascript /tmp/axpos2.applescript      # role/name/x/y/w/h（精确坐标）

# 截图（不入库）
screencapture -x -R100,100,500,618 /tmp/tenon-500.png
screencapture -x -R100,171,800,700 /tmp/tenon-800.png
screencapture -x -R100,171,1200,827 /tmp/tenon-1200.png
screencapture -x -R100,171,800,130 /tmp/tenon-topbar.png
screencapture -x -R100,171,1200,827 /tmp/tenon-light.png
screencapture -x -R100,171,1200,827 /tmp/tenon-dark.png
screencapture -x -R100,171,1200,827 /tmp/tenon-en.png

# 交互（AXPress / 粘贴绕过中文 IME）
osascript /tmp/axpress.applescript "开始"
osascript /tmp/axpressrole.applescript "AXCheckBox" "派活"
printf '帮我查crash根因' | pbcopy
osascript /tmp/axpressrole.applescript "AXTextField" "消息输入框"
osascript -e 'tell application "System Events" to keystroke "v" using command down'
osascript /tmp/axpressrole.applescript "AXButton" "发送"

# 落库复核
sqlite3 /Volumes/Work/tmp/tenon-ui-data-release/ui.db "select count(*) from task_cards;"
sqlite3 /Volumes/Work/tmp/tenon-ui-data-release/ui.db \
  "select id,sender_id,agent_intent,substr(payload,1,100) from messages order by ts desc limit 8;"
```

---

## 6. 诚实边界

- 截图为人工肉眼比对，仅描述所见，不入库；`screencapture -R` 区域按窗口实时 position/size 取。
- 中文输入法会截获 `keystroke`（实测弹出候选窗），所有文本输入改用剪贴板粘贴；设置值类 `set value` 对 Lit 组件无效，触发交互一律用 `AXPress`。
- 窗口高度被屏幕钳制（500→618、1200→827），断点只看宽度，符合 `updateTier()` 的 `window.innerWidth` 判据。
- 缺 `libluciola_uniffi.dylib`：聊天消息落库未验到，标“未验到”而非 FAIL。
- 本文件只写文字/读数，没有证据截图入库。
