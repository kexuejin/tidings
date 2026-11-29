# 独立架构 Review — im-agent-decouple（f1d8b248..HEAD，38 提交）

> 审查人：`reviewer-arch`（独立架构 reviewer；**只读，未改任何代码/配置/测试**）。
> 时间：2026-11-21 07:24–08:05 +08:00。
> 工作树：`/Volumes/Work/source/teahouse-mobile/.agents/worktrees/refactor/im-agent-decouple`，HEAD `24c1e1cc`。
> 前序：真机功能验收 / code review（`independent-code-review.md`）/ UX review（`independent-ux-review.md`）已做。
> **本轮专审架构（结构性/系统性），不重复实现细节与交互读数**；前序已抓的问题只作为结构性证据引用，不重新计分。
>
> 方法：读 `ARCHITECTURE.md` / `AGENTS.md` / `settings.gradle.kts` / `crates/Cargo.toml` / 各模块 build 文件 /
> 关键源码（Kotlin、Rust、TypeScript 三栈），每个可疑点追到调用方/消费方/门禁/工作流确认；
> 文档说法与代码不符的地方单独标出（§3）。行号对应本工作树 HEAD 快照。

---

## 0. 结论先行

| 级别 | 数量 | 一句话 |
|---|---|---|
| **阻断** | **1** | Tauri 新栈里「发送」写入源≠读取源是**结构性**的：控制面内存 `messages` 与 `ui.db Store` 两个状态所有者之间没有单一写路径/投影，UX review 抓到的死路是该结构的必然产物，不是一个漏掉的函数调用。 |
| **高** | **4** | 并行两套桌面产品 + 两套内核（恰是选型文档明确不推荐的「方案 B」），且**新栈整体不在 CI 与 release 流水线里**；架构文档对整条新栈零描述；领域模型三处定义无单一源守卫（status 取值域已实际冲突）；能力边界守门是关键词黑名单而非其声称的白名单。 |
| **中** | **6** | Rust 迁移 8/14 crate 未进任何产品二进制；ui.db 放临时目录且违背 AGENTS §2.9 数据目录契约；同一控制面事实两套实现且语义漂移；看板投影两种源；配置单一源纪律覆盖不均；三套构建系统无统一入口。 |
| **低** | **2** | 生产壳里留着 spike 代码；架构演进依据（`docs/plans/`）按纪律不入库，决策链只能靠人传。 |

**总体判断：当前结构不能支撑用户的核心产品意图，也不能作为「可复制形态」交给别人。** 理由不是代码写得差——测试纪律、协议单一源守卫、门禁反向自检都明显强于一般重构——而是重构停在了一个**双栈并存、各自半套**的中间态：选型文档（方案 C：Rust 核心一份、Tauri 桌面 + Compose 移动共用）并未实现，落地的却是它明确不推荐的方案 B（核心各写一套）再加第三套 Web UI；而真正会被 CI 构建、会被 release 发布的，仍然只有旧的 Kotlin/Compose 那一套。新栈目前是本地验证物，不是可交付产品形态。

**最重要的三条（按修复优先级）：** ①先决定桌面栈是 Tauri 还是 Compose，二选一，不要两套并行且只发布一套；②给新栈建立与 Kotlin 同等的 CI/release/门禁入口；③给消息/卡/会话建立跨 Kotlin-Rust-TS 的单一源与对拍守卫，而不是在每个栈里各写一份字段表。

---

## 1. 问题总表

