# task-60 · 协议校验族 shadow → 生产裁决（第一次真正切生产）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/ra-orch`，工作树基线 `fdaa14ea`。
> 依据：`docs/plans/PHASE1-TARGET1-EXECUTION.md` §3 步骤 B/C、AGENTS §2.2 / §2.7-3 / §3、
> task-59 承重墙证据 `protocol-parity-gate.md`。证据口径：文字入库、截图不入库。

## 0. 结论（一句话）

把协议**解码裁决位**从 shadow-only 切到生产：显式开关 `tenon.protocol.nativeDecide`
**默认关闭**（生产仍由 Kotlin 裁决，LIVE 默认不可达）；打开后 Rust 裁决成为生产的
准入门槛，但**生产返回值永远是 Kotlin 的 `DecodeResult`**——Rust 只做三件事：
① 双跑差异入台账；② 结论一致时记为一次采信；③ 结论不一致或缺 native 时
**fail-closed 回 Kotlin 并把分歧报红**。因此帧字节语义零变化（对拍 549/549 已证），
Kotlin Codec 原实现完整保留作 fallback，本任务不追求 Kotlin 归零。

**没有改任何协议事实**：没加键、没改白名单/取值域/帧预算、没动 golden vectors、
没改发送/接收/队列重放三处上限。

## 1. 切了什么、没切什么

| 维度 | 本任务 | 位置 |
|---|---|---|
| 生产解码裁决入口 | 切：`parseAndDecode` 两条返回路径统一走 `CodecShadowSupport.decideAndObserve` | `CodecWire.kt` |
| 裁决开关 | 新增：`tenon.protocol.nativeDecide` / `TENON_PROTOCOL_NATIVE_DECIDE`，默认 `false` | `ProtocolDecisionSwitch.kt` |
| 平台接入 | JVM 桥加 `nativeDecideEnabled()`；native 调用仍走 `nativeOnly*`（缺席返回 null，不回退 Kotlin 由调用方负责） | `CodecShadowPlatform.jvm.kt` |
| 计数 | 新增 `nativeDecisions` / `decisionDivergences` / `decisionFallbacks`，并入 `stats()`/`report()` | `CodecShadow.kt` |
| 重编码 | **没切**：`observeReencode` 仍只观测。让 Rust 的编码字节成为线上字节是另一个独立变更 | `CodecShadow.kt` |
| Android / iOS | **没切**：仍 `install(null)`，生产走 Kotlin | 两个平台 actual |
| Kotlin Codec | **没删**：原实现是永不缺席的 fallback | `Codec.kt` / `CodecWire.kt` |

## 2. 为什么这样切才安全（fail-closed 不变量）

`decideAndObserve(text, limit, kotlinResult)` 的返回值**永远是传进来的 kotlinResult**。
这是「切换不改变任何帧语义」的不变量，而不是一次抽样侥幸：

| 分支 | 条件 | 动作 | 计数 |
|---|---|---|---|
| 无平台 hook | Android/iOS 或没装 shadow | 返回 Kotlin | `decisionFallbacks++` |
| native 缺席 | `hook.decodeVerdict` 返回 null（native 未加载/抛错） | 返回 Kotlin，**不静默丢帧** | `fallbackCalls++`、`decisionFallbacks++` |
| 开关关闭 | `nativeDecideEnabled()==false` | 返回 Kotlin（默认态） | `decisionFallbacks++` |
| 开关打开 + 两侧一致 | Rust verdict == Kotlin verdict | 返回 Kotlin（语义一致，采信 Rust 的准入门槛） | `nativeDecisions++`（桥 `nativeCalls` 同步上升） |
| 开关打开 + 两侧分歧 | Rust verdict != Kotlin verdict | **fail-closed 返回 Kotlin**，分歧入台账（对拍报红），绝不采信错值 | `decisionDivergences++`、`decodeDiffs++` |

native 不可用/抛错在 `ProtocolRustBridge.nativeOnly*` 里返回 null、分别记
`fallbackCalls` / `nativeErrors`；调用方绝不拿 null 当裁决。`NativeExecutionRatioGauge`
读这类计数，因此 native 占比可以从 `SKIP`（零样本）升到 `OK`（真跑在 native 上）。

## 3. 真实读数（本机命令原文）

### driver（切前承重墙，重跑确认不是 SKIP）

```
$ python3 tools/protocol-parity-gate.py --check
[INPUT] golden=46 ack=459 boundary=15
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 549 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 549 条 Kotlin / 549 条 Rust，差异 0 项
[PASS] 录制输入上 Kotlin 权威与 Rust 实现逐条一致；未录制输入不在此结论内
[protocol-parity-gate] PASS (exit=0)

$ python3 tools/protocol-parity-gate.py --self-test
[SELFTEST] 权威基线 549 条
[SELFTEST] 完成：0 条注入未被判红         # 12/12 条坏注入逐条报红
```

切后再跑同一对门禁，读数不变（549/549 PASS；12/12 RED-OK）——
证明切裁决没有让对拍量具变钝，也没有让 Rust/Kotlin 在录制输入上漂移。

