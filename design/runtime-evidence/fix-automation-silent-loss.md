# 第三轮 review P0-1：自动化静默丢失修复证据

工作树：`refactor/ra-orch`，基线 HEAD `46dd5979`（与 main 同步，未新建 worktree、未合并 main）。
来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §1 P0-1（主 agent 已逐行核实成立）。
本批只改这条修复链 + 对拍测试 + 本文档；不动 bot 身份、wire key、判据层 Rust、生产 decider
与其它 P1。

## 1. 根因链（修复前，行号取 review 所指基线）

| 段 | 位置 | 事实 |
|---|---|---|
| 触发口 | `UserScheduleRunner.kt:46-52` | `runScheduleNow` 只看 `fire.fire()` 返回 `Dispatched` 就 `saveRunState` + 报 `Ran`；`:133-147` 的 fire port 只检查 `executePluginTask` 的 sessionId 非空。 |
| 结论被吞 | `ControlPlanePluginGateway.kt:475-478` | `onBotTaskEvents(convId, events)` 被 `runCatching{}` 包住；回调是 Unit，桥的 `Outcome.Rejected` 无处可回；`:489` 照旧 `return finished`。 |
| 宿主只打印 | `DesktopMinimalHosting.kt:206-212` | 对 `Rejected` 只 `println`，不向上传递。 |
| 桥确实拒收 | `BotMessageBridge.kt:76-89,102-149` | card 数≠1 / 版本不符 / 交互域外 / 字段缺失 / 正文空 / 幂等键缺失都 `Rejected`，**一条都不写**。 |
| 用户可见后果 | — | ping-bot 注入 fault ⇒ 插件 emit finished ⇒ UI「已派发：finished」、IM 零消息、运行态推进（下次不补跑）。 |
| 附带缺陷 | `AutomationSchedulesScreen.kt:343-401` | convId 是纯手填文本框，不校验会话存在 ⇒ 填错字符写进幽灵会话。 |

这是 AGENTS §3 的「发送侧一切正常、接收侧什么都没有」，并多了一层**运行态把假成功固化**：
下一次不再补跑。测试缺口是 `BotImProductionSeamTest` 只有 happy path 与桥层反向，没有一条
把「桥拒绝」对拍到「`runScheduleNow` 必须非 Ran」。

## 2. 方案评估：选 typed 结论回传 + 可选回传口，不改 `executePluginTask` 返回形状

评估过三条路，取最小且不会假绿的一条：

1. **改 `executePluginTask` 的返回 `Triple(sessionId, status, error)`**：把桥拒收塞进
   `status="error"` / `error=reason`。**否决**：`/v1/plugin/task` 的插件可见契约会变；
   既有 `BotImProductionSeamTest.badCardThroughSeamWritesNothing` / `missingFieldsThroughSeamWritesNothing`
   明确断言坏卡仍返回 HTTP 200 + finished（桥 fail-closed 是宿主侧的事），改了就是既有测试回退。
2. **改 `executePluginTask` 返回类型为 data class**：波及 HTTP 路由 `:309`、
   `HostLoadGuardTest:60`、fire port 三处解构，且对外 API 形状变了，超出「一条修复链」的最小面。
3. **采用（本批）**：`onBotTaskEvents` 从 Unit 回调改为返回 typed `BotTaskProjection`，
   `executePluginTask` 加一个**可选** `onProjection` 回传口，把结论原样报给调用方。
   - `BotTaskProjection` 住在 agentNode（`agentNode/.../agent/BotTaskProjection.kt`），
     `Written` / `Rejected(reason)` / `NotRequested` 三态；控制面不反向依赖 bot-im。
   - 不接回传口的调用方（HTTP 路由）行为逐字不变；接了的派单口能 fail-closed。
   - 装配点逐个同步，没有编译不过或假绿：`ControlPlane.kt`、`ControlPlanePluginGateway.kt`、
     `DesktopMinimalHosting.kt`、`BotImProductionSeamTest.kt`；`executePluginTask` 的另两个
     调用点（HTTP `:309`、`HostLoadGuardTest:60`）因参数有默认值零改动。

