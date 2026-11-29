# bot 自动化定时任务底座（第一批）证据

工作树：`refactor/ra-orch`，基线 HEAD `dc96def8`（与 main 同步）。本批只做底座：
模型 + 存储 + 触发 + 测试 + 本文档。**不做 UI、不改原型 HTML、不动 Rust/生产 decider、
不恢复 QuestRunner/StageChain、不合并 main。** UI 是下一批。

## 1. 派单路径核实：宿主可主动调用，无 blocker

任务目标口径是「到点给指定 bot 发一条 message 交互（prompt 文本），结果落成 IM 消息」。
核实结论：**这条路径可由宿主进程直接调用，不需要绕 HTTP 回环，因此不存在「只能外部 HTTP
触发」的 blocker。**

逐段证据（行号以本工作树 HEAD 为准）：

| 环节 | 位置 | 事实 |
|---|---|---|
| 派单唯一实现 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePluginGateway.kt:351` | `suspend fun ControlPlane.executePluginTask(...)` 是**公开宿主 API**，不是私有 HTTP handler；同文件 `:289` 的 `pluginDispatch` 只是它的 HTTP 入口之一。 |
| 事件出口 | 同文件 `:476-478` | `convId != null && pluginId in botTaskPluginIds && events.isNotEmpty()` 时调 `onBotTaskEvents(convId, events)`。三道门缺一不可。 |
| 注入口定义 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane.kt:201` / `:204` | `var onBotTaskEvents` 与 `var botTaskPluginIds` 由装配方注入；默认 no-op / 空集（不接桥就不投，fail-safe）。 |
| 生产接线 | `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt:186-199` | 真 `BotMessageBridge` 注册到 `onBotTaskEvents`，白名单收窄为单个 bot 键；`:194` 调 `project(events, convId)`。 |
| 桥落库 | `bot-im/src/main/kotlin/com/kapp/tenon/botbridge/BotMessageBridge.kt:76` / `:151-164` | `project` 把事件投影成一条 `bot-msg-` 文本消息并经 controller 写进真 relay.db；缺字段/版本不符返回 `Rejected`，不写脏消息。 |
| HTTP 派单口 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane.kt:585` → `ControlPlaneHookRoutes.kt:401` / `:417` | `/v1/bot/hook/dispatch` 走的是 **CLI 驱动**（`executeCliTask`）的 E2E 指挥口，不是 bot-im 投影口；它是外部脚本入口，**不是**本底座依赖的通道。 |

**结论与接缝**：底座直接依赖 `executePluginTask → onBotTaskEvents → BotMessageBridge`，
落点是 `ControlPlaneBotFirePort`（`agentNode/.../schedule/UserScheduleRunner.kt:121`）。
宿主拿到 `plane.userScheduleRunner(store)`（`UserScheduleRunner.kt:152`）即可调用
`runScheduleNow(id)`。没有新造执行器，也没有假触发。

## 2. 最小模型

`agentNode/src/main/kotlin/com/kapp/tenon/agent/schedule/UserSchedule.kt:61`：

- `id` / `name` / `cron` / `timezone` / `enabled` / `missedFirePolicy` / `target` /
  `createdAt` / `updatedAt`；另带三项运行态 `lastRunAt` / `nextRunAt` / `missedRuns`
  （missed-fire 要重启后仍可判，必须在落盘记录里）。
- `target` 取最小形状：`botPluginId + prompt + convId`。`convId` 不是可选装饰：
  派单不带它，`executePluginTask` 里 `onBotTaskEvents` 的门就不开，结果卡会静默消失。
- cron 用 `CronExpression.parse`（5 字段），missedFire 用 `MissedFirePolicies.isKnown/normalize`
  （`RUN_ONCE` / `SKIP`），时区用 `ZoneId.of`。校验集中在 `UserScheduleValidation.validate`
  （`UserSchedule.kt:125`），**写入边界与触发边界各调一次**：工厂直构/文件被改坏都能被抓住，
  不在模型 init 里做（那样触发点拿不到可判定的 BadCron 理由）。
- 与既有 `SchedulerStore` 的边界：那是插件 manifest 触发器运行态 + 外部 webhook 事件队列，
  不是用户定义 schedule；本项目不改它。

## 3. 存储方案：选 (b) JSON 文件，不碰 schema 不变量

`JsonUserScheduleStore`（`UserScheduleStore.kt:40`），落宿主数据目录独立文件
`user-schedules.json`。**不选 (a) 新 SQLDelight 表**，理由：

1. 加表必须加 `.sqm`（§2.3）：版本号 = 迁移数 + 1，还要同步 `ScreenHistoryRecordTest`
   的版本断言；本批是影子阶段（默认不自动触发），为一张还没启用的表改库不划算。
2. 加 `.sqm` 等于放弃回滚——旧构建打不开新版本的库，启动即崩。底座不该以这个代价换一张表。
3. JSON 文件不碰 FTS / `INSERT OR REPLACE` / 触发器那组不变量；调度记录条数有限
   （上限 500），没有 SQLite 才能解决的查询需求。

**可信落库口径**（`UserScheduleStore.kt:129` `persistLocked`）：0600（tmp 与 target 都设，
rename 不继承源权限）→ `FileOutputStream` 写字节 → `channel.force(true)` fsync →
`Files.move(..., REPLACE_EXISTING, ATOMIC_MOVE)`（不支持时退回非原子 move 但不吞错）→
**任何一步失败都抛 `IllegalStateException`，不 `runCatching` 吞掉**。这与 `SettingsStore`
那套 `runCatching { writeText }` 的「写失败当没发生」有意不同。文件不存在 = 空表；
文件损坏/schemaVersion 不认/重复 id = **整份拒读并抛异常**，不静默当空（静默当空会让用户
以为任务还在，实际全没了）。

## 4. 触发机制与 fail-closed

`UserScheduleRunner`（`UserScheduleRunner.kt:20`）：

- **`autoFireEnabled` 默认 `false`**（影子阶段）。`tick()` 在关闭时连计算都不做，
  直接返回空列表——宿主就算周期调用也不会派单。UI 下一批才把它接到「启用自动触发」。
- `runScheduleNow(id)`（`:30`）是**显式可判定入口**，不受自动开关影响，供测试/下一批 UI：
  依次判存在 → 启用 → 合法 cron → 合法 missedFire → 目标字段非空 → 派单；
  结果用 `ScheduleRunResult` 密封类型返回（`Ran` / `NotFound` / `Disabled` / `BadCron` /
  `BadPolicy` / `InvalidTarget` / `TargetMissing` / `FireFailed` / `Skipped`），
  不抛异常给 UI 猜。
- `ControlPlaneBotFirePort`（`:121`）在派单前判三件事：插件已注册、状态 online、
  在 `botTaskPluginIds` 白名单内。任一条不满足返回 `TargetMissing`——白名单那道尤其关键：
  不先拦住就会变成「派单返回成功、IM 侧什么都没有」的静默丢失。
- `tick()` 打开后按 `nextRunAt <= now` 判到点；错过窗口按 `MissedFirePolicies`：
  `RUN_ONCE` 只补一次、余数记 `missedRuns`；`SKIP` 只推进 `nextRunAt` 并记 `Skipped`，
  不冒充跑过。派单失败不推进 `lastRunAt/nextRunAt`，下次扫描可重试。

## 5. 真跑与反向读数

命令（工作树内）：

```
./gradlew :agentNode:test --tests 'com.kapp.tenon.agent.schedule.*'
./gradlew :desktopApp:test --tests 'com.kapp.tenon.desktop.botbridge.BotImProductionSeamTest'
```

**真跑**（复用 bot-im 已接生产夹具，不伪造 fire port）：
`BotImProductionSeamTest.scheduledRunNowDispatchesThroughTheRealBotSeamAndWritesOneMessage`
真拉起 `examples/plugins/ping-bot` → `runScheduleNow("scheduled-1")` →
`ControlPlaneBotFirePort` → `executePluginTask` → `onBotTaskEvents` → 桥 → 真 MessageStore。
读数：`seenConvIds == [conversationId]`、事件含 Card + Finished、
`Outcome.Written`、`stored.text == "echo scheduled hello"`、`senderId` 走 bot 身份单一来源、
线程内**恰好一条** `bot-msg-`、零 `agent-ev-`。测试 stdout 实测：
`[bot-seam][schedule][positive] runNow wrote=bot-msg-b797d02a606cd081e79ca6ba90ee046441fb2486b7f02c2a5fec55723f9dc6b4`。

**反向注入**：

- `BotImProductionSeamTest.scheduledRunNowIsFailClosedOnDisabledMissingTargetBadCronAndDuplicateId`：
  停用任务 → `Disabled` 且接缝零调用；不存在的 bot id → `TargetMissing` 且接缝零调用；
  坏 cron / 重复 id 在写入边界 `IllegalArgumentException`，文件里不留半条。
- `UserScheduleCoreTest`：`* * * *` / 六字段 / 分钟 60 / 步长 0 / 月份名 / 降序区间逐条被拒；
  新 store 实例从磁盘读回证明不是内存假绿；tmp 无残片、文件权限位恰为 `OWNER_READ|OWNER_WRITE`；
  损坏文件与野 schemaVersion 抛异常；默认关时 `tick()` 零派单，显式打开后只派一次；
  `RUN_ONCE` 三个错过窗口补一余二、`SKIP` 零补跑。实测结果：19 条 `schedule.*` 测试全绿
  （含既有 `CronExpressionTest`），8 条 seam 测试全绿。

**反向验证有效性**：把 `runScheduleNow` 的 cron 校验拿掉，BadCron 用例立刻变红；
把 `autoFireEnabled` 默认改成 true，默认关用例立刻变红。这两条不是摆设断言。

## 6. 诚实边界

- **没有 UI**：本批不提供界面，也不把 runner 接进 `DesktopMinimalHosting`（那份装配的
  公开口径仍是「定时任务不在这里」）。下一批 UI 调用 `plane.userScheduleRunner(store)`
  即可，`runScheduleNow` 已经可判定。
- **默认不自动触发**：`tick()` 无人调用且开关默认关；没有常驻扫描协程，没有新执行器。
  「到点自动跑」要等下一批显式打开开关并挂在宿主节拍上。
- **没有真机证据**：真跑证据来自桌面 JVM 夹具 + 真 ping-bot + 真 MessageStore，不是手机真机。
- **存储不是 SQLDelight**：schema 版本与 FTS 不变量本批零改动；JSON 文件上限 500 条。
- **失败重试语义**：派单失败不推进 nextRunAt，打开自动开关后每次 tick 都会再试；
  影子阶段不引入退避/熔断，避免把「重试」做成第二套编排。
- **`/v1/bot/hook/dispatch` 不是本底座依赖的路径**：它是 CLI 的 E2E 指挥口；bot-im 投影
  只发生在插件派单那条 `executePluginTask` 上。本底座没有改这条路由。

## 7. 门禁与全量测试的诚实读数

- 门禁清单（AGENTS §1 全量，`--continue`）**全绿**；`orchestratorCutoverGate` 按既有设计
  诚实 SKIP（守卫对象整体不存在，不是通过，需人签字决定退役或改指向），本批未动它。
- `python3 tools/unused-imports.py --check` 与 `python3 tools/check-design-palette.py --css-vars` 全绿。
- 全量八条测试串行（`--max-workers=1`）中所有与本批相关的模块均绿
  （`:agentNode:test` 的 `schedule.*` 19 条、`:desktopApp:test` 的 seam 8 条）。
  **三条与本批无关的失败如实记录，没有刷基线、没有放宽断言**：
  1. `:core:jvmTest` 的 `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`：
     `UnsatisfiedLinkError: libluciola_uniffi.dylib`（本机原生库未落到该 worktree 的加载路径）。
  2. `:agentNode:test` 的 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：
     期望 UNKNOWN 实得 AUTHENTICATED（依赖本机有没有 agy 登录态）。在干净 main worktree 上单跑同样红。
  3. `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：
     指认 `desktopApp/build.gradle.kts` 里的移除敏感性用例已钝。在干净 main worktree 上单跑同样红；
     本批未改这个文件，也没有为让它变绿而改量具。
  这三条都不是本批引入，也没有因本批改动而变绿或变红；留作既有欠债/环境前置。