| # | 严重度 | 位置 | 现象（一句话） | 结构性影响 | 建议 |
|---|---|---|---|---|---|
| A1 | **阻断** | `crates/control-plane/src/native.rs:159-184,187-195` + `desktop-native/src/main.rs:26-30,113-121,68-70` + `desktop-native/ui/src/main.ts:448-461,217-244` | `/v1/send` 写进程内存 `state.messages`；UI 用 `cmd_messages` 读 `ui.db Store`；两者无连接，回执却写「消息已写入本机队列」 | 两个状态所有者、无单一写路径与投影契约；「写入源≠读取源」会随每个新 command 复现，且失败静默 | 给消息定义唯一写入口（`cmd_send_message` 同时 append 到 `ui-data::Store` 且控制面 inbox 从同一库读），并把「出站消息必落视图库」做成命令层不变量/测试 |
| A2 | **高** | `settings.gradle.kts:52-78` vs `desktop-native/Cargo.toml` + `crates/`；`docs/plans/2026-11-20-desktop-tech-selection.md §3/§6` | Kotlin/Compose `desktopApp` 与 Tauri `desktop-native` 并行存在；各自带控制面/UI/数据层/端口 8788 | 产品被分成两个互斥实例；同一能力两套实现、两份状态、两份判定；目标形态（方案 C）未达成 | 明确收敛到一个桌面壳；若保留过渡双栈，必须定义唯一「事实源」与切换判据，禁止两套都宣称是产品 |
| A3 | **高** | `.github/workflows/ci.yml:150-205`、`.github/workflows/release.yml` | CI 只跑 Gradle（Kotlin）门禁；release 只打 Compose Desktop DMG/MSI/DEB + Android APK；`cargo test --workspace`、Tauri 构建、npm build 一处都没有 | 整条 Rust/Tauri/Web 新栈无人自动验证、无人打包；`GateListSyncGuardTest.kt` 只守三份 Gradle 清单，守不住「第四套构建系统不存在门禁」 | 把 Cargo workspace 测试和 Tauri/npm 构建接入 CI；release 明确新壳是否发布，若发布则加入矩阵；门禁清单扩成跨构建系统的总清单并加守卫 |
| A4 | **高** | `ARCHITECTURE.md` 全文 + `README.md` | 架构文档对 Rust/Tauri/crates/ui-data/Web UI 的出现次数全为 **0**（已逐词统计） | 权威架构描述与代码脱节；review/交接/演进只能靠工作笔记（`docs/plans/` 不入库） | 更新 `ARCHITECTURE.md` 与 `README.md` 描述双栈现状与目标形态；把关键裁决从 `docs/plans/` 提炼进入库文档 |
| A5 | **高** | `crates/ui-data/src/lib.rs:13-21,28-97` vs `desktop-native/ui/src/board.ts:11` / `main.ts:15-22` / `chat-stream.ts:9-16`；Kotlin `app/.../model/MessageUi.kt`、`AgentUi.kt` | TaskCard/Message/Conversation 三栈各自定义；`STATUSES` Rust 4 值 vs TS 5 值（多 `approval`），Message/Conversation 字段名与形状均不一致 | 字段取值域已实际分叉；「看板即投影」只在各自栈内成立，跨平台无契约；多来源工单无法跨栈流动 | 建立跨栈 IDL/JSON Schema 单一源 + 生成物 + 对拍门禁（已有 `ack_kind`/`invoke_result` 对拍可扩展）；至少先把 status/action/source 取值域统一 |
| A6 | **高** | `tools/platform-boundary-whitelist.json` note + `tools/platform-boundary-gate.py:159-164,199-221` | 配置称 `baseCapabilities` 是「允许进核心的白名单」，实现只把它**打印出来**，真正判据是 `deniedMarkers` 关键词黑名单 | 声称的能力边界不可机器化：任何不在黑名单里的新领域概念（TaskCard 状态机、`push_target`/`push_on`、多来源枚举）进 Rust 核心都不会报红 | 要么把守门改成「仅允许白名单模块/能力」（实际校验 `baseCapabilities`），要么如实改文档为「禁止特定标识的黑名单」并补新语义检测 |
| A7 | **中** | `crates/Cargo.toml` 14 crate vs `desktop-native/Cargo.toml:20-24`、`crates/tenon-jni` | 14 个 crate 中只有 5 个被 Tauri 壳链接；`tenon-front-door`/`tenon-core-api`/`tenon-jni`/`tenon-contract-rs`/`tenon-session`/`tenon-drivers`/`persist`/`migration-coverage` 未进任何产品二进制 | 迁移面摊得很大但接线很少；shadow/验证 crate 与生产 crate 混在同一 workspace，容易被误读为「已迁移完成」 | 给 workspace 分层（production / shadow-gate / tooling），并在文档/门禁里标注每个 crate 是否在活路径 |
| A8 | **中** | `desktop-native/src/main.rs:213,299`；对照 `AGENTS.md:291` | Tauri 壳把 ui.db 与单实例锁放在 `std::env::temp_dir()`（`tenon-ui-data-<flavor>`），而 AGENTS §2.9 契约写的是 `~/Library/Application Support/榫卯 Tenon` | 用户数据不耐久（OS 清理 /tmp）；flavor 隔离由路径字符串实现而非统一 `AppFlavor`；与 Kotlin 桌面端数据目录不互通、备份策略未定 | 统一到平台数据目录并从 `AppFlavor` 派生；把「数据目录契约」纳入可验证判据（U1 证据已自认此项未定） |
| A9 | **中** | `crates/control-plane/src/native.rs` vs `agentNode/src/main/kotlin/.../ControlPlane*.kt`；`crates/protocol/src/lib.rs:53-57,544` | 同一控制面 API 两套实现：Kotlin 真路由 vs Rust 28 条基础路由 + 插件路由桩；已知语义差异（`seq` vs `at` 分页、4096 硬上限、`GROUP_TEXT_KEYS` 缺 `topic`） | 「同一事实两套实现」的分裂风险：Kotlin 是真源时差异只污染 shadow 台账，Rust 被扶正（Tauri 已在用）时即成为真机丢帧 | 给控制面建立跨语言契约测试（状态码+游标语义+白名单+预算），把已有 3 个单源对拍扩到 `GROUP_TEXT_KEYS`/`decode_verdict`；插件路由桩返回 501 而非 ok |
| A10 | **中** | Kotlin `relay.db` messages.card_json/card_payload vs Rust `ui-data` `task_cards` 表；`ARCHITECTURE.md §8.1` | 「看板即投影」在两个栈里投影源不同：Kotlin 从消息表卡槽投影，Rust 从独立 task_cards 表投影 | 同一产品概念两种事实源；跨栈迁移/对账时无法证明「看板和聊的是同一张卡」 | 把卡的投影源定为单一（推荐消息卡槽，与协议卡片帧一致），Rust 侧只做该源的本地缓存而非第二真源 |
| A11 | **中** | `agent-contract/driver-specs.json`、`tools/check-design-palette.py:326-441` vs `crates/ui-data` 取值域、`relay-catalog.ts`、`crates/protocol` 预算 | 「一个事实一个来源」纪律覆盖不均：driver-specs/颜色有真源+对拍守卫；卡状态/动作/来源、帧预算、白名单、catalog 多处各写一份或有守卫缺口 | 单一源是局部实践而非架构不变量；每加一个新枚举都要靠人记得补守卫 | 列出「单一源清单」并逐项标注真源位置与守卫；新增枚举无守卫即判红 |
| A12 | **中** | `desktop-native/Cargo.toml` 自带 `[workspace]`；`crates/Cargo.toml` 另一个 workspace；`desktop-native/ui/` npm 独立 | 三套构建系统（Gradle / 两个 Cargo workspace / npm）无统一入口与统一产物定义 | 别人 clone 后不知道「哪条命令产出可交付物」；本轮大量验证靠 `/private/tmp/*-target` 本地状态，不可复制 | 统一构建入口（一个 workspace 或一个 orchestrator 脚本），把 target 目录/缓存约定写进 CONTRIBUTING 并去掉本机路径假设 |
| A13 | **低** | `desktop-native/src/main.rs:227-277`（`SPIKE_PLUGIN_PAGE` / `plugin_page_response`） | V2 spike 的硬编码插件页 HTML 留在生产壳里，与 U1/V2 证据里「spike」定位不符 | 原型代码进入产品面，容易演变成「第二个插件 UI 体系」 | 迁到 examples/ 或插件包，生产壳只保留沙箱协议 |
| A14 | **低** | `docs/plans/2026-11-20-desktop-tech-selection.md`、`docs/plans/DESKTOP-NATIVE-PLAN.md` 等 | 决定架构走向的选型/裁决文档按仓规放在不入库的 `docs/plans/` | 架构决策链不在版本库，下一轮 reviewer 只能看见结果看不见理由，容易把过渡态当目标态 | 把已定稿的裁决提炼成入库的 `design/architecture-decisions/*.md`（与 `design/runtime-evidence/` 同级） |

