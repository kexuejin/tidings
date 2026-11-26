# agent 时代大脑残留簇清除（2026-11-24）

> 用户裁决原文：「全清，验收改挂 bot-im」——bot 时代宿主不该有责任链编排。
> 工作树：`refactor/ra-orch`，起点 HEAD `5833c23b`（与 main 同步）；不新建 worktree、不合并 main。
> 核实来源：`design/runtime-evidence/AGENTNODE-ROLE-AND-BRAIN-RESIDUE.md`（agent-152 逐类 file:line 分析）+ 本次独立复核。
> 本文只新增，不改写任何历史证据（含 B1 证据 `b1-orchestration-removed.md`）。

## 1. 删除清单（git rm，保历史）

### 1.1 生产 6 类（全在 `agentNode/src/main/kotlin/com/kapp/tenon/agent/`）

| 文件 | 随文件消失的 public 类型 |
|---|---|
| `DelegationPlan.kt` | `DelegationPlan` / `DelegationTeam` / `DelegationParser` / `DelegationTeamConfigParser` |
| `StageChain.kt` | `ChainStage` / `StageSeed` / `StageRun` / `ChainDiff` / `ChainProgress` / `ChainReviewTarget` / `ChainCheck` / `StageChain` / `ChainRetry` / `StageChainRunner` |
| `StepDecider.kt` | `StepDecider` / `StepInput` / `StepBudget` / `StepDecision` / `LeaderBrief` / `LeaderMember` / `StepRecord` / `DeterministicStepDecider` |
| `EscalatingStepDecider.kt` | `EscalatingStepDecider` |
| `ReviewPipeline.kt` | `ReviewVerdict` / `ReviewPipeline` |
| `ReviewerAudit.kt` | `ReviewerAudit` / `ReviewerAudit.ValueDomain` |

### 1.2 专属自证测试 10 个（全在 `agentNode/src/test/.../agent/`）

任务点名 9 个：`DelegationParserTest`、`DelegationTeamTemplateTest`、`EscalatingStepDeciderTest`、
`ReviewPipelineTest`、`ReviewerAuditTest`、`StepDeciderTest`、`StageChainTest`、
`StageChainIsolationTest`、`OrchestrationContractInvariantsTest`。

**额外补入 1 个：`StageChainReviewTest.kt`** —— 任务清单未列，但它构造 `StageChainRunner` /
`ChainStage` / `ReviewPipeline` / `ReviewVerdict` 做「审查结论真的驱动棒序」自证；不删则编译不过。
这是同簇自证测试，属任务意图内，如实记录。

### 1.3 CLI 无 UI 建链验收 1 个

`cli/src/test/kotlin/com/kapp/tenon/cli/FakeDriverChainAcceptanceTest.kt` 整个删除（见 §3）。

## 2. 逐类生产消费者核实（关键项，未盲删）

口径：对上表每个 public 类型逐名 grep **全仓生产源码**（`src/main` / `src/commonMain` / `src/jvmMain` /
`src/jvmSharedMain` / `src/androidMain` / `src/iosMain` / `*.gradle.kts`），排除
`test/` `jvmTest/` `commonTest/` `screenshotTest/` `androidTest/` `iosTest/` 与
`design/runtime-evidence/` 历史证据；词边界匹配，避免 `StageChainGate` / `DelegationTeamStore` /
`onDelegationTeamConfig` 这些**不同符号**的假命中。

| 类 | 簇外生产消费者 | 引用性质 | 结论 |
|---|---|---|---|
| `DelegationPlan` | **0** | 只有簇内自引用 | 删 |
| `DelegationTeam` | **0** | 只有簇内自引用 | 删 |
| `DelegationParser` | **0** | `CognitiveFlow.kt:66`、`BotProfiles.kt:8` 是注释提法 | 删 + 清注释 |
| `DelegationTeamConfigParser` | **0** | 无 | 删 |
| `StageChain`（含 8 个数据类） | **0** | `CognitiveFlow.kt:32`、`AgentCardLogic.kt:476`、`WorktreeSandbox.kt:647`、`cli/build.gradle.kts:31` 全是注释 | 删 + 清注释 |
| `StageChainRunner` | **0** | 簇内 KDoc + CLI 构建注释 | 删 |
| `StepDecider` 全族 | **0** | 只有簇内自引用 | 删 |
| `EscalatingStepDecider` | **0** | 无 | 删 |
| `ReviewVerdict` / `ReviewPipeline` | **0** | 只有簇内自引用 | 删 |
| `ReviewerAudit` | **0** | `AgentCardLogic.kt:476` 注释 | 删 + 清注释 |