### gate（切后门禁全集）

```
$ ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
    :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
    :designTokenUsageGate :designStateSlotGate :designLocaleParityGate :jlinkModulesGate \
    :driverSpecSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest \
    :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
    :platformBoundaryGate :platformBoundaryGateSelfTest :topicWireGate :topicWireGateSelfTest \
    :entitySpecParityGate :entitySpecSelfTest :orchestratorCutoverGate \
    :orchestratorCutoverGateSelfTest :protocolParityGate :protocolParityGateSelfTest \
    --continue --max-workers=1 --console=plain
BUILD SUCCESSFUL in 1m 47s

$ python3 tools/unused-imports.py --check
OK：没有未使用的 import。

$ python3 tools/check-design-palette.py --css-vars
OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过

$ (cd crates && cargo check --workspace --offline)
Finished `dev` profile [unoptimized + debuginfo] target(s) in 7.74s
```

`designSpecDrift` 在本工作树未注册（与 §1 清单的语义一致，门禁全集按实际注册项跑），
没有拿「不存在的任务」冒充通过。

### decision（功能级：真调 `Codec.decodeTcp`，不是文本检查）

```
$ ./gradlew :core:jvmTest --tests 'com.kapp.tenon.core.protocol.ProtocolCutoverTest' \
    -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib --console=plain --max-workers=1
BUILD SUCCESSFUL        # 4 tests, 0 failed

[CUT-OVER-DEFAULT] result=ok:known stats={decodeDiffs=0, reencodeDiffs=0, nativeCalls=0,
  fallbackCalls=1, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=1}
  -> 默认开关关闭：native 裁决计数为 0，生产由 Kotlin 解码出信封

[CUT-OVER-NATIVE] before=Reading(nativeCalls=0, fallbackCalls=0, nativeErrors=0,
  status=SKIP, ratio=null, detail=SKIP (not a pass): native library not loaded or no native execution samples; ratio not verified)
  after=Reading(nativeCalls=44, fallbackCalls=0, nativeErrors=0, status=OK, ratio=1.0,
  detail=OK: native execution ratio 1.0)
  shadow={decodeDiffs=0, reencodeDiffs=0, nativeCalls=44, fallbackCalls=0,
  nativeDecisions=44, decisionDivergences=0, decisionFallbacks=0}
  -> 开关打开 + native 可用：生产真采信 Rust（nativeDecisions=44），
     NativeExecutionRatioGauge ratio 从 SKIP 升到 1.0，录制配对上零分歧

[CUT-OVER-REVERSE] result=ok:known shadow diffs=1 (decode=1, reencode=0) nativeCalls=1
  fallbackCalls=0 nativeDecisions=0 decisionDivergences=1 decisionFallbacks=0
  decode kotlin=ok:known rust=reject:injected-wrong
  -> 反向注入 Rust 错值：生产 fail-closed 仍返回 ok:known，分歧计数=1 且台账报出错值

[CUT-OVER-NO-NATIVE] result=ok:known bridge={nativeCalls=0, nativeErrors=0, fallbackCalls=1}
  -> 开关打开但 native 不可用：回退 Kotlin 有计数，不丢帧

既有相关测试同步绿：CodecShadowTest / ProtocolRustBridgeTest / NativeExecutionRatioGaugeTest。
```

### merge（不回退基线）

```
$ ./gradlew :core:jvmTest -Dtenon.rust.lib=<libtenon_jni.dylib> --continue --max-workers=1
1112 tests completed, 10 failed, 34 skipped
> Task :core:jvmTest FAILED
```

10 条失败**逐条核对**全是本机缺 luciola native 的环境性失败，与 task-59 记录的
基线成因与数量一致，不是本任务引入：

- `DeviceTrustPolicyStoreTest` 4 条：`UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` /
  `NoClassDefFoundError: Could not initialize class uniffi.luciola_uniffi.UniffiLib`；
- `SecretlessPairingAdmissionTest` 6 条：同因。

新增 `ProtocolCutoverTest` 4/4 绿（`tests="4" skipped="0" failures="0" errors="0"`），
「没冒充实测全绿」，仅这 10 条如实标注。

扩大到 AGENTS §1 的八模块套件（`:core:jvmTest :app:jvmTest :cli:test :agent-contract:test
:orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test
:desktopApp:test --continue --max-workers=1`）后，除上述 10 条还有两条与本任务无关的失败：

- `agentNode:test` `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：
  `expected:<UNKNOWN> but was:<AUTHENTICATED>` —— 本机 `agy` CLI 处于已认证态的环境性读数；
- `desktopApp:test` `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：
  「`desktopApp/build.gradle.kts` 第 352 行的 `project.rootDir.resolve(` 拿掉之后判据仍绿 ——
  它没被真正检查」—— 针对我没碰过的构建脚本源码守卫的量具缺口。