---

## 2. 详细发现（每个：位置 / 现象 / 结构性影响 / 建议）

### A1【阻断】三套控制面并存下的「写入源≠读取源」是结构性的

**位置**
- Rust 控制面状态：`crates/control-plane/src/native.rs:37-59`（`RuntimeState`，`messages: Mutex<Vec<StoredMessage>>`），`/v1/send` 在 `:159-184` push 到该内存 Vec，`/v1/inbox` 在 `:187-195` 从同一 Vec 读。
- Tauri 壳：`desktop-native/src/main.rs:26-30` 的 `AppState` 同时持有 `cp`（Rust 控制面）和 `store`（`tenon_ui_data::Store`）；`cmd_send_message`（`:113-121`）经 dispatch 写 `state.messages`；`cmd_messages`（`:68-70`）读 `store.messages()`（ui.db）。
- UI：`desktop-native/ui/src/main.ts:448-461` 的 `onWorkspaceSend` 先 `cmd_send_message` 再 `refresh()`；`refresh()`（`:217-244`）用 `cmd_messages` 读 ui.db；成功后写「消息已写入本机队列（回环）」。

**现象**
UX review 已在真机确证：输入→发送→输入框清空→流里无消息、ui.db 5→5、零反馈；curl `/v1/inbox` 能看到消息只在控制面内存里。**架构层要强调的是：这不是漏接一根线，而是有两个互不相知的状态所有者**——`RuntimeState.messages`（内存、重启即空）和 `ui-data::Store`（ui.db、耐久），UI 的写入口指向前者、读取口指向后者，且没有任何类型/不变量把二者绑成一次事务。代码自己也承认分裂：`main.ts:232` 注释写「U1 持久层是消息真源；控制面 inbox 只是内存态，重启即空」，却仍让 `onWorkspaceSend` 只写 inbox。

**结构性影响**
1. 任何新增 command（转发、Agent 回执、跨端派单结果）只要选择一个写入源，就自动复现同一种死路；靠 code review 逐条抓是抓不完的。
2. 成功回执是假的：UI 报「已写入本机队列」，但实际只在内存，重启消失，用户无法据此判断该不该重发。AGENTS §10「测试绿 ≠ 测到了」在这里是「ok ≠ 做到了」。
3. 三套控制面里第三套（Tauri 壳的 `AppState` + command 白名单）本身就是分叉点：它既不是 Kotlin 控制面的宿主，也不是纯 Rust 控制面，而是把两者的读写口混接的装配层，责任边界没有定义在文档里。

**建议**
给「一条出站消息」定义唯一写入口：`cmd_send_message` 必须把消息 append 到 `ui-data::Store`（与 `create_task` 产生源消息的方式一致，见 `ui-data::Store::create_task:213-233`），并让 `/v1/inbox` 从同一库读（或明确 inbox 只是内存镜像、UI 永不读它）。把「出站消息必落视图库」做成 command 层不变量测试（发送后 `cmd_messages` 必须包含同一 id），而不是一条手工接线。同时修掉假回执：持久化成功才写成功文案。

---

### A2【高】并行两套桌面产品/两套内核——落地的恰是选型文档明确不推荐的形态

**位置**
- Kotlin 栈：`settings.gradle.kts:52-78`（`:composeApp`/`:desktopApp`/`:app`/`:core`/`:orchestration`…），`desktopApp/build.gradle.kts` 仍是完整 Compose Desktop 产品（jlink/jpackage/DMG/MSI/DEB）。
- Tauri 栈：`desktop-native/Cargo.toml` + `desktop-native/ui/`（Lit/WebView），直接链接 `crates/control-plane`、`transport`、`platform-io`、`plugins`、`ui-data`，`desktop-native/src/main.rs:315-320` 自己也起 8788/18788 axum。
- 选型文档：`docs/plans/2026-11-20-desktop-tech-selection.md §3` 把「核心各写一套」列为方案 B 并写「**不推荐**」；§6 推荐方案 C（Rust 核心一份，Tauri 桌面 + Compose 移动共用）。

