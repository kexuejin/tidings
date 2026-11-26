# core/crypto → Rust 成熟库迁移：逐字节对拍证据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

## 本增量做了什么

用 crates.io 成熟库实现 `core/crypto` 手写算法与 `core/qr/QrEncoder` 的 Rust 等价函数，并用 Kotlin 原实现真跑录制的 golden 做逐字节对拍。分五批交付（批一 SHA/HMAC/PBKDF2，批二 AES-GCM，批三 QR，批四 TlsPin/ArtifactVerification/isSha256Hex 薄校验逻辑，批五 SHA/HMAC/PBKDF2 的 JNI 接线桥端到端证明），本文累计记录：

| Kotlin 原实现 | Rust 等价函数 | 依赖的成熟库 | Cargo.lock 版本 |
|---|---|---|---|
| `sha256Hex` / `Sha256` | `sha256_hex` | `sha2` | 0.10.9 |
| `HmacSha256.compute` | `hmac_sha256_hex` | `hmac` | 0.12.1 |
| `pbkdf2HmacSha256` | `pbkdf2_hmac_sha256_hex` | `pbkdf2`（0.12.2）/ `hex`（0.4.3） | digest 0.10.7 |
| `aes256GcmSeal` | `aes256_gcm_seal_hex` | `aes-gcm`（0.10.3，workspace 内已由 luciola 传递解析，本 crate 直接声明） | aead 0.5.2 / aes 0.8.4 / ghash 0.5.1 |
| `aes256GcmOpen` | `aes256_gcm_open_hex` | 同上 | 同上 |
| `QrEncoder.encode`（字节模式/等级 M/版本 1–10） | `qr_encode` | `qrcode` 0.14.1（`default-features = false`，只用 RS 纠错/功能图案/数据排布/掩码样式/格式信息） | qrcode 0.14.1（无传递依赖） |
| `isSha256Hex` / `TlsPin.ofSpki` / `TlsPin.parse` / `TlsPin.matches` / `ArtifactVerification.verify` | 同名 Rust 函数（`src/validation.rs`） | 复用已证明的 `sha2`（`sha256_hex`）+ 严格字符串判据，无新依赖 | 同上（sha2 0.10.9），Cargo.lock 无新增 crate |

  - **批四（薄校验逻辑）**：`src/validation.rs` 实现 5 个等价函数。它们不是独立手写算法（复用已证明的 `sha256_hex`），但定义了安全/可见性语义：`TlsPin.parse` 的大小写归一与 `sha256:` + 64 位 hex 严格形状、`ArtifactVerification.verify` 的「未声明 / 缺文件 / 一致 / 不一致」四态两不混判、坏形状凭据按「没报」而非「校验失败」处理。关键实证：Kotlin `Char.isWhitespace()` 与 Rust `char::is_whitespace()` **不同**（Kotlin trim U+001C/U+1680/U+2028 但不 trim U+0085/U+200B；Rust 相反），直接用 Rust `.trim()` 会与 Kotlin 逐字节不符；因此按 Kotlin 口径实现 `kotlin_trim`（ASCII 控制空白 U+0009..U+000D/U+001C..U+001F + Unicode Zs/Zl/Zp），并用录制 golden 覆盖两侧边界钉死。
- 新 crate：`crates/crypto-stdlib/`（已注册进 `crates/Cargo.toml` workspace members，Cargo.lock 记录全部版本）。
- 格式零变化：小写 hex、大端序状态字、RFC 2104 的 ipad/opad、RFC 8018 的 `salt || INT_32_BE(blockIndex)`，以及 GCM 的 `ciphertext || tag`（16 字节 tag 在尾部）、12 字节 nonce、AAD 只认证不加密，全部由 golden 钉死；没有改任何 Kotlin 生产源码，因此没有引入"发送侧正常、接收侧解不开"的格式变化。
- `aes-gcm` 默认是 `Nonce<12>` + 128-bit tag，与 Kotlin 封装固定参数完全一致，无格式开关可调。`iterations` / `dkLen` 保持为运行时入参（与恢复包格式字段一致）；`iterations >= 1`、`dkLen >= 1`、key 32 字节、nonce 12 字节均沿用 Kotlin `require(...)` / `check(...)` 的 fail-closed 语义。
- `aes256GcmOpen` 认证失败返回 `Err` 且不产出明文，对应 Kotlin 的 `AeadException`（tag 不符 / sealed 过短），保持"认证不过不给半截数据"。
- **QR（批三）**：`qr_encode` 用 `qrcode` crate 的低层公开 API（`Bits` 字节模式 + `ec::construct_codewords` RS 纠错 + `Canvas` 功能图案/数据排布/掩码样式/格式信息）生成矩阵，只有「自动选哪个掩码」这一处按 Kotlin 的 §8.8.2 罚分口径逐行移植（`crate` 自带的 `apply_best_mask` 罚分规则与手写版略有差异，直接复用会选到不同掩码 ⇒ 矩阵不一致）。矩阵 wire 形态固定为行优先 bools、深色=1、每字节 MSB 先、尾部补 0，与 Kotlin `QrCode.snapshot()` 完全一致；`version/size/chosen_mask` 也一并进 golden 对拍，杜绝「矩阵对了但元数据漂移」。超容量（>213 字节）与非法掩码返回 `Err`，对应 Kotlin `IllegalArgumentException` 的 fail-closed 语义。

## golden 来源（真跑，不是推断）

- 环境：`kotlinc-jvm 2.4.21 (JRE 21.0.8)`、`rustc 1.100.0`。
- 输入清单 `crates/crypto-stdlib/cases/inputs.jsonl` / golden `cases/golden.jsonl`：共 **62 条**。
  - 批一 34 条（sha256=14 / hmac_sha256=10 / pbkdf2_hmac_sha256=10）：块/填充边界（55/56/63/64/65/119/120 字节）、多块流式（1000/4096 字节）、全字节值 0x00–0xFF、RFC 4231 形状与超块长 key、PBKDF2 的 1/2/100/257/1000/4096 轮与 dkLen 16/32/40/48/64、空/二进制 password 与 salt。
  - 批二 28 条（aes256_gcm_seal=20 / aes256_gcm_open=8）：GCM 规范 Test Case 15/16 公开向量、空明文、明文 0/1/15/16/17/31/32/33 字节（CTR 块边界 + GHASH 填充边界）、AAD 0/1/15/16/17/20/1000 字节、全字节值、4096 字节明文（Inc32 从低字节进位到第二个计数器字节）、全 0xff nonce。
- 录制方式（批一）：`bash crates/crypto-stdlib/tools/record-golden.sh`，裸 `kotlinc` 只编译三个纯 stdlib 文件 + `RecordGolden.kt`，`java -jar` 真跑原实现导出 `expected`。
- 录制方式（批二）：`bash crates/crypto-stdlib/tools/record-aes-golden.sh`，两遍真跑：
  1. pass1：`gen-aes-inputs.py seal` 生成 20 条 seal 输入 → Kotlin `aes256GcmSeal` 真跑导出 seal golden（每条 `expected` = `ciphertext || tag` 的 hex）。
  2. pass2：把 pass1 的 Kotlin seal 产物 `expected` 作为 `sealed_hex` 生成 8 条 open 输入 → Kotlin `aes256GcmOpen` 真跑导出 open golden（每条 `expected` = 还原的明文 hex）。脚本断言 open golden 的 `expected` 逐条等于 seal 输入里的原始明文、`sealed_hex` 逐条等于 seal golden 的 `expected`，证据链闭合。
  - 4 个 crypto 文件同样只依赖 Kotlin 标准库，裸 kotlinc 即可，无需最小副本仓。脚本幂等：重跑先剔除旧 AES 行再追加，不会重复录制。
