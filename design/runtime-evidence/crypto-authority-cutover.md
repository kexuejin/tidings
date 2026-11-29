# CryptoShadow 生产权威切换（第一批）：只接 isSha256Hex 一个判据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> **后续变更（开发阶段）**：本文中的 `nativeDecideDefaultsToOff` / 接口默认 `false` 是历史状态。
> 当前默认值已反转为「未设置即 true，默认采信 Rust」，测试改名为 `nativeDecideDefaultsToTrustRust`，
> 新增显式 false 可关与 fail-closed 钉子；现行口径见 `design/runtime-evidence/rust-authority-default-on.md`。

> 工作树：`ra-orch`（HEAD `fbc021cb` 起）。用户已明确批准切生产权威。
> 本文记录的是**真跑读数**，不是设计意图。诚实边界见文末。

## 这批到底改了什么

### 1. `CryptoShadowSupport.decide()` 真正返回 Rust 值

`core/src/commonMain/kotlin/com/kapp/tenon/core/crypto/CryptoShadow.kt`：

- 只在**四件事同时成立**的分支把 `return kotlin` 改成 `return rust as T`：
  `hook != null`（shadow 已装）、`rust != null`（native verdict 在场）、
  `hook.nativeDecideEnabled() == true`（灰度开关打开）、`rust == kotlin`（逐字节一致）。
- 其余分支一律保持 fail-closed，一个字没动：
  - `hook == null` → `decisionFallbacks++`，回 Kotlin；
  - `rust == null` → `fallbackCalls++` + `decisionFallbacks++`，回 Kotlin；
  - 开关关闭 → `decisionFallbacks++`，回 Kotlin；
  - 开关打开但 `rust != kotlin` → `decisionDivergences++` + 台账报红，回 Kotlin。
- `nativeDecisions.incrementAndGet()` 的位置和语义不变（只在采信分支 +1）。
- `rust as T` 在 `rust == kotlin` 之后执行，Kotlin 值类型与 T 一致，无运行期风险；
  用 `@Suppress("UNCHECKED_CAST")` 只压编译期 unchecked 警告，不放宽任何校验。

因为采信前提是 `rust == kotlin`，生产拿到的值与切权威前**逐字节相同**——切的是"值从哪来"，
不是"值是什么"。行为等价由逐字节对拍门禁钉住（见下）。

### 2. 生产接线：`isSha256Hex` 是第一批唯一的判据

| 生产调用点 | 改动 |
|---|---|
| `ArtifactVerification.verify()` | `isSha256Hex(declared)` → `CryptoShadowSupport.decideIsSha256Hex(declared, isSha256Hex(declared))` |
| `CodecAgent.validateAgentArtifact()` | 同一形状，sha256 字段先取 `declared` 再喂裁决入口 |

Kotlin 原函数**仍计算**，作为 fallback 与对拍基准（不删、不停用）——这是"缺 native 不崩"的纪律。
native 在场 + 开关打开 + 两侧一致时才返回 Rust 值。

**commonMain 能不能调到 decide\*：能，已实测。** `CryptoShadowSupport` 本身是 `commonMain`
里的 `object`，`decideIsSha256Hex` 是它的 public 方法；`expect/actual` 的只有
`installPlatformCryptoShadow()` 这一个安装点（`decide()` 内部经 `ensureInstalled()` 调用它）。
两个调用点都在 `commonMain`，KMP 编译时按目标解析 actual，无需下沉到 jvmMain。
`:core:compileKotlinJvm` 与 `:core:jvmTest` 均成功，证明接线在 common 源集可编译可运行。
所以**没有 blocker**，不需要换接线方式。

### 3. 开关默认关闭，秒级回滚

`CryptoShadow.nativeDecideEnabled()` 接口默认 `false`；JVM 平台实现 `CryptoDecisionSwitch.enabled()`
只在系统属性 `tenon.crypto.nativeDecide` 或环境变量 `TENON_CRYPTO_NATIVE_DECIDE` 显式为
`true` 时返回 true。默认 LIVE 不可达，开/关即生效，无安全策略含义。
新增 `nativeDecideDefaultsToOff()` 把接口默认值钉死。

## 真跑读数

### 功能级（`:core:jvmTest`，注入 hook 走与真 native 同一条 decide 分支）

`CryptoShadowTest` 10/10 绿（原 5 条 + 新增 5 条）：

| 用例 | 读数 |
|---|---|
| `productionCallSitesTakeRustValueWhenEnabledAndAgreeing` | 两个生产调用点 `nativeDecisions=2`，`decisionFallbacks=0`、`decisionDivergences=0`；返回值与 Kotlin 原值逐字节一致（verify=OK、artifact 校验=true） |
| `productionCallSitesFailClosedWhenRustDiverges` | 开关开但 Rust 注入相反值：结果**不变**，`nativeDecisions=0`、`decisionDivergences=2`，report 含 `isSha256Hex` 分歧行 |
| `productionCallSitesFallBackWhenSwitchOff` | 两侧一致但开关关：`nativeDecisions=0`、`decisionFallbacks=2`，结果不变 |
| `productionCallSitesFallBackWhenNativeAbsent` | 开关开但 verdict=null：`nativeDecisions=0`、`decisionFallbacks=2`、`fallbackCalls=2`，结果不变、不崩 |
| `nativeDecideDefaultsToOff` | 接口默认 `false` |

`ArtifactVerificationTest` 4/4 绿（三态、大小写/63 位坏形状、差一字符 MISMATCH 全部不变）。
`shadowLedgerReportsInjectedDivergence` 反向注入仍报红：
`artifactVerify kotlin=UNDECLARED rust=INJECTED`，`diffs=1`。

