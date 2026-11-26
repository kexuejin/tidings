# 协议编解码生产权威切换：一致分支采信 Rust verdict（CodecShadow.decideAndObserve）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 工作树：`refactor/ra-orch`，本批起点 HEAD `c43e27d1`（status 干净）。用户批准持续切权威，目标是让 core 逻辑真正在 Rust 生产生效。
> 本文是**真跑读数 + 源码证据 + 反向验证**，不是设计意图。诚实边界见文末。
> 证据口径：文字入库、截图不入库。

## 0. 结论（一句话）

把 `CodecShadowSupport.decideAndObserve` 的「hook 在场 + native verdict 非 null + 开关打开 + `rust == kotlinVerdict`（逐字节一致）」分支，从原来的
`return kotlinResult`（把 native 结果吞掉）改成 **返回由 Rust verdict 严格还原的 `DecodeResult`**。
Rust 的裁决结论（ok / known / reject 与 reason）从此成为生产返回的真正来源；缺 native / 开关关闭 / 分歧 / 未知 verdict 形状一律 fail-closed 回 Kotlin 并报红，纪律不变。
开关 `tenon.protocol.nativeDecide` 默认 `false`（LIVE 默认不可达），秒级灰度可回滚。

**没有改任何协议事实**：没加键、没改白名单 / 取值域 / 帧预算、没动 golden vectors、没碰发送 / 接收 / 队列重放三处上限；
生产调用点（`CodecWire.parseAndDecode` 两条返回）一字未改。对拍 549/549 逐字节一致继续绿。

## 1. 切了什么、没切什么

| 维度 | 本批 | 位置 |
|---|---|---|
| 生产 decode 裁决 | **切**：一致分支由「回传 kotlinResult」改为「返回 Rust verdict 还原的 DecodeResult」 | `CodecShadow.kt` `decideAndObserve` |
| verdict 逆向还原 | **新增**：`restoreVerdict(verdict, kotlinResult)`，`verdictOf` 的严格逆，只认三种已知形状 | `CodecShadow.kt` |
| 功能级判据 | **新增** 7 条：还原正确性、逐字 reason、未知/不匹配形状 fail-closed、Ok/Reject 采信、身份可区分、缺开关/缺 native 不变 | `ProtocolDecodeAuthorityTest.kt` |
| 生产调用点 | **没改**：`parseAndDecode` 早已统一走 `decideAndObserve`，无需接线 | `CodecWire.kt` |
| 开关 | **没改**：`tenon.protocol.nativeDecide` / `TENON_PROTOCOL_NATIVE_DECIDE` 默认 `false` | `ProtocolDecisionSwitch.kt` |
| 桥层 / nativeDecisions 语义 | **没改**：`nativeOnlyDecodeVerdict` 缺席仍返回 null；`nativeDecisions++` 仍在「采信」发生处 | `ProtocolRustBridge.kt` / `CodecShadow.kt` |
| 重编码 `observeReencode` | **没切**：仍只观测。让 Rust 编码字节成为线上字节是另一个独立变更 | `CodecShadow.kt` |
| Android / iOS | **没切**：仍 `install(null)`，生产走 Kotlin | 两个平台 actual |

## 2. verdict → DecodeResult 还原方式（零歧义论证，非 blocker）

`verdictOf`（`CodecShadow.kt`）把 Kotlin 结论压成三种字符串；Rust `decode_verdict`（`crates/protocol/src/lib.rs`）产出**完全同一组**形状。逆向还原如下：

| verdict 形状 | 还原出的 DecodeResult | 歧义分析 |
|---|---|---|
| `ok:known` | `DecodeResult.Ok(kotlinResult.env, known=true)` | known 由 verdict 定；verdict 不携带信封，信封取同一次调用的 `kotlinResult.env`。只有在 `rust == kotlinVerdict` 时才进还原分支，此时 `kotlinResult` 必是同 known 的 `Ok`，**信封唯一**，无歧义。 |
| `ok:unknown` | `DecodeResult.Ok(kotlinResult.env, known=false)` | 同上。 |
| `reject:<reason>` | `DecodeResult.Rejected(reason)` | reason 是 `reject:` 前缀后的**全文**，逐字还原，不解释、不截断。含冒号的 `bad-payload:<type>` 也完整保留（不把冒号当分隔符）。这是从 verdict 字符串本身可完全还原的，不依赖 kotlinResult。 |
| 其它任何形状 | `null`（fail-closed） | 调用方回 Kotlin 并计 `decisionDivergences++` 报红。 |

