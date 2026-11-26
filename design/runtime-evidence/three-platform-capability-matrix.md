# 三端能力对账矩阵：移动端 KMP / 桌面 Tauri Rust / 判据层 Rust

> 目的：回答"迁移 Rust 是否导致桌面逻辑缺口、三端复用是否丢失"。
> 全部读数来自磁盘真实代码（主线 6d5d59b9），逐格给文件佐证，不臆测。
> 这是一份**现状对账**，不是设计目标，也不是"该不该迁"的结论。

## 0. 一句话结论

**Rust 判据层三端共用（复用比 KMP 时代更强）；有状态 IM 运行时只在移动端 KMP 完整存在，桌面 Tauri 侧是"控制面 + 判据 + 部分传输骨架"，文件传输等状态机是空壳。缺口来自 Tauri 换栈（无 KMP 运行时），不是 Rust 迁移；Rust 语言本身完全能实现这些状态机（tokio async + trait 端口），问题是"有没有人写那份 Rust 代码"。**

## 1. 三端架构事实

| 端 | 运行时 | core 逻辑载体 | 判据来源 |
|---|---|---|---|
| 移动端 Android/iOS | Kotlin（ART / Kotlin-Native） | KMP `commonMain` 有状态层（NodeRuntime/TransferManager/Link/Messenger，9.2 万行 main 的子集） | 六子系统 + 4 函数经 JNI/cinterop 调同一份 Rust，双端对拍 |
| 桌面 Tauri | Rust 主进程（tokio），**无 JVM**：桌面发布仅 build-tauri-{macos,windows,linux}（DMG/MSI/DEB）；`setup-java@v4` 只在 build-android job；旧 Compose Desktop 壳 `desktopApp` 已 DEPRECATED、不再产发布包（settings.gradle.kts:82-85） | `crates/control-plane`（axum 路由）+ `crates/transport`（tokio TCP） | Rust crate 直链，同一份判据源码 |
| 判据层（跨三端） | 纯 Rust crate | crypto/protocol/session/persist/transport/QR + truncate/speed/group-title/offer-retry | 唯一真源，双端逐字节对拍 |

## 2. IM 核心能力逐项对账

佐证文件相对仓库根。状态：✅完整 / 🟡骨架 / ⬛空壳或无 / 🔁共用Rust

| 能力 | 移动端 KMP | 桌面 Tauri Rust | 判据层 Rust |
|---|---|---|---|
| 消息收发（单聊/群） | ✅ RelayControllerMessagesComponent + NodeOutbound/Messenger | 🟡 `/v1/send` 真实现（写 ui.db + 真 TCP，native.rs:166-），但群状态机/离线队列重放未见完整对应 | 🔁 codec 编解码共用 |
| 文件传输 | ✅ RelayControllerTransfersComponent（586 行）+ TransferManager（1836 行状态机：offer/accept/resume/断点/去重） | ⬛ `/v1/transfers` 返回硬编码 `{"transfers": []}`（native.rs:229）；transport crate 有 TcpListener 骨架但无文件状态机 | 🔁 chunk/ack 编解码 + 4 个纯函数共用 |
| 节点发现/配对 | ✅ luciola KMP binding（UdpTransport.kt） | 🟡 `/v1/pairing-qr` 在无公网入口时返回 400；control-plane 无 luciola 依赖 | 🔁 pairing codec 部分 |
| 会话/会话列表 | ✅ NodeRuntime + 会话编排 | 🟡 `/v1/agent/sessions` 等 agent 路由（20+）由 control-plane 声明 | — |
| 屏幕镜像/屏幕分享 | ✅ RelayControllerScreenComponent + ScreenChannel | 🟡 `/v1/send-file` 有，屏幕通道未见独立状态机 | 🔁 chunk 编解码 |
| 群/成员/席位 | ✅ RelayControllerGroupsComponent | 🟡 `/v1/host/group-directory` 路由存在 | — |
| 设置/恢复/头像 | ✅ Settings/Recovery/Avatar/Cabinet/Cidr/Pk 等 14 组件 | 🟡 `/v1/host/*` 部分 | — |
| Agent 生命周期（大脑/编排） | ✅ orchestration 84 文件/21990 行 | 🟡 agent 路由 20+ + plugin 路由 9（control-plane），真实执行部分在 agentNode/JVM | 🔁 brain 契约 + bot 影子对拍 |

图例：桌面"🟡"多为**路由声明存在**，不等于完整状态机实现；需逐项看 native.rs 分发体。

## 3. 对"三端复用是否丢失"的精确回答

| 担忧 | 事实 |
|---|---|
| "迁移 Rust 导致桌面缺口" | ❌ 因果反了。桌面换 Tauri（用户裁决）→ 无 KMP 运行时 → 有状态层没有宿主。Rust 迁移判据层是在此之后保住判据复用，不是缺口来源 |
| "Rust 做不了 KMP 能做的跨平台能力" | ❌ Rust 能做：tokio async ≈ 协程、Arc<Mutex> ≈ MutableStateFlow、trait 注入 ≈ expect/actual 平台端口。证据：transport crate 已用 tokio TcpListener 真建连 |
| "三端复用丢失了" | ⚠️ 一半对：判据层三端共用（更强）；有状态层桌面从没有过（不是丢了，是 Tauri 栈从没建）；丢掉的是"KMP commonMain 一套代码覆盖三端"的架构可能性——Tauri 换栈的必然结果 |
| "移动端有状态层被删了" | ❌ 一行没删，仍在 KMP commonMain 跑 |

## 4. 真正的选择（产品定位，非技术）

桌面端要做到什么程度，决定要不要补有状态层：

- **A. 轻量控制面 + 判据层 + Agent 调度台**（现状接近）：判据共用、文件传输等重状态机留移动端。不必补，缺口是设计取舍。
- **B. 完整 IM 客户端**（三端能力对等）：必须用 Rust 把有状态层写一遍让桌面跑同一份，即 105-147 人日的高风险工程（AGENTS §3 静默丢失区），且需重新评估 bot 化优先级。

选 A 还是 B 是产品决策，不由代码或 agent 判断。当前 objective（bot 化收尾）隐含偏向 A：宿主做 IM 底座 + 插件宿主，重逻辑归插件。

## 5. 诚实边界

- 桌面"🟡骨架"的每一项未逐行审完 native.rs 全部分发体，部分路由可能后端到 JVM agentNode；矩阵是能力级对账，不是逐函数审计。
- 桌面"无 JVM"已核实成立（round 22）：桌面发布仅 Tauri（DMG/MSI/DEB），`setup-java@v4` 只在 build-android job；旧 `desktopApp`（KMP JVM 壳）源码保留但已 DEPRECATED、不产发布包（settings.gradle.kts:82-85）。objective B 的"桌面无 JVM"结论可靠。
- 本矩阵不改变任何代码、开关、门禁；是决策支撑材料。
- 真机运行态（桌面 .app / 移动 APK 实际能力）未验，全部来自源码静态对账。
