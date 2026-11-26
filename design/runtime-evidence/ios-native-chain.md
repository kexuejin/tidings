# 判据2 iOS 侧闭环：crypto + protocol + session + persist shadow 接真 cinterop native 实现

> **归档注（3c-2 完整剥离第四批）**：本文记录的 `rust-interop/` cinterop def、`*IosNative.kt` 桥、
> iosTest native-chain 与权威开关接线已在 3c-2 第四批整体删除。本文作为**历史读数**保留，
> 叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> worktree `refactor/ra-orch`，HEAD `f963cc56`。延续 Android 全链（`libtenon_jni` 交叉编译进
> jniLibs + 运行时自动加载）的 iOS 对应增量。**四个子系统全部已接**：crypto（含 QR）、
> protocol、session、persist。四个 shadow 的 `install(null)` 计数归零。
>
> 四轮推进：round 1 crypto、round 2 protocol、round 3 session、round 4 persist（本轮）。
> 每一轮的 c_abi / header / .def / 桥 / 测试 / 证据都保留在工作树中并各自真跑。

---

## 1. 范围核实：先查哪个已有 c_abi，不重复做

`rust-interop/build.gradle.kts` 原有的 17 个 cinterop crate 的 C ABI 全部位于
`crates/<unit>/src/c_abi.rs`。逐一核对 17 个目录名：

```
abort-signals, agent-sender-id, artifact-transfer, auto-merge-risk, cognitive-flow,
dedupe-speech, discovery-scanner, event-delivery-key, event-diagnostic-line,
heal-report, patchless-answer, quest-auth-wait, quest-cli-error-tail,
session-title, should-forward-agent-event, ticket-reducer, workspace-denial
```

**其中没有 crypto / protocol / session / persist 的任何一个**。这四个子系统对应的 Rust crate
（`crates/crypto-stdlib`、`crates/protocol`、`crates/session`、`crates/persist`）原本只有 `src/lib.rs`
的纯函数与 `cases/*.jsonl` golden，`find crates -iname '*c_abi*'` 的结果不包含它们。

按「哪个都没有就先做最低风险的一个，不硬凑」的授权分轮推进（每轮开工前都重新核实该子系统
尚无 c_abi，未重复做）：

- **round 1 已接**：crypto（含 QR 薄校验），196 条 golden（crypto 62 + validation 73 + QR 61）逐字节对拍。
- **round 2 已接**：protocol 的 `decode_verdict` / `reencode`，46 golden + 459 ack + 15 手工边界已逐字节对拍。
- **round 3 已接**：session 的 `clamp_utf8` / `clamp_group_text` / `clamp_direct_text` /
  `can_transition`，627 条 clamp 记录 + 状态词表单一源已逐字节对拍（Rust 侧 `cargo test`
  全量重放 627 条；cinterop / shadow 侧对拍其多样本）。
- **round 4 本轮接**：persist 的 `escape_field` / `unescape_field` / `resolve_tag` /
  `encode_header`，428 field + 225 tag + 357 wire 录制对拍已证（`cargo test -p tenon-persist`
  5/5 全量重放 1010 条）。四个子系统至此全部有 c_abi，无「留后续」。

Android 侧的实现参考是 `crates/tenon-jni/src/{crypto,protocol,session,persist}.rs`（JNI）；
桌面侧参考 `CryptoShadowPlatform.jvm.kt` / `CodecShadowPlatform.jvm.kt` /
`SessionShadowPlatform.jvm.kt` / `PersistShadowPlatform.jvm.kt`。iOS 侧同样的装法，只是把
JNI 桥换成 cinterop（C ABI）。

---

## 2. 改了什么

### 2.1 crypto（round 1）

