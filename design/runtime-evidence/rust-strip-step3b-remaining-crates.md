# 完整剥离 3c 第二步（3c-2）第一批：剩余判据层归属核实与删除（真跑证据）

工作树：`refactor/ra-orch`，基线 HEAD `7af34c9a`（3c-1 完成点）。本轮完成：
①26 个 B 类候选的**逐个归属核实**；②判定为纯判据的 16 个 orchestration crate 连根删除；
③其 JNI 导出 / Kotlin 桥接线 / rust-interop 装配删除；④14 道 cargo 对拍门禁连根删除
（任务书列的 11 道 + 共用同一 Rust oracle 链的 crypto/qr/validation 三道固定对拍）；
⑤三处同源登记同步。剩余 9 个 B 类 crate 与 native 打包链按诚实边界留待下一批，
**不硬删、不假绿**。

## 1. 归属判定表（先判定后删，不按粗分硬删）

判定方法：对每个 crate 找三类真实消费者 —— (a) Rust 工作树内其它 crate 的 `path` 依赖；
(b) 生产 Kotlin / orchestration / desktop-native 的调用点；(c) 门禁 / cinterop / shadow 专用装配。
只有「仅 (c)」才判①；有 (a) 或 (b) 的按②/③处理并写明理由。

| crate | 真实消费者 | 判定 | 处置 |
|---|---|---|---|
| session-title | tenon-jni JNI `RelayNative_sessionTitleFor` → `RelayRustBridge` → Kotlin `sessionTitleFor` 回退；无 Rust 依赖 | ①纯判据 | 删 |
| dedupe-speech | JNI `dedupeRepeatedSpeech` → 桥 → `PatchlessAnswer.dedupeRepeatedSpeech` 回退 | ① | 删 |
| event-delivery-key | JNI `eventDeliveryKey` → 桥 → `AgentEventForwarder.eventDeliveryKey` 回退 | ① | 删 |
| agent-sender-id | JNI `agentSenderIdFor` → 桥 → `ChatCopyFormatter.agentSenderIdFor` 回退 | ① | 删 |
| should-forward-agent-event | JNI `shouldForwardAgentEventToGroup` → 桥 → `AgentEventForwarder` 回退 | ① | 删 |
| event-diagnostic-line | JNI `eventDiagnosticLine` → 桥 → `AgentEventForwarder` 回退 | ① | 删 |
| ticket-reducer | **effect-executor（A 类）的 `src/{adapter,handler,runner}.rs` + `tests/closed_loop.rs` 直接 `use ticket_reducer::contract` / `port_state`**；另有 JNI `decideJson`/`decideStateJson` | ③边界 | **保留 crate**；JNI 导出与 Kotlin 桥接线删除 |
| cognitive-flow | JNI `cognitiveFlowClassify` → 桥 → `CognitiveFlow.classify` 回退 | ① | 删 |
| quest-cli-error-tail | JNI `questCliErrorTailCapture/Merge` → 桥 → `QuestCliErrorTail` 回退 | ① | 删 |
| abort-signals | JNI `abortSignalsMatches/IsExact/StripMentions` → 桥 → `AbortSignals` 回退 | ① | 删 |
| patchless-answer | JNI `patchlessAnswerVerdictOf` → 桥 → `PatchlessAnswer.verdictOf` 回退 | ① | 删 |
| auto-merge-risk | JNI `autoMergeRiskClassify` → 桥 → `AutoMergeRiskClassifier.classify` 回退 | ① | 删 |
| heal-report | JNI `healReportBannerOf` → 桥 → `HealReport.bannerOf` 回退 | ① | 删 |
| workspace-denial | JNI `workspaceDenialOf` → 桥 → `workspaceDenialOf` 回退 | ① | 删 |
| artifact-transfer | JNI `artifactTransferValidate` → 桥 → `ArtifactTransfer.validateArtifactRelativePath` 回退 | ① | 删 |
| quest-auth-wait | JNI `questAuthWaitIsAuthWaitLine` → 桥 → `QuestAuthWaitDetector` 回退 | ① | 删 |
| discovery-scanner | JNI `discoveryScannerFingerprint` → 桥 → `DiscoveryScanner.fingerprint` 回退 | ① | 删 |
| control-plane | agentNode `ControlPlaneRustBridge.observeDispatch` + Rust `tenon-jni` 依赖；桌面控制面地基 | ②地基 | 留（本批只切 JNI 桥接线在下一批处理） |
| plugins / ui-data / effect-store / effect-executor / platform-io / transport / drivers / migration-coverage | A 类桌面栈与已声明必须保留的 crate | ②地基 | 留 |
| crypto-stdlib | `CryptoRustBridge` + 4 道 cargo 对拍门禁的 oracle bin；Kotlin `CryptoShadowTest` 仍读 `cases/{golden,qr-golden,validation-golden}.jsonl` | ③边界 | 留；下一批先迁语料再删 crate |
| persist | `PersistNative` + `persist-random-diff` oracle；Kotlin 测试读 `cases/{fields,tag,wire}.jsonl` | ③边界 | 留；同上 |
| protocol | **纠正为②地基**：`transport/src/lib.rs:68,79` 直接 `tenon_protocol::decode_verdict(...)`，`control-plane/src/native.rs:203` 直接 `tenon_protocol::reencode(...)`；`transport` 与 `control-plane` 都是 A 类必须保留的桌面栈 crate，硬删 protocol 会让 `cargo test --workspace` 编译断裂。Kotlin 测试读 `cases/*.jsonl`（crate 保留，语料无需迁移） | ②地基 | **保留 crate**（与 ticket-reducer 同理），理由见 §6.1 |
| session | `SessionNative` + `session-random-diff` oracle；Kotlin 测试读 `cases/clamp.jsonl` | ③边界 | 留；同上 |
| tenon-contract-rs / tenon-contract-cabi | `AgentContractNative` 生产接线 + `tenon-contract-parity` c_abi；2639 条录制用例 | ③边界 | 留；下一批连 agent-contract 接线一起切 |
| tenon-core-api | `jni-glue/TenonJni.kt` 的 S0 smoke（非 Gradle 模块）+ `tenon-front-door` 依赖 | ③边界 | 留；随 jni-glue/front-door 一起处理 |
| tenon-front-door | S0 axum 实验前门，无生产 Kotlin 调用 | ①候选 | 留到下一批与 jni-glue 一并删，避免留下悬空 JNI |
| tenon-jni | 以上全部 JNI 导出的宿主 crate | ③边界 | 删掉本批 17 个导出后仍残留 crypto/protocol/session/persist/contract/control-plane 模块；下一批整体删 |

