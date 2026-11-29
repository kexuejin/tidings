# task-63 · 阶段1 靶子2/3：clamp 族 + FileStores 切生产裁决

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/ra-orch`，基线 `529174a5`（HEAD 已同步主线）。
> 依据：`docs/plans/CORE-CONSOLIDATION-ROADMAP.md` 阶段1 靶子2+3、task-59 对拍门禁证据
> `protocol-parity-gate.md`、task-60 切裁决模式证据 `protocol-cutover.md`、S3/S11 录制证据
> `2026-11-20-s3-session-persist-rust.md` / `2026-11-20-s11-kotlin-backend-exit.md`。
> 证据口径：文字入库、截图不入库；没验到 ≠ 通过。

## 0. 结论（一句话）

按 task-60 已跑通的模式，把两组**已有录制对拍证据**的纯判定从 shadow 观测切到生产裁决：
Rust 只做准入门槛/采信计数/分歧报红，**生产返回值永远是 Kotlin 的**，帧字节、日志字段
与路由结论零变化。灰度开关默认关闭（LIVE 默认不可达），缺 native 或 Rust 错值一律
fail-closed 回 Kotlin。Kotlin 原实现完整保留作 fallback，不追求归零，也没有改任何
协议事实/落盘格式，因此无两端同版本发布要求。

两个独立单元、两个 commit：
- `62cd9481` feat(session-cutover)：靶子2 clamp 族 + agent-run 状态判定
- `5c4977b6` feat(persist-cutover)：靶子3 字段转义 + 标签路由 + 恢复包定长头

## 1. 切了什么、没切什么

| 单元 | 切的生产入口 | 裁决实现 | 灰度开关（默认 false） | 没切 |
|---|---|---|---|---|
| 靶子2 | `NodeOutbound.clampUtf8`（原语一处覆盖 clampGroupText / clampDirectText / clampInvokeResultFields / clampAgentEventBody / clampStreamChunkText）+ `canTransitionAgentRun` | `SessionRustBridge` → `SessionNative` JNI（clampUtf8 / canTransition） | `tenon.session.nativeDecide` / `TENON_SESSION_NATIVE_DECIDE` | Kotlin 钳制原语与 `AgentRunStates` 词表原样保留；clampGroupText/DirectText 的原 shadow 观测行保留（既有 shadow 台账不回退） |
| 靶子3 | `FileStores.escapeField` / `unescapeField`、`PeerTagRouter.resolve`、`RecoveryBundle.buildHeader` | 新建 `PersistRustBridge` → `PersistNative` JNI（escapeField / unescapeField / resolveTag / encodeHeader，算法在 `tenon-persist` crate） | `tenon.persist.nativeDecide` / `TENON_PERSIST_NATIVE_DECIDE` | `decodeHeader` 无 Kotlin 生产调用方，仅录制 replay；FTS 真库/`.sq`/`.sqm` 未动；android/ios 暂不装 shadow |

`NativeExecutionRatioGauge` 从两条桥扩展到三条（protocol / session / persist），判据4 的读数覆盖本轮两族。

没有新增协议键、没改白名单/取值域/帧预算、没动 golden vectors、没改发送/接收/
队列重放三处上限、没改日志行格式与恢复包头部字节序。

## 2. fail-closed 不变量

每条 `decide*` 的返回值**永远**是传进来的 Kotlin 值，这是"切换不改变任何字节语义"的
不变量，不是抽样侥幸：

| 分支 | 条件 | 动作 | 计数 |
|---|---|---|---|
| 无平台 hook | android/ios 或没装 shadow | 返回 Kotlin | `decisionFallbacks++` |
| native 缺席 | `nativeOnly*` 返回 null（native 未加载/抛错） | 返回 Kotlin，**不静默丢数据** | `fallbackCalls++`、`decisionFallbacks++` |
| 开关关闭 | `nativeDecideEnabled()==false` | 返回 Kotlin（默认态） | `decisionFallbacks++` |
| 开关打开 + 两侧一致 | Rust verdict == Kotlin verdict | 返回 Kotlin（采信 Rust 的准入门槛） | `nativeDecisions++`（桥 `nativeCalls` 同步上升） |
| 开关打开 + 两侧分歧 | Rust verdict != Kotlin verdict | **fail-closed 返回 Kotlin**，分歧入台账（对拍报红） | `decisionDivergences++` |

标签路由专门区分了两种"null"：native 缺席用**外层 null** 表达（回退），JNI 返回的
null 是"无匹配"的真实结论（可采信）——两者混判会把"没验到"当成"没有候选"，正是
AGENTS §2.7-3 要防的假绿。

JNI 桥的 `call()` 回退路径直调不经裁决的原语（`clampUtf8Kotlin` / `escapeFieldRaw` 等），
避免"桥 fallback → 生产裁决 → 又调桥"的计数回环；这些 `call()` 只被量具与测试使用，
生产调用一律走 `decide*` 入口。既有 `NativeExecutionRatioGaugeTest` 的精确计数断言
**未放宽、未改用例**。

## 3. 真实读数（本机命令原文）

### driver（切前承重墙，重跑确认不是 SKIP）

```
$ (cd crates && cargo test -p tenon-session -p tenon-persist --offline -- --nocapture)
clamp.jsonl: replayed 627 recorded cases
fields: replayed 428 recorded cases
test result: ok. 5 passed; 0 failed   # session crate（含 clamp replay + 状态域/转移守卫）
test result: ok. 5 passed; 0 failed   # persist crate（含 fields replay + s11 tag 225 / wire 357 断言）

