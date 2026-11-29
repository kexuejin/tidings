# CryptoShadow 生产权威切换（第四批 / 最后一批）：只切 AES seal（加密），不切 open（解密）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 工作树：`ra-orch`（本批起点 HEAD `1219b115`，前三批 isSha256Hex + QR + TlsPin + ArtifactVerify 已完成）。用户批准持续切权威。
> 本文是**真跑读数 + 源码证据**，不是设计意图。诚实边界见文末。
> 本批新增一条 verdict（seal）与一条生产接线，并新增 open 零改动守卫；`decide()` 的切权威逻辑一字未改。

## 0. 工作树标识的一处不一致（如实标注）

任务书写「工作树复用 ra-orch（HEAD `01a2b572`）」，但实测：

| 工作树 | HEAD | 树哈希 |
|---|---|---|
| `refactor/ra-orch` | `1219b115` | `c58015c7…` |
| `refactor/im-agent-decouple` | `01a2b572` | `c58015c7…` |

两棵树的 **tree hash 完全相同**（`c58015c77797d34f97cb6a7d01b643b2eb05bbef`），即字节级同一份代码；差异只在分支名与提交元数据。
按任务书指定的**工作树名 `ra-orch`** 落地（该树 status 干净、前三批均在此完成）。`im-agent-decouple` 另有一个与本任务无关的未跟踪 `rust/lan-address-rs/`，未触碰。

## 1. 这批到底改了什么（以及**没**改什么）

### 1.1 接线点：全仓只有一个生产 seal 调用

全仓 grep（排除测试）结果：`aes256GcmSeal` 的生产直接调用点只有 **`core/.../persist/RecoveryBundle.kt` 的 `sealBundle()`**：
- `RecoveryActions.exportRecoveryBundleOrThrow()` → `RecoveryBundle.sealBundle()` → 全量快照导出（密文写进恢复包，属于**新生成数据**）。
- 其余命中均为 `Aes256Gcm.kt` 定义本身、`CryptoRustBridge.aes256GcmSealHex` 的 Kotlin fallback lambda（只被 golden 用例使用），以及测试。

所以这不是「没有接线点」，而是**接线点少（仅一条）**。没有为凑数硬造调用点；其余可能的加密点（如 luciola 传输信道）本就不走本仓 crypto-stdlib seal，不在本批范围。

改动：该调用改为 `aes256GcmSealAuthoritative(key, nonce, plaintext, header)`（新文件 `AesSealAuthority.kt`），Kotlin 原 `aes256GcmSeal` 仍每次先算一遍作为 fallback / 对拍基准。

### 1.2 权威入口（复用第一批已证明的 `decide()`，未改其逻辑）

- `CryptoShadow` 新增 `aes256GcmSealVerdict(key, nonce, plaintext, aad): String?`，默认 `null`（缺席 = fallback）。
- `CryptoShadowSupport.decideSeal(..., kotlinHex)` 直接委托给同一个 `decide("aesGcmSeal", kotlin, native)`：
  - `rust == null` → fallbackCalls++ / decisionFallbacks++，返回 Kotlin 密文；
  - `!nativeDecideEnabled()` → decisionFallbacks++，返回 Kotlin 密文；
  - `rust != kotlin` → decisionDivergences++、入差异台账，返回 Kotlin 密文；
  - **只有** native 在场 + 开关打开 + `rust == kotlin` → nativeDecisions++，返回 Rust 密文 hex。
- `CryptoRustBridge` 新增 `nativeOnlyAes256GcmSealHex()`（复用既有 `nativeOnly` 模板，异常/缺席返回 null）。
- `CryptoShadowPlatform.jvm` 把该 verdict 接到桥；Android / iOS 的平台安装仍是 `install(null)`，生产保持 100% Kotlin。
- `CryptoDecisionSwitch` 未改：`nativeDecideEnabled()` 默认 `false`，只认显式系统属性/环境变量，秒级回滚。

### 1.3 open（解密）路径零改动 —— 本批最重要的红线

| 位置 | 状态 |
|---|---|
| `RecoveryBundle.openBundle()` 的 `aes256GcmOpen(...)` | **一字未改**（仍是 Kotlin 原实现） |
| `RecoveryBundle.importIdentity()` | **一字未改** |
| `RecoveryActions.importRecoveryBundleOrThrow()` / `RecoveryService` | **一字未改** |
| `CryptoShadow` / `CryptoShadowSupport` / `CryptoShadowPlatform.jvm` | **没有任何 open verdict / decideOpen / nativeOnly open** |
| `CryptoRustBridge.aes256GcmOpenHex()` | 既有迁移代码，仍只被 golden/测试使用，**未接生产、未接裁决** |