### 行为等价

- `shadowZeroDiffsOnProductionPath`：118 条 golden（validation 三类薄校验 + QR）经裁决入口，
  `diffs=0`。本机未配置 `tenon.rust.lib`，测试如实打印
  `[CRYPTO-SHADOW] 没验到：native 未配置，native 双跑路径未执行；这不是通过`——**不冒充通过**。
- `CryptoRustBridgeTest.validationFallbackPathMatchesKotlinGoldenByteForByte`：73/73 逐字节一致。
  接线后 `artifact_verify` 的 Kotlin fallback 会经 `ArtifactVerification.verify` 再走一次
  `nativeOnlyIsSha256Hex`，native 缺席时多记一次 bridge `fallbackCalls`：17 条 artifact_verify
  中 12 条 declared 非空 ⇒ `73 + 12 = 85`。该用例的精确计数断言从 `73L` 改为
  `73L + extraShadowFallbacks`（按 golden 动态算出 12），**仍是精确等值断言，没有放宽、没删用例**；
  把生产接线撤掉它立刻变红（85→73），是一条真断言。

### 逐字节对拍门禁（`-PcryptoParity.requireArtifact=true`，SKIP 升为 FAIL）

| 门禁 | 读数 |
|---|---|
| `cryptoParityGate --check` | `[PASS] 62/62 条逐字节一致`（sha256=14 / hmac=10 / pbkdf2=10 / aes-seal=20 / aes-open=8） |
| `cryptoParityGateSelfTest` | 16 条反向注入逐条 `exit=1`（改输出/改输入/改 salt/改迭代/改 key/改 nonce/改 aad/改 plaintext/少一条 golden），未注入 `exit=0` |
| `qrParityGate --check` | 61/61 逐字节一致 |
| `validationParityGate --check` | 73/73 逐字节一致（含 `is_sha256_hex`、`artifact_verify` 两条本批相关判据） |
| 两个 self-test | 全部注入判红，未注入为 PASS |

`cargo test -p tenon-crypto-stdlib`：10 passed / 0 failed（含 `all_kotlin_validation_golden_match_byte_for_byte`
与 `validation_reverse_injections_are_detected`）。

### 全量回归

`:core:jvmTest --continue --max-workers=1`：**1136 tests / 10 failures / 34 skipped**。
10 条失败全部是本机缺 luciola 原生库导致的环境性失败，与本增量无关，逐条如实标注：

- `DeviceTrustPolicyStoreTest` 4 条
- `SecretlessPairingAdmissionTest` 6 条

均报 `NoClassDefFoundError` → `ExceptionInInitializerError at NativeLibrary.java:325`。
切权威前这批就是红的；补齐 `TENON_LUCIOLA_NATIVE` 后应当转绿（本机未补，不伪装已验）。
除这 10 条外无新增失败；`CryptoShadowTest` / `CryptoRustBridgeTest` / `ArtifactVerificationTest`
全部通过。

门禁全集（AGENTS §1 的 34 个 Gradle 门禁，`--continue`）：
**BUILD SUCCESSFUL in 2m 12s，0 条 FAILED**，其中与本批直接相关的
`cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` / `commonJvmApiGate` /
`cryptoParityGate(+SelfTest)` / `validationParityGate(+SelfTest)` / `qrParityGate(+SelfTest)` /
`protocolParityGate(+SelfTest)` 全绿。
`python3 tools/unused-imports.py --check` → `OK：没有未使用的 import`（exit=0）；
`python3 tools/check-design-palette.py --css-vars` → 原型与桌面 Web UI 均 OK（exit=0）。
本批未改任何协议/存储/UI，因此未触及设计/协议类门禁的基线。

## 诚实边界（这批**没有**做什么）

1. **只切了 `isSha256Hex` 一个判据**。`decide()` 现在具备采信能力，但生产调用点只接了这一个；
   `TlsPinParse` / `ArtifactVerify` / `QR` 的 `decide*` 入口仍无生产调用（只在 jvmTest 出现），
   本轮不动。
2. **Kotlin 原函数仍然计算**，所以这是"权威来源切换"，**不是性能优化**：native 一致时 Kotlin
   那份照样算一遍作对拍基准。性能收益要等把 fallback 计算真正省掉才谈得上，本批不做。
   同理，因为只在 `rust == kotlin` 时切，**返回值层面无法区分 Rust 值与 Kotlin 值**——
   "生产真的拿到 Rust 值"由 `nativeDecisions` 计数与源码审查证明，不靠返回值差异（也不该靠）。
3. **AES 解密（历史密文）完全没碰**。AES-GCM open 走历史数据，风险最高，留到最后 + 真机验证后。
4. **有状态层没切**：Session/Codec/Persist 三处 shadow 仍是只观测/计数，不采信 Rust 值。
5. **真机未验**。本机没有配置 JNI `tenon.rust.lib`（worktree 内也不存在该 dylib），因此
   "native 可用且开关打开"的正向证明用的是注入的 `CryptoShadow` hook——它走的是与真 native
   **完全同一条 `decide()` 分支**，分支逻辑已被钉死；但与 Rust 库的逐字节等价由 cargo oracle
   的 parity gate 证明，不是由本机 JNI 运行证明。任务描述里"JNI dylib 全局 target 带 11 crypto
   符号"这一前置在本环境无法核实，如实记为未验。
6. **不刷基线、不放宽断言、不删用例、不改安全策略开关语义、生产代码无新增硬编码中文**。
   Kotlin fallback 函数保留不删；缺 native / 开关关 / 注入分歧一律 fail-closed 回 Kotlin。