| 位置 | 改动 |
|---|---|
| `crates/crypto-stdlib/src/c_abi.rs`（新） | 6 个 `#[unsafe(no_mangle)] extern "C"`：`is_sha256_hex` / `aes_gcm_seal` / `tls_pin_parse` / `artifact_verify` / `qr_encode` / `free`，`catch_unwind` + (ptr,len) / size_t* + 返回 char* |
| `crates/crypto-stdlib/src/cinterop/crypto_stdlib.h`（新） | 上述符号的 C 声明；字节入参用 `const unsigned char*` 以映射成裸指针 |
| `crates/crypto-stdlib/Cargo.toml` / `lib.rs` | `[lib] crate-type` 加 `staticlib`；`pub mod c_abi;` |
| `rust-interop/src/nativeInterop/tenon_crypto_stdlib.def`（新） | `package = com.kapp.tenon.rust.cryptocstdlib`，`staticLibraries = libtenon_crypto_stdlib.a` |
| `core/src/iosMain/.../crypto/CryptoIosNative.kt`（新） | cinterop 转发 + fail-closed（`nativeOnly`、反向注入钩子、native 缺席返回 null） |
| `core/src/iosMain/.../crypto/CryptoShadowPlatform.ios.kt` | `install(null)` → 装真 `CryptoShadow`；`nativeDecideEnabled() = false` |
| 测试 | `CryptoCStdlibIosCinteropTest`（5 条原始 cinterop）+ `CryptoIosNativeChainTest`（4 条 shadow/对拍/fail-closed/反向） |

### 2.2 protocol（round 2）

| 位置 | 改动 |
|---|---|
| `crates/protocol/src/c_abi.rs`（新） | 3 个 extern "C"：`protocol_decode_verdict` / `protocol_reencode` / `protocol_free`。`catch_unwind` 包裹，非法 UTF-8 / panic 返回 null 并把 `out_len` 写 0，绝不跨 ABI unwind |
| `crates/protocol/src/cinterop/protocol.h`（新） | 文本用 `(const char*, size_t)`，返回 caller-owned `char*` + `size_t* out_len`，`protocol_free` 释放 |
| `crates/protocol/Cargo.toml` / `src/lib.rs` | `[lib] crate-type = ["rlib","staticlib"]`（JNI rlib 路径保留）；`pub mod c_abi;` |
| `rust-interop/src/nativeInterop/tenon_protocol.def`（新） | `package = com.kapp.tenon.rust.protocol` |
| `core/src/iosMain/.../protocol/ProtocolIosNative.kt`（新） | cinterop 转发 + fail-closed；含 8 KiB 观测阈值（见 §4.2） |
| `core/src/iosMain/.../protocol/CodecShadowPlatform.ios.kt` | `install(null)` → 装真 `CodecShadow`；`nativeDecideEnabled() = false` |
| 测试 | `ProtocolIosCinteropTest`（5）+ `ProtocolIosNativeChainTest`（5） |

### 2.3 session（round 3）

| 位置 | 改动 |
|---|---|
| `crates/session/src/c_abi.rs`（新） | 5 个 `#[unsafe(no_mangle)] extern "C"`：`session_clamp_utf8` / `session_clamp_group_text` / `session_clamp_direct_text` / `session_can_transition` / `session_free`。`catch_unwind` 包裹；文本 `(ptr,len)` + `i32 limit`（保留 Kotlin Int 的 `MIN_VALUE` 回绕语义）；返回 caller-owned `char*` + `size_t* out_len`；`can_transition` 用 `1/0/-1`，`-1` = 缺席而不是 false |
| `crates/session/src/cinterop/session.h`（新） | 上述符号的 C 声明 |
| `crates/session/Cargo.toml` / `src/lib.rs` | `[lib] crate-type = ["rlib", "staticlib"]`（JNI rlib 路径保留）；`pub mod c_abi;` |
| `rust-interop/src/nativeInterop/tenon_session.def`（新） | `package = com.kapp.tenon.rust.session`，`staticLibraries = libtenon_session.a` |
| `rust-interop/build.gradle.kts` | `rustCrates` 增 `tenon_session`；`rustCrateDirs` 增 `"tenon_session" to "session"`（`tenon-` 前缀例外，与 crypto/protocol 同形状）；`.a` 输入追踪自动覆盖（既有逻辑） |
| `core/src/iosMain/.../session/SessionIosNative.kt`（新） | cinterop 转发 + fail-closed：`nativeOnly`、`forceUnavailableForTest()`、`-1 → null` 映射，native 缺席/异常返回 null |
| `core/src/iosMain/.../session/SessionShadowPlatform.ios.kt` | `install(null)` → 装真 `SessionShadow`（四个 verdict 全接）；`nativeDecideEnabled() = false` |
| 测试 | `SessionIosCinteropTest`（5 条原始 cinterop）+ `SessionIosNativeChainTest`（5 条 shadow/对拍/fail-closed/golden抽样/反向） |