**关键防误伤**：`ticket-reducer` 不是「纯判据」—— 它是 A 类 `effect-executor` 的
Rust 编译期依赖，硬删会让 `cargo test --workspace` 直接编译失败。3c-1 的教训在此复现：
crate 归属必须看真实 import，不能看目录名或粗分。

## 2. 本批删了什么

### 2.1 16 个判据 crate + JNI 接线
- `git rm -r crates/{16 个 crate}` 连目录（含被忽略的 `.rust-anything/` 生成物）一并清除；
  `crates/Cargo.toml` 删 16 个 workspace member，`crates/tenon-jni/Cargo.toml` 删 17 条 path 依赖
  （16 个删除项 + ticket-reducer 的 JNI 依赖，crate 本体保留给 effect-executor）。
- `crates/tenon-jni/src/relay.rs` 整文件删除，`lib.rs` 删 `pub mod relay;`。
- Kotlin：`orchestration/.../RelayRustBridge.kt` 与 `RelayNative` 声明整文件删除；
  8 个生产文件的 24 处调用点全部改为直接调用 Kotlin 原有判据
  （`AbortSignals` / `CognitiveFlow` / `QuestCliErrorTail` / `HealReport` / `ArtifactTransfer` /
  `sessionTitleFor` / `agentSenderIdFor` / `decideJson` 等）。
  新增 `KotlinDecisionCodes.kt` 收口 3 处 enum→线码映射（0=Discuss/1=Deliver、
  0=Nudge/1=Answered、0=NONE/1=NO_DIRECTORY/2=DIR_NOT_ALLOWED），保持一个事实一个来源。
- 删 13 个 `*RustBridgeTest` / `RelayRustBridgeTest` / `ProductionPathRustBridgeTest` /
  `ProductionRustWiringGuardTest`；`BotShadowPluginGatewayTest` / `OrchestratorStateContractTest`
  只删 native 在场那一个用例，其余 bot 影子/脑契约用例原样保留；
  `TicketReducerHostBridgeTest` 改写为 Kotlin 判据的数据断言（三/五分支断言保留、不放宽）。
  源码级守卫 `CognitiveDiscussionWiringGuardTest` / `GroupMentionDispatchWiringGuardTest` /
  `DesktopWorkerOrchestratorTest` 的字符串期望同步改为新调用点，判据本身没删、没放宽。

### 2.2 14 道 cargo 对拍门禁 + 三处同源
- 删除 `tools/*-parity-gate.gradle.kts`（10 文件）与 `tools/*-parity.py` / `*-random-diff.py`（14 文件）；
  `build.gradle.kts` 删 10 个 apply 块（transport 两门共用一个块）。
  保留 `botShadowParityGate`、`nativeShadowClearGate`、`entitySpecParityGate`、`orchestratorCutoverGate`
  等非本链式门禁。
- 三处同源同步：`AGENTS.md`（§1 清单 38 行 + §2.1 表）、`README.md`（14 行）、
  `.github/workflows/ci.yml`（28 行门禁 + 10 行 `requireArtifact`）。
  `grep` 三处 + `build.gradle.kts`：删除的 14 个门禁名 **0 命中**。
- `scripts/e2e/relay_e2e.py` 一处注释改指向 Kotlin golden 测试，不留断链。

### 2.3 rust-interop 整个模块
`git rm -r rust-interop`（26 个 `.def` + 25 个 iosTest），
`settings.gradle.kts` 删 `include(":rust-interop")`，
`app/build.gradle.kts` / `core/build.gradle.kts` 删 `implementation(project(":rust-interop"))`。

## 3. 真跑读数（磁盘已腾出，全部实跑）