**为什么不 blocker**：任务书要求「reject reason 无法完整还原即报 blocker」。实测 reject reason 可逐字还原（`reject:` + reason 是双射，冒号只在前缀位置固定，其后全文即 reason）；ok 分支的信封不来自 verdict，但一致性前置条件保证它唯一。还原出的 DecodeResult 与切换前的 `kotlinResult` 取值相等（行为等价），区别只在对象身份——因此既零歧义、又零帧语义变化。

Rust 侧 verdict 全集（源码实证，与 Kotlin `RejectReason` 对齐）：
`ok:known` / `ok:unknown` / `reject:{oversize,bad-json,not-object,version,bad-type,bad-id,bad-from,bad-ts,no-payload,bad-payload:<type>}`。

## 3. fail-closed 不变量（计数口径不变）

| 分支 | 条件 | 动作 | 计数 |
|---|---|---|---|
| 无平台 hook | Android / iOS 或没装 shadow | 回 Kotlin | `decisionFallbacks++` |
| native 缺席 | `decodeVerdict` 返回 null | 回 Kotlin，不静默丢帧 | `fallbackCalls++`、`decisionFallbacks++` |
| 开关关闭 | `nativeDecideEnabled()==false` | 回 Kotlin（默认态） | `decisionFallbacks++` |
| 开关打开 + 两侧分歧 | `rust != kotlinVerdict` | 回 Kotlin，分歧入台账报红 | `decisionDivergences++`、`decodeDiffs++` |
| 未知 verdict 形状 | `restoreVerdict` 返回 null | 回 Kotlin 报红 | `decisionDivergences++` |
| **开关打开 + 两侧一致** | `rust == kotlinVerdict` 且形状可还原 | **返回 Rust verdict 还原的 DecodeResult** | `nativeDecisions++`（桥 `nativeCalls` 同步） |

`nativeDecisions` 语义不变：仍只在「采信」发生处 +1。Kotlin 原 Codec 完整保留作 fallback 与对拍基准。

## 4. 真实读数（本机命令原文）

### 功能级（真调 `Codec` / `decideAndObserve`，非文本检查）

```
$ ./gradlew :core:jvmTest --tests 'com.kapp.tenon.core.protocol.ProtocolDecodeAuthorityTest' \
    --tests 'com.kapp.tenon.core.protocol.ProtocolCutoverTest' \
    --tests 'com.kapp.tenon.core.protocol.CodecShadowTest' \
    -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib --console=plain --max-workers=1
BUILD SUCCESSFUL   # 14 tests, 0 failed
  ProtocolDecodeAuthorityTest: tests="7" skipped="0" failures="0" errors="0"
  ProtocolCutoverTest:        tests="4" skipped="0" failures="0" errors="0"
  CodecShadowTest:            tests="3" skipped="0" failures="0" errors="0"

[CUT-OVER-NATIVE] before=SKIP after=Reading(nativeCalls=44, ..., status=OK, ratio=1.0)
  shadow={decodeDiffs=0, nativeCalls=44, nativeDecisions=44, decisionDivergences=0, decisionFallbacks=0}
  -> 开关打开 + native 可用：生产真采信 Rust（nativeDecisions=44），录制配对零分歧
[CUT-OVER-REVERSE] result=ok:known decisionDivergences=1 台账含 rust=reject:injected-wrong
[CUT-OVER-NO-NATIVE] result=ok:known bridge fallbackCalls=1
[CUT-OVER-DEFAULT] result=ok:known nativeDecisions=0 decisionFallbacks=1
```

