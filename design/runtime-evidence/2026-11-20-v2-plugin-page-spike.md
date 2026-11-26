# V2 spike：插件自带完整 UI 页面（iframe 沙箱装配）· 2026-11-20

> 分支 `refactor/plugin-page-spike`。task-38 rev2。验证性质，**不是产品化实现**。
> 参照 luciola-relay 的 `firefly-plugin` 自定义协议 + iframe 方案（Apache/MIT 双许可），
> 代码注释已留声明；未复制其 AGPL 部分。证据口径：文字入库、截图不入库。

## 0. 结论：**可行**

- **真 WebView 里看到了插件自带页面的具体文本与按钮**：无障碍树出现
  `任务看板（插件自带页面）`、`对齐插件槽位契约`、`审阅沙箱安全前提`、两个 `完成` 按钮。
  页面 HTML/CSS/JS 由 Rust 侧自定义协议按插件 id 提供，宿主只提供 iframe 与消息通道——
  不是 A2UI 卡片，也不是宿主写死的页面。
- **postMessage 双向实测**：宿主 → 插件 `init`（含 theme）；插件 → 宿主 `ready`
  （任务数 2）与 `action`。点任务按钮后宿主状态栏出现 `task-done / t1`，插件按钮变成 `重开`。
- **安全前提成立**：iframe `sandbox="allow-scripts"`；插件侧自报 `window.__TAURI__ = undefined`；
  插件 `window.location.origin = tenon-plugin://localhost`，与宿主 WebView 源不同（scheme 隔离）；
  宿主 `withGlobalTauri=false`；插件文档自带 CSP `default-src 'none'`，不请求外部子资源。
- cargo **84/0**；门禁 24 项全绿（checksum 85 checked / 0 mismatch；native dylib 从公开源码重建后对拍）。
- **要不要产品化**：能力上可行，建议进入产品化评估；但本 spike 只证明"页面能挂上"。
  真正做成 DSH 式 super agent 页面还需要：插件包内多文件资源与路由、版本/权限声明、
  生命周期与卸载清理、action 的 Seam 权限映射、主题/语言广播、错误与加载态、
  恶意插件内容的安全审计。粗估 **10–20 人日**工程化 + 安全评审，不是"接个 iframe 就完"。

## 1. 实现要点

1. Rust：`register_uri_scheme_protocol("tenon-plugin", …)`，路径 `<id>/` → 插件文档；
   未知 id 返回 404；`content-type: text/html` + `x-content-type-options: nosniff`。
2. Web：`relay-plugin-page` 组件挂 `<iframe sandbox="allow-scripts" src="tenon-plugin://localhost/task-board/">`，
   `load` 后 post `{kind:'init', theme, pluginId}`，监听 `{kind:'ready'|'action', pluginId, …}`。
3. 样板插件：自带 HTML/CSS/JS 的任务看板（列表 + 状态 + 按钮），点击任务回 `action` 消息。

## 2. 假红/假绿现场（逐条抓出）

- **iframe 空白**：宿主 CSP 追加 `frame-src` 时漏了分号，把 `frame-src` 拼进了 `connect-src`，
  自定义协议请求根本没发出（Rust handler 无日志）。修正为独立指令后协议请求命中，
  页面立刻渲染。
- **读到旧 UI**：一个来自其他 target 目录的旧 Tauri 进程占着 8788，
  无障碍树/探针读的都是旧实例。杀掉旧进程后重跑，才看到 6 个导航按钮与插件页。
- **origin 显示 `?`**：插件用了 WKWebView 不支持的 `document.origin`；
  改用 `window.location.origin` 后正确显示 `tenon-plugin://localhost`。
- **Tauri 编译期嵌资源**：每次 UI 改动都 `npm run build` + `touch src/main.rs` 重建，避免旧包假绿。

## 3. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 无障碍树逐项文本/按钮 + 双向消息读数（task-done/t1） | ✅ |
| 闸2 输入完备 | 协议命中日志、CSP、origin/TAURI 自报、命令链全记录 | ✅ |
| 闸3 过程审计 | 四处假红成因与修正记于 §2 | ✅ |
| 闸4 输出判据 | §0–§2：真渲染/双向/安全/结论 | ✅ |
| 闸5 反向验证 | CSP 分号、旧进程、origin API 三处均现场抓出并修正 | ✅ |

## 4. 诚实边界（没验到 ≠ 通过）

- 样板插件是**单文件自包含文档**，没有多文件资源、外部 CSS/JS、版本化包；
  真实插件包形态（.ffp）与 slot 注册没有端到端串起来。
- 没有验证恶意插件场景（导航逃逸、postMessage 伪造、资源耗尽）；沙箱只有 `allow-scripts`，
  安全评审需在产品化前完成。
- 没有测 Windows/Linux WebView 行为；只在 macOS WKWebView 实测。
- 宿主没有把插件 action 映射到 Seam 权限——目前只更新 UI 状态，不是业务生效。
- 截图仅本机查看未入库；不宣称视觉/交互已达产品级。