**现象**
两套桌面壳各自拥有控制面、UI、数据层、端口与托盘语义，且都宣称是桌面形态；`desktop-native` 用临时目录存数据、`desktopApp` 用 Application Support；两者不能同时占用 8788。新栈的 UI 能力（会话、看板、卡动作、插件页）只是旧栈能力的一个子集，Kotlin 侧的审批/grants/编排/驱动/工作区/super-agent 编排并未迁到 Rust 侧（N1 证据明列 24 条 `/v1/agent/*` 路由「归插件层、不迁」并仍 proxy Kotlin，而 Tauri 壳直接把 backend 配成 `http://127.0.0.1:1`，`main.rs:297`）。

**结构性影响**
同一事实（控制面、消息、卡、插件状态、flavor/端口/数据目录契约）有两套实现与两份状态；平台能力（权限、文件、网络、托盘）以后要在两套壳里各做一遍；「贡献者该改哪边」没有判据。目标形态（一份核心 + 两个壳）没有实现，反而收敛到了被否决的形态。

**建议**
先做产品级裁决：哪一个是桌面交付形态。若选 Tauri，需要给出 Kotlin 编排面如何以插件/子进程形式接入（而不是默认它不存在）；若暂保留双栈，必须写明各自的生命周期、数据不互通的边界、以及何时删除其中一套，并把这条写进 `ARCHITECTURE.md`。不要再往新栈里加第二份领域逻辑。

---

### A3【高】新栈整体不在 CI 与 release 流水线里

**位置**
- `.github/workflows/ci.yml:150-205`：门禁链只含 `./gradlew …` 的 Kotlin 任务 + Python/Node 原型检查；唯一的 `cargo` 步骤是 `:127` 为 Kotlin 测试构建外部 luciola `.so`。
- `.github/workflows/release.yml`：`build-macos` / `build-windows` / `build-linux` 只跑 `:desktopApp:packageDmg|Msi|Deb`；`build-android` 出 APK。没有 Tauri、npm、`cargo build -p tenon-desktop-native`。
- `agentNode/src/test/.../GateListSyncGuardTest.kt`：只比对 AGENTS / README / ci.yml 三份 **Gradle** 清单。

**现象**
重构的主体（14 个 Rust crate、Tauri 壳、9 个 TS 源文件）没有任何自动化的编译/测试/打包门禁；证据文档里的「cargo 89 passed / 74 passed」都是本地手工执行，`GateListSyncGuardTest` 无法感知「新栈根本不在清单里」。release 产物仍是 Kotlin/Compose 桌面 + Android，与本轮工作的主要产出无关。

**结构性影响**
「门禁三处同源」这条纪律只守住了 Kotlin 那一套；跨构建系统没有任何东西保证新栈没被改坏。别人 clone 后跑完 CI 全绿，却完全不知道 Tauri 壳能不能编译。可复制性因此不成立。

**建议**
CI 增加：cargo workspace test（带 `TENON_LUCIOLA_NATIVE` 与 checksum 校验）、Tauri `cargo build`、UI `npm ci && npm run build`；release 明确是否发布 Tauri 产物并加入矩阵。把「门禁清单」概念从「三份 Gradle 文档」升级为「所有构建系统的入口清单」并加源码守卫（缺一条即红），否则再多的 Gradle 门禁也守不住新栈。

---

### A4【高｜文档声称与代码实际不符】架构文档对整条新栈零描述

**位置与读数**（逐词统计，HEAD 工作树）
| 文档 | Rust | Tauri | `crates/` | ui-data | desktop-native | Web UI |
|---|---|---|---|---|---|---|
| `ARCHITECTURE.md` | 0 | 0 | 0 | 0 | 0 | 0 |
| `README.md` | 0 | 0 | 0 | 0 | 0 | 0 |
| `PROTOCOL-EXTENSION.md` | 0 | 0 | 0 | 0 | 0 | 0 |
| `AGENTS.md` | 2 | 0 | 0 | 0 | 1 | 2（仅门禁说明） |

`ARCHITECTURE.md §2` 画的模块拓扑里只有 `:core/:app/:composeApp/:cli/:agentNode/:agent-contract/:orchestration/:desktopApp`；没有 `crates/`、没有 `desktop-native/`、没有 Web UI。`§7.1` 仍写「agentNode 以无界面 Headless 模式运行，在桌面端由 desktopApp 同进程启动」，与 Tauri 壳自己起 axum 8788 的现实不符。

**结构性影响**
架构文档是 review、交接、演进的权威入口；它与代码脱节后，「文档声称 vs 代码实际」的偏差无法被任何门禁发现（注释门禁只扫源码，文档漂移没有守卫）。 reviewer 只能靠读代码和 `docs/plans/`（不入库）重建架构，决策链断裂。

**建议**
更新 `ARCHITECTURE.md`、`README.md`，至少写清：两套桌面壳现状、Rust workspace 的定位（生产 / shadow / 工具）、新数据层与旧 SQLDelight 的关系、以及目标收敛形态。把 `docs/plans/2026-11-20-desktop-tech-selection.md` 的定稿裁决提炼进入库文档（见 A14）。

---

### A5【高】双端领域模型「同源」是口号：三栈各定义一份，取值域已冲突

