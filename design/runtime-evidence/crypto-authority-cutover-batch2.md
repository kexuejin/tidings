# CryptoShadow 生产权威切换（第二批）：QR 编码 + TlsPin.parse

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 工作树：`ra-orch`（起点 HEAD `01a2b572`，第一批已完成）。用户已批准持续切权威。
> 本文是**真跑读数 + 源码证据**，不是设计意图。诚实边界见文末。
> 本批只做生产接线，**没有改** `CryptoShadowSupport.decide()` 的切权威逻辑（第一批已做）。

## 1. 这批到底改了什么

第一批把 `decide()` 改成「native 在场 + 开关打开 + `rust == kotlin` 才 `return rust as T`」，
但生产调用点只接了 `isSha256Hex`。本批再接两个低/中风险、只读或显示用的函数：

| 函数 | 新增 commonMain 权威入口 | 职责 |
|---|---|---|
| `QrEncoder.encode(text, mask)` | `core/qr/QrEncodeAuthority.kt` → `encode()` | 图形矩阵编码，**显示用**，风险低 |
| `TlsPin.parse(raw)` | `core/crypto/TlsPinAuthority.kt` → `parse()` | 握手 pin 的**只读解析**，不碰加解密，风险中低 |

两个入口的形状都与第一批一致：
- **Kotlin 原函数照常计算**，既是 fallback 也是对拍基准（不删、不停用）；
- `kotlin` 值转成 bridge 同款 wire（`version|size|mask|matrix_hex` / `sha256:<hex>` 或 `"NULL"`），
  喂进 `CryptoShadowSupport.decideQrEncode` / `decideTlsPinParse`；
- **只有** `decide()` 判定 native 在场 + 灰度开关打开 + 两侧逐字节一致，才由**被采信的 Rust wire**
  还原出矩阵 / pin（QR 逐模块解码回 `QrCode`；pin 用 `TlsPin.parse` 重新解析，形状一字不变）；
- 缺 native / 开关关 / 分歧一律拿 Kotlin wire；QR 还原遇到畸形 wire 也回 Kotlin（fail-closed）。

因为采信前提是逐字节一致，切换前后画出来的像素、解析出的 pin **完全相同**。
`QrEncoder.kt` / `TlsPin.kt` 本身一字未改（录 golden 的裸 kotlinc 只编译它们 + 标准库，
接线只能发生在调用侧）；`CryptoShadow.kt`、`CryptoDecisionSwitch`、`CryptoRustBridge` 的 fallback
分支也一字未改。**不碰** `ArtifactVerification`、`AES seal/open`、`RecoveryBundle`。

## 2. 生产调用点证据（grep 计数变化）

接线前（基线 HEAD）→ 接线后，全仓非测试调用点：

| 函数 | 接线前直接调用 | 接线后经权威入口 | 剩余直接调用 |
|---|---|---|---|
| QR 编码 | 7 处 `QrEncoder.encode` | **7 处** `QrEncodeAuthority.encode` | 0（只剩 wrapper 自身 fallback、bridge fallback、KDoc） |
| `TlsPin.parse` | 6 处 `TlsPin.parse` | **6 处** `TlsPinAuthority.parse` | 0（另有 2 处 `RecoveryBundle` 有意跳过，见边界） |

QR 的 7 处：`composeApp` 的 `DesktopConversationsPane` / `WorkspaceQrDialog` /
`SettingsConnectionSubpage` / `NodeSheets` 各 1，`desktopApp` 的 `DesktopTrustedDevicesPanel` 2，
`agentNode` 的 `ControlPlaneMetaRoutes` 1。

TlsPin 的 6 处：`core` 的 `PresenceIngest` 1、`Link` 1、`NodeRuntime` 2；
`app` 的 `QrPairing` 1、`RelayController` 1。

`git diff --stat`：12 个既有文件被改 + 2 个新文件（两个权威入口）；
`python3 tools/unused-imports.py --check` → `OK：没有未使用的 import`（exit=0），
证明替换调用点后没有留下死 import。

## 3. 真跑读数

### 3.1 功能级（`:core:jvmTest`，注入 hook 走与真 native 同一条 `decide()` 分支）

`CryptoShadowTest` **21/21 绿**（第一批 10 条 + 本批新增 11 条，XML：`tests=21 failures=0 errors=0`）。
本批 11 条逐条覆盖两个入口的四种分支与全 golden 行为等价：

