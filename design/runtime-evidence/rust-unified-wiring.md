# 统一接入：已迁 Rust 函数在真实生产路径的接入清单与真实读数

> worktree `refactor/ra-orch`（分支基于主线 `033f2b13` + 17 个已迁函数 + 全平台基建）。
> 本轮目标：把「已迁到 Rust 但生产调用点仍走 Kotlin」的函数接进真实生产路径（含失败回退），
> 并用对拍测试证明等价。**没有行为不等价而强接的函数**；差异都在测试里改对了期望或如实标注。

## 0. 结论

- 待核实的 **11 个函数全部确认并接入**（其中 ticket-reducer 的 `decideJson` 原先只在 spike 宿主内被调用、
  **生产 `handlePrompt` 没有调用**，本轮把三分支决策接进了真实分流）。
- 已确认接入、**未重复改动**的 5 个：`eventDeliveryKey` / `shouldForwardAgentEventToGroup` /
  `eventDiagnosticLine` / `agentSenderIdFor` / `dedupeRepeatedSpeech`（`AgentEventForwarder.kt` /
  `ChatCopyFormatter.kt` / `DesktopWorkerOrchestrator.kt:3777`）。
- 全量 `:orchestration:test`（传 native）**616 tests / 0 failures / 1 skipped，BUILD SUCCESSFUL**；
  门禁 23 项全绿；`cargo test --workspace` **100 passed / 0 failed / 1 ignored**；
  `unused-imports` OK。
- 所有 native 调用 `nativeErrors=0` / `fallbackCalls=0`（真过 JNI），未传 native 时回退路径照旧正确。

## 1. 接入清单（file:line，从 Kotlin 原实现切到 Rust 桥）

| # | 函数 | 生产调用点（切换后） | 桥方法 / 降维 |
|---|---|---|---|
| 1 | `CognitiveFlow.classify`（**handlePrompt 分支 5**） | `DesktopWorkerOrchestrator.kt:1053`（文本入口）、`:1245`（invoke 桥） | `cognitiveFlowClassify`，0=Discuss / 1=Deliver |
| 2 | `QuestCliErrorTail.capture` | `DesktopExtension.kt:781` | `questCliErrorTailCapture`（String? 直通） |
| 3 | `QuestCliErrorTail.merge` | `DesktopExtension.kt:788` | `questCliErrorTailMerge`（String? 直通） |
| 4 | `AbortSignals.matches` | `DesktopWorkerOrchestrator.kt:322`（`isAbortSignal`，`handlePrompt`/`followUpIfActive`/invoke 桥共用） | `abortSignalsMatches` |
| 5 | `AbortSignals.isExact` | `DesktopWorkerOrchestrator.kt:325` | `abortSignalsIsExact` |
| 6 | `AbortSignals.stripMentions` | `DesktopWorkerOrchestrator.kt:339` | `abortSignalsStripMentions` |
| 7 | `PatchlessAnswer.verdictOf` | `DesktopWorkerOrchestrator.kt:3533` | `patchlessAnswerVerdictOf`，0=Nudge / 1=Answered |
| 8 | `AutoMergeRiskClassifier.classify` | `AutoMergeGate.kt:46` | `autoMergeRiskClassify`，true=LOW / false=HIGH |
| 9 | `HealReport.bannerOf` | `DesktopWorkerOrchestrator.kt:3604` | `healReportBannerOf`（List→Array 直通） |
| 10 | `workspaceDenialOf` | `DesktopWorkerOrchestrator.kt:3971` | `workspaceDenialOf`，0/1/2 声明序 |
| 11 | `ArtifactTransfer.validateArtifactRelativePath` | `ArtifactTransfer.kt:85`（`authorizePull` 内） | `artifactTransferValidate`，null=Allowed / 原因串=Denied |
| 12 | `QuestAuthWaitDetector.isAuthWaitLine` | `DesktopExtension.kt:770` | `questAuthWaitIsAuthWaitLine` |
| 13 | `DiscoveryScanner.fingerprint` | `DiscoveryScanner.kt:65`（`scan` 聚类） | `discoveryScannerFingerprint` |
| 14 | `ticket-reducer decideJson`（**三分支决策**） | `DesktopWorkerOrchestrator.kt:999`（`handlePrompt` 真实分流，经 `decidePromptBranch`）→ `TicketReducerHost.kt:79` → `:36` | `decideJson`（JSON 字符串进/出，读第一个 effect 的 type 定分支） |