**位置**
- Rust：`crates/ui-data/src/lib.rs:12-21`（`STATUSES` 4 值 `open/doing/blocked/done`、`SOURCES` 5 值、`PUSH_TARGETS` 4 值、`ACTIONS` 6 值、`PUSH_ON` 2 值），`:28-97` 四实体 struct。
- TypeScript：`desktop-native/ui/src/board.ts:7-11`（`BoardCard`）、`:14`（**`STATUSES` 5 值，多 `approval`**）、`chat-stream.ts:9-16`（`UiMessage` snake_case↔camelCase 混用）、`main.ts:15-22`（`Message = {id,from,text,at,card?}` 与 Rust `Message = {id,conversation_id,sender_id,ts,topic,agent_intent,…,payload}` 字段名与形状都不同；`Conversation` 的 `title/preview/online/messages` 在 Rust 侧不存在，Rust 的 `kind` 只认 `single|group`，TS 还有 `peer|bot`）。
- Kotlin：`app/src/commonMain/kotlin/com/kapp/tenon/domain/model/MessageUi.kt`（`DeliveryState` 五态、文件卡等）、`AgentUi.kt`（审批/运行/产物模型）——与 Rust/TS 的对应实体没有字段映射表。

**现象**
Rust `put_card`（`:182-190`）会用 `valid(STATUSES, …)` 拒绝 `approval`；TS board 却渲染 5 列含「待审批」（UX review 实测该列恒 0）。这不是展示差异，而是**两个栈对「卡状态取值域」这一协议事实各写了一份，且已经不一致**。TS 侧的映射（如 `main.ts:236-244` 从 Rust snake_case 手转到 UI camelCase）是逐字段手工完成的，没有任何生成物或守卫保证不漏字段。Rust `TaskCard.payload` 注释「预留 Kotlin AgentCardUi 的 chips/context/...字段」只是 JSON blob 占位，不是契约。

**结构性影响**
「同一事实一个来源」只覆盖了协议取值域（`AgentAckKinds`/`invoke.status`/帧预算有 Rust↔Kotlin 对拍），没有覆盖应用实体；卡状态/来源/动作一旦在 Kotlin 侧变化（super-agent 编排仍在 Kotlin），Rust/TS 会静默漂移。用户裁决「移动端不动技术栈」意味着三栈长期共存，字段漂移只会扩大。

**建议**
建立跨栈实体单一源（JSON Schema 或 Kotlin/Rust 共用的 IDL），生成三栈类型并在 CI 对拍；把已有的 `*_matches_kotlin_single_source` 模式扩展到卡状态/动作/来源与 Conversation/Message 字段集。至少先统一 `STATUSES`：决定 `approval` 是不是合法状态，若是，Rust/TS 一起加；若否，TS 去掉那一列。

---

### A6【高｜文档声称与代码实际不符】能力边界守门：声称白名单，实为关键词黑名单

**位置**
- `tools/platform-boundary-whitelist.json` 的 `note`：「**baseCapabilities 是允许进核心的白名单（带理由）**，deniedMarkers 是禁止越界的标识」。
- `tools/platform-boundary-gate.py:159-164`（`build_matcher` 只用 `deniedMarkers`）、`:199-221`（`check` 只 `print` `baseCapabilities`，从不校验代码是否只实现白名单能力）。

**现象**
门禁真实语义是：剥注释/字符串后，扫描 `crates`/`core/src`/`app/src/commonMain` 等根，命中 `com.kapp.tenon.orchestration` 或「工单编排/责任链/自愈循环/台账治理/规划推理」等固定标识即红（CR-H4 的生命周期吞代码问题已在 commit `24c1e1cc` 修好，本轮确认实现正确）。但它不会阻止一个**新的领域语义**进入 Rust 核心：`crates/ui-data` 已实现 TaskCard 状态转移、`push_target`/`push_on`（推送时机）、`issue_key`/`attempt`（修好又坏的聚合）、`SOURCES` 含「多来源工单」——这些都超出了 whitelist 列出的 7 类基础能力（IM 协议/传输/存储/会话消息流/插件运行时/驱动契约/bot 身份），却没有触发任何告警，因为它们不在 `deniedMarkers` 里。

**结构性影响**
用户裁决的「只做基础能力，super-agent 大脑一律做插件」目前不是一条可机器化的架构约束，而是一份「见到这几个词就红」的清单。下一轮只要换个说法实现编排（例如 `push_on=every_change` + `attempt+1` + `issue_key` 的闭环），边界就事实上破了而门禁全绿——这正是 AGENTS §4「永远绿的守卫等于没有」的形态。

**建议**
两种诚实做法选一：①真正实现白名单语义——给每个 `baseCapabilities` 绑定允许访问的 crate/包/符号集，出现集外领域概念即红；②把 whitelist 的 `note` 与 AGENTS §2.1 改成如实的「禁止标识黑名单」，并新增对「卡状态机/推送策略/工单聚合」这些具体语义的检测（可复用已验证的源码级守卫模式）。同时把 `desktop-native/` 纳入扫描根（那里也可能长出编排）。

---

### A7【中】Rust 迁移是「摊大接线少」：8/14 crate 未进任何产品二进制

**位置**
`crates/Cargo.toml` 列 14 个 workspace 成员；被 `desktop-native/Cargo.toml:20-24` 链接的只有 5 个（`control-plane`/`transport`/`platform-io`/`plugins`/`ui-data`）。`tenon-front-door`（S0「100% Kotlin fallback」）、`tenon-core-api`、`tenon-jni`（S0 JNI glue，仅 shadow）、`tenon-contract-rs`、`tenon-session`、`tenon-drivers`、`persist`、`migration-coverage` 均未被 Tauri 壳或任何 Kotlin 生产模块链接（JNI 只在 `ControlPlaneRustBridge` 的 shadow 观测里被动态 load，且不裁决）。