- 独立交叉校验：
  - 批一 8 条与仓内 Kotlin 测试常量及公开 FIPS/RFC 向量逐字一致（`sha-empty`、`sha-abc`、`hmac-rfc1/2`、`pbkdf2-1/2/4096/dk40`）。
  - 批二 `aes-seal-spec15`（无 AAD，64 字节明文）与 `aes-seal-aad20`（20 字节 AAD，60 字节明文）的 Kotlin golden 与 GCM 规范公开 Test Case 15/16 的 `ciphertext || tag` 逐字节一致；录制脚本在导出时即断言，不一致直接非零退出。

 - 批三（QR）：`bash crates/crypto-stdlib/tools/record-qr-golden.sh`，裸 `kotlinc` 只编译 `QrEncoder.kt` 生产文件 + `RecordQrGolden.kt`，`java -jar` 真跑 `QrEncoder.encode()` 导出 **61 条**二维码矩阵 golden（`crates/crypto-stdlib/cases/qr-inputs.jsonl` / `qr-golden.jsonl`）。输入由 `gen-qr-inputs.py` 确定性生成，覆盖：空串、版本 1–10 每个版本的容量 `cap-1/cap/cap+1` 边界、三条真实配对串（普通/调试 scheme/带 SPKI pin）、多字节 UTF-8（中文）、版本 3 与版本 8 的强制掩码 0–7（版本 8 起带版本信息），以及每个版本一个强制掩码。每条 golden 同时录 `version/size/chosen_mask/matrix_hex`，脚本断言矩阵 hex 长度与 `size`、`version == (size-17)/4`。录制完全来自生产实现真跑，不是抄测试常量、不是从 Rust 反推。

  - 批四（薄校验逻辑）：`bash crates/crypto-stdlib/tools/record-validation-golden.sh`，裸 `kotlinc-jvm` 只编译三个纯 stdlib 生产文件（`Sha256.kt` 的 `isSha256Hex`、`TlsPin.kt`、`ArtifactVerification.kt`）+ `RecordValidationGolden.kt`，`java -jar` 真跑导出 **73 条** golden（`cases/validation-inputs.jsonl` / `validation-golden.jsonl`），按 alg 分布 `is_sha256_hex=14 / tls_pin_of_spki=8 / tls_pin_parse=26 / tls_pin_matches=8 / artifact_verify=17`。输入由 `gen-validation-inputs.py` 确定性生成：合法/大写/空白/截断/多字符/非 hex/换算法的 pin、6 组 SPKI（空/abc/全字节/RSA 形状/1000 字节）、四态校验的每种取值与坏形状凭据，以及 Kotlin/Rust trim 语义分歧处的空白边界（NBSP、U+2007、U+3000、U+001C、U+0085、U+1680、U+2028、U+200B）。可空字符串用 `<name>_present`(0/1) + `<name>_hex`(UTF-8) 编码，Rust 与 Kotlin 读同一个值；布尔输出录 `"true"/"false"`、状态录 `Status.name`、pin parse 为 null 录 `"NULL"` 哨兵（合法 wire 一定 `sha256:` 开头，不会与哨兵冲突）。录制脚本断言输入/golden 的 id 顺序与分布、每条 expected 形状一致。全部来自生产实现真跑，不是抄测试常量、不是从 Rust 反推。

## 真跑读数

```
$ bash crates/crypto-stdlib/tools/record-aes-golden.sh
[cross-check] aes-seal-spec15 == 公开 GCM 规范向量 (80 bytes)
[cross-check] aes-seal-aad20 == 公开 GCM 规范向量 (76 bytes)
[assemble] 保留 34 条原有 golden + 20 seal + 8 open = 62 条      exit=0

$ python3 tools/crypto-parity-gate.py --check
[golden 覆盖] sha256=14 / hmac_sha256=10 / pbkdf2_hmac_sha256=10 / aes256_gcm_seal=20 / aes256_gcm_open=8 / 共 62 条
[PASS] 62/62 条逐字节一致（Kotlin 真跑 golden vs Rust 成熟库）      exit=0

$ python3 tools/crypto-parity-gate.py --self-test
未注入的 golden 应 PASS                                    exit=0
改输出必红：sha-abc / hmac-rfc1 / pbkdf2-4096                 exit=1 / 1 / 1
改 salt / 改迭代次数必红：pbkdf2-1                            exit=1 / 1
改输入必红：sha-abc；改 key 必红：hmac-rfc1                     exit=1 / 1
改 seal 输出必红：aes-seal-aad20 / aes-seal-4096               exit=1 / 1
改 key_hex / nonce_hex / aad_hex / plaintext_hex 必红：aes-seal-aad20   exit=1 / 1 / 1 / 1
改 open 输出必红 / 改 sealed 必红：aes-open-spec15              exit=1 / 1
少一条 golden 必红（golden 与 inputs 清单不对齐）              exit=1
PASS：全部注入被判红，未注入为 PASS                            exit=0

$ bash crates/crypto-stdlib/tools/record-qr-golden.sh
recorded 61 QR matrices via Kotlin QrEncoder -> <tmp>/qr.golden
[assemble] Kotlin QrEncoder 真跑录制 61 条 QR 矩阵 golden          exit=0

$ python3 tools/qr-parity-gate.py --check
[golden 覆盖] v1=6 / v2=5 / v3=14 / v4=5 / v5=4 / v6=7 / v7=3 / v8=11 / v9=3 / v10=3 / 自动掩码=35 强制掩码=26 / 共 61 条
[PASS] 61/61 条矩阵逐字节一致（Kotlin 真跑 golden vs Rust qrcode 成熟库）      exit=0

$ python3 tools/qr-parity-gate.py --self-test
未注入的 golden 应 PASS                                    exit=0
改矩阵输出必红：qr-v1-cap                                   exit=1
改文本输入必红：qr-v1-cap                                   exit=1
改强制掩码输入必红：qr-v3-mask0                              exit=1
改 version / size / chosen_mask 元数据必红：qr-v1-cap         exit=1 / 1 / 1
少一条 golden 必红                                          exit=1
PASS：全部注入被判红，未注入为 PASS                            exit=0

$ bash crates/crypto-stdlib/tools/record-validation-golden.sh
recorded 73 validation golden vectors via Kotlin core/crypto production
[assemble] Kotlin core/crypto 真跑录制 73 条 validation golden：
  artifact_verify=17 / is_sha256_hex=14 / tls_pin_matches=8 / tls_pin_of_spki=8 / tls_pin_parse=26      exit=0

$ python3 tools/validation-parity-gate.py --check
[golden 覆盖] artifact_verify=17 / is_sha256_hex=14 / tls_pin_matches=8 / tls_pin_of_spki=8 / tls_pin_parse=26 / 共 73 条
[PASS] 73/73 条逐字节一致（Kotlin 真跑 golden vs Rust 等价函数）      exit=0

$ python3 tools/validation-parity-gate.py --self-test
未注入的 golden 应 PASS                                    exit=0
改 pin / 状态 / 布尔输出必红：val-023 / val-063 / val-003      exit=1 / 1 / 1
改 SPKI / raw pin / declared 输入必红：val-020 / val-023 / val-063   exit=1 / 1 / 1
改 nullable 标志必红：val-071                               exit=1
少一条 golden 必红                                          exit=1
PASS：全部注入被判红，未注入为 PASS                            exit=0

$ cargo test -p tenon-crypto-stdlib
test validation::tests::all_kotlin_validation_golden_match_byte_for_byte ... ok （73/73）
test validation::tests::validation_reverse_injections_are_detected ... ok
test tests::all_kotlin_golden_vectors_match_byte_for_byte ... ok        （62/62）
test tests::aes_kotlin_sealed_round_trips_through_rust_open ... ok      （20 条 Kotlin sealed → Rust open 还原原文）
test tests::aes_tamper_is_rejected ... ok                               （改密文/tag/AAD/key/nonce/截断 sealed 全部 Err）
test tests::aes_seal_output_injection_is_detected ... ok
test tests::reverse_injections_are_detected ... ok
test qr::tests::all_kotlin_qr_golden_match_byte_for_byte ... ok        （61/61 矩阵 + version/size/mask 元数据）
test qr::tests::qr_over_capacity_is_rejected ... ok                     （214 字节 Err / 213 字节 OK）
test qr::tests::qr_reverse_injections_are_detected ... ok               （改文本/强制掩码/矩阵必红）
test result: ok. 10 passed; 0 failed

$ cargo fmt -p tenon-crypto-stdlib -- --check    clean                  exit=0
$ cargo clippy -p tenon-crypto-stdlib --all-targets -- -D warnings       exit=0（0 warning）

$ cargo test --workspace
累计 147 passed / 0 failed / 1 ignored（批二 142，批三 +3 QR，批四 +2 validation） exit=0

$ ./gradlew <AGENTS.md §1 全套门禁 + 9 个模块测试任务> --continue --max-workers=1
39 个门禁/自检任务全部 PASS：                                          exit=0（门禁部分）
  cjkLiteralGate / constructionTraceGate / staleCommentRefGate / domainComposeFreeGate /
  commonJvmApiGate / designSpecDrift / designTokenUsageGate / designStateSlotGate /
  designLocaleParityGate / jlinkModulesGate / driverSpecDrift(SelfTest) /
  pluginManifestDriverRefGate(SelfTest) / receivePersistenceGate / wcagContrastGate /
  inputCompletenessGate / stageGateSelfTest / platformBoundaryGate(SelfTest) /
  topicWireGate(SelfTest) / entitySpecParityGate(SelfTest) /
  orchestratorCutoverGate(SelfTest) / protocolParityGate(SelfTest) 全绿。
  其中 platformBoundaryGate 扫描含 crates/ 的生产文件 0 越界；
  protocolParityGate 549 条 Kotlin/Rust 逐条一致、差异 0；全部 SelfTest 注入逐条报红。
9 个模块测试任务：6 绿 / 3 红（与本增量无关，见诚实边界 §7）。

$ python3 tools/unused-imports.py --check
OK：没有未使用的 import。                                                     exit=0
$ python3 tools/check-design-palette.py --css-vars
OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过                              exit=0
```