$ python3 tools/protocol-parity-gate.py --check
[PARITY] 逐条比对 549 条 Kotlin / 549 条 Rust，差异 0 项
[protocol-parity-gate] PASS (exit=0)
```

`protocolParityGate` 只覆盖协议族，**不覆盖 clamp/FileStores**——按任务要求没有拿它
冒充这两个单元的验证：改用 S3/S11 的 record 证据 + 本轮新写的两个功能级对拍测试
（`SessionCutoverTest` / `PersistCutoverTest`），逐条重放三份夹具共 1637 条录制输入。

### gate（切后门禁全集）

```
$ ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
    :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
    :designTokenUsageGate :designStateSlotGate :designLocaleParityGate :jlinkModulesGate \
    :driverSpecDrift :driverSpecSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest \
    :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
    :platformBoundaryGate :platformBoundaryGateSelfTest :topicWireGate :topicWireGateSelfTest \
    :entitySpecParityGate :entitySpecSelfTest :orchestratorCutoverGate \
    :orchestratorCutoverGateSelfTest :protocolParityGate :protocolParityGateSelfTest \
    --continue --max-workers=1 --console=plain
BUILD SUCCESSFUL in 1m 57s

$ python3 tools/unused-imports.py --check
OK：没有未使用的 import。

$ python3 tools/check-design-palette.py --css-vars
OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过

$ (cd crates && cargo test --workspace --offline)
全部 test result: ok，0 failed（含新增 persist JNI 导出编译）

$ ./gradlew :core:compileKotlinIosArm64 :core:compileKotlinIosSimulatorArm64 :core:compileAndroidMain
BUILD SUCCESSFUL in 20s   # 新增 expect/actual 三端齐
```

`designSpecDrift` 在本工作树未注册，门禁按实际注册项跑，没有拿"不存在的任务"冒充通过。

### decision（功能级：真调生产入口，不是文本检查）

命令（两族同一形态，native 库为本轮新构建的 `libtenon_jni.dylib`，含 persist JNI 导出）：

```
$ ./gradlew :core:jvmTest --tests 'com.kapp.tenon.core.session.SessionCutoverTest' \
    -Dtenon.rust.lib=<libtenon_jni.dylib> --rerun-tasks --console=plain --max-workers=1
tests="4" skipped="0" failures="0" errors="0"

[CUT-OVER-DEFAULT] stats={groupDiffs=0, directDiffs=0, nativeCalls=0, fallbackCalls=1047,
  nativeDecisions=0, decisionDivergences=0, decisionFallbacks=623}
  -> 默认关闭：627 条录制输入生产结论全对，native 采信 0，Kotlin 回退 623（4 条 null 输入不入判定）

[CUT-OVER-NATIVE] cases=627 before=Reading(nativeCalls=0, fallbackCalls=0, nativeErrors=0,
  status=SKIP, ratio=null) after=Reading(nativeCalls=1047, fallbackCalls=0, nativeErrors=0,
  status=OK, ratio=1.0)
  shadow={nativeCalls=1047, nativeDecisions=623, decisionDivergences=0, decisionFallbacks=0}
  -> 开关打开 + native 可用：native 调用 0→1047，占比 SKIP→1.0，录制输入零分歧