## 3. 修复接缝（修复后）

| 接缝 | 位置 | 行为 |
|---|---|---|
| 结论类型 | `BotTaskProjection.kt:10-22` | 三态；`Rejected` 带原始理由。 |
| 回调签名 | `ControlPlane.kt:203-204` | `onBotTaskEvents` 返回 `BotTaskProjection`；默认 no-op 回 `NotRequested`（不冒充成功）。 |
| 执行点不吞 | `ControlPlanePluginGateway.kt:371` 新增 `onProjection`；`:485-495` | 收齐事件后调桥并拿回结论；回调抛异常也映射成 `Rejected`，**不再 `runCatching` 丢弃**；`onProjection?.invoke(projection)` 原样上报。 |
| 派单口判定 | `UserScheduleRunner.kt:141-146` / `:153-166` | 先用 `plane.triggerTargetConvKnown` 验 convId（未接线也拒）；拿到结论后只有 `Written` 才 `Dispatched`，`Rejected`/`NotRequested` 一律 `Failed(理由)`。runner 的 `saveRunState` 本就只在 `Dispatched` 分支调用 ⇒ 拒收时运行态不推进、下次补跑。 |
| 生产装配 | `DesktopMinimalHosting.kt:210-231` | 接上 `triggerTargetConvKnown`（按域层 state 的群台账 / 摘要 / 在库消息 / 已知对端判定），桥 `Rejected` 时回 `BotTaskProjection.Rejected(reason)`，`Written` 回 `Written`。 |
| 夹具装配 | `BotImProductionSeamTest.kt:148-158` | 同形接线，判据只认 `conversationId`；保留 `seenOutcomes` 观测点做对拍。 |

## 4. 对拍测试与反向读数

走**真** `executePluginTask → onBotTaskEvents → BotMessageBridge → 真 relay.db`，复用 ping-bot
夹具；不是 fake fire port。fault 用现有的 `TENON_BOT_FAULT=missing-field`
（取值来自 `examples/plugins/ping-bot/README.md`；任务书里的 `version-missing-field` 在真夹具里
不存在，用真实存在的注入值代替）。

- 新测试 A `BotImProductionSeamTest.kt:261`
  `bridgeRejectedCardMakesRunScheduleNowFireFailedWithoutAdvancingRunState`：
  桥拒收 ⇒ 结果必须是 `FireFailed` 且理由含 `missing spec fields`；`lastRunAt` / `nextRunAt` /
  `missedRuns` 全部原地不动；IM 会话零消息；对拍 `seenOutcomes` 里桥确实 `Rejected`。
- 新测试 B `BotImProductionSeamTest.kt:293`
  `unknownConvIdMakesRunScheduleNowTargetMissingWithoutFiring`：不存在 convId ⇒
  `TargetMissing`，派单接缝一次都不走、不产生幽灵会话消息、运行态不推进。
- happy path 保留：`scheduledRunNowDispatchesThroughTheRealBotSeamAndWritesOneMessage`（`:223`）
  仍断言真写出一条 `bot-msg-`、文本到达、senderId 走 bot 单一来源。

**读数（同一工作树、同一命令，逐段真实执行）：**

| 阶段 | 命令 / 读数 |
|---|---|
| ① 先补测试、未修代码（红） | `:desktopApp:test --tests BotImProductionSeamTest.<A/B>` ⇒ 2 tests completed, 2 failed。XML：`Expected ...FireFailed, actual ...Ran`；`Expected ...TargetMissing, actual ...Ran`。正是「UI 已派发」的假成功。 |
| ② 修代码后（绿） | 同一命令 ⇒ `BUILD SUCCESSFUL`；整类 10 tests / 0 failures / 0 skipped（含 happy path）。 |
| ③ 反向钉 A：把修复回退成「只看 sessionId 就报 Ran」 | 只改 `UserScheduleRunner` 的判定回旧行为 ⇒ A 红（`AssertionError at ...:268`，实际仍 `Ran`）；随即恢复。 |
| ④ 反向钉 B：撤掉 convId 校验 | 只删 fire 口的存在性检查 ⇒ B 红（`AssertionError at ...:302`）；随即恢复。 |
| ⑤ 恢复后复跑 | 整类再次 10/10 绿；工作树内无 `REVERSE-CHECK` 残留（`grep` 为 0）。 |