| 验证 | 命令 | 结果 |
|---|---|---|
| Rust 工作树 | `CARGO_TARGET_DIR=/private/tmp/ra-orch-cargo-target cargo test --workspace` | **EXIT=0，186 passed / 0 failed**（与 3c-1 同，无回退） |
| Kotlin 编译 | `./gradlew :orchestration:compileTestKotlin :desktopApp:compileTestKotlin --continue` | **BUILD SUCCESSFUL** |
| orchestration 全量 | `./gradlew :orchestration:test` | **BUILD SUCCESSFUL**；96 suites / **647 tests / 0 failed / 1 skipped** |
| 门禁全集（删 14 门后） | `./gradlew <AGENTS §1 剩余全部> :desktopApp:verifyTenonJniNative --continue` | **BUILD SUCCESSFUL，76 actionable tasks**；`cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` / `domainComposeFreeGate` / `commonJvmApiGate` / `envDependentTestGate` / `botShadowParityGate`（5/5 Intent）/ 各 SelfTest 反向注入逐条判红 |
| 8 模块测试 | `./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1` | :cli / :agent-contract / :composeApp / :orchestration **全绿**；红项全部为基线既有，见 §3.1 |

### 3.1 与本步无关的红项（逐条归属，未放宽断言、未删用例）
- `:core:jvmTest` **29 条**：19 条是 3b 反转 DecisionSwitch 默认值时已预告的「默认采信 Rust」接线断言
  （`SessionShadowTest` 3 / `SessionCutoverTest` 2 / `PersistShadowTest` 2 / `PersistCutoverTest` 2 /
  `CryptoShadowTest` 2 / `CryptoRustBridgeTest` 1 / `MobileAuthoritySwitchWiringTest` 3 /
  `CodecShadowTest` 2 / `ProtocolCutoverTest` 2），10 条是本机缺 `libluciola_uniffi.dylib`
  的 `UnsatisfiedLinkError`/`NoClassDefFoundError`（`DeviceTrustPolicyStoreTest` 4 /
  `SecretlessPairingAdmissionTest` 6）。与 3c-1 证据 §2.1 的 29 条逐条同构，**一条新增都没有**。
- `:agentNode:test` `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，
  `expected:<UNKNOWN> but was:<AUTHENTICATED>` —— 本机已装并登录 `agy`，前置条件不成立，
  已知环境红（见 `dead-code-removal.md`）。
- `:desktopApp:test` `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  指向 `desktopApp/build.gradle.kts` 第 352 行 `project.rootDir.resolve(` 变异仍绿：该文件本轮
  **零改动**（`git diff HEAD -- desktopApp/build.gradle.kts` 为空），失败在基线即存在。
- `:app:jvmTest` `OfflinePatchBundleTest` 一次 30s 等待超时；单独重跑 **PASS**，属已知并发偶发，
  未按「放宽预算」掩盖。

## 4. 保留了什么及理由
- **A 类 9 crate**：`control-plane` / `plugins` / `ui-data` / `effect-store` / `effect-executor` /
  `platform-io` / `transport` / `drivers` / `migration-coverage` —— 桌面栈与领域地基。
- **`ticket-reducer`**：`effect-executor` 的编译期依赖（见 §1），误删会让 cargo 编译断裂。
- **orchestration 源码主体**：除桥文件外 84+ 文件原样保留；bot 影子（`BotShadowTakeover` /
  `BotShadowPluginGatewayTest` 其余用例）/ brain 契约 / 插件地基未动。
- **4 个恢复算法**：`RestoredKotlinAlgorithms.kt` 与 1100 条 golden 语料一字未改。
- **golden 语料**：本批未删任何 `.jsonl`；下一批删除 crate 前仍先迁移到
  `core/src/jvmTest/resources/rust-strip-golden/`（3c-1 的做法）。

## 5. 诚实边界 / 下一批
1. 剩余 9 个 B 类 crate（crypto-stdlib / persist / protocol / session / tenon-contract-rs /
   tenon-contract-cabi / tenon-core-api / tenon-front-door / tenon-jni）**仍在 HEAD**：
   它们还连着 core 的 `*Native`/`*RustBridge`、agent-contract 的 `AgentContractNative`、
   以及 Kotlin 测试仍在读取的 crate 内语料。必须先迁语料、切 Kotlin 桥，才能删 crate。
2. `native 打包链`（`scripts/build-android-jni.sh`、`tools/verify-tenon-jni-native.py`、
   `tools/verify-android-jni-apk.py`、desktopApp/androidApp 的 native 任务、`RelayApplication` 钩子）
   未动；`verifyTenonJniNative` 本轮仍绿（预置 dylib 与期望符号集是「⊆」校验）。
3. `nativeShadowClearGate` 保留：它只读双跑快照、不依赖本批删除的 crate，且属于「开权威开关」
   门禁而非对拍门禁；待阴影层整体删除时再评估。
4. iOS 未在本机编译（无 Xcode simulator）；本批只做源码级 cinterop 装配删除。
5. JNI 期望符号数本批从 15 降到 0（relay.rs 17 个导出整体移除），预置 dylib 未重编；
   下一批删除 `verify-tenon-jni-native.py` 时一并收尾。

---

## 6. 第二批 A（本轮，HEAD 将更新）：8 个判据 crate + 语料迁移（真跑）

> 本节是 §5「下一批」的落地记录。第一批（HEAD `0bf8ffb6`）已完成；本轮在此基础上继续，
> 先做归属复核（发现并纠正 §1 对 `protocol` 的误判），再删 crate + 迁语料，全量真跑。
> 本轮**不硬删 `protocol`**，理由见 §6.1。