### 2.4 persist（round 4，本轮）

| 位置 | 改动 |
|---|---|
| `crates/persist/src/c_abi.rs`（新） | 5 个 `#[unsafe(no_mangle)] extern "C"`：`persist_escape_field` / `persist_unescape_field` / `persist_resolve_tag` / `persist_encode_header` / `persist_free`。`catch_unwind` 包裹；文本 `(ptr,len)` + `size_t* out_len`；`resolve_tag` 用 `out_status` 三态 `1`=命中（带值）/`0`=无匹配（真实结论）/`-1`=缺席（panic/非法 UTF-8/坏 JSON），`-1` 映射为外层 null 让支持层 fail-closed，绝不当成 `TagVerdict(null)` 采信 |
| `crates/persist/src/cinterop/persist.h`（新） | 上述符号的 C 声明；`resolve_tag` 的 candidates/online 用并行 JSON 数组 wire（与 JNI 缝 / S11 录制同形状） |
| `crates/persist/Cargo.toml` / `src/lib.rs` | `[lib] crate-type = ["rlib","staticlib"]`（JNI rlib 路径保留）；把 `serde_json` 从 dev-dependencies 升到 dependencies（C ABI 的 resolve wire 需要）；`pub mod c_abi;` |
| `rust-interop/src/nativeInterop/tenon_persist.def`（新） | `package = com.kapp.tenon.rust.persist`，`staticLibraries = libtenon_persist.a` |
| `rust-interop/build.gradle.kts` | `rustCrates` 增 `tenon_persist`；`rustCrateDirs` 增 `"tenon_persist" to "persist"`（`tenon-` 前缀例外，与 crypto/protocol/session 同形状）；`.a` 输入追踪自动覆盖 |
| `core/src/iosMain/.../persist/PersistIosNative.kt`（新） | cinterop 转发 + fail-closed：`nativeOnly`、`forceUnavailableForTest()`、`out_status -1 → null` 三态映射，native 缺席/异常返回 null |
| `core/src/iosMain/.../persist/PersistShadowPlatform.ios.kt` | `install(null)` → 装真 `PersistShadow`（四个 verdict 全接）；`nativeDecideEnabled() = false` |
| 测试 | `PersistIosCinteropTest`（5 条原始 cinterop）+ `PersistIosNativeChainTest`（5 条 shadow/对拍/fail-closed/golden抽样/反向） |

未做的事：未改 Android/桌面任何实现；未改任何 `decide` 逻辑或开关默认值（iOS 侧
`nativeDecideEnabled() = false`，未触碰桌面的 `*DecisionSwitch`）；未放宽断言、未刷基线；
无新增硬编码中文文案（新增中文均在注释与测试断言消息中）。

---

## 3. 真跑读数

### 3.1 cargo 交叉编译 + nm 符号（四子系统）

```
$ cargo build -p tenon-crypto-stdlib --release --target aarch64-apple-ios-sim   → 0
$ cargo build -p tenon-protocol      --release --target aarch64-apple-ios-sim   → 0
$ cargo build -p tenon-session       --release --target aarch64-apple-ios-sim   → 0
$ cargo build -p tenon-persist       --release --target aarch64-apple-ios-sim   → 0   (本轮)
$ cargo build -p tenon-crypto-stdlib --release --target aarch64-apple-ios       → 0
$ cargo build -p tenon-protocol      --release --target aarch64-apple-ios       → 0
$ cargo build -p tenon-session       --release --target aarch64-apple-ios       → 0
$ cargo build -p tenon-persist       --release --target aarch64-apple-ios       → 0   (本轮)
```

`nm -gU`（模拟器与设备两份 persist 库符号一致，均 5 个 `T`）：

```
libtenon_persist.a: _persist_{encode_header,escape_field,free,resolve_tag,unescape_field}
```

- 模拟器 persist 库：`aarch64-apple-ios-sim/release/libtenon_persist.a`，
  sha256 `8979a11b99f90f03e8b43595f04409268e839819d0bc48e16eb6561925cceef6`