正向断言断言的是**能区分对错**的量：运行态三个字段与写入前逐项相等、会话消息表为空、
桥 outcome 类型与理由文本；不是「没抛异常」这种不可区分信号。

## 5. 验证矩阵

```
./gradlew :agentNode:test :desktopApp:test :composeApp:jvmTest \
  :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
  :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
  :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :brainContractGate :brainContractGateSelfTest \
  :botContractGate :botContractGateSelfTest \
  :pluginPortInvokeGate :pluginPortInvokeGateSelfTest \
  :pluginWriteScopeGate :pluginWriteScopeGateSelfTest \
  :pluginAdapterGate :pluginAdapterGateSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  :platformBoundaryGate :platformBoundaryGateSelfTest \
  :topicWireGate :topicWireGateSelfTest \
  :entitySpecParityGate :entitySpecSelfTest \
  :orchestratorCutoverGate :orchestratorCutoverGateSelfTest --continue
```

- **门禁：32 项全部绿**（含各 SelfTest 反向注入）；`:orchestratorCutoverGate` 按设计 SKIP
  并明确打印「这不是通过，需用户签字决定退役或改指向」，不是假绿。
- `:composeApp:jvmTest` 绿。
- `BotImProductionSeamTest` 10/10 绿（见上）。
- `:desktopApp:test` 202 tests / 1 failed；`:agentNode:test` 711 tests / 1 failed / 1 skipped。
  两条失败都是**预先声明的基线红**，与本改动无关：
  - `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：
    失败点是 `desktopApp/build.gradle.kts:351` 的 `project.rootDir.resolve(` 移除后判据仍绿——
    本批未改任何构建脚本。
  - `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：
    `expected:<UNKNOWN> but was:<AUTHENTICATED>`——依赖本机 `agy` 登录态，本批未碰驱动探测。
- `./gradlew :desktopApp:verifyLuciolaNative`：`VERDICT= MATCH`（85 项 checksum，contract 29）；
  但 `:core` 的「依赖真引擎」用例因未设置 `TENON_LUCIOLA_NATIVE` 而跳过（跳过不是失败）。
  这三条环境相关读数据实保留，不刷基线、不掩盖。

## 6. 诚实边界

- **两端同版本**：本批不涉及协议帧/白名单增删，bot 桥的契约版本仍以
  `bot-contract-spec.json` 唯一真源为准；没有引入跨版本兼容层，也没有单端上线。
- **无真机**：全部结论来自 JVM 真跑（真 python ping-bot 子进程 → 真 ExternalPluginDriver →
  真控制面 → 真桥 → 真消息 Store）与源码守卫；未在手机/桌面真机上验证 UI 读数。
- **HTTP 派单口未改**：`/v1/plugin/task` 仍不读投影结论、坏卡仍回 200+finished（既有契约与
  既有测试）。本批修的是**自动化派单口/runScheduleNow 的运行态**——那条链上结论已不再被吞。
  把 HTTP 面也改为向插件报告桥拒收属于另一件事，未在本批做。
- **接线副作用如实**：生产 `triggerTargetConvKnown` 过去从未接线（null ⇒ 含 triggers 的清单
  一律拒绝注册）。本批为 convId 校验把它接上域层判据，因此插件 trigger 注册也从「一律拒」
  变成「按同一会话存在性判据拒」；仍 fail-closed，未放宽为「不认识也放行」。
- **fault 注入值**：任务书写 `version-missing-field`，真夹具只提供 `version-mismatch` /
  `missing-field` 等；本批采用真实存在的 `missing-field`，断言的是「桥拒收」这一共同后果，
  不是某个特定 fault 名。
