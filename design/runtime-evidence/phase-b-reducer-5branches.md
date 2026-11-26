# 阶段 B 第一步：ticket-reducer 五分支决策（真实读数）

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`）。本文只记事实与边界，
推断处显式标注。判据的位置用**符号名**引用，行号会随重构腐坏。

## 0. 结论

`decideJson(state_json, event_json)` 的纯 reducer 从三分支扩为五分支：

| 分支 | 输入判据（生产原 Kotlin） | reducer 输出 effect | new_state |
|---|---|---|---|
| abort | `active != null && AbortSignals.matches(prompt)` | `AbortWorker` + `Terminal` | stage=`aborted`, rev+1 |
| blocked 唤醒 | `active.stage == "blocked" && active.onFollowUp != null` | `ResumeBlockedWorker` | stage=`working`, rev+1 |
| steer | `active.stage == "working" && stripMentions(prompt).isNotBlank()` | `SteerWorker` | rev+1, steering_used=true |
| cognitive 研讨 | `!explicitMention && cognitiveFlowClassify(prompt) == 0` | `StartDiscussion` | `null`（不建工单、不改状态） |
| new | 其余 | `StartWorker` | stage=`proposed`, rev=1 |

判据顺序与 `handlePrompt` 原实现逐字一致：abort → blocked → steer → cognitive → new。
`ResumeBlockedWorker` 的 `text` 是**原文**（原 Kotlin 把 `prompt` 直接交 `onFollowUp`，
不像 steer 那样先去 @）；因此没有把它伪装成 `SteerWorker`——那是另一种副作用。

## 1. 两个新分支的源码事实

- blocked 唤醒（`DesktopWorkerOrchestrator.handlePrompt`）：`active.stage == "blocked"` 且
  `active.onFollowUp != null` 时，置 `stage="working"`、`rev.incrementAndGet()`、发
  `publishTicketCard(state="working", banner="Resumed: processing follow-up", percent=50)`、
  `handler.invoke(prompt)` 并 return。无 handler 则**不唤醒**，继续往下分诊。
- cognitive 研讨（同函数）：`explicitMention = groupId != null && mentionedAgentKey != null`；
  `!explicitMention && RelayRustBridge.cognitiveFlowClassify(prompt) == 0` 时
  `scope.launch { runDiscussion(...) }` 并 return，**不建工单**。判据 0=Discuss / 1=Deliver
  与 `CognitiveFlow.Intent` 声明序一致，且已从 Kotlin 单独迁 Rust（cognitive-flow crate）。

认知判据**不**由 ticket-reducer 自己调用：宿主先算好 `cognitiveIntent`，与
`hasFollowUpHandler`、`explicitMention` 一起塞进 `event_json`，reducer 只读字段。
这样避免 crate 间循环依赖，`decideJson(String, String): String` 的签名与
`tenon-jni` 的 JNI 符号均未变。

## 2. rust-anything 闭环（真实读数）

最小干净副本仓 `/private/tmp/ra-ticket-reducer`，`JAVA_OPTS="-Xmx6g -Xms512m"`。
先改副本 `TicketReducer.kt`，`inputs.jsonl` 从 43 条扩到 58 条（新增 15 条显式用例，
用 `--inputs inputs.jsonl --count 0` 录制，不是随机生成）：

- `rust-anything record . --count 0 --inputs inputs.jsonl` → **Recorded 58 cases (0 threw)**
- `rust-anything build <abs crate path>` → 生成 release 动态库（相对路径会报
  `manifest path ./Cargo.toml does not exist`，必须用绝对路径）
- `rust-anything diff <abs crate path>` → **58/58 cases match**
- `rust-anything gate <abs crate path>` → **13 项全 pass**：fmt / clippy / cargo test /
  unsafe（15 处均有 SAFETY 注释）/ lockfile / ported / size（406 行 Rust : 386 行 Kotlin）/
  errors / panics / build / api（exports decideJson）/ behavior（58/58）。

新增 15 条覆盖：blocked+handler / blocked 无 handler / blocked+abort 优先级 /
blocked 压过 cognitive / blocked+显式点名 / Discuss 无状态 / 显式点名覆盖 Discuss /
Deliver / working 非空白 steer 优先 / working 只有 @ 仍 Discuss / working 只有 @+Deliver /
blocked 无 handler+Discuss / aborted+Discuss / 引号与换行转义 / kind 字段不参与判定。

## 3. JVM 判据（真实读数）

- `TicketReducerTest`：**16 个 @Test 全绿**。保留阶段 A 的 **66 组**三分支矩阵，
  另加 **528 组**（6 stage × 11 prompt × 2 handler × 2 intent × 2 mention）五分支矩阵，
  对照函数是逐字复刻生产 `handlePrompt` 判据顺序的 `originalFiveBranch`。
  单点断言：blocked+handler 的原文/ rev / stage；无 handler 落到新工单；Discuss 的
  `new_state=null` 且不产 `StartWorker`；显式点名与 Deliver 的覆盖；abort/steer 优先级。
- `TicketReducerHostBridgeTest`：native 真调 **5 次**（nativeCalls=5, nativeErrors=0,
  fallbackCalls=0），五分支 effect 序列
  `AbortWorker / ResumeBlockedWorker / SteerWorker / StartDiscussion / StartWorker`，
  并与 Kotlin 回退逐条等价。native 库未配置时打印「没验到」并跳过，不冒充通过。
- `ProductionPathRustBridgeTest.handlePromptFiveBranchDecisionIsEquivalentNativeVsFallback`：
  **8 条**生产五分支判据 native vs 回退等价，nativeCalls=8、0 回退、0 错误。
- 全量 `./gradlew :orchestration:test -Dtenon.rust.lib=<tenon-jni release dylib>`：
  **624 tests completed, 0 failures, 1 skipped**，BUILD SUCCESSFUL。

## 4. iOS cinterop（真实读数）

- ticket-reducer 新增 `staticlib` crate type 与 C ABI：`ticket_reducer_decide_json_c` /
  `ticket_reducer_free`（`src/cinterop/ticket_reducer.h` + `src/c_abi.rs`）；与 JVM 的 JNI 入口
  完全独立，不依赖 JNI。
- `rust-interop` 的 `rustCrates` 单一真源加入 `ticket_reducer`，新增
  `nativeInterop/ticket_reducer.def`；17 个 crate 的 iOS sim staticlib 全部链接进测试二进制。
- `TicketReducerIosCinteropTest`：**4 个 @Test，0 skipped / 0 failures**，全部经
  cinterop 符号真调 Rust：blocked 唤醒、Discuss 不建工单、显式点名覆盖 Discuss、
  无 handler 不唤醒。命令：
  `./gradlew :rust-interop:iosSimulatorArm64Test`，BUILD SUCCESSFUL。

## 5. 门禁

`cjkLiteralGate / constructionTraceGate / staleCommentRefGate / domainComposeFreeGate /
commonJvmApiGate / envDependentTestGate / designSpecDrift / designTokenUsageGate /
designStateSlotGate / designLocaleParityGate / jlinkModulesGate / driverSpecDrift /
driverSpecSelfTest / pluginManifestDriverRefGate / pluginManifestSelfTest /
receivePersistenceGate / wcagContrastGate / inputCompletenessGate / stageGateSelfTest /
platformBoundaryGate / platformBoundaryGateSelfTest / topicWireGate / topicWireGateSelfTest /
entitySpecParityGate / entitySpecSelfTest` 全部 BUILD SUCCESSFUL；
`tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` 均 OK。

## 6. 诚实边界

1. **团队派单分支未纳入本次迁移**：`resolveTeamTarget` / `runTeamDispatch` /
   `parseDelegation` 的 plan/stages 依赖 domain 类型、责任链、协程与外部 CLI，且住在
   object 内（analyze 实测 bridgeable=0）。`orchestration-core-port-analysis.md` §2.4/§2.5
   已证实这是不可迁部分；本次仍留 Kotlin，`decidePromptBranch` 对它返回 `OTHER`。
2. **effects 的执行仍在 Kotlin**：reducer 只产出 JSON effect 描述，宿主读 effect 的
   `type` 判分支，副作用仍由 `handlePrompt` 既有 handler（`abortIfRequested` /
   `steerActiveTicket` / `publishTicketCard + onFollowUp` / `runDiscussion`）执行；
   没有把 Rust 的 effects 直接落地。
3. **等价矩阵口径**：对照判据是逐字复刻的**纯判据**（`AbortSignals` + 宿主塞入的
   handler/classify/mention 字段），证明的是「分支选择与 effect 形状一致」，
   不覆盖副作用执行、协程调度、真实外部 CLI 与状态表并发。
4. **认知判据的塞值前提**：宿主必须调 `RelayRustBridge.cognitiveFlowClassify(prompt)`；
   若某调用方省略该字段，reducer 取默认 1=Deliver（不会误触发讨论）。native 不可用时
   桥回退 Kotlin `CognitiveFlow.classify`，判据同源。若将来把 classify 结果塞进
   `event_json` 导致签名变化或无法等价，应回退该分支接入而不是硬凑——本次未发生
   （签名未变，等价矩阵全绿）。
5. **录制覆盖**：58 条均为确定性手工输入；rust-anything 只覆盖录到的行为，未录的
   通配符/极端 unicode 组合不声称已证明。