**现象与影响**
「core/protocol/session/persist 迁了」在证据层面成立（port + golden vectors + 测试），但在产品层面大多仍是影子：`persist` 只做测试内内存库 FTS 复现与源码守卫，生产 `.sq/.sqm` 仍在 Kotlin；`session` 的纯函数经 JNI 只做观测；`drivers` 的 Rust 实现没有接到控制面的驱动执行路径。workspace 里生产、shadow、工具三种定位混在一起，容易被读成「迁移已完成」。

**建议**
给 workspace 显式分层（如 `[workspace.metadata]` 或 README 表格）标注每个 crate 是 production / shadow-only / tooling，并在 CI/文档里说明「哪些 crate 真在活路径」。扶正计划要按 crate 逐个列出「接线点」而不是只列「已 port」。

---

### A8【中｜文档声称与代码实际不符】新栈数据目录不在约定的平台数据目录

**位置**
- `desktop-native/src/main.rs:213`（锁文件）、`:299-301`（ui.db）：`std::env::temp_dir().join(format!("tenon-ui-data-{}", f.id()))`。
- `AGENTS.md:291`：`桌面数据目录 = ~/Library/Application Support/榫卯 Tenon`（debug 为 `… Tenon Debug`）；`:382` 桌面库位置。
- `design/runtime-evidence/2026-11-20-u1-desktop-data-model.md §2`：自认「数据库放在临时目录按 flavor 隔离……真机应用数据目录与备份策略未定」。

**现象与影响**
`/tmp` 会被 OS 清理，用户消息/卡/会话不耐久；flavor 隔离靠目录名字符串而非统一的 `AppFlavor` 派生（Kotlin 侧有 `AppFlavor` 单一源）；新壳与旧桌面端数据不互通且都没有备份路径。这是把「验证期权宜」直接带进了产品壳，且架构文档仍然描述另一套目录契约。

**建议**
按平台数据目录实现 `dataDirFor(flavor)`，从 `AppFlavor` 派生并在两个壳里共用同一契约（即使物理库不同）；把数据目录/备份策略写进 `ARCHITECTURE.md`，并加一条「不落在 temp_dir」的源码守卫。

---

### A9【中】同一控制面事实两套实现：语义漂移无人统一裁决

**位置与现象**
- Kotlin 控制面（`agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane*.kt`）是真路由权威：`/v1/inbox` 的 `since` 是 epochMillis，落库在 `FileMessageStore`/`Stores`，并有审批/grants/工作区/派单/自愈等完整能力。
- Rust 控制面（`crates/control-plane/src/native.rs`）在 Tauri 壳里是真裁决，但语义不同：`/v1/inbox` 按 `seq > since` 过滤却返回 `at` 作游标（H1）；`decode_verdict` 无条件 4096 字节上限（H2）；`GROUP_TEXT_KEYS` 14 键无 `topic`（H3）——三条均已由 code review 逐条给出位置与影响，本轮不重复计分，只作为结构性证据。
- 插件路由：`native.rs:222-236` 对 toggle/install/task/action 只校验参数存在就返回 `{"ok":true}`，而真实插件宿主状态在 Kotlin `PluginHost`/`PluginRegistry` 里；`plugin_host` 字段存在于 `RuntimeState` 却未被使用。

**结构性影响**
两套实现的差异目前被「shadow 不裁决」挡住，但 Tauri 壳已经把 Rust 控制面扶正为活路径，差异会直接变成真机行为。「哪个实现是权威」依壳而定，没有跨语言契约（状态码、游标语义、白名单集合、帧预算）来统一；已有 3 个 `*_matches_kotlin_single_source` 对拍只覆盖 ack.kind/invoke.status/预算，不含白名单与 `decode_verdict`。

**建议**
建立跨语言控制面契约测试（至少：路由集合、状态码、分页游标语义、白名单集合、帧预算），把 Tauri 壳走的 Rust 实现纳入同一套判据；插件路由未接真状态前返回 `501 not-implemented`，禁止 `ok:true` 桩（呼应 H5）。

---

### A10【中】「看板即投影」在两个栈里源不同

**位置**
- Kotlin：`ARCHITECTURE.md §8.1` + `app/.../SqlDelightMessageStore.kt:158-162,973-976`，卡是 `messages` 表单卡槽（`card_json` 首帧 / `card_payload` 最新），看板从消息投影。
- Rust：`crates/ui-data/src/lib.rs:115-121`（独立 `task_cards` 表）、`:287-311`（`task_cards()` / `task_cards_for_conversation()` 从该表投影）。U1 证据把它写为「单一源硬判据」。

**现象与影响**
两个栈各自满足「看板与右栏读同一张表」，但**这张表不是同一张**：Kotlin 的卡随消息走协议帧（`agentState`/`card` 在 `GROUP_TEXT_KEYS` 里），Rust 的卡在独立的桌面本地表里，与 `ui.db messages` 只靠 `source_message_id` 关联。跨栈对账时无法证明是同一张卡；协议来的卡帧在 Tauri 栈里没有入 `task_cards` 的路径。

**建议**
把投影源统一到协议卡槽（消息为事实源，`task_cards` 只作投影缓存/索引），或明确声明 Tauri 栈是「离线本地看板、与协议卡不同源」并给出合并规则；无论哪种，都要有跨栈一致性判据。

---

### A11【中】配置单一源纪律覆盖不均

