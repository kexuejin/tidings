# task-53 UX-FAIL 修复证据（真实交互复验，2026-11-21）

> 实现人：`reviewer-ux`（本轮 FAIL 的发现者）。基线：`5976837f`（含 A3 + task-52）。
> 只改 `desktop-native/ui/src/` 四个文件；Rust / native.rs 未碰（发送落库归 task-51）。
> 真机 binary：`/private/tmp/ux-fix-target/debug/uxfix-tenon`（由 `tenon-desktop-native` 复制改名，
> 避免并行 agent 的 `pkill -f tenon-desktop-native` 误伤；已与 s0-builder 协调）。

## 0. 防假绿 / 进程归属

- 构建：`npm run build`（dist `index-DyuB3XR6.js` / `index-GyIP6dVc.css`）+
  `CARGO_TARGET_DIR=/private/tmp/ux-fix-target cargo build`（独立 target，未碰他人）。
- 最终取证实例 **PID 16991**（`./uxfix-tenon`），`lsof -nP -iTCP:8788 -sTCP:LISTEN` = 16991。
- 期间另一个 agent 的 `cr-target` 实例（PID 93172）曾占 18788 并全局 pkill 误伤我的实例；
  已协调，改用 release 8788 + 独立进程名，之后 AX 全部按 **unix id** 定向
  （`/tmp/uxp-dump.applescript` / `uxp-press` / `uxp-focus`），不受同名进程干扰。
- 截图全部 `/tmp/uxfix-*.png`，**不入库**。

## 1. 逐项修复与真机读数

### 1.1 阻断1 — 宽档自定义元素屏被塞进 56px rail 列 — **PASS**
`main.ts`：把 A3 那版只列 `div`/`relay-board` 的 grid 规则换成通用子元素选择器
`.shell > :not(header):not(.status):not(.rail):not(.bottom-nav)`；宽档用多一个
`[data-tier]` 的高特异性选择器把 header/status/所有屏整体移到 column2，rail 独占 column1。

1200px（窗口底 998）逐屏 AX，机器人坐标稳定（修前设置页 rail 被推到 y≈817、内容竖排出屏）：
```
所有页:  AXGroup [侧边导航] x=640 y=278 w=56   （header 恒 x=712 y=211）
设置页:  AXHeading [设置] x=714 y=296 w=1108 ；跟随系统 x=1625 y=344 ；语言 x=1732 y=404
Bot页:   AXHeading [群管理] x=714 y=296 w=1108 ；添加bot插件 x=1183 y=451
传输页:  AXHeading [传输] x=714 y=296 w=908 ；选择文件 x=1134 y=421
```
截图：`/tmp/uxfix-设置.png`（四行设置横向铺满、按钮在右、无竖排）、`/tmp/uxfix-Bot.png`
（群管理全文可读、两枚出路按钮在屏内）、`/tmp/uxfix-会话.png`、`/tmp/uxfix-看板.png`、
`/tmp/uxfix-插件.png`、`/tmp/uxfix-群管理.png`、`/tmp/uxfix-传输.png`。**七屏无竖排、无出屏。**

### 1.2 高3 — 状态栏被二级导航压字 — **PASS**
通用屏选择器显式排除 `.status`，status 不再被 `:not()` 高特异性拽到 row3；加 `z-index:1` 兜底。
1200px 会话页截图 `/tmp/uxfix-会话.png`：状态文字「本机 tenon-native-node · 对端 0 · 在线 0」
独占一行、完整可读；「群管理 / 传输」在下一行。800px `/tmp/uxfix-800-full.png` 同样。

### 1.3 高4 — 看板「跳回源消息」假定位 — **PASS**
`chat-stream.ts` 新增 `locateMessage(id)`：清掉可能隐藏目标的主题过滤、等子组件
`updateComplete`、在 shadow DOM 内 `scrollIntoView({block:'center'})` + 加 `.located` 高亮
（4 秒后撤销）；`main.ts:jumpToMessage` 改为 async，等 DOM 提交后调用它，找不到时如实报
“未找到源消息”（新增 i18n 中英两态）。

真机：看板第 2 个 jump（源 `msg-1795213783752271000`，对应流里最后一张卡）：
```
跳前（修复前 review 读数）: 目标 y=1402，窗底 998，无滚动
跳后（本轮）: 状态「已定位源消息: msg-1795213783752271000」
              六张卡 y=-164 / 18 / 227 / 409 / 605 / 801；目标文本「UX派活测试A」y=969（窗内）
```
截图 `/tmp/uxfix-jump-highlight.png`：目标气泡「我 派活」有 2px 绿色 outline，
下方目标卡「UX派活测试A」完整在屏内。**真滚动 + 真高亮，不再只写状态骗人。**