反向注入不是"另写一套测试"：`tools/crypto-parity-gate.py` 的 `--check` 与 `--self-test` 共用同一个 `compare()` 判据；注入只改临时 golden 文件的字节，改完必须被同一判据判红。量具本身还有自检：少一条 golden 必须红（由 `inputs.jsonl` 与 `golden.jsonl` 的 id 逐条对齐保证），防止"少录几条仍 PASS"的假绿。AES 的 key/nonce/AAD/明文/sealed 注入保持 hex 长度不变（只翻首个 nibble），确保测的是"值错必须红"而不是"非法长度导致 panic"。QR 门禁 `tools/qr-parity-gate.py` 同构：`--check` 与 `--self-test` 共用同一个 `compare()`，矩阵/文本/强制掩码/元数据任一被改即红，少一条 golden 也红；oracle 二进制缺失时显式 SKIP 而非冒充绿。批四门禁 `tools/validation-parity-gate.py` 同构：`--check` 与 `--self-test` 共用同一个 `compare()`，pin/状态/布尔输出、SPKI/raw/declared 输入、可空标志任一被改即红，少一条 golden 也红；oracle 缺失时显式 SKIP。

## 接线增量（批五）：JNI 桥端到端逐字节证明

前面四批证明的是**纯函数输出**逐字节一致；本增量往前走一步，证明「Kotlin 进程 → JNI → Rust 成熟库 → Kotlin」这条**替换路径本身**也是逐字节一致的，但仍**不切换任何生产调用点**（零格式/行为变化）。

- Rust 侧：`crates/tenon-jni/src/crypto.rs` 新增三个 JNI 导出（`Java_com_kapp_tenon_core_crypto_CryptoNative_{sha256Hex,hmacSha256Hex,pbkdf2HmacSha256Hex}`），转发到已证明的 `tenon_crypto_stdlib` 三个纯函数；入参 ByteArray、出参小写 hex（与 golden `expected` 同口径）。`tenon-jni/Cargo.toml` 新增 `tenon-crypto-stdlib` path 依赖（Cargo.lock 无新 crate），`lib.rs` 加 `pub mod crypto;`。
- Kotlin 侧：`core/src/jvmSharedMain/.../crypto/CryptoRustBridge.kt` 新增 `CryptoNative` 外部声明 + `CryptoRustBridge` 转发器，沿用 `ProtocolRustBridge` 的「显式路径加载 / native 失败或返回 null 一律回退 Kotlin / fallback 率量具」形状；`core/build.gradle.kts` 增加 `tenon.crypto.golden` 系统属性（默认仓库相对路径，可显式覆盖）。
- JVM 判据：`core/src/jvmTest/.../crypto/CryptoRustBridgeTest.kt` 读同一份 Kotlin 真跑 golden（62 条中的 SHA/HMAC/PBKDF2 **34 条**），两条独立判据：
  1. `nativePathMatchesKotlinGoldenByteForByte`：显式配置 `tenon.rust.lib` 且加载成功后逐条对拍；未配置如实 SKIP（打印「这不是通过」），不冒充绿；
  2. `fallbackPathMatchesKotlinGoldenByteForByte`：强制 native 不可用，Kotlin 原实现也必须 34/34 命中同一批 golden。
  - 量具自检：翻转首条 expected 的一个 nibble，同一判据必须判红（不是另写一套断言）。
- 真跑读数（本机，`-Dtenon.rust.lib=<cargo-target/release/libtenon_jni.dylib>`，newly built dylib 用 `nm` 确认三个 crypto JNI 符号在库内）:
  ```
  [CRYPTO-BRIDGE-NATIVE]   34/34 逐字节一致 stats={nativeCalls=35, nativeErrors=0, fallbackCalls=0}
  [CRYPTO-BRIDGE-FALLBACK] 34/34 逐字节一致 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=34}
  ```
  `nativeCalls=35` = 34 条对拍 + 1 条反向注入复算；`nativeErrors=0` 说明 34 条**真的走了 native**而非静默回退。曾误加载陈旧 dylib（`crates/target` 非本 workspace 的 target dir，真实 target 由仓库配置指向 `RustBuild/cargo-target`）导致 nativeCalls=0、对拍靠 fallback 假绿；改用新编译 dylib 后才拿到上面的真读数 —— 这条坑记在此，防止以后把「fallback 全绿」误当「接线全绿」。
- 改动面门禁：新文件 `crypto.rs` `rustfmt --check` clean；`cargo clippy -p tenon-crypto-stdlib --all-targets -- -D warnings` exit=0；`cargo test --workspace` 147 passed / 0 failed；AGENTS §1 全套门禁 41 executed / 29 up-to-date 全绿；三条 parity gate（62/61/73）复跑未回退；`:envDependentTestGate` 绿（新增测试读系统属性未被判为「会让测试说谎」的 A/B 类）。`cargo fmt`/`clippy` 全 crate 的存量 diff/error 均在既有文件与依赖 crate，不在本增量改动面。

## 接线增量（批六）：AES-GCM seal/open 接 JNI 桥，62/62 逐字节证明

批五只把三个纯函数接进 JNI 桥；本增量把批二已证明的 `aes256GcmSeal` / `aes256GcmOpen` 也接进同一个桥，并把 JVM 判据从 34 条扩到 **62 条**（SHA/HMAC/PBKDF2 34 + seal 20 + open 8），仍**不切换任何生产调用点**（零格式/行为变化）。