每个桥方法都沿用「native 优先 + 静默回退 Kotlin 原实现」的 `RelayRustBridge.call`，
Kotlin 原实现**保留在函数原地**作为回退（不是删掉）。

## 2. ticket-reducer 接入的核实与边界

- **核实结果**：开工前 `TicketReducerHost.decide`（`RelayRustBridge.decideJson` 的唯一调用者）只在
  `TicketReducerHostBridgeTest` 里被测试调用；`handlePrompt` 的生产路径**没有**调用它 —— 阶段 A
  spike 的 reducer 一直停在测试宿主里。
- **本轮接入**：新增 `decidePromptBranch(activeStage, prompt, convId)`（`TicketReducerHost.kt:79`），
  把「有没有活跃工单 + stage + 用户原文」喂给 `RelayRustBridge.decideJson`，读回第一个 effect 的
  `type` 判 ABORT / STEER / OTHER；`handlePrompt:999` 按裁决分流。
- **副作用语义不变**：abort 仍调 `abortIfRequested`、steer 仍调 `steerActiveTicket`，两者都是既有
  Kotlin 逻辑；**没有执行 Rust 返回的 effects**（spike 边界 `executeEffects` 只解析不落地）。
  Rust 只出「走哪条分支」的决策。
- 判据等价性由 `TicketReducerTest` 的逐字复刻对照 + `ProductionPathRustBridgeTest` 的 7 条三分支
  对拍钉住（含「中止优先于阶段」：`proposed` 阶段 `cancel order` 仍走 ABORT，与原 Kotlin 一致）。

## 3. 真实读数

### 3.1 全量 `:orchestration:test`（传 `tenon.rust.lib`）

```
./gradlew :orchestration:test -Dtenon.rust.lib=<libtenon_jni.dylib> --max-workers=1
→ BUILD SUCCESSFUL
616 tests completed, 1 skipped, 0 failures, 0 errors
```

native 库由 `CARGO_TARGET_DIR=/private/tmp/ra-unified-wiring-target cargo build -p tenon-jni --release`
现编（rustc 1.100.0），产物 `libtenon_jni.dylib` 2,492,352 字节。测试内读取的 native 统计：

```
[ABORT-NATIVE]            stats={nativeCalls=58, nativeErrors=0, fallbackCalls=0} cases=58
[ARTIFACT-TRANSFER-NATIVE]stats={nativeCalls=15, nativeErrors=0, fallbackCalls=0} cases=15
[AUTH-WAIT-NATIVE]        stats={nativeCalls=11, nativeErrors=0, fallbackCalls=0} cases=11
[AUTO-MERGE-NATIVE]       stats={nativeCalls=12, nativeErrors=0, fallbackCalls=0} cases=12
[COGNITIVE-NATIVE]        stats={nativeCalls=25, nativeErrors=0, fallbackCalls=0} cases=25
[DISCOVERY-NATIVE]        stats={nativeCalls=13, nativeErrors=0, fallbackCalls=0} cases=13
[HEAL-REPORT-NATIVE]      stats={nativeCalls=9,  nativeErrors=0, fallbackCalls=0} cases=9
[PATCHLESS-NATIVE]        stats={nativeCalls=15, nativeErrors=0, fallbackCalls=0} cases=15
[QCE-TAIL-NATIVE]         stats={nativeCalls=15, nativeErrors=0, fallbackCalls=0} cases=15
[REDUCER-NATIVE]          stats={nativeCalls=3,  nativeErrors=0, fallbackCalls=0} cases=3
[WORKSPACE-DENIAL-NATIVE] stats={nativeCalls=8,  nativeErrors=0, fallbackCalls=0} cases=8
[UNIFIED-ARTIFACT]        stats={nativeCalls=4,  nativeErrors=0, fallbackCalls=0}
[UNIFIED-AUTO-MERGE]      stats={nativeCalls=3,  nativeErrors=0, fallbackCalls=0}
[UNIFIED-DISCOVERY]       stats={nativeCalls=3,  nativeErrors=0, fallbackCalls=0}
[UNIFIED-REDUCER]         stats={nativeCalls=7,  nativeErrors=0, fallbackCalls=0}
[RELAY-NATIVE-AFTER]      stats={nativeCalls=30, nativeErrors=0, fallbackCalls=0}
```