### 6.1 归属复核：纠正 `protocol` 的误判（关键防误伤）

§1 曾把 `protocol` 列为③边界「下一批删 crate」。逐个核实 Rust `path` 依赖后**推翻该判断**：

| 消费者（均为 A 类必须保留） | 真实调用 | 后果 |
|---|---|---|
| `crates/transport/src/lib.rs:68,79` | `tenon_protocol::decode_verdict(&wire/text, 800)`（非 optional path 依赖） | 删 protocol ⇒ transport 编译失败 |
| `crates/control-plane/src/native.rs:203` | `tenon_protocol::reencode(...)`（default feature 启用 `dep:tenon-protocol`） | 删 protocol ⇒ control-plane 编译失败 |

结论：`protocol` 是**②地基 crate**（与第一批的 `ticket-reducer` 同类），**保留**。它承载的是生产协议
编解码本身，不是判据层。若确实要把它从工作树移除，需要先做一次独立的「编解码下沉到 transport」重构
并配套协议对拍门禁，属于另一件事，**不是本次剥离能安全完成的硬删**。本轮按硬约束如实报告该断裂、
不硬删。其余 8 个候选经复核无任何保留方 crate 依赖（只被同批删除的 `tenon-jni` / `tenon-contract-cabi`
/ `tenon-front-door` 依赖），判定①，执行删除。

### 6.2 本轮删了什么

- **8 个判据 crate 连目录删除**：`crypto-stdlib` / `persist` / `session` / `tenon-contract-rs` /
  `tenon-contract-cabi` / `tenon-core-api` / `tenon-front-door` / `tenon-jni`。
  `crates/Cargo.toml` workspace members 从 19 项降到 11 项（保留 A 类 9 + ticket-reducer + protocol，
  实为 11）。删除前逐个确认目录内无符号链接，删除后这 8 个目录在磁盘与 HEAD 均不存在。
- **golden 语料迁移（一条不丢）**：4 个被删 crate 的 `cases/` 共 27 个文件
  （crypto-stdlib 14 / persist 6 / session 4 / tenon-contract-rs 3）迁入
  `core/src/jvmTest/resources/rust-strip-golden/<crate>/`。git 全部识别为 rename（R），
  **零内容改写**。此前 3c-1 的 4 份恢复算法语料（group-title / offer-retry / transfer-speed /
  truncate-table-text）同目录原样保留，合计 31 份。
- **读取路径同步**：13 个代码/配置文件的路径改为新位置——`core/build.gradle.kts` 3 项系统属性、
  `CryptoShadowTest` 3、`PersistCutoverTest` 3、`PersistShadowTest` 1、`PersistRandomDiffOracleTest` 1、
  `PersistRandomDiffOracleTest`/`SessionShadowTest`/`SessionCutoverTest`/`SessionRandomDiffOracleTest`、
  iOS native-chain 测试注释 4、`tools/migration-coverage-ledger.json` 7 个 fixture 路径，
  以及 4 份 random-manifest 的自引用路径。断言一条未放宽、用例一个未删。
- **保留 crate 的语料不迁**：`protocol/cases/*` 与 `transport/cases/*` 因 crate 保留仍在原处。

### 6.3 真跑读数（磁盘充足，全部实跑）

| 验证 | 命令 | 结果 |
|---|---|---|
| Rust 工作树 | `CARGO_TARGET_DIR=/private/tmp/ra-orch-cargo-target cargo test --workspace` | **EXIT=0，152 passed / 0 failed**（较 186 少的 34 条全在被删 8 crate 内；保留 crate 零回退） |
| core 测试 | `./gradlew :core:jvmTest --continue` | 1250 tests / 29 failed / 34 skipped——**29 条与第一批基线逐条同构**（19 DecisionSwitch 默认值断言 + 10 缺 libluciola_uniffi.dylib），**0 条来自语料路径** |
| 其余 7 模块 | `./gradlew :app:jvmTest :cli:test :agent-contract:test :orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1` | 全部绿，仅 2 条基线红：agentNode `AgyAuthProbeTest`（本机已装 agy，环境红）、desktopApp `LuciolaNativeDirResolutionTest`（零改动文件上的基线变异门红） |
| 门禁全集（删 14 门后） | `./gradlew <AGENTS §1 全部 31 门> :desktopApp:verifyTenonJniNative --continue` | **BUILD SUCCESSFUL，76 actionable tasks**；botShadowParityGate 5/5 Intent、nativeShadowClearGateSelfTest 14 项反向注入逐条判红、nativeShadowClearGate 诚实 SKIP |
| 覆盖率台账 | `python3 tools/migration-coverage-audit.py --check` | **EXIT=0**，4781 条录制用例 fixture 全命中（10 项中 8 项路径已迁到新位置） |
| 上游原生门 | `./gradlew :desktopApp:verifyLuciolaNative` | **BUILD SUCCESSFUL，MATCH（contract version 29，85 checksum 0 mismatch）**——不受本步影响 |
| 静态检查 | `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` | 均 EXIT=0 |

红项归属核对：`core` 的 29 条与 3c-1 / 第一批证据同构、一条未新增；其余两条红项所在文件本轮零改动
（`git status` 无 desktopApp/agentNode 变更）。未放宽断言、未删无关用例、未刷基线。