**位置与现象**
- 有真源+守卫的：`agent-contract/driver-specs.json`（7 家驱动运行期唯一真源，`driverSpecDrift` + `driverSpecSelfTest` + `pluginManifestDriverRefGate` 多重守）；Color.kt/Accents.kt（`check-design-palette.py --css-vars` 对拍 Web 主题）；`AgentAckKinds`/`invoke.status`/帧预算（Rust↔Kotlin 源码对拍）。
- 无守卫或多头定义的：卡 `status/action/source/push_on`（Rust 常量 + TS 常量各一份，见 A5）；`GROUP_TEXT_KEYS` 两份（Kotlin 15 键 / Rust 14 键，见 A9）；`decode_verdict` 硬编码 4096（见 A9）；A2UI catalog 只在 TS 定义、无跨端契约束；端口表虽有 parity 测试但 `native.rs:174` 的 flavor 选择又走 `match` 硬编码（`Flavor::udp_port()/tcp_port()` 已存在却未复用——code review L7）。

**结构性影响**
「一个事实一个来源」是本仓最强的架构纪律，但本轮新增的桌面 Web/数据层绕开了它：每加一个枚举或常量，是否加守卫全靠人记得。守卫存在的地方很牢，不存在的地方完全没有网。

**建议**
建立显式的「单一源清单」（事实 → 真源文件 → 消费方 → 守卫测试 → 反向用例），把本轮新增的卡枚举/白名单/预算/catalog/端口全部登记；CI 检查清单完整性（缺登记即红），而不是等漂移发生再补守卫。

---

### A12【中】三套构建系统、两个 Cargo workspace，无统一入口

**位置**
Gradle（Kotlin 9 模块）、`crates/Cargo.toml`（14 crate workspace）、`desktop-native/Cargo.toml`（自带 `[workspace]`，path 依赖 `../crates/*`）、`desktop-native/ui/`（npm/Vite/Lit）。

**现象与影响**
`desktop-native` 刻意声明独立 workspace，这本身合理（避免 Tauri 与库 workspace 的 target/lock 冲突），但结果是三套构建产物定义、三套缓存/依赖解析、三套验证命令，且没有任何文档说明「哪条命令产出可交付物」。本轮验证大量使用 `CARGO_TARGET_DIR=/private/tmp/<ad-hoc>`（证据文档多处），属于验证者隔离手段，但作为可复制形态不能要求使用者知道这些约定。

**建议**
提供单一入口脚本/Makefile（例如 `./tools/build-all.sh`：cargo test → npm build → tauri build → gradle gates），在 CONTRIBUTING 中固定 target/cache 目录约定（仓库相对或标准 cache 位置），不要依赖本机临时目录；D1 的 luciola 版本钉与 checksum 链要同时覆盖两个壳。

---

### A13 / A14【低】其他

- **A13** `desktop-native/src/main.rs:227-277`：`SPIKE_PLUGIN_PAGE` 是 V2 spike 的硬编码 HTML/CSP 插件页，随生产壳编译。影响有限（只服务 `tenon-plugin://task-board`），但让插件 UI 出现「spike 版 + A2UI 版」两套语汇。建议迁到 `examples/plugins/` 或插件包。
- **A14** 架构裁决文档在 `docs/plans/`（按仓规不入库，见 AGENTS §7）。本轮能拿到的选型依据全是未入库工作笔记；下一轮无法从版本库还原「为什么是双栈」「能力边界裁决」。建议把定稿裁决提炼成 `design/architecture-decisions/*.md`（文字入库，与 `design/runtime-evidence/` 同级），保留原文链接即可，不违反工作材料不入库的纪律。

---

## 3. 「文档声称与代码实际不符」专区（重点标出）

| # | 文档声称 | 代码实际 | 证据 |
|---|---|---|---|
| D1 | `ARCHITECTURE.md §2/§7.1`：系统是 Kotlin 模块拓扑；agentNode 由 desktopApp 同进程承载 | Tauri 壳独立起 axum 8788，直接链接 5 个 Rust crate + Web UI；整条新栈架构文档零提及 | §0 词频统计、`desktop-native/src/main.rs:315-320` |
| D2 | `tools/platform-boundary-whitelist.json` note：`baseCapabilities` 是「允许进核心的白名单」 | 实现只读它做打印，判据是 `deniedMarkers` 黑名单 | `platform-boundary-gate.py:159-164,213-214` |
| D3 | `AGENTS.md:291`：桌面数据目录 `~/Library/Application Support/榫卯 Tenon` | Tauri 壳用 `std::env::temp_dir()` | `desktop-native/src/main.rs:213,299`；U1 证据 §2 自认未定 |
| D4 | `ARCHITECTURE.md §8.1`：卡是消息表单卡槽，看板从消息投影 | Rust `ui-data` 用独立 `task_cards` 表 | `crates/ui-data/src/lib.rs:115-121,287-311` |
| D5 | `native.rs:3` 注释：25 条基础路由；N1 证据：28 条 | `base_route_strings()` 过滤 `/agent/` 后实际 28 条 method+path（与 code review L8 同） | `crates/control-plane/src/lib.rs:188-193` |
| D6 | `desktop-native/src/main.rs:133` 注释：`cmd_plugin_set_enabled`「真改 S5 插件宿主状态」 | `/v1/plugin/toggle` 只校验 `pluginId` 即返回 ok | `crates/control-plane/src/native.rs:228-236`（head 的 UI 已改成读回列表判定，见 `main.ts:399-415`，但后端仍未落实） |
| D7 | 选型文档（方案 C）称核心 100% 共享、移动端经 UniFFI 调 Rust core | 移动端仍直接用 Kotlin SQLDelight/Controller；`jni-glue/` 只有 `e2e.sh` 与 `.gitignore`，无 UniFFI 实现；Rust 的 JNI 桥只做 shadow 观测 | `settings.gradle.kts`、`jni-glue/`、`ControlPlaneRustBridge.kt` |