**理由**：AES open 面对的是用户历史恢复包密文。对拍只覆盖 GCM 公开向量 + 块边界（seal20 / open8），不是用户真实历史密文；一旦把解密权交给未对拍的 native，用户历史数据解不开且不可逆。seal 只产出新数据，即使出问题也不影响存量，风险等级完全不同。

## 2. open 零改动守卫（含反向注入证明）

新文件 `AesOpenAuthorityGuardTest.kt`（`:core:jvmTest`，随八模块测试与 CI 常跑）四条：

1. `openPathUsesKotlinAesGcmOpenAndNoAuthorityEntry`：剥注释后取 `openBundle` / `importIdentity` 活代码块，断言仍含 `aes256GcmOpen(` 且**不含任何权威入口符号**（`CryptoShadowSupport` / `CryptoRustBridge` / `nativeOnly` / `decide*` / `AesSealAuthority` / `CryptoDecisionSwitch` / seal verdict 等）。
2. `recoveryActionsAndServiceHaveNoAuthorityCall`：应用层 `RecoveryActions.kt` / `RecoveryService.kt` 全文件活代码同样不得出现权威入口符号。
3. `noNativeOpenVerdictOrDecideOpenExists`：四个权威层生产文件的活代码不得出现 `aes256GcmOpenVerdict` / `nativeOnlyAes256GcmOpen` / `decideOpen` / `openVerdict` —— 从结构上禁止后来者加解密裁决。
4. `guardDetectsAuthorityInjectedIntoOpenPath`：把裁决层调用与 bridge 调用分别注入 open 路径活代码，守卫必须判红（证明不是恒真）。

**真反向验证（改真源码，不是合成字符串）**：在 `openBundle()` 内注入一行可编译的
`val injected = com.kapp.tenon.core.crypto.CryptoShadowSupport.decideSeal(...)`，跑守卫 →
`AesOpenAuthorityGuardTest.openPathUsesKotlinAesGcmOpenAndNoAuthorityEntry` **FAILED**
（`java.lang.AssertionError at AesOpenAuthorityGuardTest.kt:63`，`4 tests completed, 1 failed`，Gradle `BUILD FAILED`）。
随后从字节备份恢复，`shasum` 前后一致（`9e0561d2…`），`grep injected` 为 0。守卫确实在测这条红线。

## 3. 真跑读数

### 3.1 功能级（`:core:jvmTest`；native 正向分支用同路径注入 hook 走与真 native 同一条 `decide()`）

`CryptoShadowTest` **32/32 绿**（前三批 27 条 + 本批 5 条，`tests=32 failures=0 errors=0`）；
`AesOpenAuthorityGuardTest` **4/4**；`RecoveryBundleTest` **13/13**；`CryptoRustBridgeTest` **6/6**；`Aes256GcmTest` **7/7**。

| 本批用例 | 读数 |
|---|---|
| `aesSealProductionTakesRustCipherWhenEnabledAndAgreeing` | 开关开 + 两侧一致：`nativeDecisions=1`、`decisionDivergences=0`、`decisionFallbacks=0`；同参关开关得到的密文**逐字节相同**；用该包走 `openBundle` 成功（Kotlin 仍能解开） |
| `aesSealProductionFailClosedWhenRustDiverges` | Rust 密文改一位：结果回 Kotlin、`nativeDecisions=0`、`decisionDivergences=1`、report 含 `aesGcmSeal`；密文与 Kotlin 基线逐字节相同且可解开 |
| `aesSealProductionFallsBackWhenSwitchOff` | 两侧一致但开关关：`nativeDecisions=0`、`decisionFallbacks=1` |
| `aesSealProductionFallsBackWhenNativeAbsent` | 开关开但 verdict=null：`nativeDecisions=0`、`fallbackCalls=1`、`decisionFallbacks=1`，不崩 |
| `aesSealAuthorityMatchesAllGoldenCiphertexts` | 20 条 seal golden 经生产权威入口逐字节一致，`[BATCH4-SEAL-GOLDEN] n=20 nativeDecisions=20` |

双跑台账：`[CRYPTO-SHADOW-STATS] n=118 {diffs=0, nativeCalls=0, fallbackCalls=154, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=154}`。
本机未配 `tenon.rust.lib`，`nativeCalls=0` 属**「没验到，这不是通过」**路径；native 正向分支由注入 hook 走同一 `decide()` 分支验证，逐字节等价由 parity gate + cargo oracle 证明。

### 3.2 行为等价与回归