### 6.4 保留了什么及理由

- **A 类 9 crate** + `ticket-reducer`（第一批已判③边界，effect-executor 编译期依赖）+ **`protocol`**
  （本轮纠正②地基，§6.1）——这 11 个 crate 是桌面栈/领域地基/生产协议编解码，不可删。
- **orchestration 源码主体 / bot 影子 / brain 契约 / 插件地基 / 4 个恢复算法**：本轮零改动。
- **Kotlin 的 `*RustBridge` / `*Native` / `*DecisionSwitch` / shadow 装配、iOS native 调用链、
  native 打包链（build-android-jni.sh / verify-tenon-jni-native.py / verify-android-jni-apk.py /
  gradle native 任务 / RelayApplication 钩子 / jni-glue）**：本轮**未动**——它们只通过 JNI symbol 名
  与已删 crate 解耦，Kotlin 侧在无 native 库时一律回退 Kotlin 权威，测试全绿。这些 JNI 接线是
  「死链」（运行时永不命中），需与 native 打包链一起整体删除，详见 §6.5。
- 三处同源（AGENTS §1 / README / ci.yml）：本轮**未删任何门禁**，故无需改清单（第一批已把 14 道
  对拍门禁从三处清零）。

### 6.5 诚实边界 / 下一批

1. **Kotlin native 接线与 native 打包链仍在 HEAD**，构成冗余的死链（JNI 符号已无 Rust 实现），
   但**不产生功能回退**：`*RustBridge` 在 native 缺席时走 Kotlin 权威，生产 install hook 已 `install(null)`。
   下一批整体删除：`CryptoRustBridge`(CryptoNative)/`ProtocolNative`/`PersistNative`/`SessionNative`/
   `MobileShadowInstaller`/`TenonNativeAutoLoader`/各 `*DecisionSwitch`、agent-contract 的
   `AgentContractNative`、agentNode 的 `ControlPlaneRustBridge`、iOS native 调用链；随后删 native
   打包链脚本与 gradle native 任务，并评估 `nativeShadowClearGate` 是否随阴影层一起删（若删需同步三处同源）。
2. **删除 JNI 接线会牵动测试**：`ProtocolRustBridgeTest` / `CryptoShadowTest` / `PersistShadowTest` /
   `SessionShadowTest` / `TenonNativeAutoLoaderTest` / `MobileAuthoritySwitchWiringTest` / iOS native-chain
   测试等直接构造 bridge / 断言 native 行为。下一批须把它们改写为「纯 Kotlin 权威」断言或删除纯接线用例，
   **不能放宽断言、不能删无关判据**；改完必须重跑全量。
3. **`protocol` 保留是最终裁决**（§6.1），除非另立编解码下沉重构，否则不再尝试删它。
4. **iOS 未在本机编译**（无 Xcode simulator）；本轮只做源码/语料/门禁级验证。
5. 历史证据文档（native-chain 系列、RUST-MIGRATION-CLOSEOUT）已在本轮加归档标注，详见 §7.2。

---

## 7. 第三批 B（本轮）：native 打包链整体删除（真跑）

> 本节落地 §6.5-1 的「native 打包链整体删除」部分。起点 HEAD `0ecf8cfc`，本轮只删打包/构建链
> 与死模块，**不碰 Kotlin bridge/shadow/switch**（那是下一批，见 §8）；不刷基线、不放宽断言。

### 7.1 删了什么（从 HEAD 彻底移除）
- **脚本/工具**：`scripts/build-android-jni.sh`、`tools/verify-tenon-jni-native.py`、
  `tools/verify-android-jni-apk.py` 三个整文件 `git rm`。
- **死模块 `jni-glue/`**：S0 前门 smoke（非 Gradle 模块），其依赖的 `tenon-front-door` / `tenon-core-api`
  crate 已在第二批 A 删除，本模块本就是悬空 JNI；随本批 `git rm -r`（4 文件，无符号链接）。
- **gradle native 任务**：
  - `app/build.gradle.kts` 删整段 `libtenon_jni.so 进入 Android 生产 APK`
    （`buildTenonJniAndroid` + `tenonJniAndroidToolchainAvailable()` + `tenonJniAndroidRequireArtifact`
    + merge 前置依赖边）。
  - `desktopApp/build.gradle.kts` 删整段 `tenon-jni 原生库进入桌面发布包`
    （`desktopTenonJniNativeDir()` / `tenonJniLibNames` / `copyTenonJniNative` / `verifyTenonJniNative` /
    `verifyPackagedTenonJniNative` + 打包任务依赖边）。**luciola 那条链一字未动**。
  - `androidApp/build.gradle.kts` 删 APK merge 对 `:app:buildTenonJniAndroid` 的显式依赖注释块。
  - `androidApp/.../RelayApplication.kt` 的 native 加载钩子在 3b/3c-1 已缩为 `super.onCreate()`，
    本轮只把「native 加载入口留给后续删除」的悬空注释改为「打包链已整体移除」的事实陈述。