| 用例 | 读数 |
|---|---|
| `qrProductionEncodingTakesRustValueWhenEnabledAndAgreeing` | 开关开 + 两侧一致：QR 生产入口 `nativeDecisions=1`，`divergences=0`、`fallbacks=0`；矩阵逐模块（version/size/mask/modules）与 Kotlin 原值一致 |
| `qrProductionEncodingFailClosedWhenRustDiverges` | 开关开但注入**另一张合法 QR wire**：结果仍与 Kotlin 逐模块一致，`nativeDecisions=0`、`decisionDivergences=1`，report 含 `qrEncode` |
| `qrProductionEncodingFallsBackWhenSwitchOff` | 两侧一致但开关关：`nativeDecisions=0`、`decisionFallbacks=1` |
| `qrProductionEncodingFallsBackWhenNativeAbsent` | 开关开但 verdict=null：`nativeDecisions=0`、`decisionFallbacks=1`、`fallbackCalls=1`，不崩 |
| `tlsPinProductionParseTakesRustValueWhenEnabledAndAgreeing` | 开关开 + 两侧一致：`nativeDecisions=1`；结果与 Kotlin parse 逐值一致（含大小写/空白归一） |
| `tlsPinProductionParseFailClosedWhenRustDiverges` | 开关开但注入**另一条合法 pin**：结果不变，`nativeDecisions=0`、`decisionDivergences=1`，report 含 `tlsPinParse` |
| `tlsPinProductionParseFallsBackWhenSwitchOff` | 两侧一致但开关关：`nativeDecisions=0`、`decisionFallbacks=1` |
| `tlsPinProductionParseFallsBackWhenNativeAbsent` | 开关开但 verdict=null：`nativeDecisions=0`、`decisionFallbacks=1`、`fallbackCalls=1` |
| `tlsPinProductionParseKeepsNullForUntrustedRaw` | 坏 pin（`sha256:abc`）仍返回 null，`"NULL"` 哨兵正确还原，不抛错、不截断 |
| `qrProductionEncodingRoundTripsAllGoldenMatrices` | **全部 61 条** QR golden（v1–v10，含版本信息区与 26 条强制掩码）经生产入口的 wire↔矩阵往返后逐模块一致；真跑读数 `[BATCH2-QR-ROUNDTRIP] n=61`，不是抽样 |
| `tlsPinProductionParseMatchesAllGolden` | **全部 26 条** `tls_pin_parse` golden 经生产入口后 wire/null 逐条与 Kotlin 原值一致；真跑读数 `[BATCH2-PIN-GOLDEN] n=26` |

第一批 10 条（含 `productionCallSitesTakeRustValueWhenEnabledAndAgreeing` 的 `nativeDecisions=2`、
三条反向 fail-closed、`nativeDecideDefaultsToOff`）继续全绿，未回退。

### 3.2 行为等价与回归

- `:core:jvmTest --continue --max-workers=1`：**1147 tests / 10 failures / 34 skipped**。
  第一批基线是 1136 / 10 / 34 —— 本批 **+11 条全绿新用例**，失败数一条未增。
  10 条失败仍是本机缺 luciola 原生库的环境性失败，逐条如实标注：
  `DeviceTrustPolicyStoreTest` 4 条、`SecretlessPairingAdmissionTest` 6 条，
  均 `NoClassDefFoundError → ExceptionInInitializerError at NativeLibrary.java:325`。
  切权威前就是红的；补齐 `TENON_LUCIOLA_NATIVE` 后应转绿（本机未补，不伪装已验）。