### 3.2 新增测试

- `ProductionRustWiringGuardTest`：源码级钉 14 个生产调用点都走桥（含 2 处 cognitive 分诊），
  并断言没有残留的旧 Kotlin 直调（落目录只应剩桥调用一处）。
- `ProductionPathRustBridgeTest`：**真调生产函数**（`AutoMergeGate.decide` /
  `ArtifactTransfer.authorizePull` / `DiscoveryScanner.scan` / `decidePromptBranch`），
  同一套输入分别走 native 与 Kotlin 回退，断言结果逐条一致；4 个用例的 native 统计见上。
- 更新 3 个既有源码守卫的字符串（cognitive 两处、patchless 一处）以匹配桥调用，断言语义不变。

### 3.3 门禁与 Rust 测试

```
23 项门禁（cjkLiteral / constructionTrace / staleCommentRef / domainComposeFree /
 commonJvmApi / envDependentTest / designSpecDrift / designTokenUsage /
 designStateSlot / designLocaleParity / jlinkModules / driverSpecDrift+SelfTest /
 pluginManifest* / receivePersistence / wcagContrast / inputCompleteness /
 stageGateSelfTest / platformBoundary* / topicWire* / entitySpec*）
→ BUILD SUCCESSFUL（66 actionable tasks）
python3 tools/unused-imports.py --check → OK
cargo test --workspace → PASSED=100 FAILED=0 IGNORED=1
```

## 4. 诚实边界（没验到 ≠ 通过）

1. **Kotlin 原实现全部保留**在各自文件里作为 native 失败回退 —— 这是刻意的（`RelayRustBridge.call`
   的 fallback 机制）；`RelayRustBridge.kt` 里也仍有对各 Kotlin 原实现的转发声明。切的是**生产调用点**，
   不是删掉 Kotlin 实现。
2. **`TicketReducer.kt` 的 `decideTicket` 内部仍用 Kotlin `AbortSignals`** —— 它是 `decideJson`
   的 Kotlin 回退实现，必须保留 Kotlin 语义；把它改成桥会在 native 不可用时造成无限递归。
3. **native 只在 macOS arm64 的 `libtenon_jni.dylib` 上验过**；Android `.so` 未构建/未跑，iOS 侧本轮
   未新增调用点（各 crate 的 iOS C ABI 已由前序批次验过，但生产 `:iosApp` 未接这些 JNI 符号）。
4. **生产路径行为对拍覆盖 4 个可直接调用的函数**（见 §3.2）；其余由既有 `RustBridgeTest` 差分测试
   + 源码接线守卫 + 带 native 的全量 `orchestration:test`（其中真实调用 `handlePrompt` 等路径的既有
   用例大量运行）共同覆盖，没有逐个写「调 `handlePrompt` 再断言每条判据」的重复用例。
5. **`:desktopApp:test` 有一条与本轮无关的既存失败**：`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
   对**未改动的** `desktopApp/build.gradle.kts:352` 做「移除片段后判据应变红」的自检，实测仍绿。
   该用例只读 `desktopApp/build.gradle.kts` 与 root gradle 脚本（本轮均未改动）；本轮改动的
   `DesktopWorkerOrchestratorTest` 单类跑 `BUILD SUCCESSFUL`。此失败如实记录，不在本轮范围内修。
6. **`0=Discuss / 1=Answered / 0=Nudge` 等 enum→Int 映射是手工约定**，各由单一映射函数
   （`intentAsInt` / `verdictAsInt` / `denialAsInt`）与 25/15/8 条 JVM 对拍钉住，没有独立量具检查声明序。
7. **测试运行方式**：native 用例从 `tenon.rust.lib` 系统属性取库路径；未配置时打印「没验到」并跳过
   断言，回退用例仍跑 Kotlin 原实现 —— 不把「本机有库」当通过条件。
