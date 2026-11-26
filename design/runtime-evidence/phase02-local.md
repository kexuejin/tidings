# 状态协调层重构：阶段2「本机可验证部分」真实读数

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，基线 `0c16b202`，
对应主线 `28177bb2` + 阶段0/1）。安全方案：`docs/plans/PHASE2-CUTOVER-SAFETY.md`（工作材料，
不入库）。本文只记事实与边界；判据位置用符号名引用，不写行号。

## 0. 裁决落地口径（与方案建议不同处）

用户裁决覆盖安全方案原文的三处建议，本文按裁决口径验收：

1. **不考虑兼容，状态层彻底重做**：无 `v0`/`v1` generation 兼容层；文件 store 是独立目录，
   不碰 SQLDelight schema。`orchestratorCutoverGate` 把「无兼容层残留」列为硬判据。
2. **幂等键并入 payload digest**：`idem:{event}:{ordinal}:{kind}:{sha256(canonical payload)}`。
   方案 §3.3 原建议「不改键、只在 receipt 侧比对 hash」被裁决否决；旧 132 向量作废重录。
3. **只做本机可验部分**：双跑期 / 真机如实列「待人工」，不伪造读数。

## 1. 五件事的交付与读数

| 任务 | 落地位置（符号名） | 本机读数 |
|---|---|---|
| N1 多key原子提交 | `CommitJournal.kt` `commitAtomic` / `recoverJournal` | 10 tests 绿；4 崩溃阶段（journal/writes/state-cas/committed）重启后恰好一次；3 类坏输入（stale CAS / 篡改 post-hash / 损坏 journal / 未完成 journal 二次提交）判红 |
| 幂等键并入 digest | `OrchestratorStateContract.kt` `osEffectIdentity` ↔ `contract.rs` `effect_identity` | Rust 9/9 unit；Kotlin 4 parity tests；132 向量重录后 diff **132/132 match** |
| 文件 store | `FileStore.kt` `FileStoreHandle` / `StateProjection` | 6 tests 绿：0600 权限实测、重启后读取、文件↔内存版 get/put/delete/list/cas/version 逐项对拍、RT1/RT3/RT6 |
| 六类安全判据 | `SafetyInvariants.kt` + `RestartRecoveryTest` | 8 tests 绿，逐条配反向注入（坏行为必红），RT2 补丁 TSV 重启仍可解析、RT4 bootstraps 如实终止 |
| 切换门禁 + 灰度脚手架 | `tools/orchestrator-cutover-gate.py`、`CutoverAdmission.kt` | gate `--check` PASS(5 checks)、`--self-test` 5/5 注入报红；3 tests；默认仍 `KOTLIN_ONLY` |

## 2. rust-anything 重录（真实读数）

最小干净副本仓 `/private/tmp/ra-ticket-reducer`，`JAVA_OPTS="-Xmx6g -Xms512m"`，
`--count 0 --inputs inputs.jsonl`（全部确定性手工用例，不随机生成）。为保证 diff 用到新 Rust
产物，重跑 `cargo build --release` 后把 `/Volumes/Work/RustBuild/cargo-target/release/` 的 dylib
刷新回 crate-local `target/release/`（否则 diff 读旧 dylib 假红，已实测确认这一坑）。

| 项 | 读数 |
|---|---|
| `rust-anything record` | Recorded 132 cases（0 threw）：`decideJson` 58 + `decideStateJson` 74 |
| `decideJson` 58 条 ok | **逐字不变**（0 条 changed）；旧 58/58 + 528 五分支矩阵不动 |
| `decideStateJson` 74 条 ok | 60 条含 effect 的 ok 更新（key 追加 `:{sha256}` 后缀）；14 条无 effect 不变 |
| `rust-anything diff` | **132/132 cases match** |
| cargo workspace | **109 passed / 0 failed** |

跨语言一致性由两侧固定 hash 常量对拍钉住：`IdempotencyKeyParityTest`（Kotlin）与
`contract.rs` 的 canonical payload hash 单测（Rust）引用同一组常量；任一侧规范化漂移即红。

## 3. 门禁与全量测试（真实读数）

