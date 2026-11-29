# B0 — 桌面最小装配就位（桥搬家，编排仍在双跑）

> **性质声明**：本批**实际改了源码**（搬桥 + 新建最小装配 + UI 改接），不是只读复核。
> **没有删编排主体**：`orchestration/` 全模块、`DesktopExtension` 大脑、StageChain、
> WorkerOrchestrator、台账、自愈、规划、TriggerEventDrain、AgentEventForwarder 全部保留；
> 没有合并 main，没有碰 `.sq` / `.sqm` / 三张边界表 / Agent DDL / 校验层 Rust / 生产 decider 灰度开关；
> 没有碰备份 `.agents/backups/before-b1.bundle`。
>
> **基准**：工作树 `refactor/ra-orch`，HEAD `1b6a2785`（`git rev-parse HEAD` 实测），
> `git status --short` 动手前为空。任务书「223 提交」与可行性复核「268 提交」及实测
> `git rev-list --count HEAD` = **269** 口径不同，**以 HEAD 哈希为准**，不影响下列 file:line 结论。
> 本文件是 B1（删编排主体）的必要前置证据；B1 删除**没有**在本批做。

---

## 0. 判定

**B0 可独立成立**：桥住在编排外且行为不变（13 条既有桥测试全绿）；桌面壳有一份只依赖
IM 底座 + bot + 插件运行时的最小装配；UI 的宿主事实不再从编排对象读；删除编排所需的
下一批动作（B1）已经是一件事，而不是「编译不过 + 桥断 + 五道门失去输入」的组合。

**没有报 blocker**：搬桥没有引入循环依赖 —— 代价是新建一个独立的小模块 `bot-im`，
见 §1 的路径选择理由。新装配覆盖全部 UI 读取点，见 §3。

---

## 1. B0-1 — 桥搬家与落点选择

### 1.1 落点：`bot-im` 模块（不是 desktopApp，也不是留在编排）

新路径：`bot-im/src/main/kotlin/com/kapp/tenon/botbridge/BotMessageBridge.kt`
新包名：`com.kapp.tenon.botbridge`（用 `git mv` 搬运，历史连续；类体除包名外零改动）。

**为什么不放进 `desktopApp/src/main/.../botbridge/`（可行性复核 §1.5 的备选）**：
双跑期编排仍要保留 `DesktopExtension` 的桥接线（任务 B0-1 硬约束），于是编排必须
编译期看见桥。若桥住进桌面壳，依赖图会出现 `orchestration → desktopApp` 的反向边，
而已知 `desktopApp → orchestration`（`desktopApp/build.gradle.kts` 的编排依赖）存在，
Gradle 直接成环 —— 这正是任务书要求「如实报 blocker」的那种情形。把桥放进桌面壳
**不是**省事方案，是编译不过的方案。

**为什么不留在编排**：编排是 B1 的删除对象，桥留在那里会随编排一起消失。

**为什么是独立模块**：让两边都单向依赖它，成环被切断：

```
:agent-contract / :core / :app  ←  :bot-im  ←  :orchestration  ←  :desktopApp
```

`:bot-im/build.gradle.kts` 的完整依赖面：

| 依赖 | 为什么 |
|---|---|
| `api(project(":agent-contract"))` | `DriverEvent` 出现在 `project(events)` 公开签名 |
| `api(project(":core"))` | `AgentSenderId` —— bot 身份唯一来源 |
| `api(project(":app"))` | `RelayController` / `MessageUi` —— 写入口与投影结果 |
| `implementation(libs.kotlinx.serialization.json)` | 解析 classpath 上的 `bot-contract-spec.json` |

模块没有 UI、没有控制面实现、没有编排、没有进程与文件系统 IO；桥仍从 classpath 读
`agent-contract` 原样打包的 spec 真源，缺资源大声失败，不用内置副本兜底。

**代价如实记账**：新增一个 Gradle 模块要同步四份注释门禁的扫描根，否则新模块的注释
会静默不受门禁约束（AGENTS §2.7-4）。已同步 `tools/construction-trace.py`、
`tools/construction-trace-gate.gradle.kts`、`tools/stale-comment-ref.py`、
`tools/cjk-literal-gate.gradle.kts`，各加 `bot-im/src/main` 一行；实跑读数见 §5。

### 1.2 引用同步

| 文件 | 改动 |
|---|---|
| `orchestration/.../DesktopExtension.kt` | import 改为 `com.kapp.tenon.botbridge.BotMessageBridge`；531-540 的桥接线（白名单 + 事件口）**逐字保留**，双跑期桥功能不变 |
| `desktopApp/.../BotImBridgeE2ETest.kt` | import 同步到新包名 |
| `desktopApp/.../BotImProductionSeamTest.kt` | import 同步到新包名；`AgentEventForwarder` 的双跑对照保留（编排仍在） |
| `settings.gradle.kts` / `orchestration/build.gradle.kts` / `desktopApp/build.gradle.kts` | 新模块 include + 两条单向依赖 |