新增 7 条判据覆盖：Ok known/unknown 还原、reject reason（含 `bad-payload:msg` 冒号）逐字还原、
未知/不匹配形状 fail-closed、Ok 与 Reject 两条采信分支、`switchOff`/缺 native 两种 fail-closed 下 `DecodeResult` 不变。
另有一条身份判据直接喂已知 `kotlinResult` 给 `decideAndObserve`，断言返回的是**新对象**（`out !== kotlinResult`）
且取值相等——因为还原结果与 Kotlin 取值本就相等，这是唯一能区分「真采信 Rust 还原」与「原样吞回 kotlinResult」的可观测判据。

### 行为等价（对拍门禁）

```
$ python3 tools/protocol-parity-gate.py --check
[INPUT] golden=46 ack=459 boundary=15
[PARITY] 逐条比对 549 条 Kotlin / 549 条 Rust，差异 0 项
[PASS] 录制输入上 Kotlin 权威与 Rust 实现逐条一致
[protocol-parity-gate] PASS (exit=0)

$ python3 tools/protocol-parity-gate.py --self-test
[SELFTEST] 完成：0 条注入未被判红      # 全部坏注入逐条 RED-OK
```

46 golden 解码结论 + 31 逐字节重编码 + 459 ack + 15 边界（合计 549）协议事实零变化；
`topicWireGate` 双向与两端同版本纪律由门禁全集继续守。

### 门禁 / 静态检查 / Rust 侧

```
$ ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :domainComposeFreeGate \
    :commonJvmApiGate :envDependentTestGate ... :protocolParityGate :protocolParityGateSelfTest \
    :cryptoParityGate ... :validationParityGateSelfTest --continue --max-workers=1
BUILD SUCCESSFUL in 1m 47s   # 76 actionable tasks: 47 executed, 29 up-to-date

$ python3 tools/unused-imports.py --check              -> OK：没有未使用的 import
$ python3 tools/check-design-palette.py --css-vars      -> OK：原型与桌面 Web UI 均通过
$ cd crates && cargo test --workspace --offline         -> 147 passed, 0 failed (各 crate 全绿)
```

### 全量 :core:jvmTest（不回退基线，诚实读数）

```
$ ./gradlew :core:jvmTest -Dtenon.rust.lib=$PWD/crates/target/release/libtenon_jni.dylib \
    --continue --max-workers=1
1169 tests completed, 14 failed, 34 skipped
```

