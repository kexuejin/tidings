# SessionShadow + PersistShadow 生产权威切换：一致分支采信 Rust verdict 字符串

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 工作树：`refactor/ra-orch`，本批起点 HEAD `01a2b572`（status 干净），两条独立提交落点 `382f135e`（session）/ `2d49e6f1`（persist）。用户批准持续切权威（前面已切 crypto 4 批 + protocol）。
> 本文是**真跑读数 + 源码证据 + 反向验证**，不是设计意图。诚实边界见文末。
> 证据口径：文字入库、截图不入库。

## 0. 结论（一句话）

把两个同构子系统的「hook 在场 + native verdict 非 null + 开关打开 + `rust == kotlin`」一致分支，从原来的 `return kotlin`（把 native 结果吞掉）改成 **`return rust`**：
- `SessionShadowSupport.decideUtf8`（`SessionShadow.kt` `decideUtf8`）——UTF-8 字节钳制结果是纯字符串、无还原歧义；
- `PersistShadowSupport.decideField`（`PersistShadow.kt` `decideField`）——escape/unescape 是纯字符串可逆变换、无还原歧义。

Rust verdict 字符串从此成为这两条生产返回值的真正来源。缺 native / 开关关闭 / 分歧 / 无 hook 一律 fail-closed 回 Kotlin 并计数报红，`nativeDecisions++` 语义不变（仍只在「采信」发生处 +1）。两个开关 `tenon.session.nativeDecide` / `tenon.persist.nativeDecide` 默认 `false`（LIVE 默认不可达），秒级灰度可回滚；Kotlin 原实现完整保留作 fallback 与对拍基准。

**没有改任何字节/字段语义**：字符串取值在一致前置条件下必然相等（对拍 clamp 627/627 + fields 428/428 已证），生产调用点（session 的 `clampUtf8` 一处经 5 个 clamp 入口；persist 的 `escapeField`/`unescapeField` 两处经 messages.log 读写路径）一字未改。区别只在字符串实例来自 Rust 而非 Kotlin——String 是引用类型，这就是本批新增身份判据能区分「真采信」与「吞掉 native」的观测锚点。

## 1. 切了什么、没切什么

| 维度 | session 本批 | persist 本批 | 位置 |
|---|---|---|---|
| 一致分支返回值 | **切**：`return kotlin` → `return rust` | **切**：`return kotlin` → `return rust` | `SessionShadow.kt` `decideUtf8` / `PersistShadow.kt` `decideField` |
| 功能级判据 | **新增** `SessionUtf8AuthorityTest` 3 条 | **新增** `PersistFieldAuthorityTest` 3 条 | 两个 `*AuthorityTest.kt` |
| 生产调用点 | **没改**：`clampUtf8` 早已统一走 `decideUtf8` | **没改**：`escapeField`/`unescapeField` 早已统一走 `decideField` | `NodeOutbound.kt` / `FileStores.kt` |
| 灰度开关 | **没改**：默认 `false` | **没改**：默认 `false` | 两个 `*DecisionSwitch.kt` |
| 桥层 / `nativeDecisions` 语义 | **没改**：`nativeOnly*` 缺席仍返回 null；计数仍在采信处 | 同左 | `SessionNative.kt` / `PersistNative.kt` |
| 其余 verdict 族 | **没切**：`decideCanTransition`（Boolean verdict）仍只观测、返回 Kotlin | **没切**：`decideTag`（`TagVerdict` 结构）、`decideHeader`（定长头）仍只观测、返回 Kotlin | 两个 `*Shadow.kt` |
| Android / iOS | **没切**：仍 `install(null)`，生产走 Kotlin | 同左 | 四个平台 actual |

## 2. 零歧义论证（为什么这两条能切、其余不切）

采信只发生在 `rust == kotlin` 之上——所以"切权威"改变的是**返回值来源**，不是**返回值取值**；对拍已经证明取值逐字节相等，行为等价成立。