**桥行为不变的证据**：`BotImBridgeE2ETest`（7 条：正向写 Store + 6 条 fail-closed 反向注入）
与 `BotImProductionSeamTest`（6 条：经 `onBotTaskEvents` 接缝真派单、一个事件只写一条
`bot-msg-`、无 `agent-ev-`、重入幂等、未登记插件不触发）共 **13 条全绿**，skipped=0。
`:orchestration:test` 680 条同时全绿（桥接线所在模块编译与测试未回退）。

---

## 2. B0-2 — 轻量装配的形状与边界

新文件：`desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt`。

### 2.1 装配了什么（按可行性复核 §1.5 的 8 步）

| 步骤 | 实现 | 证据 |
|---|---|---|
| 1. 保留 RelayController 构造与 start | `Main.kt` 的 controller 构造、`controller.start()` 未动；`pluginCatalog = ControlPlanePluginCatalog(...)` 保留 | `Main.kt` diff |
| 2. 控制面跟随 | `start()` 起 followJob 轮询 `controller.activeRuntime()`；运行时换了重挂、没运行时摘掉；单拍异常隔离 | `syncOnce()` / `detach()` |
| 3. 驱动 + 插件 | `DriverRegistry.withCliDrivers(WorktreeSandboxExecutor(...))`、`PluginStateManager`、注入 `pluginsDir` 的 `ControlPlane`、`PluginHost` + `BuiltinPluginSeeder.retire` + `pluginHostRef` | `syncOnce()` |
| 4. 桥接线 | `BotMessageBridge.loadSpecFromClasspath()` + `botTaskPluginIds = setOf("ping-bot")` + `onBotTaskEvents`，拒绝只记 ASCII 诊断、不改写任务结果 | `syncOnce()` |
| 5. 授权直连 | `sendGrantReply(...)` 直接转 `ControlPlane.sendGrantReply`，控制面没挂返回 `Failed(..., "control-plane-not-running")` | 方法体 |
| 6. UI 改接 | 见 §3 | 9 处读取 |
| 7. webhook | **显式停用**：不注册 `durableSink`，走既有 503，见 §4 | `SourceWebhookRoute.kt:418-426` |
| 8. 不搬大脑 | 见 §2.3 | 源码守卫 |

### 2.2 依赖清单证明（新 hosting 不依赖编排）

`DesktopMinimalHosting.kt` 的全部 import 只有四类：

- 控制面 / 插件运行时（agentNode）：`ControlPlane`、`AgentSessionRegistry`、`AgentGrantStore`、
  `AgentToolApprovalStore`、`AgentExecPolicyStore`、`RosterWritePolicy`、`GrantReplyOutcome`、
  `DriverRegistry`、`WorktreeSandboxExecutor`、`PluginStateManager`、`PluginHost`、
  `BuiltinPluginSeeder`、`sendGrantReply`；
- bot 通道：`bot-im` 的 `BotMessageBridge`；
- IM 底座：`core` 的 `NodeRuntime`、`app` 的 `RelayController`；
- 标准库 / 协程：`kotlinx.coroutines.*`、`java.io.File`。

**0 处 `import com.kapp.tenon.orchestration.*`** —— 由 `DesktopMinimalHostingAssemblyTest`
剥注释后逐条断言（同时断言大脑符号不出现）。

### 2.3 刻意不搬（诚实边界）

StageChain / WorkerOrchestrator / 台账 / 自愈 / 规划 / TriggerEventDrain /
DesktopHostScheduler / AgentEventForwarder **全部留在编排模块**，双跑期仍编译、仍被
680 条编排测试覆盖。最小装配里没有这些符号，源码守卫逐条判红（反向验证见 §5）。

### 2.4 双跑期的运行时口径（重要，不是「两份控制面一起跑」）

`Main.kt` 仍构造 `DesktopExtension`（双跑对象，供 B1 删除），但**运行时控制面只由最小装配
持有**：`hosting.start()` 取代原 `extension.start()`，`extensionRef?.stop()` 对未 start 的对象
是幂等 no-op。理由：同一个回环端口不能有两个 owner；若两边都 start，第二个绑定失败会被
`catch (t: Throwable)` 吞掉，症状是「界面正常、8788 时通时不通」——本仓最贵的静默失效形态。
因此「双跑」在本批的准确含义是**两套代码同树、两套测试同跑、编排仍完整**，而不是两个
ControlPlane 抢同一端口。B1 删除编排后，运行时行为不再变化，只剩删代码与清引用。

新增的 `DesktopMinimalHostingAssemblyTest`（3 条）是源码级装配守卫：编译绿不等于装配对，
少一行桥接线时编译照绿、症状是「任务照派、会话没消息」。

