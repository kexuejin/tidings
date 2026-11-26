# S2 · core/protocol 编解码迁 Rust（golden vectors 对拍）· 2026-11-20

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/s2-protocol`，基于含 S0/S8/S-base/S1 的主线 `edb28368`。
> 依据：`FINAL-PLAN §4 S2`、AGENTS §2.2 协议白名单/帧预算、§3 静默丢失清单、
> `2026-11-20-stage-gates.md`、task-15 rev2。证据口径：文字入库、截图不入库。

## 0. 结论

- **46 条 golden vectors 全过**：解码结论逐条一致；其中 31 条可解码向量重编码后与原始线上字节**逐字节相同**。
- rust-anything 单元闭环：`agent-ack` 取值域判定 **459/459 diff match + gate 13/13**。
- JNI wire 到 core/protocol 的转发接缝：native 缺席时 100% fallback 且 46 条结论不变；
  配置库后 **fallback 率 1.0 → 0.0（75 次 native 调用，0 次 native 错误）**。
- 取值域与帧预算都钉成**源码级守卫**，并各自做了反向验证：漏 `allow_session` 必红、
  卡片预算改成 23 KiB 必红，恢复后复绿。
- Golden vectors **未手改**：机器可读副本由 `crates/protocol/extract-golden.py` 从 Kotlin 测试源提取，
  重跑脚本产出逐字节相同的 46 行 fixture。

## 1. 编解码端口与 golden 对拍

`crates/protocol/` 实现了解码判定与重编码的 wire 类型（S-P 难点：JsonElement 过不了桥）：

- `decode_verdict(text, limit)` → `ok:known` / `ok:unknown` / `reject:<reason>`
- `reencode(text)` → 按信封字段顺序 v/type/id/from/ts/payload 重建；payload 用
  `serde_json` 的 `preserve_order` 保留原始键序，与 kotlinx.serialization 的
  `encodeDefaults=false` + JsonElement 语义对齐。

判据（cargo test，7/7 绿）：

```
all_46_golden_vectors_are_loaded ... ok
every_golden_vector_decodes_as_expected ... ok        (46/46)
decoded_golden_vectors_reencode_byte_identical ... ok  (31/31)
ack_recorded_cases_replay ... ok                       (459/459)
ack_kind_domain_matches_kotlin_single_source ... ok
frame_budgets_match_kotlin_single_source ... ok
invoke_result_domain_matches_kotlin_single_source ... ok
```

**两条 `*-old-node` 的口径**：数据文件里它们记的是"老节点视角"（解码通过、known=false），
本端实现 agent-* 后按 `GoldenVectorTest.oldNodeVerdictsAreRecordedButWeNowRefuseThoseShapes`
必须拒收。Rust 与 Kotlin 桥都按当前行为断言 `reject:bad-payload:<type>`，**没有改向量**。

## 2. rust-anything 单元（agent-ack 取值域）

按 skill 在 `/private/tmp/s2-proto-probe` 建最小干净副本仓，把 `AgentAckKinds.isKnown` 与
`validateAgentAck` 提取成 top-level 纯函数后跑闭环：

```
bridge → record（459 cases：自动生成 + 域内 inputs allow_session/revoke_session/always…）
       → port.rs → build → diff 459/459 cases match → gate 13 项全 pass