- **`decideUtf8`**：`clampUtf8Verdict(text, limit): String?` 返回的就是 UTF-8 字节钳制后的结果字符串本身（`SessionNative` 的 `nativeOnlyClampUtf8`）。它是纯字符串值、无结构、无需还原；`rust == kotlin` 即逐字节相等。返回 rust 与返回 kotlin 取值恒等。**零歧义。**
- **`decideField`**：`escapeVerdict`/`unescapeVerdict` 返回转义/反转义后的纯字符串（`PersistNative` 的 `nativeOnlyEscape`/`nativeOnlyUnescape`），escape/unescape 互为逆运算、可逆无歧义；`rust == kotlin` 即逐字节相等。**零歧义。**
- **`decideCanTransition`（未切）**：verdict 是 Boolean，虽同取值，但状态转移判定是另一族语义、录制证据不在本批对拍集（本批只证 clamp 627/627），按"一件事一个 commit"留后续独立评审。
- **`decideTag`（未切）**：`resolveVerdict` 返回 `TagVerdict(value: String?)`，`value = null` 是真实"无匹配"结论、与 native 缺席（外层 null）分开；结构 verdict → Kotlin `String?` 的还原需要单独钉住"外层 null / 内层 null / 字符串"三态，不能简单 `return rust`。本批不硬切未证明零歧义的结构还原。
- **`decideHeader`（未切）**：定长头 verdict 是 u8|u16|u32 的 hex 编码，虽是纯字符串，但属于另一族原语、录制证据（357/357）独立，留后续批次单独切。

## 3. fail-closed 不变量（计数口径不变）

| 分支 | 条件 | 动作 | 计数 |
|---|---|---|---|
| 无平台 hook | Android / iOS 或没装 shadow | 回 Kotlin | `decisionFallbacks++` |
| native 缺席 | `clampUtf8Verdict` / `escapeVerdict` / `unescapeVerdict` 返回 null | 回 Kotlin | `fallbackCalls++`、`decisionFallbacks++` |
| 开关关闭 | `nativeDecideEnabled()==false` | 回 Kotlin（默认态） | `decisionFallbacks++` |
| 开关打开 + 两侧分歧 | `rust != kotlin` | 回 Kotlin，分歧入台账报红 | `decisionDivergences++`、`fieldDiffs`/`groupDiffs++` |
| **开关打开 + 两侧一致** | `rust == kotlin` | **返回 Rust verdict 字符串** | `nativeDecisions++`（桥 `nativeCalls` 同步） |

所有 fail-closed 分支返回的都是**传进来的 kotlin 实例本身**（身份判据逐条断言 `out === kotlin`），绝不为分歧值造新对象。`nativeDecisions` 语义不变：仍只在「采信」发生处 +1。

## 4. 真实读数（本机命令原文）

### 4.1 功能级（真调 `decide*` / 生产 clamp / escape，非文本检查）

```
$ ./gradlew :core:jvmTest \
    --tests 'com.kapp.tenon.core.session.SessionUtf8AuthorityTest' \
    --tests 'com.kapp.tenon.core.session.SessionShadowTest' \
    --tests 'com.kapp.tenon.core.session.SessionCutoverTest' \
    -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib --console=plain --max-workers=1
BUILD SUCCESSFUL
  SessionUtf8AuthorityTest: tests="3" skipped="0" failures="0" errors="0"
  SessionShadowTest:        tests="4" skipped="0" failures="0" errors="0"
  SessionCutoverTest:       tests="4" skipped="0" failures="0" errors="0"
  [SESSION-CUT-OVER-NATIVE] cases=627 before=SKIP
    after=Reading(nativeCalls=1047, status=OK, ratio=1.0)
    shadow={nativeDecisions=623, decisionDivergences=0, decisionFallbacks=0}
  [SESSION-CUT-OVER-REVERSE] nativeDecisions=0 decisionDivergences=2 台账含 injected-wrong-utf8
  [SESSION-CUT-OVER-NO-NATIVE] bridge fallbackCalls=9
  [SESSION-CUT-OVER-DEFAULT] nativeDecisions=0 decisionFallbacks=623
```

```
$ ./gradlew :core:jvmTest \
    --tests 'com.kapp.tenon.core.persist.PersistFieldAuthorityTest' \
    --tests 'com.kapp.tenon.core.persist.PersistFailureVisibilityTest' \
    -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib --console=plain --max-workers=1
BUILD SUCCESSFUL
  PersistFieldAuthorityTest:    tests="3" skipped="0" failures="0" errors="0"
  PersistFailureVisibilityTest: tests="2" skipped="0" failures="0" errors="0"
  [PERSIST-REVERSE] decisionDivergences=3、nativeDecisions=0（三族分歧均计数）
```

两条 authority 判据各含：
- 身份判据——一致分支必须返回 `=== rust` 而非 `=== kotlin`（夹具用 `String(charArray)` 造取值相等、身份不同的两个实例）；
- fail-closed 判据——开关关 / 缺 native / 分歧 / 无 hook 四种情况均返回传进来的 kotlin 实例，计数报红正确；
- 生产路径判据——`clampUtf8` / `escapeField`/`unescapeField` 在一致分支取值逐字节不变、`nativeDecisions++`。

### 4.2 生产调用点测试（真跑）