- Rust 侧：`crates/tenon-jni/src/crypto.rs` 新增两个 JNI 导出 `Java_com_kapp_tenon_core_crypto_CryptoNative_{aes256GcmSealHex,aes256GcmOpenHex}`：四段 ByteArray 入参（key / nonce / plaintext|sealed / aad）、小写 hex 出参，与 golden `expected` 同口径。key 32 字节 / nonce 12 字节在 JNI 边界先挡（Rust 纯函数内部 `assert_eq!` 的 panic 不能穿过 `extern "system"`）；seal/open 返回 Err（认证失败 / 形状非法）时返回 null，由 Kotlin fallback 承接。`cargo build --release -p tenon-jni` 后用 `nm` 确认 5 个 crypto JNI 符号（含两个新增 AES）都在新编译 dylib 内。
- Kotlin 侧：`CryptoNative` 增加两个 external 声明；`CryptoRustBridge` 增加 `aes256GcmSealHex` / `aes256GcmOpenHex` 转发（fallback 调 Kotlin `aes256GcmSeal` / `aes256GcmOpen` 再 `.toHexLower()`），沿用同一套「native 失败或返回 null 回退 + fallback 率量具」。
- JVM 判据：`CryptoRustBridgeTest` 从 34 条扩到 62 条，两条独立判据 + 三类反向注入 + 一条 fail-closed 注入：
  1. native 路径：显式配置库路径后逐条对拍；未配置如实 SKIP（打印「这不是通过」）；
  2. fallback 路径：强制 native 不可用，Kotlin 原实现 62/62 命中同一批 golden。
  - 真跑读数（本机，`-Dtenon.rust.lib=<cargo-target/release/libtenon_jni.dylib>`，nm 已确认含 AES 符号的新库）:
    ```
    [CRYPTO-BRIDGE-NATIVE]   62/62 逐字节一致 stats={nativeCalls=65, nativeErrors=1, fallbackCalls=1}
    [CRYPTO-BRIDGE-FALLBACK] 62/62 逐字节一致 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=62}
    ```
    `nativeCalls=65` = 62 条对拍 + 3 条反向注入复算（SHA / seal / open 各翻一个 nibble）；对拍阶段 `nativeErrors=0` 且 `fallbackCalls=0`，证明 62 条**真的走了 native**而非靠 fallback 假绿。末尾 `nativeErrors=1` / `fallbackCalls=1` 来自故意篡改 sealed 的 fail-closed 注入：native open 认证失败返回 null → Kotlin fallback 抛 `AeadException`，调用方拿不到半截明文。既有陈旧 dylib 假绿坑（批五已记）同样适用：必须 `nm` 确认新符号在库内，否则 `nativeCalls` 会是 0。
  - 棘轮：用例断言 `62 = 34(纯函数) + 20(seal) + 8(open)`，新增 golden 必须人工确认后改数。
- 改动面门禁：`rustfmt --check crates/tenon-jni/src/crypto.rs` clean；`cargo clippy -p tenon-crypto-stdlib --all-targets -- -D warnings` exit=0，`-p tenon-jni` 的 clippy error 全在既有依赖 crate（ui-data / plugins 等），改动文件 0 warning；`cargo test --workspace` 147 passed / 0 failed / 1 ignored（未回退）；crypto / qr / validation parity gate `--check` 分别 62 / 61 / 73 PASS（未回退）；AGENTS §1 全套门禁 `BUILD SUCCESSFUL`、`unused-imports` 与 `css-vars` 绿。

## 接线增量（批七）：批四薄校验 + QR 接 JNI 桥，73/73 与 61/61 逐字节证明

批五/批六只接了 SHA/HMAC/PBKDF2 + AES-GCM（62 条）；本增量把**余下两类**也接进同一个桥：批四的五个薄校验函数（73 条）与 `QrEncoder.encode` 的 Rust 实现（61 条）。JVM 判据从 6 条用例 / 62 条 golden 扩到 **6 条用例 / 196 条 golden**（crypto 62 + validation 73 + QR 61），仍**不切换任何生产调用点**（零格式/行为变化）。

- Rust 侧（`crates/tenon-jni/src/crypto.rs` 新增 6 个导出，全库共 11 个 crypto JNI 符号）：
  - `isSha256Hex(present, value)` / `tlsPinOfSpki(spki)` / `tlsPinParse(present, raw)` / `tlsPinMatches(spki, candidate)` / `artifactVerify(declaredPresent, declared, actualPresent, actualHex)`：只转发 `validation.rs` 已 golden 证明的纯函数。可空字符串沿用录制器的 `<name>_present(0/1) + UTF-8 字节` 口径；输出沿用 recorder 的 wire（布尔 `true`/`false`、状态 `Status.name`、parse null → `NULL` 哨兵）。`tlsPinMatches` 复刻 `ValidationCase::compute` 的组合顺序（先 `ofSpki(spki)` 派生 pin，再与 candidate 比对），只组合两个已证明纯函数，无新算法。
  - `qrEncode(text, maskPresent, mask)`：调 `qr::qr_encode(&str, Option<u8>)`，出参是固定分隔 wire `version|size|mask|matrix_hex`（matrix_hex 仅 0-9a-f，不与 `|` 冲突），让 JVM 判据同时比对矩阵与 version/size/mask 元数据。mask 越界 / 文本非 UTF-8 / 超容量返回 null，由 Kotlin fallback 承接。
  - `cargo build --release -p tenon-jni` 后 `nm -gU` 确认新编译 dylib 内 **11 个** `CryptoNative_*` 符号齐全（含 6 个新增），排除沿用陈旧 dylib 的假绿。
- Kotlin 侧：`CryptoNative` 增加 6 个 external 声明；`CryptoRustBridge` 增加 6 个转发方法（fallback 调 Kotlin 原实现 `isSha256Hex` / `TlsPin` / `ArtifactVerification` / `QrEncoder`）+ `QrBridgeResult(version, size, mask, matrixHex)`；沿用同一套「native 失败或返回 null 回退 + fallback 率量具」。`core/build.gradle.kts` 增加 `tenon.validation.golden` / `tenon.qr.golden` 两个系统属性（默认仓库相对路径，可显式覆盖）。
- **真跑读数**（本机，显式配置新编译 dylib，`nm` 已确认 11 符号）:
  ```
  [CRYPTO-BRIDGE-NATIVE]     62/62 stats={nativeCalls=65, nativeErrors=1, fallbackCalls=1}
  [CRYPTO-BRIDGE-FALLBACK]   62/62 stats={nativeCalls=0,  nativeErrors=0, fallbackCalls=62}
  [VALIDATION-BRIDGE-NATIVE] 73/73 stats={nativeCalls=78, nativeErrors=0, fallbackCalls=0}
  [VALIDATION-BRIDGE-FALLBACK] 73/73 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=73}
  [QR-BRIDGE-NATIVE]         61/61 stats={nativeCalls=66, nativeErrors=0, fallbackCalls=0}
  [QR-BRIDGE-FALLBACK]       61/61 stats={nativeCalls=0,  nativeErrors=0, fallbackCalls=61}
  ```
  `nativeCalls` 超出条数的部分全部来自反向注入复算：validation 78 = 73 + 5（五类各翻一条合法形状的输出），QR 66 = 61 + 5（version/size/mask/matrix 四段 + 改文本输入）。两组 native 的 `nativeErrors=0` / `fallbackCalls=0` 断言在对拍完成后、注入之前，证明 73/61 条**真的走了 native**而非 fallback 假绿。crypto 组的 `nativeErrors=1` / `fallbackCalls=1` 仍来自批六的「篡改 sealed → native 认证失败返回 null → Kotlin 抛 AeadException」fail-closed 注入。
