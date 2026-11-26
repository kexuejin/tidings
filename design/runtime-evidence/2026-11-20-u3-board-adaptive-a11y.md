# U3 看板页 + 三档自适应 + 无障碍 · 2026-11-20

> 分支 `refactor/u3-board`。task-44 rev2。依据 `UI-VISUAL-BASELINE.md`、
> `WEB-UI-DESIGN-SEC3-VISUAL.md`、ui-mockup `styles.css`。
> 写作用域：`desktop-native/ui/src/`、`design/runtime-evidence/`。桌面 UI 收口最后一块。

## 0. 结论

- **看板全屏页真 WebView 可见**：顶导出现 `看板`，点击后无障碍树读到五列及计数
  `待办 2 / 进行中 0 / 待审批 0 / 已完成 1 / 已阻塞 1`；卡上有短号 `card-1795184…`、
  `fix crash`、来源、`跳回源消息` 按钮，与 store 中 4 张卡一致。
- **分组切换**：按状态 / 按主题 / 按来源三个 `aria-pressed` 按钮；按主题后出现
  `#bug` 等主题分组，卡片只从同一 `cmd_taskcards` 投影过滤，不另存副本。
- **跳回源消息硬判据**：点 `跳回源消息` → 自动切回会话屏，状态栏出现
  `已定位源消息: msg-1795184401528280000`（先 refresh 再写状态，避免被覆盖）。
- **三档逐档 DOM 断言**（真 WebView 改窗口宽度，非只看 CSS）：
  | 窗口宽 | 无障碍树导航 | 判定 |
  |---|---|---|
  | 500 | 只有 `group: 底部导航`（会话/看板/群管理…） | 单栏底导 ✅ |
  | 700 | 只有 `group: 主导航` | 双栏顶导 ✅ |
  | 1000 | `主导航` + `group: 侧边导航`（rail） | ≥840 rail+列表+内容+右栏 ✅ |
- **无障碍**：原生 button 可 Tab+Enter；`button:focus-visible` 用 `--relay-primary` 描边；
  看板列 `role=status`、进度 `role=progressbar` + `aria-valuenow`、
  状态栏 `role=status aria-live=polite`，跳转后播报短语；小字用容器对不碰 3.41:1。
- **门禁**：cargo **89/0**，24 项门禁 `BUILD SUCCESSFUL`；
  `designLocaleParityGate` 0 硬编码中文（基线 0）；`check-design-palette --css-vars`
  63 个权威声明色，0 硬编码/死引用/深色漏覆盖。

## 1. 实现要点

- 新 `board.ts` 的 `relay-board`：`group=status|topic|source` 三种投影；每卡标来源/#主题/短号/rev，
  源消息按钮带 `data-jump=<messageId>`；空态"去群里派活"有出路。
- `main.ts` 新增 `看板` 导航与 screen；壳层 `<div class="shell" data-tier>` 用 `matchMedia`
  同口径的 `window.innerWidth` 分档（<600 / 600–839 / ≥840），窄档渲染底部导航、宽档渲染 rail，
  看板列本身也用媒体查询切成 5/2/1 列。
- 新增文案全部 `t('key')` 并同步进 ZH/EN 两表（U1.5 约定）；没有新增色值，
  复用 `--relay-primary-wash/line` 等由权威色派生的 token。

## 2. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 三档窗口尺寸 AX 导航读数、看板列计数、跳回短语全入库 | ✅ |
| 闸2 输入完备 | 分组/同源/无障碍属性/深色覆盖/门禁读数齐全 | ✅ |
| 闸3 过程审计 | data-tier 与媒体查询同口径、状态栏覆盖顺序修正在 §0 | ✅ |
| 闸4 输出判据 | 看板可见、分组、跳回、三档、无障碍、门禁绿 | ✅ |
| 闸5 反向验证 | 跳回状态曾被 refresh 覆盖 → 现场抓出并修复后重测 | ✅ |

## 3. 诚实边界（没验到 ≠ 通过）

- 深色 token 覆盖由 `check-design-palette --css-vars` 判据保证；真 WebView 只实测了一次
  主题切换（主题按钮读数 `主题：浅色`），没有在三档窗口下逐档截图验深色像素。
- 键盘可达靠原生 button 的默认 Tab/Enter 行为与 `focus-visible` 样式；未用自动化逐按钮
  模拟 Tab+Enter 序列（AX 树确认所有控件都是 button）。
- 看板卡片来源是本机 U1 store 的 4 张卡，未接跨设备真传输；"定时/邮件/个人助理"来源
  只在数据字段层支持，没有真实后端派单端到端验证。
- 截图未入库；视觉对拍按 token 语义/圆角/层级，非逐像素相等。
- 未改 Rust 核心；没碰移动端。