- 设备 persist 库（只编译，未在真机执行）：`aarch64-apple-ios/release/libtenon_persist.a`，
  sha256 `26e1b229849b902463aa35a298d3ce3814d9fd0f8a1aea1a9376413a5b1d2802`
- session / protocol / crypto 两份库的 sha256 见 round 3/2/1 记录（未变）。
- 工具链：rustc 1.100.0；`aarch64-apple-ios` / `-sim` target 均已装。
- Xcode 自带 `nm` 对新 rustc 的 LLVM 对象报 `Unknown attribute kind (102/105)` 警告，但 5 个
  `T` 符号都能列出，链接亦正常；此为工具链版本差异，非缺符号。
- `tenon-session` 的 `luciola` 生产依赖（由 `luciola_direct_link_is_production_dependency`
  钉住，不能删）在 iOS target 上编译通过；编译期有一条「unused dependency」警告，非错误。

原生库路径不写死：`rust-interop/build.gradle.kts` 的 `rustTargetRoot()` 解析顺序为
`-PrustNativeRoot` → env `TENON_RUST_TARGET_DIR` → `cargo metadata` 的 `target_directory` →
仓库相对 fallback。

链进测试二进制的符号（`core/build/bin/iosSimulatorArm64/debugTest/test.kexe`，nm 原文）：

```
_session_{can_transition,clamp_direct_text,clamp_group_text,clamp_utf8,free}  (5 T)
_persist_{encode_header,escape_field,free,resolve_tag,unescape_field}         (5 T)  (本轮)
```

### 3.2 原始 cinterop 真调（rust-interop）

```
$ ./gradlew :rust-interop:iosSimulatorArm64Test --rerun-tasks → BUILD SUCCESSFUL
rust-interop iOS 合计：xml_files=21 tests=62 skipped=0 failures=0 errors=0
  CryptoCStdlibIosCinteropTest:  tests=5 failures=0
  ProtocolIosCinteropTest:      tests=5 failures=0
  SessionIosCinteropTest:       tests=5 failures=0
  PersistIosCinteropTest:       tests=5 failures=0  （本轮）
```

session 的五条覆盖：预算内原样/超预算截断（hardcoded golden）、`Int.MIN_VALUE` 回绕、
群/单聊各自字节预算、`can_transition` 七种状态组合、非法形状（空指针 + 非零长度）返回 -1
不跨 ABI unwind。期望值全部来自 golden / 单一源，测试路径上没有 Kotlin 实现。

persist（本轮）的五条：字段转义/反转义 golden（含 Unicode、制表/换行/反斜杠、尾随斜杠可逆）、
`resolve_tag` 三态（`1`=命中在线优先+字典序 / `0`=形状不合法的真实无匹配 / `-1`=坏 JSON 缺席）、
`encode_header` golden（含 `INT_MIN/INT_MAX` 宽度提升）、非法形状（空指针 + 非零长度）返回
null / -1 不跨 ABI unwind。期望值 hardcoded 自 records，测试路径上没有 Kotlin 实现。

### 3.3 shadow 装上后的 verdict + fail-closed（core）

```
$ ./gradlew :core:iosSimulatorArm64Test --rerun-tasks → BUILD SUCCESSFUL
core iOS 合计：xml_files=160 tests=938 skipped=0 failures=0 errors=0
  CryptoIosNativeChainTest:     4/4
  ProtocolIosNativeChainTest:   5/5
  SessionIosNativeChainTest:    5/5
  PersistIosNativeChainTest:    5/5  （本轮）
```

session shadow 统计（XML system-out 原文）：

```
[IOS-SESSION-SHADOW]     {groupDiffs=0, directDiffs=0, nativeCalls=3, fallbackCalls=0, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=2}
[IOS-SESSION-FAILCLOSED] {groupDiffs=0, directDiffs=0, nativeCalls=0, fallbackCalls=3, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=3}
[IOS-SESSION]            native 缺席 → 回 Kotlin；这不是 native 通过，不冒充命中
[IOS-SESSION-GOLDEN]     {groupDiffs=0, directDiffs=0, nativeCalls=7, fallbackCalls=0, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=7}
[IOS-SESSION-REVERSE]    session shadow diffs=1 nativeCalls=3 ... + report 中的 injected-utf8/injected-group
```