- 恢复包相关测试 + `CryptoShadowTest` 全绿（见 3.1）。
- 全量 `:core:jvmTest --continue --max-workers=1`：**1162 tests / 10 failures / 34 skipped**。
  第三批为 1153/10/34，**+9 正好是本批新增的 5 条 seal 测试 + 4 条守卫测试**，失败数不增。
  10 条失败仍是既有 luciola 原生库环境性失败（`Unable to load library 'luciola_uniffi'`），落在
  `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`。
- 八模块测试（同上参数）：`:app:jvmTest` 1307/0、`:cli:test` 7/0、`:agent-contract:test` 33/0、
  `:orchestration:test` 673/0/1skip、`:composeApp:jvmTest` 922/0、`:composeApp:testAndroidHostTest` 459/0；
  另两条既有环境性失败与第三批一致：`:agentNode:test` 783/1/1skip（`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，预期 UNKNOWN 实得 AUTHENTICATED，agy CLI 环境），
  `:desktopApp:test` 389/1（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`，build.gradle.kts 源码守卫）。
  两条均已在第三批用干净 HEAD `git stash` 复现，非本批引入。

### 3.3 逐字节对拍门禁与门禁全集（本批未刷基线、未放宽断言、未删用例）

| 门禁 | 读数 |
|---|---|
| `cryptoParityGate` | `[golden 覆盖] sha256=14 / hmac=10 / pbkdf2=10 / aes256_gcm_seal=20 / aes256_gcm_open=8 / 共 62`；`[PASS] 62/62 条逐字节一致` |
| `cryptoParityGateSelfTest` | 17 项注入（含改 seal 输出 / key / nonce / aad / plaintext、改 open 输出、少一条）逐条判红，PASS |
| `validationParityGate` / `qrParityGate` / `protocolParityGate` | 73/73、61/61、549/549；各自 self-test 全部注入判红，PASS |
| 门禁全集（AGENTS §1 清单，含新增的 platform/topic/entity/orchestrator/crypto/qr/validation 等） | 34 个任务 `BUILD SUCCESSFUL`，**0 条 FAILED**（含 `cjkLiteralGate`、`constructionTraceGate`、`commonJvmApiGate`、`envDependentTestGate`） |
| `cargo test`（crypto-stdlib） | `10 passed / 0 failed`（与第三批一致，无回退） |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import`（exit=0） |
| `python3 tools/check-design-palette.py --css-vars` | 原型与桌面 Web UI 的 CSS 变量/色值语义均通过（exit=0） |

## 4. fail-closed 反向验证（真跑）

1. **注入分歧**：Rust 密文改一位，Kotlin 密文原样落盘，`nativeDecisions=0`、`decisionDivergences=1`，report 含 `aesGcmSeal`。未对拍密文绝不成为输出。
2. **关开关**：两侧一致也不采信，`nativeDecisions=0`、`decisionFallbacks=1`。
3. **缺 native**：verdict=null，`nativeDecisions=0`、`fallbackCalls=1`，不崩。
4. **open 守卫反向注入**：真源码注入权威调用 → 守卫 FAILED（见 §2）；恢复后 shasum 一致。
5. **接线反向验证（AGENTS §4）**：seal 接线若不存在，`aesSealProductionTakesRustCipherWhenEnabledAndAgreeing` 的 `nativeDecisions=1` 断言必然为 0 而变红 —— 该断言确实在测这条接线，不是假绿。

## 5. 诚实边界（这批**没有**做什么）

- **只切 seal（加密），open（解密）未切**，且零改动；历史恢复包明文仍由 Kotlin 解出。这是本批最重要的边界。
- **历史密文未验**：对拍只覆盖 GCM 公开向量 + 块边界（seal20 / open8），不含任何用户真实历史恢复包密文；因此 open 保持 Kotlin 是唯一安全选择。
- **真机未验**：本机未配 JNI `tenon.rust.lib`（工作树内也不存在该 dylib），「native 可用时 `nativeDecisions++`」来自注入 hook 走同一 `decide()` 分支，不是本机 JNI 实跑证明；与 Rust 库的逐字节等价由 parity gate + cargo oracle 证明。
- **接线点少**：生产 seal 只有 `RecoveryBundle.sealBundle()` 一条（全量快照导出），没有硬造其它调用点；未走本仓 crypto-stdlib 的加密路径不在本批范围。
- **返回值层面无法区分 Rust/Kotlin**（只在 `rust == kotlin` 时切，靠 `nativeDecisions` 与源码证明）；Kotlin 原 seal 仍每次计算，所以这不是性能优化。
- Android / iOS 的平台安装仍是 `install(null)`，生产保持 Kotlin；移动端不因本批变化。
- 开关默认 `false`（接口默认 + `CryptoDecisionSwitch` 仅显式 true 打开），秒级回滚。
- 生产代码未新增硬编码中文；注释只讲符号与判定规则，无日期 / 路径 / 行号引用。