**已用 `git stash -u` 把本任务改动整体移开后重跑这两条，基线同样红**：
`:agentNode:test :desktopApp:test` 在 stash 态仍是 `BUILD FAILED`、同一条
`LuciolaNativeDirResolutionTest` 失败。`git stash pop` 已恢复全部改动。
因此这两条是工作树既有失败，不是切裁决引入，也没有为它们改基线或放宽断言。

## 4. 反向验证（量具会红，逐条读数）

| 注入 | 期望 | 实测 |
|---|---|---|
| 生产裁决层注入 Rust 错值 `reject:injected-wrong` | 生产回退 + 报红 | `result=ok:known`、`decisionDivergences=1`、台账含 `rust=reject:injected-wrong` |
| 默认开关不打开 | Kotlin 裁决 | `nativeCalls=0`、`nativeDecisions=0`、`decisionFallbacks=1` |
| 开关打开但 native 不可用 | Kotlin 回退 + 计数 | `fallbackCalls=1`、`result=ok:known` |
| 对拍门禁 golden 结论翻转 `msg-text` | `--check` 报红 | `exit=1`，`kotlin='ok:known' rust='reject:injected-divergence'` |
| 对拍门禁缺 native | SKIP 不是 PASS | `exit=2` 打印「这不是通过」；`--require-artifact` 升 `exit=1` |

**未录制组合的真发现（诚实记录）**：把 `neg-oversize`（5165 字节信封）按 TCP 预算
（`decodeTcp`）喂进去时，Rust `decode_verdict` 回 `reject:oversize`，Kotlin
`decodeTcp` 回 `reject:bad-payload:msg`——这是一条**对拍 549 条录制集之外**的组合。
fail-closed 设计正确保留了 Kotlin 结论并把差异记进台账（这就是双跑要抓的东西），
因此没有兼容性事故；但它说明「549/549 一致」不等于「Rust 与 Kotlin 完全等价」。
本次**没有**为掩盖它去改实现、改夹具或放宽断言。

## 5. 分层审计轨迹（失败能定位哪关）

| 层 | 做了什么 | 读数 / 落点 | 失败时会怎样 |
|---|---|---|---|
| driver | 切前重跑 `--check`（549/549）+ `--self-test`（12/12 RED），确认不是 SKIP | §3 driver | SKIP 或缺 native 时**不切**，保留 shadow 现状 |
| gate | 切后重跑对拍门禁 + 27 项门禁全集 + Python 检查 + cargo workspace | §3 gate | 任一红：不提交，按任务名定位；`protocolParityGate` 红 = 有帧语义漂移，立即回滚 |
| decision | 真调 `Codec.decodeTcp` 的四条功能判据 + 反向注入 | §3 decision / §4 | 分歧计数非零 = fail-closed 生效但不允许进入双跑清零阶段；错值被采信 = 切回开关 |
| merge | 全量 `:core:jvmTest`、相关测试、git 提交 | §3 merge + 提交记录 | 10 条 luciola native 失败如实标注；新增用例红则不合并 |

回滚路径：不设 `tenon.protocol.nativeDecide`（或设 `false`）即秒级回到 Kotlin 裁决，
无需重新发版；`ProtocolDecisionSwitch.enabled()` 每次调用都读属性，不缓存。

## 6. 诚实边界（没验到 ≠ 通过）

1. **只切了协议校验族的解码裁决**。重编码仍 shadow-only，会话/编排/存储层没动；
   Kotlin Codec 原实现保留作 fallback，本任务不追求 Kotlin 归零。
2. **双跑观察期仍待人工**：`decisionDivergences` 必须在真实流量上清零且跑够事件量，
   才允许讨论「把 Rust 变成唯一权威 / Kotlin 退场」。本机只跑了录制输入与合成注入，
   未录制的消息族（share / screen / quest-sync / recovery / stream 等）与字段组合靠台账继续盯。
3. **真机未验**：消息送达需对端 ACK / 真机验证「发送成功 = 对方收到」。本机只证明
   本机 JVM + `libtenon_jni.dylib` 上的行为，不构成真机结论。
4. **两端同版本发布要求**：本切换**没有**新增任何协议事实（对拍 549/549 零差异、
   帧字节语义不变），因此本次没有需要两端同步上线的新协议；但一旦后续把 Rust 变成
   唯一权威，任何 Rust/Kotlin 漂移都会变成对端整帧拒收（AGENTS §2.2），必须两端同版本发布。
5. **缺 native 是 SKIP 不是通过**：本机 cargo 与 JNI dylib 恰好可用，判据 2 才真跑了；
   别人机器/CI 缺库时 `ProtocolCutoverTest` 判据 2 只打印「没验到」跳过，
   `protocolParityGate` 退出 2 = SKIP 并打印「这不是通过」，CI 用
   `-PprotocolParity.requireArtifact=true` 把 SKIP 升为红。
6. **默认不可达**：开关默认关闭、LIVE 默认走 Kotlin，对齐 `orchestratorCutoverGate`
   的纪律；开关只表达「是否采信 Rust 裁决」，不是安全策略开关——不开它也同样
   fail-closed 不丢帧。
