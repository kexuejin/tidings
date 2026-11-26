# 完整剥离 3c 第一步：四函数 Rust crate / seam / 对拍门禁移除（真跑证据）

工作树：`refactor/ra-orch`，基线 HEAD `6d5d59b9`（3b 完成点）。本条为 3c-1：
只删 4 个函数级 Rust crate/seam、4 道对拍门禁及其全部引用；不动 3a 恢复的 Kotlin 算法，
不动 bot 影子 / 能力矩阵 / 其余门禁与 crate。

## 1. 删了什么

### 1.1 两个完整 crate 目录
| 目录 | 原用途 |
|---|---|
| `crates/truncate-table-text/` | `truncate_table_text` 表格文字按字节截断 |
| `crates/transfer-speed/` | `next_transfer_speed` EMA 采样 |

一并删除其 Cargo.toml、`src/{lib,pure,wire,c_abi}.rs`、`src/bin/*-oracle.rs`、
`cases/manifest.json`、`src/cinterop/*.h`。

### 1.2 两个嵌在 A 类 crate 里的 B 类 seam（只切 seam，不删 crate 本体）
| crate | 删除内容 | 保留内容 |
|---|---|---|
| `crates/session/` | `clamp_group_title` + `clamp_group_title_wire` + `GROUP_TITLE_LIMIT`、对应 C ABI `session_clamp_group_title_wire`、头文件声明、oracle bin、`group-title.jsonl`/`group-title-manifest.json`、两条 Rust 单测 | `clamp_utf8` / `clamp_group_text` / `clamp_direct_text` / `can_transition`、`session-random-oracle`、`clamp.jsonl`、`session-random-*` 全部保留 |
| `crates/transport/` | `src/offer_retry.rs` 整个 + `lib.rs` 的 `mod` 声明、两个 C ABI `transport_offer_retry_backoff_wire` / `transport_offer_budget_wire`、头文件声明、oracle bin、`offer-retry.jsonl`/`offer-retry-manifest.json`、对应 c_abi 单测 | luciola 链路、`encode/decode_chunk/ack`、`transport-parity-oracle`、transport 固定/随机 golden 全部保留 |

### 1.3 JNI / C ABI / iOS 装配
- `crates/Cargo.toml`：移除 workspace member `"transfer-speed"`（另一 crate 本不在显式列表，靠依赖自动纳入）。
- `crates/tenon-jni/Cargo.toml`：移除 `truncate-table-text` / `transfer-speed` 依赖。
- `crates/tenon-jni/src/lib.rs`：移除 `pub mod transfer_speed;` / `pub mod offer_retry;`。
- `crates/tenon-jni/src/crypto.rs`：移除 `Java_..._CryptoNative_truncateTableText` 导出。
- `crates/tenon-jni/src/transfer_speed.rs`、`crates/tenon-jni/src/offer_retry.rs`：整文件删除。
- `crates/tenon-jni/src/session.rs`：移除 `Java_..._SessionNative_clampGroupTitleWire` 导出。
- Kotlin 侧 `@JvmName` 声明移除 5 条（4 seam、offer-retry 含 backoff+budget 两函数）：
  `truncateTableText` / `nextTransferSpeed` / `offerRetryBackoff` / `offerBudget` / `clampGroupTitleWire`，
  以及对应的 `nativeOnly*` 转发方法；4 个平台 install 点改为 `install(null)`，
  iOS 侧 3 个 cinterop 包装对象与 4 条 chain/cinterop 测试、`truncate_table_text.def` /
  `transfer_speed.def` 删除；`rust-interop/build.gradle.kts` 移除两个 cinterop 登记。
  3b 恢复的 `RestoredKotlinAlgorithms.kt` 与四个 Kotlin 算法**原样保留**。

### 1.4 四道门禁与三处同源登记
删除 `tools/{transport-table-text,transport-speed,offer-retry,group-title}-parity.py`
与对应 `*-parity-gate.gradle.kts`（共 8 文件）及 `build.gradle.kts` 的 4 行 `apply(from)`。
三处同源同步：`AGENTS.md` §1 清单 4 行 + §2.1 表 7 行、`README.md` 4 行、
`.github/workflows/ci.yml` 8 行门禁名 + 4 行 `requireArtifact` —— 全部删除，删除后
`grep -rE "transportTableTextParity|transportSpeedParity|offerRetryParity|groupTitleParity"`
在配置与源码中 0 命中（仅历史证据文档保留叙述）。

### 1.5 golden 语料先迁后删（关键）
3a 的 `RestoredKotlinAlgorithmsParityTest` **确实依赖**这 4 份语料（和任务书里的假设不同）：
先把 1100 条全部 `git mv` 到 `core/src/jvmTest/resources/rust-strip-golden/`：
`truncate-table-text.jsonl` 235、`transfer-speed.jsonl` 304、`group-title.jsonl` 180、
`offer-retry.jsonl` 381。5 个 Kotlin 测试文件的读取路径同步改到新位置；旧 crate 目录里的
原文件随 crate 一并删除。语料一条没丢、断言一条没放宽。

## 2. 真跑读数（磁盘已腾出，本条全部实跑，不是静态推断）