---

## 3. B0-3 — UI 对宿主事实的读取改接

可行性复核 §1.3 末行列了 9 个 file:line 点（任务书口径写「8 处」），**全部已改接**，
`desktopApp/src/main` 中 `host.extension.` 读取为 0：

| 文件 | 原读取 | 新读取 |
|---|---|---|
| `DesktopWindow.kt`（应用级） | `host.extension.grantStore` | `host.hosting.grantStore` |
| `DesktopWindow.kt`（窗口） | `host.extension.controlPlanePort` | `host.hosting.controlPlanePort` |
| `DesktopWindow.kt`（托盘状态） | `host.extension.controlPlanePort > 0` | `host.hosting.controlPlanePort > 0` |
| `DesktopWindow.kt`（诊断导出） | `...controlPlanePort.takeIf { it > 0 }` | `host.hosting...takeIf { it > 0 }` |
| `DesktopPeerWindow.kt` | `host.extension.controlPlanePort` | `host.hosting.controlPlanePort` |
| `DesktopHosting.kt`（授信设备） | `host.extension.grantStore` | `host.hosting.grantStore` |
| `DesktopHosting.kt` | `host.extension.toolApprovalStore` | `host.hosting.toolApprovalStore` |
| `DesktopHosting.kt` | `host.extension.rosterWritePolicy` | `host.hosting.rosterWritePolicy` |
| `DesktopHosting.kt` | `host.extension::sendGrantReply` | 适配 `object : GrantReplySender` → `host.hosting.sendGrantReply(...)` |

适配层只做 `GrantDecision` → 具名实参的模型转接；发帧实现仍只有 `ControlPlane.sendGrantReply`
一份。三个台账都直接取控制面**同一实例**（另开会得到「界面已撤销、入口仍放行」的假账），
控制面未挂时如实给 null，面板显示「读不到」，不画空表冒充「一条规则都没有」。

`DesktopHost` 仍持有 `extension` 字段（双跑对象，UI 不再从它读），新增 `hosting` 字段作为
宿主事实唯一来源；只有 `Main.kt` 一处构造它，没有测试替身需要同步。

---

## 4. B0-4 — 降级裁决（每项写明停用/降级口径）

| 项 | 裁决 | 口径与依据 |
|---|---|---|
| **webhook** | **显式停用**，接受 503 | 用户口径是「移除不需要的 agent/编排」；触发执行属编排能力，最小装配**不注册** `sourceWebhooks.durableSink`。`SourceWebhookRoute.kt:418-426` 在无持久化出口时如实回 `503 no-consumer`，宁可让发送方重试也不 ACK 后石沉大海。webhook 事件与 cron 自动任务在 B0 后不执行 —— 这是产品口径选择，不是 bug，也不是「等下一版接上」。 |
| **AgentWorkstationPort / AccessChannelPort / TeamExecutionPort** | **null 降级** | 三个端口声明留在 `app`，由编排注入；最小装配**不注入**，controller 保持默认 null。界面按既有 null 分支画「读不到」，不伪造工位/接入/团队执行事实。 |
| **诊断日志** | **no-op 不伪造** | A1 已移除实时日志屏，`Main.kt` 的 `liveEventSink = { _, _ -> Unit }` 保持不变；`RelayLog.lines()` 无消费者时为空，诊断导出只写真实发生过的行，不补内容。 |
| **控制面插件目录** | **保留** | `Main.kt` 的 `controller.pluginCatalog = ControlPlanePluginCatalog(...)` 未动，插件管理屏的只读源仍在。 |

未做（B1 范围，不在本批）：退役四道 shadow 门、改指向/退役 orchestratorCutoverGate、
清 app/composeApp 的 KDoc 与孤儿字符串键、删编排模块与 42+2 测试 import。

---

## 5. 真跑读数（2026-11-24，工作树 ra-orch / HEAD 1b6a2785）

### 5.1 编译与测试