- **CI**：`.github/workflows/release.yml` 的 `build-android` job 删掉仅为 tenon-jni 服务的 rust 两个
  Android target + `cargo-ndk` + `libclang` 安装、`TENON_ANDROID_ABIS` env、
  `-PtenonJniAndroid.requireArtifact=true` 参数、`Verify libtenon_jni.so is inside the APK` 步骤。
  Tauri 三条 job 各自的 rust toolchain（与 tenon-jni 无关）原样保留。
- **门禁扫描根同步**：`tools/platform-boundary-whitelist.json` 删 `jni-glue` 扫描根条目
  （模块已不存在，缺根会让 `platformBoundaryGate` 按「缺输入=没验到=红」判红）。
  这是**结构同步**（删掉不存在的根），不是放宽判据：SelfTest 20 项反向注入逐条仍红。
- **三处同源**：`verifyTenonJniNative` / `verifyPackagedTenonJniNative` 本就不在
  AGENTS §1 / README / ci.yml 的门禁清单里，故本批**无需改三处同源**（第一批删的 14 道对拍门
  已在三处清零；本轮删的是 gradle 内部打包任务，不是清单门禁）。

### 7.2 历史证据归档标注（只加注，不改叙述事实）
`android-native-chain.md` / `android-jni-in-build.md` / `desktop-jni-native-packaging.md` /
`rust-migration-benefit-ledger.md` 顶部加「归档注」指向本节；`ios-native-chain.md` 加的是
**进行中**注（rust-interop def 已删、`*IosNative.kt` 桥与 iosTest 仍是待删的运行时死链），不谎报已删。

### 7.3 真跑读数（全部实跑）
| 验证 | 命令 | 结果 |
|---|---|---|
| Rust 工作树 | `cd crates && CARGO_TARGET_DIR=/private/tmp/ra-orch-cargo-target cargo test --workspace` | **EXIT=0，152 passed / 0 failed**（与第二批 A 同，本轮零 Rust 改动） |
| 8 模块测试 | `./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1` | `:app`/`:cli`/`:agent-contract`/`:orchestration`/`:composeApp`×2 **全绿**；红项全部为基线，见 7.4 |
| 门禁全集（删打包任务后，AGENTS §1 全部 31 门） | `./gradlew <31 门> --continue` | **BUILD SUCCESSFUL，74 actionable tasks**；`nativeShadowClearGateSelfTest` 14 项、`botShadowParityGateSelfTest` 8 项、`platformBoundaryGateSelfTest` 20 项反向注入逐条判红 |
| 上游原生门 | `./gradlew :desktopApp:verifyLuciolaNative` | **BUILD SUCCESSFUL，VERDICT=MATCH（contract version 29，85 checksum 0 mismatch）**——luciola 链未受本步影响 |
| 覆盖率台账 | `python3 tools/migration-coverage-audit.py --check` | **EXIT=0**，台账自洽，未发现假绿声明 |
| 静态检查 | `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` | 均 EXIT=0 |

### 7.4 与本步无关的红项（逐条归属，未放宽断言、未删用例）
- `:core:jvmTest` 1250 tests / 30 failed / 34 skipped：18 条 DecisionSwitch 默认反转接线断言 +
  10 条缺 `libluciola_uniffi.dylib` + 1 条 `CryptoRustBridgeTest.validationFallbackPathMatchesKotlinGoldenByteForByte`
  （3b 后生产 `install(null)` 使 artifact_verify 的额外 fallbackCalls 不再发生，与第一批证据里
  「CryptoRustBridgeTest 1」同构）+ 1 条 `LinkK1Test` 60s 超时（单独重跑 PASS，偶发时序）。
  本轮 `git diff` 零 crypto/语料改动，0 条新增红。