- `orchestratorCutoverGate`：`PASS (5 checks)`；`orchestratorCutoverGateSelfTest`：
  5/5 坏注入逐条报红（v1 兼容键 / 两处键公式退化 / 0600 缺失+递归删除 / 默认 LIVE / 无 receipt）。
- AGENTS §1 全门禁（含新 gate）+ `:orchestration:test`：`--continue` **BUILD SUCCESSFUL**
  （72 actionable tasks，36 executed，36 up-to-date）。
- cargo workspace：`109 passed / 0 failed`。
- 全 8 模块测试（`:core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test
  :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test`，
  `--max-workers=1`）：`--continue` 下 `:app:jvmTest` / `:cli:test` / `:orchestration:test` /
  `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` 绿；3 个模块红，**均与本分支增量无关**：
  - `:core:jvmTest` 10 条（`DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`）：
    `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` —— 本机未配置 native 库路径。
  - `:agentNode:test` 1 条（`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`）：
    `expected UNKNOWN but was AUTHENTICATED` —— 依赖本机 `agy` CLI 是否存在。
  - `:desktopApp:test` 1 条（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`）：
    既有源码守卫对本机 `desktopApp/build.gradle.kts` 的一处 marker 判定脆弱；单独跑同样红。
  三个失败用例的输入文件（`core/build.gradle.kts`、`desktopApp/build.gradle.kts`、
  `DeviceTrustPolicyStore*`、`SecretlessPairing*`、`AgyAuthProbe*`）**均不在本分支 0c16b202..HEAD
  的增量内**（已用 `git diff --name-only` 逐一核对），故为基线既有/环境依赖红，不是阶段2引入。
  `:orchestration:test` 本机读数：**673 tests / 0 failures / 1 skipped**。
- **native 真调复跑**：全量门禁那次的 `:orchestration:test` 未配 native 库，native↔fallback
  用例按既有纪律打印「没验到」跳过，不冒充通过。另跑
  `./gradlew :orchestration:test -Dtenon.rust.lib=<tenon-jni release dylib>`：
  先 `cargo build -p tenon-jni --release` 重建合并库（阶段2 改了 ticket-reducer 的键公式，
  旧的 16:21 版 `libtenon_jni.dylib` 会让 native↔fallback 假红一整片），
  之后 **673 tests / 0 failures / 0 errors / 1 skipped，BUILD SUCCESSFUL**，
  `nativeCalls>=1` 在多个 `*RustBridgeTest` 的 stdout 中确认真调。唯一 skipped 是
  `QuestRunnerHostFaceAcceptanceTest.realCliQuestLifecycleEndToEnd`（基线既有，真 CLI 生命周期）。
- `design/runtime-evidence/state-refactor-phase01.md` 的阶段0/1判据继续保留；阶段2未改其任何数字。

## 4. 生产零切换（红线）

- `OrchestratorCoordinatorMode.current` 默认 `CoordinatorMode.KOTLIN_ONLY`；无任何生产代码
  `current = LIVE`（gate 判据）。本阶段所有新类为宿主侧纯判据/接缝，**没有接进生产调用链**：
  `handlePrompt` / `handlePromptAwait` / `decidePromptBranch` 行为与阶段1一致。
- `CutoverAdmission` 默认空 kind 集 + 空 cohort ⇒ 所有事件 KOTLIN_ONLY；`configure()` 仅供测试/
  灰度 harness，生产不调用。灰度轴 `event_kind_set × ticket_cohort`、per-ticket sticky、
  cross-mode 审计拒绝、drain 退出 cohort 均为**能力建设**，不实际放量。
- SQLDelight schema 零改动：本分支对 `0c16b202` 的增量无 `.sq`/`.sqm` 变更，
  `ScreenHistoryRecordTest` 版本断言未动（N8）。D3 如实终止：proposals/prototype_inputs 不持久化；
  pendingBootstraps 落盘为 aborted 意图，重启上层发失败卡，不重发初始化卡。

## 5. 诚实边界（本阶段无法消除，不冒充已解决）

1. **没切 live**：本阶段只建能力 + 本机验证；生产仍 KOTLIN_ONLY，LIVE 路径从未在真机执行过。
2. **真机没验**：agent 无法代替人操作真机。Release 真机的发卡/合并/重启路径、
   双跑期的真机门槛均**未验到**（AGENTS §2.7-3「缺输入=没验到」），不是「通过」。
3. **R1 顽固形态不可消除**：宿主 fact 算错且 reducer 与 dry-run Kotlin 两侧都错时，
   parity 会一起绿。只有把 facts 判据逐个下沉进 Rust（阶段5）才根治；阶段2靠 audit 抽样人工核对。
4. **消息投递不可证**：receipt 只证明宿主调用了发送接口，不证明对方收到（AGENTS §3）。
5. **uncertain 结果真实性**：CLI/merge 超时「不重发+对账」是止损不是查清真相；对账超时只出
   「结果未知」失败卡。无法承诺「永不出现结果不明的工单」。
6. **D6 单点仍在**：失败会「停并可见」（receipt + 失败卡 + per-kind 熔断 N=3 + cohort drain），
   但被熔断 cohort 的编排暂停等人工；降级到 Kotlin 自动续跑因双写风险被否决。
7. **崩溃恢复的 hash 判据边界**：journal 依赖 state post-image SHA-256 判定 roll-forward/rollback，
   正确性前提是「写 outbox 排在 CAS state 之前」且单写者；多执行体并发提交同一 stateKey 时
   由 `CONFLICT` 挡住并要求先 recovery，不会静默双写。该前提在本机矩阵内验证，真机并发未验。

## 6. 待人工清单（双跑期 + 真机，agent 不能代劳）

放量前必须有人完成，任一未达就延长、不放宽门槛（方案 §7）：

- **双跑期**：≥7 个连续自然日 且 ≥200 个 LIVE 事件 且 ≥20 次重启（其中 ≥4 次真机重启）；
  7 天里事件分布在 ≥5 个不同自然日。LIVE 真执行 + Kotlin **dry-run** 轨迹逐条严格比对
  （effect 序列 kind/字段/顺序 + facts 快照哈希 + facts_version + payload_hash + correlationId）；
  每个放开分支 ≥20 次双跑，每个被引用的 fact 字段至少反向注入漂移一次，每类 effect 至少一次
  成功/一次失败注入/一次 uncertain 对账。
- **真机验证步骤**（Debug flavor，桌面 + 移动端各一，按 ACCEPTANCE / AGENTS §5 留证，
  文字入库 `design/runtime-evidence/`、截图不入库）：
  1. 走一遍完整回滚演练：冻结准入 → drain outbox 到终态 → 反向投影 8 表 → 写 tombstone →
     归档 outbox（不删）→ 旧 Kotlin 处理一个合成 card_action 成功 → 核对 DB schema 版本未升。
  2. 真机重启后点上一轮工单卡的「合并补丁」/「打回」：仍有效，不翻 stale / 不报 cannot resolve。
  3. 注入一条 payload 漂移事件：receipt 命中判 `CONTRACT_VIOLATION` 并出失败卡，不静默跳过。
  4. 连续 3 次同类 effect 失败：cohort 置 DRAINING、新事件回 Kotlin、失败卡可见且文案区分
     terminal/uncertain；uncertain 绝不出「已完成」。
  5. 双跑期间任一 parity mismatch / receipt payload 冲突 / uncertain 未对账 → 立即回滚，
     双跑期重新计量（不累计）。
- **R1 抽样核对**：人工核对双跑中每个 fact 字段的宿主来源，补 parity 抓不到的「两侧都错」。

## 7. 交付提交（一件事一个 commit）

| commit | 内容 |
|---|---|
| `f1f3d7bd` | N1 原子提交 journal + 崩溃点矩阵 |
| `419ae737` | 幂等键并入 payload digest + parity + 重录向量 |
| `d1e9f4c9` | 文件 store adapter + 8表投影（无兼容层） |
| `6ec97e40` | 六类安全判据 + 逐条反向注入 |
| `e3f00563` | orchestratorCutoverGate + self-test + 三处同源 + 灰度脚手架 |
| 待落 | 本文（本机证据入库） |
