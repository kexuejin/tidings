# N4a · Tauri 桌面壳骨架 + JVM 退场验证（带 UI）· 2026-11-20

> 分支 `refactor/n4a-shell`，基于含 N3 的主线 `4f6986d3`。task-32 rev2。
> 依据 `DESKTOP-NATIVE-PLAN.md v2` N4、架构审查"headless 判据失真"、S5 Tauri 装配边界、
> AGENTS §2.9 flavor 双轨。原始读数：`design/runtime-evidence/n4a-jvm-exit-readings.txt`。

## 0. 最终答案（不迎合目标）

- **JVM 退场：在这个 N4a 壳的实测里成立**——带真实 WebView 窗口的 Tauri 进程里，
  app 相关 java 进程 **0 个**；`jcmd` 无法附着（HotSpot VM not loaded），
  所以 `com.kapp.tenon` 帧不是"采样到 0"，而是**这个进程根本没有 JVM**。
  控制面 `/healthz`、`/v1/host/*`、N2 传输与 N3 平台 IO 都由 Rust 真出。
- **4MB：没拿到，明确说没拿到。** Tauri 进程 physical footprint **63.6M / RSS 154,608K**，
  大头是 WebKit/WebCore（vmmap 里 WebCore 58.8M、WebKit 22.7M 等映射，MALLOC_SMALL 47.2M）。
  去掉 JVM 只是去掉了 ~190M 的 JVM 进程；换成 WebView 后仍有 ~64M 常驻。
  **"不达 4MB 不罢休"的目标在本轮数据下没有达成**，不能报成功。
- 这不等于"整个产品已退场"：agent 编排 24 条路由在纯 Rust 进程里仍 502（归插件层，N1 未迁），
  真实 A2UI 页面未做（N4b），9 类桌面能力只做了 3 类 + 部分（见 §3）。**它是骨架验证，不是产品交付。**

## 1. 工程与实测方法

- 新建 `desktop-native/`：Tauri 2.12.5（tray-icon）+ `tauri-build` + `tauri-plugin-deep-link`，
  直接路径依赖 N1–N3 的 `tenon-control-plane` / `tenon-transport` / `tenon-platform-io` /
  `tenon-plugins`，**不经 JVM**。`tauri.conf.json` 设 `withGlobalTauri: false` + 严格 CSP。
- 启动：`CARGO_TARGET_DIR=<roomy> cargo build` 后直接运行二进制
  （默认 Release，或 `TENON_FLAVOR=debug`）。
- "带 UI"判据不是 headless：`osascript` 从 System Events 读到窗口名 `Tenon Native`，
  vmmap 里能看到 WebKit/WebCore 映射——满足审查要求的"带 UI 场景"。
- 观测期间本机另有 9 个 java 进程（Gradle/Kotlin 守护、reposilite），
  **与被测 app 无关**；判据用"app 相关 java 进程 = 0"而非"系统无 java 进程"。

## 2. 控制面 / 传输 / 平台 IO 在 Tauri 进程内真出

| 读数 | 结果 |
|---|---|
| Release `/healthz`（8788） | 200，`nodeId/udpPort=17878/httpPort=8788/uptimeMs` 由 Rust 状态出 |
| Debug `/healthz`（18788） | 200，`udpPort=27878/httpPort=18788`（flavor 双轨已修正） |
| 异轨请求头 | 403 `cross-flavor request: control plane is debug, request declares release` |
| `/v1/host/directories` | 200，Rust 真裁决，无 Kotlin proxy |
| 单实例 | 第二个同 flavor 进程当场被 guard 拒绝并退出 |

采集过程中抓出并修复两个真缺陷：
1. Debug 实例的 `/healthz` 曾把 UDP 端口报成 Release 的 17878（N1 的 `RuntimeState` 写死），
   已按 flavor 改为 27878/27879，并把 N1 测试期望同步为 27878；
2. 单实例锁在正常退出后残留，导致下次启动假红；已加 `Drop` 清理（崩溃残留仍可能，如实标注）。

## 3. 桌面壳 9 类能力逐项对照（不做的不装成做了）