```

459 条用例随 crate 入库（`crates/protocol/cases/ack.jsonl`），正式工程 `cargo test` 逐条重放。
还特意补了 `allow_session` / `revoke_session` 这两个真机踩过的值——第 7 种静默丢失
（"点了本次免审、宿主一直 pending"）的回归钉子。

## 3. JNI wire 与 fallback 率

- Rust 导出：`crates/tenon-jni/src/protocol.rs`（decodeVerdict / reencode / isKnownAckKind）。
- Kotlin 桥：`core/src/jvmSharedMain/.../ProtocolNative.kt`（thin 转发 + 静默回退 + 计数）。
  只在 core/protocol 下**加**转发，未改任何协议事实、golden vectors 或编解码实现。
- `System.load` 与 native 调用都捕获 `Throwable`：库缺失/路径坏/调用抛错一律回 Kotlin Codec。
- native 方法用 `@JvmName` 固定 JVM 名（S1 的坑：internal external fun 会被编译成带
  `$module` 后缀的名字，导致 JNI 找不到符号）。

**shadow 差异台账**（`CodecShadowTest`，走生产 `Codec.decode` / `Codec.encode`）：

```
[SHADOW-STATS] {decodeDiffs=0, reencodeDiffs=0, nativeCalls=45, fallbackCalls=0}
[SHADOW-REPORT] shadow diffs=0 (decode=0, reencode=0) nativeCalls=45 fallbackCalls=0
[SHADOW-REVERSE-REPORT] shadow diffs=1 (decode=1, reencode=0) nativeCalls=1
```

45 次 native 调用、差异 0；注入一个"永远答 reject:injected-divergence"的假 shadow 后，
台账立刻记 1 条并能报出 Kotlin 侧结论与 Rust 侧结论 —— 证明 shadow 真在跑、真能报差异，
不是空转。shadow 只观测：注入错判时 `Codec.decode` 仍返回原来的 `DecodeResult.Ok`。

fallback 率量具（`ProtocolRustBridgeTest`，同一 JVM 跑两遍 46 条向量）：

```
[PROTO-FALLBACK-BEFORE] rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=75}
[PROTO-FALLBACK-AFTER]  rate=0.0 stats={nativeCalls=75, nativeErrors=0, fallbackCalls=0}
```

坏路径注入：`loadFrom("/nonexistent/...")` 返回 false、不抛，46 条结论仍全对、
fallbackCalls>0。未配置库时 after 率如实打印"没验到"，不冒充通过。

## 4. 取值域与帧预算的反向验证

| 判据 | 反向注入 | 结果 | 恢复 |
|---|---|---|---|
| `agent-ack.kind` 域与 Kotlin 单一源逐项相等 | Rust 集合删掉 `allow_session` | `ack_kind_domain_matches_kotlin_single_source` **FAILED** + `ack_recorded_cases_replay` **FAILED** | ✅ 复绿 |
| 帧预算与 Kotlin `Limits.kt` 一致（UDP 800 / TCP 4096 / card 24 KiB） | `CARD_BYTES` 改成 23 KiB | `frame_budgets_match_kotlin_single_source` **FAILED** | ✅ 复绿 |
| `invoke-result.status` 域与 Kotlin `CodecInvoke` 一致 | 接线期发现我最初自己臆造了 5 个值，与真源 6 个值不符；改成从真源抄并对拍 | `invoke_result_domain_matches_kotlin_single_source` 钉住 | ✅ 已修 |

帧预算三处一致的落实：Rust 常量 ↔ Kotlin `Limits.kt` 源码守卫（本条）；
Kotlin 发送侧钳制 `NodeOutbound` 与接收侧 `validateMsg` 本来就共用同一常量（本轮未改），
`crates/protocol` 未引入第四份数值。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | golden 46/46 + 重编码 31/31；ACK 459/459 + gate 13/13；两条源码守卫各有反向用例 | ✅ |
| 闸2 输入完备 | golden fixture 可由脚本从源重新提取（已验证逐字节一致）；缺库/缺属性时 after 率标"没验到" | ✅ |
| 闸3 过程审计 | 提取脚本、diff/gate 读数、反向验证、fallback 读数均记于本文 | ✅ |
| 闸4 输出判据 | §1–§4 的读数 | ✅ |
| 闸5 反向验证 | 取值域漏值红、预算改值红、坏 native 路径不崩（见 §3/§4） | ✅ |

门禁全绿：cjkLiteral / constructionTrace / staleCommentRef / domainComposeFree /
commonJvmApi / envDependentTest / driverSpecDrift / driverSpecSelfTest /
pluginManifestDriverRef / pluginManifestSelfTest / receivePersistence /
wcagContrast / inputCompleteness / stageGateSelfTest / platformBoundary /
platformBoundaryGateSelfTest；`tools/unused-imports.py --check` OK。

全量八模块测试读数：`:core:jvmTest` **1097 完成 / 11 failed / 34 skipped**
（既有 10 条缺 luciola native 库 + `LinkK1Test.thePhoneOpensALinkAndTheHostDownlinksTextOverIt`
真实回环建链测试 60s 观测预算超时，单跑亦超时；它是已知的环境/时序敏感用例）；
`:agentNode:test` **780 完成 / 1 failed**（本机有 `agy`）。
 shadow 观测只加在编解码入口（只读、不改返回），不在 NodeRuntime / Link / 传输路径上，
且 `:core:jvmTest` 新增的 3 条 shadow/bridge 测试全绿，因此这两类失败均非 S2 引入，
但也**不冒充通过**。

## 6. 诚实边界（没验到 ≠ 通过）

0. **shadow 已接 jvmMain 生产路径，android/ios 待 S9**：`CodecWire.parseAndDecode` 与
   `Codec.encode` 各加一行观测调用，Kotlin 原结果永远是生产返回值；Rust 双跑只记差异。
   平台安装点用 expect/actual：jvmMain 装真 JNI shadow，androidMain / iosMain 保持
   Kotlin 原实现（不装 shadow）。三端编译实测通过：`compileKotlinIosArm64`、
   `compileKotlinIosSimulatorArm64`、`compileAndroidMain` 全绿，iOS 编译链未断。
   shadow 仍是**观测态**：Rust 不参与裁决，未录制输入上 Rust 判错也不会改生产行为；
   真正让 Rust 裁决要等 S3+ 的差异清零与 shadow 台账长期观察后再切。
1. **只迁了 1 个 rust-anything 单元（agent-ack 域判定）**，不是整个 protocol。
   编解码主路径的 Rust 实现以 46 条 golden vectors 为判据做了逐字节对拍，但**没有**
   为全部 287 个 object 方法跑 rust-anything 闭环 —— JsonElement 签名过不了桥（S-P 结论），
   按 lead 指定的 `--keep` 策略暂留 Kotlin，没有为"全迁"硬凑。
2. **录制覆盖之外的输入仍是未知**：golden 只覆盖 46 条线上的已知形状；其它消息的
   Rust 校验路径（如 group/share/screen 族）没有逐条 record 对拍，属 S3+。
3. **Android/iOS 形态未验到**：本轮只验了桌面 JVM 的 JNI 加载；移动端没有 native 库时
   走 Kotlin fallback（机制上安全，但未实机测）。
4. `agent-batch` 等未在 43 个 known type 列表里的类型按 unknown 处理（与 Kotlin 一致）。
5. 全量八模块测试的既有环境性失败（缺 luciola native 库 / 本机有 agy）仍未解决，
   不是本阶段引入，也不冒充通过。