---

## 4. 做得好的部分（如实记录，不为凑数而忽略）

- **协议层单一源纪律是真的**：`GROUP_TEXT_KEYS`、`AgentAckKinds`、`invoke.status`、帧预算都有 Rust↔Kotlin 源码级对拍测试，golden vectors 逐字节；`topicWireGate`/`platformBoundaryGate` 都带反向自检，CR-H4 的生命周期吞代码假绿已在 `24c1e1cc` 真修（`is_rust_lifetime_at` + self-test 两条例证）。
- **shadow 方向正确**：`ControlPlaneRustBridge` 静默回退、差异台账、fallback 率量具，符合「native 坏了不拖垮控制面」；codec 的 shadow 不改变生产结论。
- **FTS/迁移/沙箱清理这几条血泪禁令在代码里有可执行的守卫与反向用例**，不是口号。
- **三份 Gradle 门禁清单同步有机器守卫**（`GateListSyncGuardTest`），且能识别 `|| true` 这类「集合相等但永不报红」——问题只在于它管不到新栈（A3）。
- **D1 luciola 发布链按版本钉 + sha256 + 85 项 checksum 核对，不再静默退回本机 cargo-target**；U1 证据对「临时目录/备份未定 / 协议风险不在本任务」如实标注，没有虚报完成。

---

## 5. 总结：架构能否支撑产品意图？能否作为可复制形态？

**产品意图逐条评估：**

| 产品意图 | 当前架构支撑度 | 结构性障碍 |
|---|---|---|
| IM 底层 | 部分 | Kotlin `:core` 完整且久经真机；Rust `transport` 只做了 N2 两进程验证，未接 Tauri 壳的真实收发；发送在新栈里是死路（A1） |
| 插件化差异化 | 弱 | Kotlin 插件宿主完整；Rust `plugins` crate 有能力但控制面路由是 ok 桩（A9）；super-agent 边界守门是黑名单（A6）；插件页还有 spike 版（A13） |
| bot 一等公民 | 弱 | 平台边界白名单把 bot 身份列为基础能力，但 Tauri 栈的 `BotPlugin` 只是一张本地表 + `cmd_bot_card` 样板卡，没有协议身份与消息通道落地 |
| 看板即投影 | 栈内成立、跨栈不成立 | Kotlin 从消息卡槽投影、Rust 从独立表投影（A10）；卡状态取值域已漂移（A5） |
| 多来源工单 | 只是数据字段 | `SOURCES` 含 group/bot/cron/mail/webhook，但 U1 证据自认「没有发帧」，触发器在 Kotlin/插件侧；新栈里这些枚举目前是死值 |

**结论：架构目前不能可靠支撑这五条产品意图的跨端一致实现。** 它能支撑的是「Kotlin 栈上的既有产品」与「Rust/Tauri 栈上的验证原型」两套各自的东西，而不是一个统一的产品。最危险的不是哪条功能没做完，而是**同一概念在两套栈里的定义和事实源不同，且没有任何机制会报红**——这正是本仓 AGENTS 反复警告的「静默」类缺陷的架构版。

**可复制形态：不可以。** 一个新人 clone 后：(1) 从架构文档看不到 Rust/Tauri 栈的存在（A4）；(2) 跑完 CI 全绿却没编译新栈（A3）；(3) release 产物只有旧栈（A3）；(4) 三套构建系统没有统一入口（A12）；(5) 数据目录与文档契约不符（A8）。这套结构只能由参与本轮的人凭会话记忆复现，不能作为可复制的项目形态交付。

**给 lead 的建议顺序：**
1. **产品级决策先于技术清理**：桌面栈二选一或明确双栈生命周期，写进入库架构文档（A2/A4）。
2. **把新栈纳入 CI/release**（A3）——这是「可复制」的最低门槛。
3. **修发送死路的结构根**（A1），并对所有 command 做「写入源=读取源」审计。
4. **建立跨栈实体与取值域单一源**（A5/A11），把已有 Rust↔Kotlin 对拍模式扩到卡/会话/消息。
5. **如实化能力边界守门**（A6），再决定 TaskCard 领域语义到底属于基础层还是插件层。

---

## 6. 诚实边界 / 未验到

- 本轮**只读**，未改任何代码、配置、测试；只新建本报告。
- 未重新跑真机交互、cargo/gradle 全量测试——前序三份验收已有读数，本轮不重复，也不据其 PASS 推断架构正确。
- 未逐行通读 Kotlin 侧全部 120+ 领域文件与 Rust 全部 crate；对「未接线」的判断基于构建依赖图（谁链接谁）、调用方/消费方追踪与证据文档自述，不排除存在本轮未发现的动态装配路径。
- 对 A2「双栈二选一」的产品意图，本轮没有用户裁决依据，因此只指出结构后果与决策需求，不替用户选栈。
- 行号对应 HEAD `24c1e1cc` 工作树；`design/runtime-evidence/independent-code-review.md` 的 H1–H5/M1–M10 是前序发现，本文只在结构性语境下引用其证据，不重复计分。