- **一条被 native 假绿掩盖的缺陷及其反向验证**：首轮 `CryptoRustBridge.isSha256Hex` 的 fallback 写成裸 `isSha256Hex(value)`，被同名成员方法遮蔽而递归爆栈（`StackOverflowError`）。native 判据全绿（native 非 null 时不走 fallback），只有 fallback 判据把它抓红。改为全限定 `com.kapp.tenon.core.crypto.isSha256Hex(value)` 后两条判据均绿。此坑记在此，说明「native 62/73 条绿」不能代替「fallback 也绿」。
- **未配置库路径时**：三组 native 用例各自打印「没验到：未配置 tenon.rust.lib，native 替换路径未执行；这不是通过」并跳过；三组 fallback 用例仍 62/73/61 全绿。CI 口径与既有 native cutover 用例一致。
- 改动面门禁：`rustfmt --check tenon-jni/src/crypto.rs` clean（该 crate 其它文件的存量 fmt diff 不在本增量改动面）；`cargo clippy -p tenon-crypto-stdlib --all-targets -- -D warnings` exit=0，`-p tenon-jni` 告警中本文件命中 0；`cargo test --workspace` 147 passed / 0 failed / 1 ignored（未回退）；crypto / QR / validation parity gate `--check` 分别 62 / 61 / 73 PASS、`--self-test` 全部注入逐条判红；AGENTS §1 全套门禁 --continue BUILD SUCCESSFUL；`unused-imports` / `css-vars` / `envDependentTestGate` 绿。
- 全套 9 模块测试 `--continue --max-workers=1` 读数：`:core:jvmTest` **1126** tests / 10 failed / 34 skipped（批六为 1122，**+4 正是本增量新增的 4 条用例**，失败数未增）、`:agentNode:test` 783 / 1 failed、`:desktopApp:test` 389 / 1 failed，其余 6 模块绿；`CryptoRustBridgeTest` 6/6 绿且不在失败清单。既有 3 项红与批七无关（详见诚实边界第 9 条）。

## 门禁接线增量（批八）：crypto/QR/validation 三条对拍门禁进 CI 同源清单

批一~批七的 196 条 golden 逐字节证明一直靠 `python3 tools/*-parity-gate.py` 手动跑；
`crypto/qr/validation` 三条门禁不在 AGENTS §1 / README / CI 三处同源清单里 ——
「证明存在」不等于「CI 强制跑」。本增量把它们接进同一套门禁链，并给 CI 加硬失败开关。

- gradle 包装：`tools/crypto-stdlib-parity-gate.gradle.kts` 注册 6 个任务
  （`cryptoParityGate` / `cryptoParityGateSelfTest`、`qrParityGate` / `qrParityGateSelfTest`、
  `validationParityGate` / `validationParityGateSelfTest`），形状与既有 `protocolParityGate`
  完全一致：跑对应 python 工具、`--check` 缺 native=SKIP 记「这不是通过」、
  `--self-test` 非 0 即判「量具钝了」；根 `build.gradle.kts` apply 引入。
- 三处同源：`AGENTS.md` §1 门禁清单 + §2.1 表格、`README.md`「质量门禁与验证」、
  `.github/workflows/ci.yml` gate 任务链都加了这 6 个任务；grep 对账三处均命中，没有第四处副本。
- CI 硬失败：三条 python 工具新增 `--require-artifact`（缺 oracle 从 SKIP 升 FAIL，与
  `protocolParityGate` 的 `-PprotocolParity.requireArtifact=true` 同语义）；CI 在
  `-PprotocolParity.requireArtifact=true` 旁加 `-PcryptoParity.requireArtifact=true`，
  缺 native 不再静默放行。**反向验证（真跑）**：坏 oracle 路径下，不带开关
  `gradle exit=0` 且打印「cryptoParityGate: SKIP —— 没验到，这不是通过」；带
  `-PcryptoParity.requireArtifact=true` 则 `gradle exit=1`、
  「cryptoParityGate 失败（退出码 1）」。`--self-test` 内部自带 SKIP/FAIL 语义，
  包装器只给 `--check` 传硬失败开关，不被外层开关改写。
- **真跑读数**（本机）:
  ```
  $ ./gradlew :cryptoParityGate :cryptoParityGateSelfTest :qrParityGate :qrParityGateSelfTest \
              :validationParityGate :validationParityGateSelfTest --console=plain
  BUILD SUCCESSFUL    6 actionable tasks: 6 executed                       exit=0
    crypto 62/62、QR 61/61、validation 73/73 PASS；三组 --self-test 全部注入逐条判红。
  ```
- 零格式/行为变化：只加门禁包装与文档，未改任何 Kotlin/Rust 生产源码、未改 golden、
  未改 Cargo.lock、未切生产调用点。生产 cutover 与真机验证仍未完成，故本次仍 status=continue。

## 独立复核（批九）：fresh-worker 全量复跑，判据未回退

前八批的读数都出自同一条交付链；本节由**新一轮独立 worker 在 ra-orch 工作树当前
HEAD 上重新实跑**同一套判据，确认结论不是作者自证。工作树复核起点为干净树
（`git status --short` 空），全程未改任何 Kotlin/Rust 生产源码、golden、Cargo.lock
或调用点。

```
$ rustc --version / cargo --version / kotlinc -version
rustc 1.100.0 / cargo 1.100.0 / kotlinc-jvm 2.4.21 (JRE 21.0.8)

$ python3 tools/{crypto,qr,validation}-parity-gate.py --check
crypto      [PASS] 62/62 条逐字节一致（Kotlin 真跑 golden vs Rust 成熟库）
QR          [PASS] 61/61 条矩阵逐字节一致（Kotlin 真跑 golden vs Rust qrcode 成熟库）
validation  [PASS] 73/73 条逐字节一致（Kotlin 真跑 golden vs Rust 等价函数）

$ python3 tools/{crypto,qr,validation}-parity-gate.py --self-test
crypto / QR / validation 三条均 PASS：改输出/改输入/改元数据/少录一条逐条判红

$ cargo test --workspace --manifest-path crates/Cargo.toml   exit=0
58 个测试二进制全部 ok；累计 147 passed / 0 failed / 1 ignored（与批七、批八一致，未回退）

$ cargo clippy -p tenon-crypto-stdlib --all-targets --manifest-path crates/Cargo.toml -- -D warnings
exit=0，改动 crate 0 warning（仅 workspace 对非根包 profiles 的既有提示）

$ ./gradlew <AGENTS §1 全部门禁 35 个任务> --continue --console=plain
BUILD SUCCESSFUL in 1m 14s；76 actionable tasks: 41 executed, 35 up-to-date；0 FAILED
（含新接线的 cryptoParityGate / qrParityGate / validationParityGate 及其 SelfTest）
```

结论：**“逐字节一致 + 反向注入必红 + gate 放行”这条证据链在独立复跑下完整成立**，
本章前面各批的真跑读数可复现。本轮**没有新增生产 cutover**：不是判据不满足，而是
cutover 的前置条件尚不具备 —— JVM/Android 侧要真正用上 Rust 结果需先把 native 动态库
纳入打包与加载（当前 `CryptoRustBridge` 只在显式 `tenon.rust.lib`/`TENON_RUST_LIB` 时
加载，生产默认走 Kotlin fallback，切了调用点也只是“恒定回退”的假切换）；iOS 侧
UniFFI 绑定尚不存在；真机历史解密/扫码/握手验证需要设备，无法在本工作树内完成。
按本仓 fail-closed 纪律，不把“桥上等价”冒充“生产已切到 Rust”。cutover 按
Shadow 接缝（默认关闭、Kotlin 权威、native 只挡不改、fallback 率量具 + 反向自检）
分批推进，AES-GCM 恢复包解密留到最后单独做。

## 接缝增量（批十）：CryptoShadow 默认关闭的 Shadow 接缝落地，118 条双跑零差异