**14 条失败逐条核对，全部为本批之前就有的环境性 / 状态串味失败，不是本批引入**：
- 10 条 luciola native 环境性失败：`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6，
  均为 `UnsatisfiedLinkError: luciola_uniffi` / `NoClassDefFoundError: UniffiLib`，与既有基线成因、数量一致。
- 4 条 JNI 库状态串味：`PersistCutoverTest.switchOnWithNativeAdoptsRustVerdict` 1 +
  `CryptoRustBridgeTest.*NativePath*` 3。这些类与本批改的 `CodecShadow` 无关；
  多个 `*CutoverTest` 的 `forceUnavailableForTest()` 与 `loadFrom()` 在同一测试 JVM 上共享静态 native 可用性，执行顺序影响读数。

**反向基线证明（stash 对比）**：用 `git stash -u` 把本批改动整体移开后重跑同一命令，基线为
`1162 tests completed, 14 failed, 34 skipped`（另一次重跑因一条间歇性异步用例 `LinkK1Test` 变成 15 条）；
逐条 diff 两次失败集合，本批与基线**完全相同**（唯一的差异是那条间歇性 flaky 用例在基线某轮出现）。
`git stash pop` 已恢复全部改动。故本批新增 7 条测试全绿、既有失败集合零扩大，没有刷基线、放宽断言或删用例。

## 5. 反向验证（量具会红，逐条读数）

| 注入 | 期望 | 实测 |
|---|---|---|
| 把一致分支改回 `return kotlinResult`（保留 `nativeDecisions++`） | 身份判据必须变红 | `adoptBranchReturnsFreshlyRestoredResultNotTheKotlinObject` FAILED（`failures="1"`），断言行报身份相同；恢复 `return restored` 后 7/7 绿 |
| 注入 Rust 错值 `reject:injected-wrong` + 开关开 | fail-closed + 报红 | `result=ok:known`、`decisionDivergences=1`、台账含 `rust=reject:injected-wrong`、`nativeDecisions=0` |
| 默认开关不打开 | Kotlin 裁决 | `nativeCalls=0`、`nativeDecisions=0`、`decisionFallbacks=1` |
| 开关开但 native 不可用 | Kotlin 回退 + 计数 | `fallbackCalls=1`、`result=ok:known` |
| `restoreVerdict("garbage"/"OK:KNOWN"/"reject:")`/形状不匹配 | 全部 null（fail-closed） | 7 条判据中断言 `assertNull` 全过 |
| 对拍门禁 golden 结论翻转 / 少录 / 域漂移 | 逐条判红 | `protocol-parity-gate --self-test` 全部 RED-OK |

反向验证的重置步骤：`return restored` 已恢复，`git diff` 复核无 `REVERSE-VERIFY-TEMP` 残留。

## 6. 回滚路径

不设 `tenon.protocol.nativeDecide`（或设 `false`）即秒级回到「只观测、Kotlin 裁决」，无需重新发版；
`ProtocolDecisionSwitch.enabled()` 每次调用都读属性，不缓存。要彻底撤销本批只需把 `return restored` 改回 `return kotlinResult` 并移除 `restoreVerdict`。

## 7. 诚实边界（没验到 ≠ 通过）

1. **本机有 JNI dylib，native 正向分支真跑了**：`crates/target/release/libtenon_jni.dylib` 本机可用，`[CUT-OVER-NATIVE]` 真跑出 `nativeDecisions=44`、ratio=1.0；逐字节等价另由 `protocolParityGate` 549/549 与 `cargo test` oracle 证明。但**别人机器 / CI 缺库时**，`ProtocolCutoverTest` 判据 2 只打印「没验到」跳过、`protocolParityGate` 退出 2 = SKIP 并打印「这不是通过」，CI 用 `-PprotocolParity.requireArtifact=true` 把 SKIP 升为红——缺 native 绝不冒充通过。
2. **`observeReencode` 本批未切**：重编码仍是 shadow-only（只观测、不改线上字节）。把 Rust 编码字节变成生产字节属于独立变更，本批不碰，避免同时切编解码两条路径放大风险。
3. **信封仍由 Kotlin 解出再被 verdict 还原复用**：Rust 的 `decode_verdict` API 只返回裁决字符串，不返回解码后的 `Envelope`；本批让 Rust 成为**解码裁决权威**（ok/known/reject/reason 来自 Rust verdict），但 Ok 分支的信封沿用同一次调用的 Kotlin 结果。让信封也由 Rust 产出需要改 JNI 返回结构，是后续独立变更。
4. **真机未验**：本机 JVM + JNI dylib 上的结论不构成真机结论；消息送达仍需对端 ACK / 真机验证「发送成功 = 对方收到」（AGENTS §3）。
5. **两端同版本发布要求**：本批没有新增任何协议事实（对拍 549/549 零差异、帧字节语义不变），因此本次没有需要两端同步上线的新协议；但一旦后续把 Rust 变成唯一权威（含信封产出），任何 Rust/Kotlin 漂移都会变成对端整帧拒收（AGENTS §2.2），必须两端同版本发布。
6. **双跑观察期仍待人工**：`decisionDivergences` 必须在真实流量上清零且跑够事件量，才允许讨论「Rust 成唯一权威 / Kotlin 退场」。本机只跑了录制输入与合成注入；未录制消息族与字段组合靠台账继续盯。
7. **默认不可达 / 不是安全策略开关**：开关默认关闭、LIVE 默认走 Kotlin；native 不可用 / 抛错永远 fail-closed 回 Kotlin，不开它也同样不丢帧。