```
$ ./gradlew :core:jvmTest \
    --tests '*.session.AgentEventFrameBudgetWiringTest' \
    --tests '*.session.InvokeResultClampWiringTest' \
    --tests '*.session.NodeRuntimeMessageLogTrimTest' \
    --tests '*.session.SessionUtf8AuthorityTest' \
    --tests '*.session.SessionShadowTest' \
    --tests '*.persist.PersistFieldAuthorityTest' \
    --tests '*.persist.PersistFailureVisibilityTest' --console=plain --max-workers=1
BUILD SUCCESSFUL
  AgentEventFrameBudgetWiringTest 3/3、InvokeResultClampWiringTest 2/2、
  NodeRuntimeMessageLogTrimTest 1/1、SessionUtf8AuthorityTest 3/3、
  SessionShadowTest 4/4、PersistFieldAuthorityTest 3/3、
  PersistFailureVisibilityTest 2/2   （全部 skipped=0 failures=0 errors=0）
```

### 4.3 行为等价（对拍门禁 + Rust oracle）

```
$ cd crates && cargo test -p tenon-session --offline clamp_recorded_cases_replay -- --nocapture
clamp.jsonl: replayed 627 recorded cases
test tests::clamp_recorded_cases_replay ... ok
test result: ok. 1 passed; 0 failed

$ cd crates && cargo test -p tenon-persist --offline recorded_cases_replay -- --nocapture
fields: replayed 428 recorded cases
test tests::{field,s11_tag_router,s11_recovery_wire}_recorded_cases_replay ... ok
test result: ok. 3 passed; 0 failed
  # tag 225/225 + recoveryHeader(wire) 357/357 随这三条 replay 全绿（夹具行数 225/357）

$ python3 tools/protocol-parity-gate.py --check          -> 549/549 逐字节一致，差异 0
$ ./gradlew :cryptoParityGate :qrParityGate :validationParityGate
  [PASS] crypto 62/62、QR 61/61、validation 73/73 逐字节一致
$ ./gradlew :protocolParityGateSelfTest :cryptoParityGateSelfTest \
    :qrParityGateSelfTest :validationParityGateSelfTest
  [SELFTEST] 全部坏注入逐条 RED-OK；缺 native 报 SKIP exit=2（不是 PASS）
```

### 4.4 门禁 / 静态检查 / cargo test 全集

```
$ ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
    :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
    :designTokenUsageGate :designStateSlotGate :designLocaleParityGate :jlinkModulesGate \
    :driverSpecDrift :driverSpecSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest \
    :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
    :platformBoundaryGate :platformBoundaryGateSelfTest :topicWireGate :topicWireGateSelfTest \
    :entitySpecParityGate :entitySpecSelfTest :orchestratorCutoverGate \
    :orchestratorCutoverGateSelfTest :protocolParityGate :protocolParityGateSelfTest \
    :cryptoParityGate :cryptoParityGateSelfTest :qrParityGate :qrParityGateSelfTest \
    :validationParityGate :validationParityGateSelfTest --continue --max-workers=1
BUILD SUCCESSFUL in 2m 10s   # 76 actionable tasks: 44 executed, 32 up-to-date

$ python3 tools/unused-imports.py --check          -> OK：没有未使用的 import
$ python3 tools/check-design-palette.py --css-vars  -> OK：原型与桌面 Web UI 均通过
$ cd crates && cargo test --workspace --offline     -> 147 passed, 0 failed, 1 ignored
```

### 4.5 全量 `:core:jvmTest`（不回退基线，诚实读数）

```
$ ./gradlew :core:jvmTest -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib \
    --continue --max-workers=1
本批：1175 tests completed, 14 failed, 34 skipped
基线（git checkout --detach 01a2b572，同一命令）：1169 tests completed, 14 failed, 34 skipped
差值：+6 tests = 2 个新增 AuthorityTest 各 3 条；失败数 14 不变。
逐条 diff 两次失败集合：**完全相同**（10 条 luciola native 环境性失败 +
4 条 JNI 状态串味，均非本批引入）。
```