前九批把「逐字节一致 + 反向注入必红 + gate 放行」钉死，并把接线停在 `CryptoRustBridge`
（只被 jvmTest 引用）。本增量按仓内 Session/Codec/Persist 三处同源的 Shadow 形状，为
crypto/QR 补上**生产裁决前置结构**：默认只观测、Kotlin 权威、native 只挡不改。

- 新增 `commonMain` 的 `CryptoShadow.kt`：`interface CryptoShadow`（四个 verdict 均
  native 缺席返回 null）+ `expect fun installPlatformCryptoShadow()` + `CryptoShadowSupport`
  （atomicfu 计数、双跑差异台账、`decide*` 统一入口只返回 Kotlin 值、缺 native/分歧
  fail-closed、stats/report/resetForTest）。四个 verdict 只覆盖**不触碰历史密文**的
  低风险路径：`isSha256Hex` / `TlsPin.parse` / `ArtifactVerification.verify` / `QrEncoder`
  编码；AES-GCM 恢复包解密风险最高，故意不提供 verdict。
- 新增 `jvmMain` 的 `CryptoDecisionSwitch.kt`（`tenon.crypto.nativeDecide` /
  `TENON_CRYPTO_NATIVE_DECIDE`，默认 false，只表达"是否采信 Rust 判定"，不是安全策略）
  与 `CryptoShadowPlatform.jvm.kt`（装真桥）。`androidMain` / `iosMain` 装 null。
- `CryptoRustBridge` 只**加**四个 `nativeOnly*` 方法：native 缺席返回 null、绝不回退
  Kotlin（由 Support 负责 fail-closed），沿用同一座桥的 load/统计口径，无新 JNI 符号。
- 未改任何生产调用点：本增量只建接缝与判据，`CryptoShadowSupport.decide*` 尚无生产调用者。
  这是有意的——`CryptoRustBridge` 的 fallback 会回调 `ArtifactVerification.verify` 等函数，
  若在那些函数体内接 Shadow 会让既有 62/73/61 用例的精确计数器失真；逐调用点的接入
  须连同判据一起评审，留作后续增量。

**真跑读数**（本机，显式配置新编译 dylib，`nm -gU` 确认 11 个 crypto JNI 符号齐全）:

```
$ ./gradlew :core:jvmTest --tests '*CryptoShadowTest' \
    -Dtenon.rust.lib=<cargo-target/release/libtenon_jni.dylib> --rerun-tasks
[CRYPTO-SHADOW-STATS] n=118 {diffs=0, nativeCalls=118, fallbackCalls=0,
                             nativeDecisions=0, decisionDivergences=0, decisionFallbacks=118}
[CRYPTO-SHADOW-REVERSE] crypto shadow diffs=1
                        artifactVerify kotlin=UNDECLARED rust=INJECTED
[CRYPTO-SHADOW-FALLBACK-BEFORE] rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=118}
[CRYPTO-SHADOW-FALLBACK-AFTER]  rate=0.0 stats={nativeCalls=118, nativeErrors=0, fallbackCalls=0}
tests=5 skipped=0 failures=0 errors=0                          exit=0
```

`n=118` = 57 条薄校验（14 isSha256Hex + 26 tlsPinParse + 17 artifactVerify）+ 61 条 QR，
全部经 native 双跑且与 Kotlin 权威值逐字节一致（`nativeCalls=118`/`fallbackCalls=0`）。
反向注入逐条红：虚假 verdict 使 `diffs=1` 且 report 含 `INJECTED`，但生产返回值仍是
Kotlin；裁决开关打开 + 分歧时 `decisionDivergences` 红且 fail-closed；一致时
`nativeDecisions` 计数。不带库路径重跑：`nativeCalls=0`、如实打印「没验到：native 未配置，
native 双跑路径未执行；这不是通过」，5/5 仍绿且不冒充通过。

**改动面门禁**：AGENTS §1 全部门禁 35 任务 `--continue` BUILD SUCCESSFUL（76 actionable
tasks: 47 executed / 29 up-to-date，0 FAILED，含 crypto/qr/validation 三条对拍及其
SelfTest）；`unused-imports` OK；`css-vars` OK；`cargo test --workspace` 147 passed /
0 failed / 1 ignored（未回退）；`cargo clippy -p tenon-crypto-stdlib --all-targets -- -D warnings`
exit=0（改动 crate 0 warning，仅 workspace 对非根包 profiles 的既有提示）。本增量只改
Kotlin（新增 6 个 .kt + 改 1 个 .kt）与本证据文档，未动 Rust/golden/Cargo.lock。

## 独立复核（批十一）：fresh-worker 在当前 HEAD 全量复跑，cutover 前置复核

前九批的独立复核与批十的接缝增量之后，本轮再由**另一名 fresh worker** 在 ra-orch
工作树当前 HEAD 上复跑同一套判据，并逐项复查生产 cutover 的三项前置。工作树起点
为干净树（`git status --short` 空，HEAD 831d5278），全程未改任何 Kotlin/Rust 生产
源码、golden、Cargo.lock 或调用点。

```
$ rustc --version / cargo --version / kotlinc -version
rustc 1.100.0 / cargo 1.100.0 / kotlinc-jvm 2.4.21 (JRE 21.0.8)

$ nm -gU <cargo-target>/release/libtenon_jni.dylib | grep -c core_crypto_CryptoNative_
11                                   # 新编译 dylib，非陈旧副本

$ python3 tools/{crypto,qr,validation}-parity-gate.py --check
crypto      [PASS] 62/62 条逐字节一致（sha=14 hmac=10 pbkdf2=10 seal=20 open=8）
QR          [PASS] 61/61 条矩阵逐字节一致（v1–v10；自动掩码 35 / 强制掩码 26）
validation  [PASS] 73/73 条逐字节一致（artifact=17 isSha256Hex=14 matches=8 ofSpki=8 parse=26）

$ python3 tools/{crypto,qr,validation}-parity-gate.py --self-test
三条均 PASS：改输出/改输入/改元数据/少录一条逐条判红

$ cargo test --workspace --manifest-path crates/Cargo.toml
exit=0，147 passed / 0 failed / 1 ignored（与批七~批十一致，未回退）

$ cargo clippy -p tenon-crypto-stdlib --all-targets --manifest-path crates/Cargo.toml -- -D warnings
exit=0，改动 crate 0 warning（仅 workspace 对非根包 profiles 的既有提示）

$ ./gradlew :core:jvmTest --tests '*CryptoShadowTest' -Dtenon.rust.lib=<fresh dylib> --rerun-tasks
BUILD SUCCESSFUL；tests=5 skipped=0 failures=0 errors=0
[CRYPTO-SHADOW-STATS] n=118 {diffs=0, nativeCalls=118, fallbackCalls=0,
                             nativeDecisions=0, decisionDivergences=0, decisionFallbacks=118}
[CRYPTO-SHADOW-REVERSE] diffs=1；report 含 INJECTED，生产返回值仍是 Kotlin
[CRYPTO-SHADOW-FALLBACK-BEFORE] rate=1.0；[AFTER] rate=0.0

$ ./gradlew <AGENTS §1 全部门禁 35 任务> --continue
BUILD SUCCESSFUL in 1m 11s；76 actionable tasks: 41 executed / 35 up-to-date / 0 FAILED
python3 tools/unused-imports.py --check  → OK
python3 tools/check-design-palette.py --css-vars → OK（原型与桌面 Web UI 均 0 项）
```

**三项 cutover 前置的本轮复查**（结论：仍缺一不可，故本轮仍不做生产切换）：