**唯一需要保留措辞的例外**：`agent-contract/.../AgentDriver.kt` 的 KDoc 用 `StageSeed` 说明
「拼 prompt 的入口不装原始 stdout」这条**驱动契约**；`AgentDriverContractShapeTest.kdocCarriesTheTwoOrchestrationInvariants`
逐字钉住该词。处理方式：保留 `StageSeed` 一词，但改成明确的**历史注记**（「agent 时代的实现名，已随责任链退役，契约不变」）——
既不留活引用，也不回退既有守卫。

**第二重证明（编译器/调用图口径）**：删除后 `./gradlew classes testClasses --continue` 覆盖
10 个模块（`:composeApp :androidApp :core :app :cli :testsupport :agentNode :agent-contract :bot-im :desktopApp`）
**BUILD SUCCESSFUL**——若上述任一类被生产真实消费，这里必然编译不过。agent-152 报告里
「宽模式 4/1/2/0/3/0、严模式多为 0」的口径分歧由此收敛为确定的 0。

**保留的防御性引用（未动）**：
- `tools/platform-boundary-whitelist.json` 的 `deniedMarkers`（`StageChainGate` / `DesktopStageChain` 等）——
  按 B1 先例保留，有人重新引入才判红；
- `DesktopMinimalHostingAssemblyTest.编排大脑没有混进最小装配` 里的 `"StageChain"` 字面量——同款防御黑名单；
- 不同符号 `DelegationTeamStore` / `onDelegationTeamConfig` / `StageChainGate` 的正文——本来就不是这 6 类。

## 3. CLI 验收为什么是「删」而不是「改接」

`FakeDriverChainAcceptanceTest` 的判据是「agentNode 的 `StageChainRunner` 在无 UI classpath 上
驱动假 driver 跑通两棒链」——它验的正是**责任链本身**。bot 时代宿主里这条链已不存在，
把它「改接」成 bot 桥验收只会得到一份名字叫建链、实际重复测别的东西的假绿。
所以整个文件删除（含 ScriptedDriver 装配），不是保留骨架换实现。

`cli` 模块其余测试：`:cli:test` 全绿（`CliHasNoComposeTest` / `CliHasNoDesktopShellTest`），
两者都不引用这 6 类。`cli/build.gradle.kts` 的 `testImplementation(project(":agentNode"))` **保留**——
`CliHasNoDesktopShellTest.acceptanceTestGetsAgentControlPlaneOnTheTestClasspath` 钉住这行，它是
「cli 主源集不链接控制面」这条边界的对照物，不是为建链服务；只把注释里的 `StageChainRunner` 悬空引用清掉。

## 4. bot→IM 覆盖说明（无需新建测试）

bot→IM 的验收已由现有两份覆盖，本次未新增、未改动：
- `desktopApp/src/test/.../botbridge/BotImBridgeE2ETest.kt`
- `desktopApp/src/test/.../botbridge/BotImProductionSeamTest.kt`

它们守的是「一条 `bot-msg-`、无 `agent-ev-`」的单向投影，与被删的责任链无交集。

## 5. 零 schema / 边界

- `git diff 5833c23b..HEAD --name-only | grep -E '\.(sq|sqm)$'` → **空**。`.sq` / `.sqm` 一字未动。
- 未动 bot-im、bot 身份、插件运行时、控制面逻辑、判据层 Rust/Tauri、生产 decider。
- 提交后自检：`tools/*-gate.py`、`tools/platform-boundary-whitelist.json`、各 `*-apply.sh`
  （`bot-contract-apply.sh` / `plugin-*-apply.sh` / `design-converge-apply.py`）均在 HEAD 且未改动；
  工作树干净。

## 6. 真跑读数（全部在 refactor/ra-orch，删除后）

### 6.1 编译
```
./gradlew classes testClasses --continue   # 10 模块
BUILD SUCCESSFUL in 35s（43 tasks: 14 executed, 29 up-to-date）
```

