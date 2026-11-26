# CryptoShadow 生产权威切换（第三批）：ArtifactVerify（产物完整性校验）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 工作树：`ra-orch`（起点 HEAD `f963cc56`，前两批 isSha256Hex + QR + TlsPin 已完成）。用户批准持续切权威。
> 本文是**真跑读数 + 源码证据**，不是设计意图。诚实边界见文末。
> 本批只做生产接线，**没有改** `CryptoShadowSupport.decide()` 的切权威逻辑（第一批已做），
> **没有碰** AES seal/open（最高风险，留第四批）。

## 1. 这批到底改了什么

前两批把 `decide()` 改成「native 在场 + 开关打开 + `rust == kotlin` 才 `return rust as T`」，
并接了 isSha256Hex / QR / TlsPin。本批接第三判据——`ArtifactVerification.verify` 的 OK/MISMATCH
比对（中风险安全边界，非密文解密）：

- 生产 `core/.../ArtifactVerification.kt` 的 `verify()`：先按原逻辑算出 `kotlinStatus`
  （`declared == actualHex ? OK : MISMATCH`，保留作 fallback 与对拍基准），
  再交给 `CryptoShadowSupport.decideArtifactVerify(declared, actualHex, kotlinStatus.name)`。
- **两态不混判红线保持**：`declared` 空 → `UNDECLARED`、`declared` 非 hex → `UNDECLARED`、
  `actualHex == null` → `FILE_MISSING` 三处**提前返回**仍在 decide 之前，绝不把这两态送进裁决。
  即使 native 对缺文件谎报 OK，也走不到采信分支。
- 返回值由 decided 字符串**白名单映射**回 `Status`（只认 `OK` / `MISMATCH` 名）；
  畸形/未对拍值一律回 `kotlinStatus`，安全校验绝不因异常形状抛错或改判。
- `CryptoShadow.kt` 的 `decide()`、`CryptoDecisionSwitch`、`CryptoRustBridge` 的 fallback、
  `CryptoRustBridge.nativeOnlyArtifactVerify` 一字未改；AES seal/open 未碰。
- 精确计数断言随真实调用数更新（非放宽）：`CryptoRustBridgeTest` 的 fallback
  从 `73 + 12` 更新为 `73 + 12 + 6 = 91`（12 = declared 非空的 artifact 行，
  6 = declared 合法小写 64-hex 且 actual 非空、真正到达比对的行，均从 golden 现算）；
  第一批 `CryptoShadowTest` 三处计数据实更新，全部仍为精确等值断言。

## 2. 生产调用点证据（全仓 grep，非测试调用）

| 位置 | 形态 | 是否经 verify 间接接权威 |
|---|---|---|
| `composeApp/.../feature/agents/AgentApprovalCards.kt:950` | 生产 UI 判据展示（OK/MISMATCH/UNDECLARED/FILE_MISSING 四态分支） | **是**，调 `ArtifactVerification.verify` → 自动接权威入口 |
| `core/.../CryptoRustBridge.kt:268` | `CryptoRustBridge.artifactVerify` 的 Kotlin fallback lambda | **是**，调 `ArtifactVerification.verify`；且 shadow hook 用的是 `nativeOnlyArtifactVerify`（缺席返回 null），与这条 fallback 不互调，**无递归** |
| `crates/crypto-stdlib/tools/RecordValidationGolden.kt:58` | golden 录制工具（非运行时生产路径） | 是，随 verify 接；录制值仍 Kotlin 真跑等价 |

- 没有任何生产点**直接**调 `CryptoRustBridge.artifactVerify` / `nativeOnlyArtifactVerify` /
  `CryptoShadowSupport.decideArtifactVerify` 绕过 `verify`（全仓 grep 仅测试与 bridge 自身）。
- 任务提到的 `verifyReport` 全仓命中都是 `orchestration.TicketVerification.verifyReport`（git patch
  验证），与产物 sha256 校验无关，不在本批范围。
- `python3 tools/unused-imports.py --check` → `OK：没有未使用的 import`（exit=0）。

## 3. 真跑读数

### 3.1 功能级（`:core:jvmTest`，注入 hook 走与真 native 同一条 `decide()` 分支）

`CryptoShadowTest` **27/27 绿**（前两批 21 条 + 本批新增 6 条，XML：`tests=27 failures=0 errors=0`）；
`ArtifactVerificationTest` **4/4**；`CryptoRustBridgeTest` **6/6**。本批 6 条逐条覆盖入口的四分支与两态红线：

| 用例 | 读数 |
|---|---|
| `artifactVerifyProductionTakesRustValueWhenEnabledAndAgreeing` | 开关开 + 两侧一致：`nativeDecisions=4`（两次 verify 各 isSha256Hex + artifactVerify 共 4），`divergences=0`；OK 与 MISMATCH 两值不变 |
| `artifactVerifyProductionFailClosedWhenRustDiverges` | 开关开但 Rust 对不一致产物也报 OK：结果仍 `MISMATCH`，`nativeDecisions=1`（只有 sha 被采信）、`decisionDivergences=1`，report 含 `artifactVerify` |
| `artifactVerifyProductionFallsBackWhenSwitchOff` | 两侧一致但开关关：`nativeDecisions=0`、`decisionFallbacks=2`，Status 不变 |
| `artifactVerifyProductionFallsBackWhenNativeAbsent` | 开关开但 verdict=null：`nativeDecisions=0`、`fallbackCalls=2`、`decisionFallbacks=2`，不崩 |
| `artifactVerifyProductionKeepsTwoStateNoMixing` | hook 对缺文件/未声明也谎报 OK：`verify(validHex,null)=FILE_MISSING`、`verify(null,validHex)=UNDECLARED`、`verify(63hex,validHex)=UNDECLARED`，且 `nativeDecisions=0`（三态根本不进裁决） |
| `artifactVerifyProductionMatchesAllGoldenStatuses` | 17 条 artifact_verify golden（UNDECLARED 10 / FILE_MISSING 1 / MISMATCH 4 / OK 2）经生产 verify 逐条一致，`[BATCH3-ARTIFACT-GOLDEN] n=17` |