persist shadow 统计（XML system-out 原文，本轮）：

```
[IOS-PERSIST-SHADOW]     {fieldDiffs=0, tagDiffs=0, headerDiffs=0, nativeCalls=4, fallbackCalls=0, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=4}
[IOS-PERSIST-FAILCLOSED] {fieldDiffs=0, tagDiffs=0, headerDiffs=0, nativeCalls=0, fallbackCalls=4, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=4}
[IOS-PERSIST]            native 缺席 → 回 Kotlin；这不是 native 通过，不冒充命中
[IOS-PERSIST-GOLDEN]     {fieldDiffs=0, tagDiffs=0, headerDiffs=0, nativeCalls=11, fallbackCalls=0, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=11}
[IOS-PERSIST-REVERSE]    persist shadow diffs=2 nativeCalls=2 fallbackCalls=0 nativeDecisions=0 decisionDivergences=0 decisionFallbacks=2
```

- `nativeCalls=4 / 11` 证明 verdict 是真 native 结果（不是 null）；`diffs=0` 证明与 Kotlin
  权威逐字节一致；`nativeDecisions=0` 证明开关默认关闭，生产没有采信 Rust 值。
- fail-closed（强制 native 不可用）：`nativeCalls=0 / fallbackCalls=4`，字段转义/反转义/
  标签路由/定长头四条生产路径全部回 Kotlin 权威原值，未崩。
- 五条用例：native↔Kotlin 逐字节对拍（字段/定长头/标签各多样本）、shadow 返回真 native
  结果、强制不可用 fail-closed、golden 抽样经生产裁决零差异、注入分歧报红。

- `nativeCalls=3 / 7` 证明 verdict 是真 native 结果（不是 null）；`diffs=0` 证明与 Kotlin
  权威逐字节一致；`nativeDecisions=0` 证明开关默认关闭，生产没有采信 Rust 值。
- fail-closed（强制 native 不可用）：`nativeCalls=0 / fallbackCalls=3`，Kotlin 权威原样返回，未崩；
  `canTransitionAgentRun` 同样回 Kotlin。
- 五条用例：native↔Kotlin 逐字节对拍（含 7 条 golden 抽样 + 7 种状态组合）、shadow 返回真
  native 结果、强制不可用 fail-closed、golden 抽样经生产裁决零差异、注入分歧报红。

### 3.4 反向验证（量具能区分对错）

两层都做了：

1. **native 层**（照 spike §2.3）：
   - crypto（round 1）：恒返 0 → `nativeVerdictsMatchKotlinByteForByte` FAILED；恢复后全绿。
   - protocol（round 2）：恒返 `"ok:known"` → rust-interop `tests=5 failures=2`、core `tests=4 failures=1`；恢复后全绿。
   - **session（round 3）**：把 `session_can_transition` 临时改成恒返 `1` → 重建两目标 →
     rust-interop `tests=57 failures=1`（`canTransitionMatchesKotlinSingleSource` FAILED）、
     core `tests=933 failures=1`（`nativeVerdictsMatchKotlinByteForByte` FAILED）；
     恢复源码（`diff` 与备份逐字节一致）+ 重建后两套件 `BUILD SUCCESSFUL`、
     57/57 与 933/933 全绿。
   - **persist（本轮）**：把 `persist_escape_field` 临时改成恒返 `"REVERSE-INJECTED"` →
     重建模拟器库 → rust-interop `62 tests, 1 failed`（`escapeFieldGoldenAndReversible`
     FAILED）、core `938 tests, 3 failed`（`nativeVerdictsMatchKotlinByteForByte` /
     `installedShadowReturnsRealNativeVerdict` / `goldenCasesReplayThroughProductionShadow`
     FAILED）；恢复源码（sha256 与备份逐字节一致）+ 重建后两套件 `BUILD SUCCESSFUL`、
     62/62 与 938/938 全绿。
2. **shadow 层**：注入恒错 verdict，台账必须入账（crypto/protocol/session/persist 各自报红并
   打印 `[IOS-*-REVERSE]`）。session 同时覆盖 observe 台账（`diffCount()>0`）与 decide 台账
   （`report()` 含 `injected-utf8`）；persist 同理（`diffCount()>0` 且 `report()` 含
   `injected-escape` / `injected-header`）——两条路径的断言不同，分别钉住。