| 能力 | 本轮状态 | 实现/原因 |
|---|---|---|
| 托盘常驻 | ✅ 做了 | Tauri `TrayIconBuilder` + Show/Quit 菜单、左键唤出窗口 |
| 按需窗口（关窗销毁） | ⚠️ 部分 | 本轮是"关窗隐藏、托盘可唤出"，**不是销毁重建**；与旧 desktopApp 语义有差异，未做真销毁 |
| 单实例锁 | ✅ 做了 | flavor 分目录的 `create_new` 锁 + Drop 清理（崩溃残留未覆盖） |
| 深链 scheme | ⚠️ 部分 | `tauri-plugin-deep-link` 已注册，`relay://` / `relay-debug://` 已在配置声明；**dev 未 bundle，macOS scheme 注册与真唤醒没验到** |
| 文件拖入/拖出 | ❌ 没做 | N4a 只验宿主骨架，未接 Tauri 文件 drop 事件 |
| 剪贴板 | ❌ 没做 | 未接剪贴板插件/命令 |
| 截图 | ❌ 没做 | 未接屏幕捕获 API |
| 文件对话 | ❌ 没做 | tauri-plugin-dialog 可用但未接线 |
| 登录项（开机自启） | ❌ 没做 | 未接 autorun 插件 |

lead 要求的"至少托盘 + 单实例锁 + 窗口 + 深链可用"里，**深链只到配置与插件注册，未到真唤醒**。

## 4. S5 插件 Tauri 装配安全前提

- 静态：`withGlobalTauri: false`；CSP `default-src 'self'; script-src 'self'`，只允许 self 脚本、
  `connect-src` 额外放行本机控制面 8788（给探针用）。
- **运行期补验**：最小静态页里的 `probe.js`（self 脚本，不是内联）把
  `typeof window.__TAURI__` POST 到同进程控制面 `/__shell/tauri-probe`，
  GET 回读得到 **`undefined`**——前端确实拿不到 Tauri 全局对象。
- CSP 响应头本身**没验到**（没有直接读 WebView 的 header），只验了配置与 `__TAURI__` 结果；不冒充完整 S5 验证。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | "带 UI"用 System Events 窗口名 + WebKit 映射，不用 headless 帧归零冒充 | ✅ |
| 闸2 输入完备 | 进程列表、jcmd 附着失败、footprint、9 类能力表、S5 探针读数全入库 | ✅ |
| 闸3 过程审计 | 两个真缺陷（debug 端口、锁残留）与修正记于 §2、读数文件 | ✅ |
| 闸4 输出判据 | §0–§4：JVM 退场、4MB 未达成、能力矩阵、flavor、S5 | ✅ |
| 闸5 反向验证 | 旧测试期望 17878 在新 flavor 判据下变红后修正；第二实例被 guard 拒绝 | ✅ |

cargo **81 passed / 0 failed**；门禁 24 项全绿（checksum 85 checked / 0 mismatch，
platformBoundaryGate 确认 agent 编排没进核心）。
Gate 首轮因共享卷满盘报 No space left on device（环境性问题，非代码红）；
清理**本任务自己早期 worktree 的生成物**后重跑全绿——没有删共享 cargo/gradle 缓存。

## 6. 诚实边界（没验到 ≠ 通过）

- **4MB 没拿到**：63.6M footprint 里主要是 WebView/WebKit，不是 Kotlin/JVM；继续优化 UI 渲染（N4b）
  也未必能降到 4MB——需要换更轻的 webview 或无 WebView 方案，那是另一个技术决策。
- 这不是"带完整 UI"的退场验证：页面只是宿主探针，A2UI 选型未定（`@a2ui/*` 404），N4b 未做。
- agent 编排路由在纯 Rust 进程里 502：它归插件层，N1 未迁；产品级"全部能力可用"尚未成立。
- 9 类能力中 4 类未做、2 类部分；深链真唤醒、CSP 头、崩溃后锁清理都没验到。
- 本机 java 进程数为 9，但都不是被测 app；不拿"系统里没有 java"当判据，也不把它们的存在说成退场失败。
- 本机既有环境性测试失败照旧标注，未拿未校验 dylib 补绿。