| 任务 | 读数 |
|---|---|
| `:bot-im:build` / `:bot-im:compileKotlin` | BUILD SUCCESSFUL（模块新加） |
| `:desktopApp:compileKotlin` + `:desktopApp:compileTestKotlin` | BUILD SUCCESSFUL；唯一 warning 是既有 `Main.kt` 的 `liveEventSink` 未使用表达式（原文件已存在，随插入行平移） |
| `:desktopApp:test`（全量） | **405 tests / 1 failed** —— 失败是既有 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`，见 §5.3 |
| 桥测试 `:desktopApp:test --tests "*BotIm*"` | **13 tests / 0 skipped / 0 failures**（7 + 6） |
| 新装配守卫 `--tests "*DesktopMinimalHostingAssemblyTest"` | **3 tests / 0 failures** |
| `:orchestration:test` | **680 tests / 0 failures / 1 skipped** |
| `:app:jvmTest` | **1310 tests / 0 failures / 0 skipped** |
| 其余模块 | `:cli` 7 / `:agent-contract` 30 / `:composeApp` 1214 / `:core` 1127（其中失败见 §5.3）/ `:agentNode` 846（其中失败见 §5.3） |

### 5.2 门禁（全绿）

- `:botContractGate`：`hostContractVersion=1`、4 类交互 / 4 交互取值 / 3 manifest 字段 /
  4 幂等键成分，typed 文档逐项一致；`:botContractGateSelfTest` 50 条注入逐条报红。
- `:pluginPortInvokeGate`：`schemaVersion=1`、5 请求字段 / 4+4 响应两态 / 6 错误码 /
  4 高危端口，typed 文档逐项一致；SelfTest 56 条注入逐条报红。
- 四道 shadow parity 门（编排仍在，生产者未删）：bot **5 cases / 5 Intents**、ticket **5 / 5**、
  autoMerge **22 / 9 categories**、quest **5 scenarios × 4 段**，全部 `diverged=0 skipped=0`
  （**不是 SKIP 假绿**），四份 SelfTest 全过。
- `:orchestratorCutoverGate`：`PASS (5 checks)`；SelfTest 5 类坏输入逐条报红。
- 其余 AGENTS §1 全部门禁（cjkLiteral / constructionTrace / staleCommentRef /
  domainComposeFree / commonJvmApi / envDependentTest / designSpecDrift / designTokenUsage /
  designStateSlot / designLocaleParity / jlinkModules / driverSpec* / pluginManifest* /
  brainContract* / pluginWriteScope* / pluginAdapter* / receivePersistence / wcagContrast /
  inputCompleteness / stageGateSelfTest / platformBoundary* / topicWire* / entitySpec*）
  在 `--continue` 全量跑中 **BUILD SUCCESSFUL（88 tasks / 53 executed）**。
- `python3 tools/unused-imports.py --check` → `OK：没有未使用的 import。`
- `python3 tools/check-design-palette.py --css-vars` → 原型与桌面 Web UI 均 OK。
- 四份注释门禁扫描根实跑：construction-trace **20 个根**（原 19 + `bot-im/src/main`）、
  stale-comment-ref **26 个根**（原 25 + 同项），均 0 命中。
- **三处同源未改**：本批没有增删任何门禁任务名，`AGENTS.md §1` / `README.md` /
  `.github/workflows/ci.yml` 三份名单保持不变，无第四处副本。

### 5.3 既有环境红（非本批，如实标注）

三处失败均为**动手前就存在**的存量债，任务书已预告 agy / luciola / A1 design 债：

1. `:core:jvmTest` — `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 等
   `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'`（本机无 dylib，
   AGENTS §1 要求显式 env / 发布资产，本批不碰原生库）。
2. `:agentNode:test` — `AgyAuthProbeTest` 1 条 `expected:<UNKNOWN> but was:<AUTHENTICATED>`，
   本机 agy 登录态与门禁期望不符。
3. `:desktopApp:test` — `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
   1 条：变异自检发现 `desktopApp/build.gradle.kts` 的 `luciolaVersion()` 里
   `project.rootDir.resolve("gradle/libs.versions.toml")` 拿掉后判据仍绿（该门只守
   `resolveLuciolaNativeDir()` 与 `JavaExec` 两处）。
   **反向验证（非本批）**：临时撤掉本批在 build.gradle.kts 新增的两行依赖后单独重跑，
   同一条仍红；已恢复文件。因此这是 HEAD 上的存量守卫缺口，不是 B0 引入的回退。
   本批**不放宽断言、不刷基线、不修这道存量门**（超出「严格按 B0 清单」范围）。

---

## 6. 提交与自检

按 AGENTS §7.1「一件事一个 commit」：本批是一件事（B0 前置重构），桥搬家、装配、UI 改接、
降级口径彼此不可分割（单独 checkout 任何一片都编译不过或留悬空读取），因此**合成一个 commit**，
提交信息写清「为什么用 bot-im / 为什么端口只有一个 owner / webhook 停用是产品口径 /
存量红是什么」。不是「一次尝试一条」的碎提交。

提交后自检（逐条执行并记录结果）：apply 脚本与门禁 py 均在 HEAD（`git ls-files` 可查），
备份 bundle 未被触碰，`.sq` / `.sqm` 零改动，三处同源名单零改动。

---

## 7. 一句话

> 桥从编排里搬出来了，落点是一个谁都能单向依赖的小模块；桌面壳有了一份不认识编排的最小装配，
> UI 只读它。**编排没删，双跑期照常编译测试；webhook 按产品口径停用并如实 503**。
> B1 现在可以做成一件单纯的删除动作。