- 八模块测试（`:core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test
  :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test
  --continue --max-workers=1`）：除上述 core 的 10 条外，另有两个**与本批无关**的失败：
  - `agentNode:test` 的 `AgyAuthProbeTest`（1 条，`expected UNKNOWN but was AUTHENTICATED`，
    driver 登录探针的时序/环境相关判据）；
  - `desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
    （1 条，`desktopApp/build.gradle.kts:352` 的 `project.rootDir.resolve(` 移除敏感性守卫）。

  **两者都用 `git stash push -u` 把本批改动暂存后在干净 HEAD `01a2b572` 上重跑，逐条复现同样失败**
  （隔离重跑亦失败），确认为仓库既有问题，非本批引入；随后 `git stash pop` 完整恢复本批改动，
  `git status` 与暂存前逐文件一致。

### 3.3 逐字节对拍门禁（本批未刷任何基线、未放宽任何断言、未删用例）

| 门禁 | 读数 |
|---|---|
| `cryptoParityGate --check` | `[PASS] 62/62 条逐字节一致`（sha256=14 / hmac=10 / pbkdf2=10 / aes-seal=20 / aes-open=8） |
| `qrParityGate --check` | `[PASS] 61/61 条矩阵逐字节一致`（v1–v10 + 自动/强制掩码，35 自动 / 26 强制） |
| `validationParityGate --check` | `[PASS] 73/73 条逐字节一致`（含 `tls_pin_parse=26`、`is_sha256_hex=14`、`artifact_verify=17`） |
| 三个 `*ParityGateSelfTest` | 改输出 / 改输入 / 改元数据 / 少录一条，逐条 `exit=1`（期望 FAIL），未注入 `exit=0`；全部 PASS |

`cargo test -p tenon-crypto-stdlib`：**10 passed / 0 failed**
（含 `all_kotlin_qr_golden_match_byte_for_byte`、`all_kotlin_validation_golden_match_byte_for_byte`
与两条 `reverse_injections_are_detected`）。

AGENTS §1 门禁全集（34 个 Gradle 门禁，`--continue`）：
**BUILD SUCCESSFUL in 2m 12s，0 条 FAILED**，含 `cjkLiteralGate` / `constructionTraceGate` /
`staleCommentRefGate` / `commonJvmApiGate` / `domainComposeFreeGate` 及三条 parity + self-test。
`python3 tools/unused-imports.py --check` → OK；`python3 tools/check-design-palette.py --css-vars`
→ 原型与桌面 Web UI 均 OK（exit=0）。本批未改协议/存储/UI/基线，未触及设计类门禁。

## 4. fail-closed 反向验证（本批新增用例全部真跑）

两条红线的反向验证都已落进上面的 11 条用例（9 条分支级 + 2 条 golden 全量等价）并真跑通过：

1. **绝不采信未对拍的 Rust 值**：`qrProductionEncodingFailClosedWhenRustDiverges` 与
   `tlsPinProductionParseFailClosedWhenRustDiverges` 在开关打开时注入**形状合法但内容不同**的
   Rust wire —— 生产结果仍等于 Kotlin，`nativeDecisions=0`、`decisionDivergences=1`，
   report 分别含 `qrEncode` / `tlsPinParse` 分歧行。
2. **缺 native / 开关关一律回 Kotlin 且结果不变**：四条 `FallsBackWhen*` 用例的
   `nativeDecisions=0`，QR/pin 结果都与 Kotlin 原值逐字节一致；缺 native 时 `fallbackCalls=1`，不崩。

QR 的 wire→矩阵还原还额外做了形状防御：段数 / 版本 / 掩码 / 边长 / hex 长度 / hex 字符任一异常
都回 Kotlin（`fromWire` 返回 null → `encode` 用 Kotlin 值兜底），所以畸形注入也改不了生产结果。

## 5. 诚实边界（这批**没有**做什么）

1. **只切了 `QrEncoder.encode` 与 `TlsPin.parse` 两个函数**。`CryptoShadowSupport.decide()` 的四个
   verdict 入口现在有三个有生产调用（`isSha256Hex` 第一批 + 本批两个），
   `ArtifactVerification.verify`（涉及凭据/密文校验语义）仍只在第一批的 `isSha256Hex` 层面被间接覆盖，
   其 verdict 入口 `decideArtifactVerify` 仍无生产调用；**ArtifactVerify 与 AES seal/open 未按本批要求触碰**。
2. **`RecoveryBundle` 的 2 处 `TlsPin.parse` 有意跳过**：该文件属历史恢复包（密文解密）高风险路径，
   本批按「不碰历史密文」红线保持原样，2 处仍直接调 Kotlin 原实现 —— 这是有意的边界，不是漏接。
3. **Kotlin 原函数仍然计算**，所以这是「权威来源切换」，**不是性能优化**：native 一致时 Kotlin 那份
   照样算一遍作对拍基准。因为只在 `rust == kotlin` 时切，返回值层面无法区分 Rust 值与 Kotlin 值；
   「生产真的拿到 Rust 值」由 `nativeDecisions` 计数 + 源码审查证明，不靠返回值差异。
4. **真机未验**。本机没有配置 JNI `tenon.rust.lib`（worktree 内也不存在该 dylib），因此「native 可用
   且开关打开」的正向证明用的是注入的 `CryptoShadow` hook —— 它走的是与真 native **完全同一条
   `decide()` 分支**；与 Rust 库的逐字节等价由三条 parity gate + cargo oracle 证明，不是由本机 JNI
   运行证明。任务描述里「JNI dylib 全局 target 带 11 crypto 符号」这一前置在本环境无法核实，记为未验。
5. **八模块全量回归里 core 10 条 + agentNode 1 条 + desktopApp 1 条失败是既有环境问题**，已用 stash
   在干净 HEAD 上逐条复现证明与本批无关，不把红说成绿，也不去修与本批无关的既有缺陷。
6. **不刷基线、不放宽断言、不删用例、不改安全策略开关语义、生产代码无新增硬编码中文**。
   `nativeDecideEnabled()` 仍默认 false；Kotlin fallback 保留不删；缺 native / 开关关 / 注入分歧
   一律 fail-closed 回 Kotlin。