两层都排除了「测试没调到 Rust」「断言恒真」两类假绿。

### 3.5 门禁与回归

```
./gradlew（AGENTS §1 列的 35 个门禁，含 cryptoParity / protocolParity / 各 SelfTest）
  --continue → BUILD SUCCESSFUL，GATES_EXIT=0
python3 tools/unused-imports.py --check         → OK：没有未使用的 import
python3 tools/check-design-palette.py --css-vars → OK（原型 + 桌面 Web UI）
cargo test -p tenon-session                     → 5 passed（627 条记录全量重放）
cargo test -p tenon-persist                     → 5 passed，EXIT=0（428 field + 225 tag + 357 wire 全量重放）
cargo test -p tenon-protocol                    → 9 passed
cargo test -p tenon-crypto-stdlib               → 0 failed
:core:jvmTest --tests '*CutoverTest' --tests '*ShadowTest' --tests '*SwitchTest'
                                                → BUILD SUCCESSFUL，51 tests / 0 failed
  （Session/Persist/Codec/Protocol 四个 Cutover + Crypto/Session/Codec 三个 Shadow）
```

权威切换测试全绿：iOS 侧只新增安装实现，未触碰任何 `*DecisionSwitch` 默认值（均 false）；
persist 的 iOS 桥写死 `nativeDecideEnabled() = false`，桌面 `PersistDecisionSwitch` 未改。

---

## 4. 过程中发现并修掉的缺陷

### 4.1 `.a` 未登记为 cinterop 任务输入（round 1）

反向验证的「恢复后重跑」第一次仍红：Gradle 因未把 `.a` 登记为 cinterop 任务输入，沿用了
klib 里缓存的旧（stub）库。修复：`rust-interop/build.gradle.kts` 把每个 target 的 `.a` 注册为
`cinterop*Ios*` 与 `link*TestIos*` 任务的输入。protocol / session 后续轮次自动继承该修复
（反向注入后恢复即绿，未再出现陈旧库）。这正是 AGENTS §2.7「装了新版本 ≠ 库也升级」的形态。

### 4.2 全量 iOS 测试里 protocol shadow 拖慢预算守卫用例（round 2）

装上 protocol shadow 后 `StreamFrameBudgetGuardTest.clampHandlesTheEnvelopeVsWireFrameWindow`
触发 60s `runTest` 超时：该用例窗口探测每轮两次 `Codec.encode` → `protocol_reencode`，约
9000 次 cinterop + serde_json 往返顶爆预算；对照实验 `install(null)` 即 8/8 绿。
修复：给 iOS 桥的 `reencode` 加 8 KiB 观测阈值（超阈值 fail-closed 回 Kotlin，`nativeCalls`
不虚增）。权威 golden 最大 5,165 字节全在阈值内；decode 裁决不受限。有专门用例钉住。

### 4.3 session 接入未复现性能回归（round 3）

session shadow 接入后全量 core iOS 933/933 绿，`StreamFrameBudgetGuardTest` 未超时：
其 40 KiB 暴力循环只调 `Codec.encode`（走 protocol 的 8 KiB 阈值已 fail-closed），
`clampStreamChunkText` 的大帧钳制只在探测到窗口后调用一次；627 条 golden 输入最长 48 字符。
该轮不需要新的观测阈值——不为「看起来对称」照抄 protocol 的阈值，如实记录差异。

该轮另有两处**测试代码自身**的错误在真跑中暴露并修复（非产品缺陷，记录以避免误读为
native 行为）：cinterop 测试最初把 `"running"` 的长度写成 3（实际 7 字节）导致首个
`can_transition` 断言红；shadow 反向用例最初断言 `diffCount()>0`，但 `decideUtf8` 的分歧
写进 `report()` 的 `lastDiffs` 而非 `groupDiffs`，改为分别断言两条台账后绿。

### 4.4 persist 的 `resolve_tag` 三态与 cinterop 的 String 映射（round 4 本轮）

两处是需要明确设计取舍的地方：

