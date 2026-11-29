# N4b-1 桌面 UI：主题 token + 会话列表 + 聊天主流程 · 2026-11-20

> 分支 `refactor/n4b-ui`，基于含 N4a 的主线 `953750a7`。task-34 rev2。
> 设计依据 `docs/plans/N4B-UI-DESIGN.md`（先读全文）。证据口径：文字入库、**截图不入库**。

## 0. 结论

- **打开即见会话列表**（不是探针页）：主屏有"会话"标题、空态文案与两个可点按钮
  "发现附近设备 / 邀请 bot"；点击"发现附近设备"后出现"附近的设备"会话并进入聊天屏。
- **能发消息并显示**：通过剪贴板粘贴精确文本 `ui-paste-ok`，点"发送"，聊天流出现同名气泡、
  会话预览同步更新，状态栏显示"消息已写入本机队列（回环）"。**诚实标注：本机回环，不是真网络送达**——
  N4a 壳未给控制面挂 N2 传输会话；真链路需后续接线。
- **主题色对拍 Color.kt**：25 个 CSS 变量逐项一致（亮 18 + 暗 7），脚本
  `design/runtime-evidence/n4b-token-parity-check.py` 输出 `mismatch count: 0`。
  跟随系统 / 浅色 / 深色三态均在真实 WebView 里切换验证。
- **无障碍**：输入框有 aria-label、消息流 aria-live、按钮 `:focus-visible` 描边；
  小字不用 `RelaySuccess`（3.41:1），改用 Color.kt 已验证的
  `#5C3D1E on #F5E6D3` / `#93000A on #FFDAD6` 容器对。`wcagContrastGate` 绿且自检通过
  （3.41:1 回归用例仍判红）。
- 门禁 24 项全绿（`BUILD SUCCESSFUL`）；cargo 81/0。
- `designDupFrameGate` **红**：仓库的 Android 截图参考 PNG 被 `.gitignore` 排除，
  本 checkout 里 0 张；该门正确地大声失败（不是空过）。本轮**没有**用 `--allow-empty` 绕过，
  也没有把红说成通过——新 Web UI 的截图夹具属于后续专项。

## 1. 技术接线

- `desktop-native/ui/` 用 Vite 7.1.7 打包 Lit 3.3.3；A2UI 官方包
  `@a2ui/lit@0.15.0` + `@a2ui/web_core@0.15.0` 已安装且 Node ESM 导入实测可解析
  （`MessageProcessor` 导出存在）。本期只搭 `<a2ui-card-host>` 容器与兜底卡，
  **不手写 renderer、不做卡片渲染**（N4b-2）。
- Tauri `withGlobalTauri=false`，UI 通过 npm 包 `@tauri-apps/api` 的 `invoke()` 调白名单命令，
  **没有 fetch localhost**。Rust 侧新增 3 个 command：
  `cmd_healthz`、`cmd_inbox`、`cmd_send_message`，均转发到 `tenon_control_plane::native::dispatch`，
  状态来自 Rust 侧（不是 Kotlin proxy）。
- Tauri 在**编译期**嵌入 frontendDist，所以 UI 改动后必须先 `npm run build` 再重建 Rust 二进制；
  这一步踩过坑（见 §4 反向验证）。

## 2. 真实界面验证（截图仅本机查看，未入库）

| 场景 | 观察 |
|---|---|
| 启动 | 绿色 `#2D6A4F` 顶栏"榫卯 Tenon + 主题：跟随系统"，状态栏显示本机 nodeId/对端 0/在线 0，左侧空态两按钮，右侧"选择左侧会话开始聊天，或先发现附近设备" |
| 点"发现附近设备" | 状态栏"正在发现附近设备（局域网）…"；出现"附近的设备"会话行，右侧聊天屏空态"说点什么，或 @bot 让它帮忙"+输入框+发送按钮 |
| 发送 `ui-paste-ok` | 气泡出现在消息流，会话预览同步；状态栏"消息已写入本机队列（回环）" |
| 主题按钮 | 跟随系统(暗) → 浅色（白底、深字、绿气泡）→ 深色（深底浅字），三态实测 |

`@bot` 提示与输入框在同一聊天屏可见；bot 成员的完整交互属 N4b-3。

## 3. token 对拍与无障碍

- 脚本映射 CSS 变量 → Color.kt 的 `val`/`ColorScheme` 字段，解析 0xFF 色值逐项比；
  亮态含 `RelayPrimary/PrimaryLight/PrimaryDark/Accent/AccentLight/Success/Error/Info`、
  六个 Light 表面/文字/描边，以及 4 个容器对；暗态含六个 Dark 表面/文字/描边。
  输出见 `design/runtime-evidence/n4b-token-parity.txt`。
- 小字成功/错误信息没有用 `--relay-success`；`--relay-success` 只在图形和大字场景可用。
- `wcagContrastGate` 的量具自检确认 3.41:1 仍判红——本轮没有通过放宽门槛换绿。

## 4. 反向验证（现场踩坑与修正）

1. 空态按钮第一次点击只出现焦点环、不切屏：原因是委托到 host 的 click 监听没有可靠触发；
   改成 Lit 模板里的直接 `@click` 绑定后恢复。
2. UI 重新构建后运行旧 Rust 二进制仍显示旧页面：Tauri 在编译期嵌入资源；
   重跑 `cargo build` 后新 UI 才生效。这个口径已写进 §1。
3. 用 macOS `keystroke` 注入中文被输入法吞成"啊啊"、ASCII 也被候选词污染；
   改用剪贴板粘贴 `ui-paste-ok` 得到精确气泡——证明链路本身正确，
   **真机中文输入没验到**（这是观测手段限制，不是界面缺陷）。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | token 脚本 0 mismatch；wcagContrastGate 自检（3.41:1 仍红） | ✅ |
| 闸2 输入完备 | 三态界面、按钮、发送、状态栏文本均来自真 WebView 观察；截图不入库但文字逐项记录 | ✅ |
| 闸3 过程审计 | 三个现场坑与修正、npm 版本、命令名记于本文 | ✅ |
| 闸4 输出判据 | §0–§4：打开即见会话、能发消息、token 对拍、无障碍 | ✅ |
| 闸5 反向验证 | 委托点击失效、编译期资源、IME 吞字三处反例均抓出并处理 | ✅ |

## 6. 诚实边界（没验到 ≠ 通过）

- 发送是**本机队列回环**，未挂 N2 真实传输；"真链路送达"没验到，状态栏如实显示"回环"。
- A2UI 只有容器与兜底卡，卡片渲染、catalog 自定义、24KiB 上限都没做（N4b-2）。
- 插件页/群管理/设置/传输页没做（N4b-3）；`@bot` 只是可见提示，bot 交互未实现。
- `designDupFrameGate` 因参考 PNG 被 gitignore 而红，未绕过；本轮没有新增截图夹具，
  也没有凭空宣称"截图门禁绿"。
- npm audit 报 4 个 high severity（传递依赖），本轮没有擅自 `audit fix --force`；
  需要单独评估后再处理。
- 新版 Web UI 的键盘全流程（Tab 顺序逐项走查）没验到，只验了 focus-visible 样式与可达按钮。