1. native 动态库的默认打包与加载：仍未做。`CryptoRustBridge` 只在显式
   `tenon.rust.lib` / `TENON_RUST_LIB` 时加载，生产默认回退 Kotlin。本轮特别确认：
   不能为图省事改成从仓库相对目录自动加载 —— 构建目录里那份 dylib 是陈旧副本
   （0 个 crypto JNI 符号），自动加载它只会得到「nativeCalls 有值但调用抛错回退」
   的假绿，正是证据反复警告的坑。默认加载必须同时解决「同版原生库随包发布 +
   UniFFI checksum 校验」，不能只改一行路径。
2. iOS UniFFI 绑定：仍不存在，`CryptoShadowPlatform.ios` 仍装 null。
3. 真机设备：本工作树内不具备；历史解密 / 扫码 / 握手无法验证。

**三项既有环境红的本轮读数**（与 crypto 迁移无关，未放宽任何判据、未刷基线）：

```
:core:jvmTest      1131 tests completed / 10 failed / 34 skipped
                   DeviceTrustPolicyStoreTest / SecretlessPairingAdmissionTest 抛
                   UnsatisfiedLinkError —— 本机缺 luciola 原生 dylib（构建目录仍无）
:agentNode:test     783 tests completed / 1 failed / 1 skipped
                   AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown
                   —— 本轮环境里 agy CLI 已存在，测试的「agy 缺失」前提不再成立；
                   这是环境变化，不放宽/不删该用例，如实记为红
:desktopApp:test    389 tests completed / 1 failed
                   LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive
                   —— 对 build.gradle.kts 行号的源码守卫，行号漂移导致变异探针不敏感
其余 6 个模块测试任务绿；失败数与批五~批十一致，未因本复核增加
```

结论：**「逐字节一致 + 反向注入必红 + gate 放行 + Shadow 双跑零差异」这条证据链
在又一名独立 worker 的复跑下完整成立**；生产仍 100% 走 Kotlin，零行为/格式变化。
本轮没有可安全推进的下一增量：接线会制造恒定回退的假切换，iOS 绑定与真机验证属
本工作树外的前置，故按 fail-closed 纪律停在接缝之后，不冒充「生产已切到 Rust」。

## 最终复核（批十二，Ralph 12/12）：实现与逐字节证明已达成，生产 cutover 卡在外部前置

本轮是 Ralph 循环的最后一轮（12/12）。fresh worker 在 ra-orch 工作树当前 HEAD
（d1b8b7df）上再次全量复跑判据；起点干净树（`git status --short` 空），全程未改任何
Kotlin/Rust 生产源码、golden、Cargo.lock 或调用点。

```
$ rustc --version / cargo --version / kotlinc -version
rustc 1.100.0 / cargo 1.100.0 / kotlinc-jvm 2.4.21 (JRE 21.0.8)

$ python3 tools/{crypto,qr,validation}-parity-gate.py --check
crypto      [PASS] 62/62（sha=14 hmac=10 pbkdf2=10 seal=20 open=8）
QR          [PASS] 61/61（v1–v10；自动掩码 35 / 强制掩码 26）
validation  [PASS] 73/73（artifact=17 isSha256Hex=14 matches=8 ofSpki=8 parse=26）

$ python3 tools/{crypto,qr,validation}-parity-gate.py --self-test
三条均 PASS：改输出/改输入/改元数据/少录一条逐条判红

$ cargo test --workspace --manifest-path crates/Cargo.toml
exit=0，147 passed / 0 failed / 1 ignored（与批七~批十一一致，未回退）

$ cargo clippy -p tenon-crypto-stdlib --all-targets --manifest-path crates/Cargo.toml -- -D warnings
exit=0，改动 crate 0 warning（仅 workspace 对非根包 profiles 的既有提示）

$ ./gradlew <AGENTS §1 全部门禁 35 任务> --continue
BUILD SUCCESSFUL in 1m 9s；76 actionable tasks: 41 executed / 35 up-to-date / 0 FAILED
python3 tools/unused-imports.py --check → OK
python3 tools/check-design-palette.py --css-vars → OK
```

**本轮 dylib 复核**：仓库内两处 `libtenon_jni.dylib`（构建 target/release 与其 build out
目录）`nm -gU | grep -c core_crypto_CryptoNative_` 均为 **0**，标准 cargo-target 位置下没有
dylib。因此本轮**没有重跑** JNI 桥 / CryptoShadow 用例（它们需要显式配置含 11 个符号的新编译
库）；批十/批十一已在有符号的新库下给出 118 条双跑零差异、fallback 率 1.0→0.0 的真读数。
照仓库内这份 0 符号副本去自动加载只会得到「nativeCalls 有值但调用抛错回退」的假绿，故不这么做。

**三项既有环境红的本轮读数**（与 crypto 无关，未放宽任何判据、未刷基线）：core 1131 tests /
10 failed / 34 skipped（DeviceTrustPolicyStoreTest / SecretlessPairingAdmissionTest 抛
UnsatisfiedLinkError，本机缺 luciola 原生 dylib）；agentNode 783 / 1 failed（agy CLI 已存在，
missingAgy 用例前提反转）；desktopApp 389 / 1 failed（build.gradle.kts 行号守卫漂移）。
其余 6 个模块测试任务绿；失败数与批五~批十一一致，未因本复核增加。

**三项 cutover 前置本轮结论（缺一不可，均属本工作树外）**：① native 动态库纳入默认打包与
加载且必须同版库 + UniFFI checksum 校验；② iOS UniFFI 绑定（`CryptoShadowPlatform.ios`
当前装 null）；③ 真机设备（历史解密 / 扫码 / pin 握手）。

**结论**：本 objective 的实现面（core/crypto 与 QrEncoder 的 Rust 等价函数 + Kotlin 真跑 golden
逐字节证明）已达成并在多轮独立复跑下成立；生产调用点仍 100% 走 Kotlin，零行为/格式变化。
剩余的生产 cutover 卡在上述三项外部前置，本工作树内没有可安全推进的下一增量，Ralph 循环
到此停止，等待人对 cutover 前置的裁决与投入。

## 诚实边界