### 6.2 全量测试 `--max-workers=1`（9 个测试任务，bot-im:test 为 NO-SOURCE）
| 任务 | 读数 | 失败 |
|---|---|---|
| `:core:jvmTest` | 1130 tests, 10 failed, 34 skipped | `DeviceTrustPolicyStoreTest`(4) / `SecretlessPairingAdmissionTest`(6)：`UnsatisfiedLinkError` / `NoClassDefFoundError`（`NativeLibrary.java:325`） |
| `:app:jvmTest` | 绿 | — |
| `:cli:test` | 绿 | — |
| `:agent-contract:test` | 绿 | — |
| `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` | 绿 | — |
| `:agentNode:test` | 714 tests, 1 failed, 1 skipped | `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` |
| `:desktopApp:test` | 194 tests, 1 failed | `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` |
| `:bot-im:test` | NO-SOURCE | — |

**基线红如实标注（均非本次新增，逐个复核过）**：
- `AgyAuthProbeTest`、`LuciolaNativeDirResolutionTest`、`OfflinePatchBundleTest` 超时——用户给定的既有基线；
- `:core:jvmTest` 那 10 条 native 加载失败——**用「stash 掉本次全部改动后在同一 worktree 重跑」验证**：
  baseline 同样 10/10 失败、同一 `UnsatisfiedLinkError`； pristine main worktree（5833c23b，零改动）反而通过。
  结论：ra-orch worktree 的 native 库解析环境差异，与本次删除无关。
- 未出现新增失败；既有测试未回退。

### 6.3 门禁全集（AGENTS §1 清单，32 个 task）
```
./gradlew ... --continue   BUILD SUCCESSFUL in 1m 25s（78 tasks: 46 executed, 32 up-to-date）
```
`orchestratorCutoverGate` 输出 **SKIP：编排源码不存在（守卫对象已消失），这不是通过**——
这是该门禁的设计内行为，未退役、未改指向、未切灰度，需人签字才动。
量具自检（`*GateSelfTest`）全部通过，包括 `orchestratorCutoverGateSelfTest` 的 5 条坏输入逐条报红。

### 6.4 两个 Python 检查
```
python3 tools/unused-imports.py --check        → OK：没有未使用的 import。
python3 tools/check-design-palette.py --css-vars → OK：原型与桌面 Web UI 均通过。
```

### 6.5 Rust parity
```
cd crates && cargo test -p tenon-control-plane
→ 16 passed, 1 failed（n1_native_decision::base_routes_are_answered_without_kotlin_backend，
  left 29 / right 28，「基础路由表与录制集合必须逐项对上」）
```
该失败在 **pristine main worktree（5833c23b，零改动）同款复现**（29 vs 28），且本次未改任何 Rust 源码
（`diff -rq crates` 两 worktree 仅有无关 `.rust-anything` 目录差异）——判定为既有基线，非新增。

## 7. 不可逆收缩边界（用户裁决的代价，写明以便日后追溯）

本次之后，**宿主（agentNode / desktopApp）中不再有以下能力**：

1. **工单编排**：多棒计划编译、插棒、棒序推进、状态机与工单卡生命周期；
2. **责任链**：`StageChainRunner` 的顺序/并行隔离执行、提交交接、失败停机；
3. **自愈循环**：REJECT 打回、返工轮次、熔断、`EscalatingStepDecider` 的慢路径升级；
4. **评审逻辑**：`ReviewPipeline` 的 PASS/REJECT 解析与四态推进、`ReviewerAudit` 的三项合流审计；
5. **委派解析**：`组队:`/`team:` 自动组队、显式 @ 点名解析、群模板配置解析。

这是**不可逆收缩**：代码已 git rm，不保留兼容层、不改指向、不切灰度。
**若未来确实需要这些能力，必须做成插件**（走 plugin-runtime / bot 通道），不得回写 host——
这与 `platformBoundaryGate` 的判据一致，也是 B1 以来一以贯之的愿景边界。

未删除的相邻项（本次不动，留待各自裁决）：`ChannelOrchestrator`（bot 通道幂等接收，良性）、
`InboxInjectionTrace`（诊断台账）——见 `AGENTNODE-ROLE-AND-BRAIN-RESIDUE.md §3`。

## 8. 提交拆分（按依赖，各自可独立绿）

1. `b30c8757` `refactor(cli):` 删 FakeDriverChainAcceptanceTest —— 单独 `:cli:test` 绿；
2. `e2c63ad8` `refactor(agentNode):` 删 6 类 + 自证测试 + 悬空引用 —— 全量编译/测试/门禁/Rust 如上；
3. 本文（`design/runtime-evidence/agent-brain-residue-removed.md`）—— 纯文档，独立绿。