| 验证 | 命令 | 结果 |
|---|---|---|
| Rust 工作树编译+测试 | `CARGO_TARGET_DIR=/private/tmp/ra-orch-cargo-target cargo test --workspace` | **EXIT=0**，44 个测试二进制，**186 passed / 0 failed**；无 `error[` |
| Kotlin 相关类（真跑） | `./gradlew :core:jvmTest --tests <5 个类>` | **BUILD SUCCESSFUL**；`RestoredKotlinAlgorithmsParityTest` 6/6、`TransferTableTextBridgeTest` 3/3、`TransferSpeedBridgeTest` 3/3、`OfferRetryBridgeTest` 3/3、`GroupTitleBridgeTest` 3/3 |
| 1100 golden 逐字节 | 同上，test stdout | `[RESTORE-PARITY] truncateTableText 235/235`、`nextTransferSpeed 304/304`、`clampGroupTitle 180/180`、`offerRetry 381/381` —— **1100/1100 一致** |
| 门禁全集（删掉 4 个后） | `./gradlew <AGENTS §1 剩余全部门禁> :desktopApp:verifyTenonJniNative --continue` | **BUILD SUCCESSFUL in 3m56s**，104 tasks；`cjkLiteralGate` 90=90、`constructionTraceGate` 0、`staleCommentRefGate` 0、`commonJvmApiGate` 0、`envDependentTestGate` 0、`protocolParityGate` 707/707、`transportParityGate` 36/36、`transportRandomDiffGate` 500/500、`sessionRandomDiffGate` 500/500、`persistRandomDiffGate` 600/600、`qrRandomDiffGate` 500/500、`tenonContractParityGate` 2639/2639 等全绿；各 SelfTest 反向注入逐条判红 |
| 两个独立检查 | `python3 tools/unused-imports.py --check`、`python3 tools/check-design-palette.py --css-vars` | 均 **EXIT=0** |
| JNI 符号数 | `python3 tools/verify-tenon-jni-native.py --lib desktopApp/resources/common/native/libtenon_jni.dylib` | **PASS 15/15**（`nm -gU`）；基线 HEAD 的 `@JvmName` 数 = 15(CryptoNative)+5(SessionNative)=**20**，删除后 11+4=**15**，减少 **5**（4 个 seam，offer-retry 有 2 个 JNI 函数）；预置 dylib 仍含旧符号，门是「期望 ⊆ 实际」的子集校验，因此符号数下降后自动 PASS，无需重编 dylib |

### 2.1 `:core:jvmTest` 全量与红项归属（诚实边界）
全量 `./gradlew :core:jvmTest --no-build-cache` 实跑：**1250 tests completed, 29 failed, 34 skipped**。
29 条红项全部是本步之前就存在的，与本步删除无关：

- **19 条断言红**：3b（HEAD `6d5d59b9`）把六个 DecisionSwitch 默认值从「未设置即采信 Rust」
  反转为「未设置即回 Kotlin」，其提交信息已明确写「依赖『默认采信 Rust』的接线测试会红，
  按约束未放宽断言、未删用例，已如实记入证据文档」。分布在 `CryptoShadowTest`(2)、
  `CodecShadowTest`(2)、`PersistShadowTest`(2)、`SessionShadowTest`(3)、
  `CryptoRustBridgeTest`(1)、`MobileAuthoritySwitchWiringTest`(3)、
  `PersistCutoverTest`(2)、`ProtocolCutoverTest`(2)、`SessionCutoverTest`(2)。
  本步按硬约束**未改这些断言、未删用例、未放宽判据** —— 它们属于 3c 后续步骤
  （删除 Switch/Shadow/Support/Bridge）统一处理。
- **10 条 native 缺库红**：`DeviceTrustPolicyStoreTest`(4)、`SecretlessPairingAdmissionTest`(6)
  因本机缺 `libluciola_uniffi.dylib` 报 `UnsatisfiedLinkError` / `NoClassDefFoundError`
  （`NativeLibrary.java`），是任务书已声明的环境限制。
- 与本步直接相关的 5 个类（1100 golden + 4 BridgeTest）在全量与定向两次运行中**均全绿**。

## 3. 变更规模与自检

- `git diff HEAD --stat`：**89 files changed, 86 insertions(+), 5585 deletions(-)**。
- 工作区 crate 目录 37 → 35；只少 2 个整 crate；`session` / `transport` 两 crate 仍在 workspace
  且测试全绿（见上 186 passed）。
- 三处同源（AGENTS §1/§2.1、README、ci.yml）删除后 0 命中，口径一致。
- 未删除任何无关 crate / 门禁 / 用例；未改 golden 期望；未新增硬编码中文或个人绝对路径。
- 提交后自检：`tools/design-converge-apply.py`（apply 脚本）与剩余 6 个 `tools/*-parity.py`
  门禁本体均在 HEAD；迁移后的 4 份 golden 与 `RestoredKotlinAlgorithms.kt` 均在 HEAD。

## 4. 未覆盖 / 边界

- iOS 编译未跑（本机无 Xcode simulator 目标）；本步只做源码级 cinterop 装配删除，
  iOS 链路由 `TransferSpeedBits.ios.kt` 等保留的 actual 与剩余 cinterop 保证。
- 预置 `libtenon_jni.dylib` 未重编（本仓 dylib 是机器产物、不入库）；JNI 门证明符号集
  「声明 ⊆ 二进制」，符号数下降后仍 PASS。要验证「二进制不再导出旧 4/5 个符号」需重编 dylib，
  属于 3c 后续打包步骤。
- 全量 `:core:jvmTest` 的 29 条红项按 3b 原始约束保留，见 §2.1；本条只承诺「相关类不回退」。