### 1.4 高5 — 深色成功色 1.21:1 — **PASS**
`theme.css` 成功态小字改用 Color.kt 权威 `primaryContainer`/`onPrimaryContainer` 对：
浅 `#B7E4C7` on `#1B4332`、深 `#1B4332` on `#B7E4C7`，**两态均 7.88:1**；
`[data-theme="dark"]` 与 `@media (prefers-color-scheme:dark)` 两处都覆盖（旧值正是漏了后者）。
1200px 深色截图 `/tmp/uxfix-会话.png`：「已完成」徽标与「任务已完成」横幅为浅绿字压深绿底，
肉眼清晰（修复前几乎不可见）。`check-design-palette.py --css-vars`：0 处另立色值/漏覆盖。

### 1.5 中 — 800px composer 折字 + 输入仅 62px — **PASS**
`chat-stream.ts`：按钮 `white-space:nowrap; flex:none`；把右栏隐藏从 599px 提到 **839px**
（活动信息在看板同源可见），并把窄档 composer 间距收紧。
800px 真机 AX（窗口 640,167 800×700）：
```
派活 x=970 w=44 ；输入框 x=1019 w=362（修前 w=62）；发送 x=1386 w=45 ；活动栏已隐藏
```
截图 `/tmp/uxfix-800-full.png`：三控件单行、输入真正可用、状态栏不压字。

### 1.6 中 — 会话列表恒 1 行无法切换 — **PASS**
`main.ts:refresh()` 先取 `cmd_conversations`（会话表真源）建行，再叠加本次会话消息，
最后合并本地新建会话；`ConversationList` 用 `selectedId` 正确标记 `aria-current`。
测试仅在 ui.db 插入一条测试会话行（`peer-2` / `第二条会话预览`），点现有行触发刷新：
```
列表 1 行 → 2 行: AXButton [peer-2 第二条会话预览] / [nearby-device 暂无消息]
点 peer-2 → 聊天区显示空态「说点什么，或 @bot 让它帮忙」（该会话无消息）
点回 nearby-device → 8 张任务卡全部返回
```

### 1.7 中 — 派活开关粘性 — **PASS**
`chat-stream.ts:submit()` 发送后 `this.dispatchOn = false`。
真机：checkbox `0 → 1 → 发送 → 0`，同时 task_cards 7→8（派活仍成功建卡）。

### 1.8 低 — 发送反馈被 refresh() 覆盖 — **PASS**
`onWorkspaceSend` 与 `onWorkspaceTask` 都把状态文案移到 `refresh()` 之后；
控制面真的报错时保留“控制面暂不可用”不假报成功。
真机：普通发送后状态「消息已写入本机队列（回环）」持久；派活发送后「派活: UXFEEDBACK2」持久。

## 2. 门禁与构建

- `python3 tools/desktop-ui-review-gate.py --check --root .` → OK（4 类 CR 守卫齐备）。
- `python3 tools/check-design-palette.py --css-vars` → OK（theme.css 63 权威色，0 问题）。
- `./gradlew wcagContrastGate designLocaleParityGate` → BUILD SUCCESSFUL；
  design-web-cjk-gate 扫 7 文件 **0 处硬编码中文**（新增文案进 i18n 中英两表）。
- `npm run build` / `cargo build` → 均成功。
- `npx tsc --noEmit` → 8 条**存量**错误（与 HEAD 同一批 cast/CSS import/a2ui/relay-catalog），
  本轮未新增；vite 只转译不查类型，故运行期已用真机交互覆盖。

## 3. 诚实边界

- 未碰 Rust / native.rs：普通聊天发送仍只进控制面内存、不入 ui.db（task-51 负责）；
  本轮只保证 UI 侧反馈/话题透传/会话列表配合。
- 800px 隐藏右栏是取舍：活动数字在看板同源可见，主线程输入优先。
- 高亮是 4 秒瞬时反馈（截图在 0.7s 内取证）；定位本身（滚动 + 进入可视区）是持久的。
- 测试用 `peer-2` 行为真机数据夹具，仅写在临时 ui.db，未改任何源码/配置。
- 并行 agent 的窗口曾遮挡截图，最终读数均在 PID 16991 独占 8788 后取得。