- `:agentNode:test` `AgyAuthProbeTest`（本机已装 agy，环境红）、`:desktopApp:test`
  `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（marker `project.rootDir.resolve(`
  在 HEAD 与本轮均为 4 处、行号未移，基线变异门红）——两条所在判据本轮未削弱。

### 7.5 诚实边界 / 下一批（§8）
1. **Kotlin JNI 接线与 shadow/switch 层仍在 HEAD**：`CryptoRustBridge`(CryptoNative)/`ProtocolNative`/
   `PersistNative`/`SessionNative`/`MobileShadowInstaller`/`TenonNativeAutoLoader`/各 `*DecisionSwitch`/
   `*ShadowSupport`/`*ShadowPlatform` actual / iOS `*IosNative` + iosTest、agent-contract `AgentContractNative`、
   agentNode `ControlPlaneRustBridge`。它们是运行时死链（native 库已不打包），不产生功能回退——下一批整体删。
2. **删接线会牵动测试**：`CryptoRustBridgeTest` / `ProtocolRustBridgeTest` / `TenonNativeAutoLoaderTest` /
   `MobileAuthoritySwitchWiringTest` / iOS native-chain 测试等直接构造 bridge。须改写为纯 Kotlin 权威断言
   或删除纯接线用例，**不放宽、不删无关判据**。
3. **`nativeShadowClearGate` 保留**：它读双跑快照、不依赖打包链，属开关门禁而非对拍门；待阴影层整体删除时
   再裁决是否随删（若删需同步三处同源 AGENTS §1 / README / ci.yml 与 SelfTest）。
4. **iOS 未在本机编译**（无 Xcode simulator），本批为源码/构建链/门禁级验证。


---

## 8. 第四批（本轮）：Kotlin native 接线与 shadow/switch 层整体删除（真跑）

> 起点 HEAD `64557159`，工作树干净。本节落地 §7.5-1/2/3 的全部剩余项：上一轮删的是打包链，
> 这一轮把**运行时死链本身**连根拔掉。判定方法与 §1 相同：先找真实消费者，只对「纯粹为
> native 双跑存在」的接线动手，bot 影子 / 4 个恢复算法 / 桌面栈 / orchestration 主体一概不碰。

### 8.1 归属判定（先判定后删，逐类有据）

| 对象 | 真实消费者 | 判定 | 处置 |
|---|---|---|---|
| `CryptoRustBridge`(CryptoNative) / `ProtocolNative` / `PersistNative` / `SessionNative` 四个 `*RustBridge` | 只被 `MobileShadowInstaller` / `NativeExecutionRatioGauge` 与各 `*RustBridgeTest` 引用；生产入口经 shadow 层 install(null) 恒回 Kotlin | ①纯判据死链 | 删 |
| 四个 `*DecisionSwitch`（桌面 jvmMain）+ `MobileDecisionSwitch` + `IosDecisionSwitch` | 只被 shadow 支撑层 / 接线测试读；生产默认已反转回 Kotlin | ① | 删 |
| `MobileShadowInstaller` / `TenonNativeAutoLoader` / `NativeExecutionRatioGauge` | 仅 jvmTest 直接构造；生产 install hook 已是 install(null) | ① | 删 |
| `CryptoShadow`/`CodecShadow`/`PersistShadow`/`SessionShadow`（接口+Support）与 12 个平台 actual | commonMain 生产入口的 `decide*`/`observe*` 调用；hook=null 时逐字返回 Kotlin 值 | ①（值恒等） | 14 处生产调用改写为纯 Kotlin 直调后整体删 |
| `NativeShadowLedger` + diagnostics 里的 `nativeShadowSnapshot` 字段 | 只为 `:nativeShadowClearGate` 产快照；无 native 时四门全 0 | ① | 删；诊断包去掉该可选条目（保留其它诊断项与顺序） |
| `:nativeShadowClearGate` / `nativeShadowClearGateSelfTest` / `native-shadow-clear-gate.{py,gradle.kts,spec.json}` / `native-shadow-dualrun.py` | 只读上面那份快照，阴影层删后成空门 | ① | 删；三处同源 AGENTS §1 + §2.1 / README / ci.yml 同步 |
| `AgentContractNative` | 3 个生产文件的 10 处 `call(native, fallback)`；native 库已从打包链移除，恒走 fallback | ①（值恒等） | 改写为 10 处纯 Kotlin fallback 后删；`DriverKeys`/`DriverCooldownTracker`/`StandardSourceEvent` 行为不变 |
| `ControlPlaneRustBridge` | agentNode 生产 1 处 `observeDispatch`（纯观测，不改分发） | ① | 删该调用 + bridge |
| 四个 `*IosNative.kt` + 5 组 iOS native-chain/switch 测试 | iOS 侧 JNI/cinterop 死链 | ① | 删（iOS 本机无 simulator，为源码级删除） |
| **4 个恢复算法 shadow**（`SessionGroupTitleSupport`/`TransferOfferRetrySupport`/`TransferSpeedSupport`/`TransferTableTextSupport` + 各自 jvmShared/ios actual + 4 个 `*BridgeTest`） | 3c-1 的 Kotlin 原生算法与 golden 对拍，契约是「native verdict 只做对账、永不改 Kotlin 结果」 | **②保留** | 文件不动；只从 4 个 BridgeTest 里去掉对已删 bridge 的 reset/force 调用，算法断言一条未改 |
| bot 影子（`BotShadowTakeover` / `BotShadowPluginGateway` / `botShadowParityGate`）、brain 契约、插件地基、orchestration 84 文件 | 真实 bot 接管路径，与 native 双跑无关 | **②保留** | 一字未动；门禁仍 5/5 Intent、8 项反向注入逐条红 |
| `RestoredKotlinAlgorithms.kt` + 1100 golden 语料、A 类 9 crate + `ticket-reducer` + `protocol` | 同前几批裁决 | **②保留** | 一字未动 |

### 8.2 删了什么（从 HEAD 彻底移除）

- **65 个文件删除 / 60 个文件改写，合计 125 files changed、275 insertions / 8993 deletions**。
- Kotlin 生产：36 个文件（4 个 `*RustBridge`/`*Native`、7 个 `*DecisionSwitch`、`MobileShadowInstaller` /
  `TenonNativeAutoLoader` / `NativeExecutionRatioGauge`、4 个 `*Shadow` 接口+Support、
  `NativeShadowLedger`、12 个平台 actual、`AgentContractNative`、`ControlPlaneRustBridge`）。
- 测试：25 个纯接线/shadow 测试整文件删除；`DiagnosticsPackageTest` 删 2 个只测已删快照的用例；
  `AesOpenAuthorityGuardTest` 的扫描清单去掉 3 个已删文件（保留其 open 路径红线与反向注入）；
  4 个恢复算法 BridgeTest 与 2 个 random oracle 测试只去掉对已删 bridge/switch 的调用，**算法断言未动**。
- 门禁工具：`tools/native-shadow-clear-gate.{gradle.kts,py,spec.json}`、`tools/native-shadow-dualrun.py`；
  `build.gradle.kts`/`core`/`agent-contract`/`orchestration` 的对应 apply 与 JNI 系统属性透传。
- 历史证据文档：26 份加「归档注」（只加注、叙述事实不改写）；`ios-native-chain.md` 的「进行中」注
  更新为「第四批已全部删除」。

### 8.3 真跑读数（磁盘充足，全部实跑）

| 验证 | 命令 | 结果 |
|---|---|---|
| 编译 | `./gradlew :core:compileTestKotlinJvm :app:compileTestKotlinJvm :agent-contract:compileTestKotlin :agentNode:compileTestKotlin :orchestration:compileTestKotlin :composeApp:compileTestKotlinJvm :desktopApp:compileTestKotlin` | **BUILD SUCCESSFUL**，43 tasks |
| Rust 工作树 | `cd crates && CARGO_TARGET_DIR=/private/tmp/ra-orch-cargo-target cargo test --workspace` | **EXIT=0，152 passed / 0 failed**（零 Rust 改动，与前两批同） |
| 8 模块测试 | `./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1` | `:app`/`:cli`/`:agent-contract`/`:orchestration`/`:composeApp`×2 **全绿**；红项逐条见 §8.4 |
| 门禁全集（删 2 门后，AGENTS §1 全部 31 门） | `./gradlew <31 门> :desktopApp:verifyLuciolaNative --continue --max-workers=1` | **BUILD SUCCESSFUL，72 actionable tasks**；`platformBoundaryGateSelfTest` 20 项、`topicWireGateSelfTest` 8 项、`entitySpecSelfTest` 7 项、`orchestratorCutoverGateSelfTest` 5 项、`botShadowParityGateSelfTest` 8 项反向注入逐条判红 |
| 上游原生门 | `./gradlew :desktopApp:verifyLuciolaNative` | **BUILD SUCCESSFUL，VERDICT=MATCH（contract version 29，85 checksum 0 mismatch）**——luciola 链未受本步影响 |
| 覆盖率台账 | `python3 tools/migration-coverage-audit.py --check` | **EXIT=0**，4781 条录制用例 fixture 全命中，未发现假绿声明 |
| 静态检查 | `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` | 均 EXIT=0 |

### 8.4 与本步无关的红项（逐条归因，未放宽断言、未删无关用例）

- `:core:jvmTest` **1127 tests / 10 failed / 34 skipped**：10 条**全部**是本机缺
  `libluciola_uniffi.dylib` 的 `UnsatisfiedLinkError`/`NoClassDefFoundError`
  （`DeviceTrustPolicyStoreTest` 4 / `SecretlessPairingAdmissionTest` 6），与前几批基线逐条同构。
  上一轮的 18 条 DecisionSwitch 默认反转接线断言与 1 条 `CryptoRustBridgeTest` 断言随被测层一起
  删除，不是「放宽后变绿」——这些类已不存在。其余 1117 条通过。
- `:agentNode:test` `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：
  本机已装并登录 `agy`，前置不成立，基线环境红（797 tests / 1 failed）。
- `:desktopApp:test` `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：
  marker `project.rootDir.resolve(` 在 HEAD 与本轮均为 4 处、行号未移，
  `git diff HEAD -- desktopApp/build.gradle.kts` 为 0 行，基线变异门红（389 tests / 1 failed）。

### 8.5 保留了什么及理由

- **A 类 9 crate + `ticket-reducer`（effect-executor 编译期依赖）+ `protocol`（transport/control-plane 生产编解码依赖）**：
  第三批后的 11 crate 一个未动，`cargo test --workspace` 152/0 证明无回退。
- **4 个恢复算法**（Support / 平台 actual / 4 个 BridgeTest / golden 语料）：只删了对已删 native bridge
  的统计调用，算法与断言 zero-diff。
- **bot 影子 / brain 契约 / 插件地基 / orchestration 源码主体**：一字未动，`botShadowParityGate`
  仍 5/5 Intent、diverged=0。
- **诊断包**：去掉 native shadow 快照可选条目后，`environment.json`/`link.json`/两份脱敏日志与
  条目顺序保持原样；其余 DiagnosticsPackageTest 用例原样绿。

### 8.6 诚实边界

1. **iOS 未在本机编译**（无 Xcode simulator）：删的是源码级 `iosMain` bridge 与 `iosTest` 用例，
   未声称 iOS 真机/模拟器验证；4 个恢复算法的 iOS actual 保留，与 3c-1 裁决一致。
2. **删掉的接线测试不是「删用例求绿」**：被测对象（shadow/switch/bridge）本身已按要求从 HEAD
   移除，保留一个只断言「接线存在」的测试反而会让已删代码复活；算法/协议/安全判据测试全部保留。
3. `AesOpenAuthorityGuardTest` 的扫描清单因文件删除做了**结构同步**（去掉 3 个已不存在的路径），
   open 路径红线、`decideOpen` 禁令与反向注入均保留且仍判红。
4. 三处同源已按删 2 门同步；本轮之后 AGENTS §1 / README / ci.yml 的门禁清单完全一致（31 门）。
5. 历史文档只加归档注不改叙述事实，因此文中仍出现的旧类名是**历史读数**，不代表当前 HEAD 存在。