1. **`core/crypto` 六个文件已全部有 Rust 等价函数**：三个纯函数（批一）+ `aes256GcmSeal` / `aes256GcmOpen`（批二）+ `QrEncoder.encode`（批三，462 行手写 QR 的完整替代）+ 批四的 `isSha256Hex` / `TlsPin`(ofSpki/parse/matches) / `ArtifactVerification.verify`。批四的两个 Kotlin 文件（`TlsPin.kt` 78 行 / `ArtifactVerification.kt` 59 行）不是独立手写算法，而是复用 `sha256_hex` 的薄校验逻辑；本批把它们纳入同一套「真跑录 golden → 逐字节对拍 → 反向注入」证据链，使 `core/crypto` 覆盖完整。注意这**不等于**已接入调用链（见第 5 条）。
2. **QR 逐字节证明只覆盖录制的 61 条输入**：版本 1–10 边界、三条真实配对串、多字节 UTF-8、强制掩码 0–7 等；其它文本/版本/掩码组合不在本结论内。矩阵本身由成熟 `qrcode` crate 生成，但"自动选哪个掩码"是按 Kotlin 罚分口径移植的（crate 自带选掩码规则与手写版略有差异），这部分是移植而非直接调用库 —— 若将来 Kotlin 罚分规则改动，需同步 `kotlin_penalty` 并重录 golden。
3. **对拍只覆盖各自录制的 62 + 61 + 73 条输入**：未录制的输入（更大文件、其它 key/nonce/AAD/iterations 组合、其它二维码文本、其它 pin/凭据字符串）不在结论内；Rust 库行为由成熟 crate 保证，但"逐字节一致"的证明范围严格等于 golden 覆盖集。批四额外边界：`kotlin_trim` 是按 Kotlin 口径逐字符实现的（不是直接调 Rust `.trim()`），只覆盖录制到的空白字符集合；将来 Kotlin 的 `Char.isWhitespace()` 规则若变化，需同步 `kotlin_is_whitespace` 并重录 golden。
4. **未做真机历史数据解密验证 / 真机扫码验证**：本轮证明的是纯函数输出逐字节一致，没有在真机上用 Rust 派生结果去解开历史恢复包/历史密文，也没有用真机相机扫 Rust 生成的二维码；也没有在真机上用 Rust 派生的 pin/校验状态去替换 Kotlin 的握手/展示判定。这一步需要把 Rust 库接入实际调用链后再做。
5. **生产调用点仍未切换**：批五~批七累计把全部 11 个函数（SHA/HMAC/PBKDF2 + AES-GCM seal/open + 五个薄校验 + QR 编码）接进 `CryptoRustBridge` 并有 JVM 逐字节判据（共 196 条 golden），但 `CryptoRustBridge` **尚未被任何生产代码引用**，生产 Kotlin 实现（含五个纯函数、`QrEncoder` / `TlsPin` / `ArtifactVerification`）保持不变（零行为/格式变化）。真正"替换手写算法"的接线（QR 编码调用点、恢复包解密、pin 握手校验、产物校验展示，含 iOS UniFFI 绑定）仍是后续增量；不能把「桥上逐字节一致」当成「生产已切到 Rust」。批七新增的 QR wire `version|size|mask|matrix_hex` 只是**桥内部**用于一次性比对四个 golden 字段的中介形态，不是生产协议格式。
6. **CI 上 native 判据是 SKIP，不是绿**：与仓内其它 native cutover 用例同口径，`:core:jvmTest` 在 CI 不带 `-Dtenon.rust.lib` 时，native 路径用例如实打印「没验到，这不是通过」并跳过；CI 强制的逐字节证明由 `cargo test --workspace`（crypto-stdlib 内嵌 golden + 反向注入）与批八新接进 CI 同源清单的 crypto/QR/validation 三条 parity gate（`-PcryptoParity.requireArtifact=true` 把缺 native 升为 FAIL，不再静默放行）共同承担。批五的 native 34/34、批六的 native 62/62、批七的 native 73/73 与 61/61 都是本机显式配置库路径后的真读数，不是 CI 自动覆盖的结论。本轮已在无库路径配置下重跑，三组 native 用例各自打印 SKIP 语句，三组 fallback 用例仍 62/73/61 全绿。
7. **未做真机端到端替换验证**：没有在真机上用 Rust 派生结果去解历史恢复包/扫码/校验 pin；本轮只到 JVM 进程内的 JNI 边界，真机验证须在调用点切换之后做。
8. golden 由裸 `kotlinc` 真跑对应纯 stdlib 生产文件录制（crypto 4 个、QR 1 个）；若这些文件将来新增非 stdlib 依赖，录制脚本需相应改为最小副本仓方式。
9. **AGENTS §1 的 39 个门禁/自检任务全绿，但 9 个模块测试任务里有 3 个在本机红**：`:core:jvmTest`（`DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 等抛 `UnsatisfiedLinkError`/`NoClassDefFoundError`，本机缺 luciola 原生 dylib，`RustBuild/cargo-target/release/` 下没有对应 `.dylib`）、`:agentNode:test`（`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` 依赖本机 `agy` CLI 存在与否）、`:desktopApp:test`（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` 是对 `build.gradle.kts` 行号的源码守卫，行号漂移导致变异探针不敏感）。这三项与批一~批四无关（那四批只新增 Rust crate/tools/证据文档，未改任何 Kotlin/Gradle 源文件）；批五新增了 `CryptoRustBridge.kt` / `CryptoRustBridgeTest.kt` 与 `core/build.gradle.kts` 一行系统属性，但**未触碰上述失败用例、未放宽其判据**，本机单跑新增的 `CryptoRustBridgeTest` 2/2 绿（native/fallback 各 34/34）。既有 3 项红已在前批干净重跑中确定性复现（批四收工实数：core 1120 用例 10 失败、agentNode 783 用例 1 失败、desktopApp 389 用例 1 失败，其余 6 个模块测试任务绿）。不放宽/不修这些用例，如实记为环境前置缺失。**不能把「39 门禁全绿」当成「全套 9 模块测试也全绿」。** 批六收工重跑全套 9 模块测试任务，读数与批五完全一致：`:core:jvmTest` 1122 tests completed / 10 failed / 34 skipped、`:agentNode:test` 783 / 1 failed、`:desktopApp:test` 389 / 1 failed，其余 6 个模块绿；新增/扩展的 `CryptoRustBridgeTest` 2/2 绿（native 62/62 + fallback 62/62），失败清单里没有它，失败数未增加。批七收工再跑，`:core:jvmTest` 1126 / 10 failed / 34 skipped（+4 为本增量新增用例），另两项仍 783 / 1 failed 与 389 / 1 failed，其余 6 模块绿；`CryptoRustBridgeTest` 扩到 6/6 绿（native 62/73/61 + fallback 62/73/61），失败清单里没有它，失败数未增加。批七只改了 `tenon-jni/src/crypto.rs`、`CryptoRustBridge.kt`、`CryptoRustBridgeTest.kt`、`core/build.gradle.kts` 与本证据文档，未触碰上述 3 项失败用例、未放宽其判据。
10. **批十的 CryptoShadow 接缝尚未接入任何生产调用点**：`CryptoShadowSupport.decide*` 目前只有 `CryptoShadowTest` 引用，没有生产 Kotlin 代码调用它；接缝默认关闭（DecisionSwitch 默认 false）、Android/iOS 装 null、native 只在显式配置时加载，因此**生产仍 100% 走 Kotlin 原实现，零行为/格式变化**。四个 verdict 只覆盖 3 个薄校验 + QR 编码，`tls_pin_of_spki` / `tls_pin_matches` / SHA / HMAC / PBKDF2 的直接 verdict 与 AES-GCM 恢复包解密均不在本接缝内；118 条双跑零差异的证明范围严格等于录制的 57 条薄校验 + 61 条 QR。这不是生产 cutover，也不代表真机历史解密/扫码/握手已验证。逐调用点接入须连同既有精确计数器用例一起评审，并在 native 打包默认加载、iOS UniFFI 绑定、真机设备三项前置齐备后分批推进。
11. **批十一只做独立复核，未新增代码或接线**：全量判据（62/62 + 61/61 + 73/73 逐字节、三条反向注入、118 条 Shadow 双跑零差异、35 门禁、cargo 147 passed、clippy 0 warning）在又一名 fresh worker 下原样复现；三项 cutover 前置仍未齐备，故生产仍 100% 走 Kotlin。本机 `agy` CLI 本轮已存在，使 `AgyAuthProbeTest.missingAgy…` 因前提反转而红——这与 crypto 无关，也不放宽该用例；luciola 原生 dylib 仍缺、desktopApp 行号守卫仍漂移，三项环境红如实保留。默认加载 native 不能只改路径：构建目录那份 dylib 是 0 符号的陈旧副本，照它自动加载是假绿。
12. **批十二为最后一轮（Ralph 12/12）复核，未新增代码或接线**：62/62 + 61/61 + 73/73 逐字节、三条反向注入、35 门禁、cargo 147 passed / clippy 0 warning 在又一 fresh worker 下原样复现；仓库内 dylib 仍是 0 符号陈旧副本，本轮未重跑 JNI/Shadow 用例（批十/十一已覆盖），未把「桥上等价」冒充「生产已切到 Rust」，生产仍 100% 走 Kotlin。本 objective 的实现与逐字节证明面已达成；剩余 cutover 卡在 native 默认打包+checksum、iOS UniFFI 绑定、真机三项外部前置，本工作树内无安全增量可推进，循环停止等待人裁决。三项环境红（core 10 / agentNode 1 / desktopApp 1）如实保留、未放宽。