[CUT-OVER-REVERSE] result=short session shadow diffs=1 nativeCalls=3
  nativeDecisions=0 decisionDivergences=2 decisionFallbacks=0
  -> 注入 Rust 错值：生产仍返回 Kotlin 的 "short"/true，分歧计数 2，台账含错值

[CUT-OVER-NO-NATIVE] result=short bridge={nativeCalls=0, nativeErrors=0, fallbackCalls=9}
  -> 开关打开但 native 不可用：回退 Kotlin 有计数，不丢帧

$ ./gradlew :core:jvmTest --tests 'com.kapp.tenon.core.persist.PersistCutoverTest' \
    -Dtenon.rust.lib=<libtenon_jni.dylib> --rerun-tasks --console=plain --max-workers=1
tests="4" skipped="0" failures="0" errors="0"

[PERSIST-CUT-OVER-DEFAULT] cases=1010 stats={fieldDiffs=0, tagDiffs=0, headerDiffs=0,
  nativeCalls=0, fallbackCalls=654, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=654}
  -> 默认关闭：428+225+357 共 1010 条录制输入生产结论全对

[PERSIST-CUT-OVER-NATIVE] cases=1010 before=Reading(status=SKIP, ratio=null)
  after=Reading(nativeCalls=654, fallbackCalls=0, nativeErrors=0, status=OK, ratio=1.0)
  shadow={nativeDecisions=654, decisionDivergences=0, decisionFallbacks=0}
  -> 开关打开 + native 可用：654 次采信（653 条 fields/tag + 1 次 header），零分歧；
     357 条 wire 里的 decodeHeader 没有生产调用方，不计采信（诚实边界见 §6）

[PERSIST-CUT-OVER-REVERSE] result=a\tb diffs=3 nativeCalls=3
  nativeDecisions=0 decisionDivergences=3 decisionFallbacks=0
  -> 三族错值注入：生产转义/路由仍是 Kotlin 值，分歧计数 3

[PERSIST-CUT-OVER-NO-NATIVE] cases=1010 bridge={nativeCalls=0, nativeErrors=0, fallbackCalls=653}
  -> 缺 native：回退 Kotlin 有计数，1010 条结论全对
```

既有相关测试同步绿：SessionShadowTest 4/4、NativeExecutionRatioGaugeTest 5/5、
GroupTextClampTest / DirectTextClampTest / InvokeResultFieldClampTest、AgentStateWordsTest
4/4、persist 全族（FileStoresTest 25/25、RecoveryBundleTest 13/13、PeerTagRouterTest 4/4 等）。

### merge（不回退基线）

```
$ ./gradlew :core:jvmTest -Dtenon.rust.lib=<libtenon_jni.dylib> --continue --rerun-tasks --max-workers=1
1120 tests completed, 10 failed, 34 skipped
> Task :core:jvmTest FAILED
```

10 条失败逐条核对全是本机缺 luciola native 的环境性失败，与 task-59/60 记录的基线
成因与数量一致，不是本任务引入：

- `DeviceTrustPolicyStoreTest` 4 条：`UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'`；
- `SecretlessPairingAdmissionTest` 6 条：同因。

两个新增 `CutoverTest` 各 4/4 绿（`failures="0" errors="0"`），**没有冒充实测全绿**。

## 4. 反向验证（量具会红，逐条读数）

| 注入 | 期望 | 实测 |
|---|---|---|
| session 注入 Rust clamp/状态错值 | 生产回退 + 报红 | `result=short`、`decisionDivergences=2`、台账含 `injected-wrong-utf8` |
| persist 注入三族错值 | 生产回退 + 报红 | `result=a\tb`、`decisionDivergences=3`、台账含 `injected-wrong-escape`/`-header` |
| 损坏生产 `escapeFieldRaw`（临时注入 `return raw`） | 功能级对拍测试变红 | `PersistCutoverTest` 4 条中 3 条 FAILED；恢复后全绿 |
| 损坏生产 `clampUtf8Kotlin`（临时注入 Int.MIN_VALUE 错值） | 功能级对拍测试变红 | `SessionCutoverTest` default 判据 FAILED；恢复后全绿 |
| 默认开关不打开 | Kotlin 裁决 | nativeDecisions=0、decisionFallbacks>0（两族） |
| 开关打开但 native 不可用 | Kotlin 回退 + 计数 | bridge fallbackCalls=9 / 653，生产结论不变 |
| 缺 native 的功能级判据 2 | SKIP 不是 PASS | 打印「没验到…这不是通过」后返回，不冒充通过 |