- **三态不可混**：`resolve_tag` 的 Rust `Option<String>` 中 `None` 是「无匹配」真实结论，
  但 C ABI 还得区分 panic/非法输入导致的「缺席」。用 `out_status` 的 `1/0/-1` 编码，
  Kotlin 桥把 `-1` 映射为外层 null（fail-closed 回 Kotlin），`0` 映射为 `TagVerdict(null)`
  （无匹配的真实结论），`1` 映射为 `TagVerdict(value)`。若把 `-1` 当成 `0`，缺席就会被
  伪造成「无匹配」结论采信 —— 与 session 的 `can_transition -1≠false` 同一类陷阱。
- **cinterop 把 `const char*` 映射为 `String?`**：cinterop 测试的非法形状用例最初想传裸
  `CPointer<ByteVar>?`，编译期报 `Argument type mismatch`（期望 `String?`）。改为传 `null`
  as String（C 侧即 NULL 指针）后，空指针 + 非零长度仍按预期返回 null / -1 不崩。
- 本轮未引入类似 protocol 8 KiB 的新观测阈值：字段/标签/定长头输入都是短 wire，
  938 全量 iOS 绿、`StreamFrameBudgetGuardTest` 未超时，不为「看起来对称」照抄阈值。

---

## 5. 诚实边界（没验到的部分）

- **四个子系统全部已接**：crypto（含 QR 的 5 个 verdict）、protocol（decode_verdict /
  reencode）、session（clamp_utf8 / clamp_group_text / clamp_direct_text / can_transition）、
  persist（escape_field / unescape_field / resolve_tag / encode_header）。四个 iOS shadow 的
  `install(null)` 计数归零，verdict 都是真 native 结果。**但「装了 shadow」不等于「生产采信」**：
  灰度默认关闭（下一条）。
- **protocol 的 reencode 观测有 8 KiB 阈值**：更大帧的逐字节重编码不在 native 观测范围
  （fail-closed 回 Kotlin、不虚增 nativeCalls）。decode 裁决无此限制；46 golden + 459 ack 全在
  阈值内，对拍结论不受影响。session / persist 无此阈值（见 §4.3 / §4.4）。
- **persist 的标签路由只切了 wire 观测**：`resolveVerdict` 的 `out_status` 三态如实区分命中/
  无匹配/缺席，但生产 `decideTag` 仍返回 Kotlin 值（开关关闭）；字段转义与定长头同理
  （`decideField` / `decideHeader` 一致分支返回 native verdict，但只在开关打开且逐字节一致时
  才被采信，当前默认关闭）。1010 条录制对拍只证明字节一致，不代表裁决已切。
- **真机 `aarch64-apple-ios` 未实测**：只编译出了各份 staticlib（sha256 见 §3.1），没有在真
  iPhone 上做 native link、启动或运行测试。所有运行时证据都来自 arm64 iOS **模拟器**进程，
  不是 JVM mock。
- **生产开关默认关闭**：`nativeDecideEnabled() = false`（与桌面 `*DecisionSwitch` 默认一致）。
  本轮验证的是 verdict 真命中与 fail-closed 路径，不代表生产已采信 Rust 值；开启灰度属于后续
  决策，未改任何 decide 逻辑或开关默认值。
- **解密 / reencode / 裁决边界**：与 Android/desktop 的接缝口径一致，AES-GCM 只提供 seal（加密），
  `open`（历史密文恢复）始终走 Kotlin；protocol 的 `reencode` 只观测不裁决（切 Rust 编码字节
  是另一个独立变更）。session 的 `can_transition` 同理：native 只观测/对拍，
  `decideCanTransition` 仍返回 Kotlin 判定。persist 的字段/标签/定长头裁决也只观测/对拍，
  生产值仍由 Kotlin 权威返回（开关默认关闭），没有切裁决。
- **C ABI 未做 strip**（每份模拟器库约 18 MB，含成熟依赖），体积优化不在范围。
- `:core` 对 `:rust-interop` 的依赖只加在 `iosMain`；`jvmMain` / `androidMain` 仍走各自的 JNI
  桥，未做平台行为切换。
- **persist C ABI 新增了 `serde_json` 生产依赖**：仅用于 `resolve_tag` 的 JSON 数组 wire（与 JNI
  缝同形状），不是新第三方坐标（原 dev-dependency 已有，公开仓可解析）；`.a` 由 `.gitignore`
  排除、可重建，未入库。