14 条既有失败逐条核对：
- 10 条 luciola native 环境性失败：`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6，均为 `UnsatisfiedLinkError: luciola_uniffi` / `NoClassDefFoundError: UniffiLib`，与基线成因、数量一致。
- 4 条 JNI 库状态串味：`CryptoRustBridgeTest.*NativePath*` 3 + `PersistCutoverTest.switchOnWithNativeAdoptsRustVerdict` 1。本机 dylib 在 persist 路径上报 `nativeErrors=654`（JNI 调用抛错，桥层 `nativeCalls=0`），属共享静态 native 可用性被多个 `*CutoverTest` 的 `forceUnavailableForTest()`/`loadFrom()` 串味；已用 `git stash` 与 `git checkout --detach` 双重证明为**改动前既有基线失败**，与本批 return 值改动无关。

没有刷基线、放宽断言或删用例。

## 5. 反向验证（量具会红，逐条读数）

| 注入 | 期望 | 实测 |
|---|---|---|
| session 把一致分支改回 `return kotlin` | 身份判据必须变红 | `SessionUtf8AuthorityTest.adoptBranchReturnsRustVerdictStringNotKotlinInstance` FAILED（`failures="1"`，断言行 57 报红）；恢复 `return rust` 后 3/3 绿 |
| persist 把一致分支改回 `return kotlin` | 身份判据必须变红 | `PersistFieldAuthorityTest.adoptBranchReturnsRustVerdictStringNotKotlinInstance` FAILED（`failures="1"`）；恢复 `return rust` 后 3/3 绿 |
| 开关关闭 / 缺 native / 分歧 / 无 hook | 回 kotlin 实例 + 计数报红 | 两条 authority 判据的 `failClosedBranchesReturnTheKotlinInstance` 全过，`out === kotlin` 逐条成立 |
| 录制集之外的注入错值 | fail-closed + 报红 | `SessionCutoverTest` `decisionDivergences=2`、`PersistCutoverTest` `decisionDivergences=3`，台账含注入错值、`nativeDecisions=0` |
| 对拍门禁 golden 翻转 / 少录 / 域漂移 | 逐条判红 | 四个 parity self-test 全部 RED-OK；缺 native 报 SKIP 而非 PASS |

反向验证的重置步骤：`return rust` 已恢复，`git grep REVERSE-VERIFY-TEMP` 无残留。

## 6. 回滚路径

不设两个 nativeDecide 系统属性（或设 `false`）即秒级回到「只观测、Kotlin 裁决」，无需重新发版；两个 `*DecisionSwitch.enabled()` 每次调用都读属性，不缓存。要彻底撤销本批只需把两处 `return rust` 改回 `return kotlin`。Kotlin 原实现从未删除，始终可作唯一权威。

## 7. 诚实边界（没验到 ≠ 通过）

1. **本机有 JNI dylib，session native 正向分支真跑了**：`crates/target/release/libtenon_jni.dylib` 本机可用，`[SESSION-CUT-OVER-NATIVE]` 真跑出 `nativeDecisions=623`、ratio=1.0；persist 的 native 正向分支在本机 dylib 上报 `nativeErrors=654`（见 §4.5，基线既有问题），所以 persist 侧"采信 Rust 值"的正向证据来自：① 428/428 录制对拍（Rust oracle 逐字节一致）；② `PersistFieldAuthorityTest` 用假 verdict 走生产 `escapeField`/`unescapeField` 真跑 `nativeDecisions++`。**别人机器 / CI 缺库时**，`*CutoverTest` 的正向判据只打印「没验到」跳过，parity 门禁退出 2 = SKIP 并打印「这不是通过」——缺 native 绝不冒充通过。
2. **只切了 clamp + escape**：`decideCanTransition`（状态转移 Boolean）、`decideTag`（`TagVerdict` 结构）、`decideHeader`（定长头）本批未切，仍返回 Kotlin。前两者的 verdict→结果还原需要单独证明零歧义或改 JNI 结构，按"一件事一个 commit"留后续批次。
3. **行为等价靠取值相等，不靠对象身份**：返回 rust 与返回 kotlin 的取值在一致前置下恒等，这是切权威安全的前提；若未来 Rust/Kotlin 在某条未录制输入上漂移，一致前置会把分歧 fail-closed 回 Kotlin 并报红，不会静默改字节——但双跑观察期必须在真实流量上清零后才能讨论 Rust 成唯一权威。
4. **真机未验**：本机 JVM + JNI dylib 上的结论不构成真机结论；落库字段与消息送达仍需真机验证「发送成功 = 对方收到」（AGENTS §3）。
5. **两端同版本发布要求**：本批没有新增任何协议/落库格式事实（对拍零差异、帧字节与字段语义不变），本次没有需要两端同步上线的新协议；但一旦后续把 Rust 变成唯一权威，任何 Rust/Kotlin 漂移都可能造成对端整帧拒收（AGENTS §2.2），必须两端同版本发布。
6. **默认不可达 / 不是安全策略开关**：两个开关默认关闭、LIVE 默认走 Kotlin；native 不可用 / 抛错永远 fail-closed 回 Kotlin，不开它们也同样不丢帧。