两个临时损坏注入都已用文件备份原样恢复，`git status` 干净、无残留。

## 5. 分层审计轨迹（失败能定位哪关）

| 层 | 做了什么 | 读数 / 落点 | 失败时会怎样 |
|---|---|---|---|
| driver | 切前重跑 session 627 + persist 428/225/357 录制 replay，确认不是 SKIP | §3 driver | replay 红或缺 native 时**不切**，保留 shadow 现状 |
| gate | 切后重跑 29 项门禁全集 + Python 检查 + protocolParity 549/549 + cargo workspace + 三端编译 | §3 gate | 任一红：不提交，按任务名定位；cargo/三端编译红 persist 桥就没接稳 |
| decision | 真调 clampUtf8 / escapeField / PeerTagRouter.resolve / buildHeader 的八条功能判据 + 双向注入 | §3 decision / §4 | divergences 非零 = fail-closed 生效但不允许进入双跑清零阶段；错值被采信 = 关开关 |
| merge | 全量 `:core:jvmTest`、既有相关测试、两条独立提交 | §3 merge + 提交记录 | 10 条 luciola native 失败如实标注；新增用例红则不合并 |

回滚路径：不设对应开关（或设 false）即秒级回到 Kotlin 裁决，无需重新发版；
两个 `*DecisionSwitch.enabled()` 每次调用都读属性，不缓存。

## 6. 诚实边界（没验到 ≠ 通过）

1. **只切了这两族**。重编码、会话/编排/存储状态机、FTS 真库、传输层都没动；
   Kotlin 原实现完整保留作 fallback，本任务不追求 Kotlin 归零。
2. **decodeHeader 没有 Kotlin 生产调用方**：`RecoveryBundle.openBundle` 直接按
   `BytesIn` 解析头部（u16 version / u8 kdfId / u32 iterations）。定长头裁决只覆盖
   `encodeHeader` 原语（u8(a)|u16(b)|u32(c) 的同参 hex），落盘字节序未变；
   decodeHeader 的 165 条录制由 Rust crate replay + 本测试的 Kotlin oracle 对拍覆盖，
   不构成生产裁决采信。这是本单元最窄的一处，别拿 654 次采信当成"357 条 wire 全切"。
3. **PeerTagRouter 的在线态从比较器内多次调用改为一次取齐快照**。`isOnline` 是纯读
   可达性缓存，无副作用，两侧用同一份快照判定；但**调用次数变了**，任何依赖
   `isOnline` 被调用 N 次的外部观察都不在本结论内。
4. **双跑观察期仍待人工**：`decisionDivergences` 必须在真实流量上清零且跑够事件量，
   才允许讨论"把 Rust 变成唯一权威 / Kotlin 退场"。本机只跑录制输入与合成注入，
   未录制组合靠台账继续盯（task-60 已抓到一条录制集之外的 TCP oversize 差异形态）。
5. **真机未验**：消息送达需对端 ACK / 真机验证"发送成功 = 对方收到"；字段转义的
   落盘/读回、标签路由的跨节点派单、恢复包的真机导入都没跑。本机只证明 JVM +
   `libtenon_jni.dylib` 上的行为，不构成真机结论。
6. **缺 native 是 SKIP 不是通过**：本机 cargo 与 JNI dylib 恰好可用，两条判据 2 才真跑了；
   别人机器/CI 缺库时功能级判据 2 只打印"没验到"跳过，不构成通过。
7. **默认不可达**：两个开关默认关闭、LIVE 默认走 Kotlin；开关只表达"是否采信 Rust
   判定"，不是安全策略开关——不开也同样 fail-closed 不丢帧。
8. **没有协议事实变化 ⇒ 无两端同版本发布要求**：627/428/225/357 录制输入零差异、
   落盘与帧字节语义不变；但一旦后续把 Rust 变成唯一权威，任何 Rust/Kotlin 漂移都会
   变成对端整帧拒收（AGENTS §2.2），必须两端同版本发布。