双跑台账：`[CRYPTO-SHADOW-STATS] n=118 {diffs=0, nativeCalls=0, fallbackCalls=154, nativeDecisions=0, decisionDivergences=0, decisionFallbacks=154}`。
本机未配 `tenon.rust.lib`，`nativeCalls=0` 属**「没验到，这不是通过」**路径；native 正向分支用
同路径注入 hook 验证（见 §4），与 Rust 库的逐字节等价由 §3.3 证明。

### 3.2 行为等价与回归

- `validationFallbackPathMatchesKotlinGoldenByteForByte`：**73/73 逐字节一致**，
  fallbackCalls 精确断言 `73 + 12 + 6 = 91`（撤掉本批接线即从 91 掉回 85，断言立刻红）。
- `validationNativePathMatchesKotlinGoldenByteForByte`：nativeCalls 精确 73 + 5 注入 = 78（未受本批影响）。
- 全量 `:core:jvmTest --continue --max-workers=1`：**1153 tests / 10 failures / 34 skipped**。
  10 条失败全为既有 luciola 原生库环境性失败（`Unable to load library 'luciola_uniffi'` /
  `NoClassDefFoundError: uniffi.luciola_uniffi.UniffiLib`，落在 `DeviceTrustPolicyStoreTest`
  与 `SecretlessPairingAdmissionTest`），**无新增失败**（第二批为 1147/10，本批 +6 条新测试）。
- 八模块测试：`:core:jvmTest` 上述 10 条 + `agentNode:test` 1 条
  （`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，agy CLI 环境）
  + `desktopApp:test` 1 条（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`，
  build.gradle.kts 源码守卫）。后两条已用 `git stash` 在干净 HEAD `f963cc56` 复现，为既有问题非本批引入。

### 3.3 逐字节对拍门禁（本批未刷任何基线、未放宽任何断言、未删用例）

| 门禁 | 读数 |
|---|---|
| `validationParityGate` | `[golden 覆盖] artifact_verify=17 / is_sha256_hex=14 / tls_pin_matches=8 / tls_pin_of_spki=8 / tls_pin_parse=26 / 共 73 条`；`[PASS] 73/73 条逐字节一致` |
| `validationParityGateSelfTest` | 8 条注入逐条判红（改状态输出 `val-063`、改 declared 输入 `val-063`、少一条 golden 等），PASS |
| `cryptoParityGate` / `SelfTest` | 62/62；self-test 全部注入判红，PASS |
| `qrParityGate` / `SelfTest` | 61/61（矩阵逐字节）；self-test 全部注入判红，PASS |
| 门禁全集（AGENTS.md §1 清单，含 protocol/entity/orchestrator/platform/topic 等） | `BUILD SUCCESSFUL`，**0 条 FAILED** |
| `cargo test`（crypto-stdlib） | `10 passed / 0 failed` |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import`（exit=0） |
| `python3 tools/check-design-palette.py --css-vars` | 原型与桌面 Web UI 的 CSS 变量/色值语义均通过（exit=0） |

## 4. fail-closed 反向验证（真跑）

1. **注入分歧**：Rust 对不一致产物报 `OK`，生产仍判 `MISMATCH`，`nativeDecisions=0`（artifact 值未被采信）、
   `decisionDivergences=1`，report 含 `artifactVerify`。未对拍的 Rust 值绝不成为返回值。
2. **关开关**：两侧一致也不采信，`nativeDecisions=0`、`decisionFallbacks=2`。
3. **缺 native**：verdict=null，`nativeDecisions=0`、`fallbackCalls=2`，不崩。
4. **两态不混判**：hook 对 `FILE_MISSING` / `UNDECLARED` 也谎报 `OK`，三态仍原样返回，
   `nativeDecisions=0`（不进裁决）。
5. **反向验证（AGENTS §4）**：把 `ArtifactVerification.kt` 的接线 stash 掉（回到 HEAD 原文
   `return if (declared == actualHex)...`）后，`artifactVerifyProductionTakesRustValueWhenEnabledAndAgreeing`
   立刻红——`expected:<4> but was:<2>`（只剩 isSha256Hex 两次采信）。恢复接线后重跑全绿。
   证明新增测试确实在测这条接线，不是假绿。

## 5. 诚实边界（这批**没有**做什么）

- **只切 ArtifactVerify 的 OK/MISMATCH 比对**；`isSha256Hex` / QR / TlsPin 是前两批所切，本批未改其逻辑。
- **AES seal/open 未切**（最高风险，留第四批）；`RecoveryBundle` 历史恢复包路径未碰。
- **真机未验**：本机没有配置 JNI `tenon.rust.lib`（worktree 内也不存在该 dylib），因此「native 可用时
  `nativeDecisions++`」的正向读数来自**注入 hook 走与真 native 同一条 `decide()` 分支**，不是本机 JNI
  实跑证明；与 Rust 库的逐字节等价由三条 parity gate + cargo oracle 证明。
- **返回值层面无法区分 Rust/Kotlin**（只在 `rust == kotlin` 时切，靠 `nativeDecisions` 与源码证明）；
  Kotlin 原逻辑仍每次计算，所以这不是性能优化。
- 开关默认 `false`（接口默认 + `CryptoDecisionSwitch` 仅显式 true 打开），秒级回滚。
- 生产代码未新增硬编码中文；注释只讲符号与判定规则，无日期 / 路径 / 行号引用。
