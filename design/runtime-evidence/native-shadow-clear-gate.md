# 开权威开关前的双跑快照判定门禁 — 实测证据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

## 1. 做了什么（三件新增，零生产风险）

1. **统一聚合入口**：`core/src/commonMain/.../shadow/NativeShadowLedger.kt`。`snapshot()` 只读聚合
   crypto / codec / persist / session 四个 `*ShadowSupport.stats()` + `diffCount()`，输出稳定 JSON：
   顶层 `schemaVersion`，`gates` 下每门恰好六项计数（diffs / nativeCalls / fallbackCalls /
   nativeDecisions / decisionDivergences / decisionFallbacks）。不改计数逻辑、不改 switch、不改 decide。
2. **导出路径**：`core/src/jvmTest/.../shadow/NativeShadowLedgerTest.kt`。用系统属性
   `-Dtenon.nativeShadow.snapshot.out=<dir>` 指定输出目录（默认 `build/native-shadow-test-export/`，
   不用环境变量，不让测试结论依赖机器）。真机运行时数据的导出需要宿主接入；本步提供 API +
   测试路径导出，宿主 UI 接入是后续，不冒充已经做了。
3. **判定门禁**：`tools/native-shadow-clear-gate.py` + `tools/native-shadow-clear-gate.gradle.kts`
   （task `:nativeShadowClearGate` / `:nativeShadowClearGateSelfTest`）。

## 2. 判定口径（单一源）

规则、阈值、字段映射、期望 schemaVersion 全部只在
`tools/native-shadow-clear-gate-spec.json`；脚本是规则解释器，不含门名、不含阈值常量。

| 规则 id | kind | 判据 |
|---|---|---|
| `schema-version` | `schemaVersionMatches` | 快照 schemaVersion == spec.expectedSchemaVersion |
| `no-decision-divergence` | `allZero` | 每门 decisionDivergences == 0 |
| `min-native-calls` | `minField` | 每门 nativeCalls >= spec.minNativeCalls（当前 200，可 `--min-native-calls` 覆盖） |
| `native-present` | `positiveField` | 每门 nativeCalls > 0（挡住「全是 fallback 空跑」；即使阈值调到 0 也仍判红） |

- **门列表从快照动态读**：自检夹具用 `shadow-0..shadow-6` 共 7 门仍 PASS，证明没有写死四个产品门名；
  任何产品有 N 个 shadow 都能用。
- **脚本与 schema 解耦**：`layout` / `fields` 在 spec 里；自检把 `decisionDivergences` 映射改成 `dd`
  后按新 spec 判 PASS、按旧键名判 FAIL，证明脚本不按写死键名扫。
- **缺输入不绿**：缺文件 / 缺门 = `SKIP` 并打印「这不是通过」，退出码 2；`--require-artifact`
  （gradle `-PnativeShadowClear.requireArtifact=true`）升为 `FAIL`，退出码 1。缺计数/坏 JSON = FAIL。

## 3. 真实读数

### 3.1 聚合快照（jvmTest 真跑导出）

`./gradlew :core:jvmTest --tests '*NativeShadowLedgerTest*' --no-build-cache` → BUILD SUCCESSFUL。
测试给四门分别驱动 1/2/3/4 次「native 在场 + 两侧一致 + 开关关闭」的裁决，导出文件
`build/native-shadow-test-export/native-shadow-snapshot.json` 实际内容：

```json
{"schemaVersion":1,"gates":{"crypto":{"diffs":0,"nativeCalls":1,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":1},"codec":{"diffs":0,"nativeCalls":2,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":2},"persist":{"diffs":0,"nativeCalls":3,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":3},"session":{"diffs":0,"nativeCalls":4,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":4}}}
```

断言覆盖：四门名与顺序、每门恰好六键、nativeCalls=1/2/3/4 可区分、diffs 与
decisionDivergences 为 0、开关关闭时 decisionFallbacks == nativeCalls；另注入一次
「native 在场 + 开关打开 + 两侧不一致」，crypto 的 decisionDivergences 与 diffs 同时从 0 变 1；
同计数连取两次快照逐字节相同。`fallbackCalls=0` 是这套夹具的真实值，不伪造。

### 3.2 判定矩阵（对真实落盘 JSON 逐条跑 `--check`）

| 输入 | 判定 | 退出码 | 关键输出 |
|---|---|---|---|
| 四门零分歧 + nativeCalls=260 | PASS | 0 | `gates=4 minNativeCalls=200 expectedSchemaVersion=1 → PASS` |
| 注入 1 门 decisionDivergences=1 | FAIL | 1 | `no-decision-divergence: 1 门 decisionDivergences 非零 {'crypto': 1}` |
| 四门 nativeCalls=199（样本不足） | FAIL | 1 | `min-native-calls: 4 门 nativeCalls < 200` |
| 缺一门（只有 3 门） | SKIP | 2 | `缺门：期望至少 4 门，实际 3 门 —— 这不是通过` |
| 缺一门 + `--require-artifact` | FAIL | 1 | `--require-artifact：缺输入升级为 FAIL` |
| 全 fallback（nativeCalls=0） | FAIL | 1 | `min-native-calls` 与 `native-present` 两条同时红 |
| schemaVersion=2 | FAIL | 1 | `schema-version: schemaVersion=2 与期望 1 不符` |
| 缺文件 | SKIP | 2 | `缺文件：...NOFILE.json —— 这不是通过` |
| 缺文件 + `--require-artifact` | FAIL | 1 | 同上 + `--require-artifact` |

量具自检 `./gradlew :nativeShadowClearGateSelfTest` → 14/14 全过，含上述全部反向注入，以及
动态门数 N=7、阈值改 spec 即变、字段映射改 spec 即变。
修正记录：自检第一轮抓到「缺文件分支没应用 `--require-artifact`」（期望 FAIL 实得 SKIP），
已修脚本后重跑全绿 —— 这正是自检存在的意义。

### 3.3 默认路径的行为（诚实读数）

本工作树**没有真机双跑导出的快照**，门禁默认路径 `build/native-shadow/native-shadow-snapshot.json`
不存在：

```
./gradlew :nativeShadowClearGate
  → SKIP —— 缺文件：build/native-shadow/native-shadow-snapshot.json —— 这不是通过（没双跑导出就开权威开关是不允许的）

./gradlew :nativeShadowClearGate -PnativeShadowClear.requireArtifact=true
  → FAIL（退出码 1）
```

**这不是「通过」，也不冒充真机已双跑。** 测试导出目录特意与门禁 artifact 路径分开：若共用，
CI 跑完 jvmTest 后门禁会读到测试夹具的低样本快照而误判 FAIL；分开后 CI 的 `:nativeShadowClearGate`
只会 SKIP（打印「这不是通过」），`:nativeShadowClearGateSelfTest` 则会真跑 14 条注入。
CI 没有给本门加 `requireArtifact=true`，因为 CI 本来就不产出真机双跑快照。

## 4. 诚实边界（别把这份证据读过头）

- **门禁证明的只是「这一份导出的 snapshot 里 decisionDivergences 清零、样本达标、native 在场、schema 匹配」。**
  它不证明穷尽，也不证明快照之外的路径没有分歧。
- **真机双跑仍需人工执行并导出**。四门台账在 `commonMain`，真机计数要由宿主在观察期结束时调用
  `NativeShadowLedger.snapshot()` 落盘；本步只交付 API 与 jvmTest 导出通路，没有宿主 UI/入口接入。
  没有这一步，门禁只会 SKIP。
- **开权威开关仍需人工决策**。本配套不下发、不打开任何开关，不改 `nativeDecideEnabled()` 默认值，
  不改四个 Shadow 的计数与 decide 逻辑；它只是让「没跑就开」变成一件需要明确越过 SKIP/FAIL 的事。
- 本轮没有跑 cargo（未改 Rust，门禁不依赖 cargo）；没有刷新任何基线、没有删用例、没有放宽断言。

## 5. 全量回归读数（既有失败，非本次引入）

在 ra-orch（af238e4d）跑 AGENTS §1 的全部九个测试任务 + 全部门禁（`--continue --max-workers=1`）：
`BUILD FAILED`，失败的三项是 `:core:jvmTest`（1198 用例，11 失败 / 34 跳过）、
`:agentNode:test`（800 用例，1 失败）、`:desktopApp:test`（389 用例，1 失败）；
**所有门禁任务（含本门与 14 条自检）绿或按设计 SKIP**。

失败清单与环境成因：
- `DeviceTrustPolicyStoreTest` 4 条 + `SecretlessPairingAdmissionTest` 6 条：`UnsatisfiedLinkError`
  / `ExceptionInInitializerError`（`NativeLibrary.java:325`）—— 本机未设 `TENON_LUCIOLA_NATIVE`，
  luciola 原生库不在位；
- `LinkK1Test` 一条 `TimeoutCancellationException`（时序类，单跑未复现）；
- `AgyAuthProbeTest` 一条：本机缺 `agy` 可执行文件；
- `LuciolaNativeDirResolutionTest` 一条：原生目录解析依赖本机布局。

为排除本次新增的影响，在**同一 HEAD 的干净旁路工作树**（没有本任务任何改动）重跑上述失败用例：
`DeviceTrustPolicyStoreTest` 4/4、`SecretlessPairingAdmissionTest` 6/6、`AgyAuthProbeTest` 1/1、
`LuciolaNativeDirResolutionTest` 1/1 **同样失败**（`BUILD FAILED`，12 用例 10 失败等）。
结论：这些是既有环境失败，不是本次新增引入的回归；本轮不改它们、不刷基线、不放宽断言。
本轮也没有跑 cargo（未改 Rust），对拍类门禁全绿或 SKIP 属既有口径。

## 6. 怎么用（人手动）

```bash
# 1) 真机/宿主导出 snapshot 到默认 artifact 路径（或任意路径）
#    -PnativeShadowClear.snapshot=<path> 可覆盖；最小样本 -PnativeShadowClear.minNativeCalls=<n>

# 2) 判定（缺文件只 SKIP，不通过）
./gradlew :nativeShadowClearGate
# 要求硬失败时：
./gradlew :nativeShadowClearGate -PnativeShadowClear.requireArtifact=true

# 3) 量具自检（无需 artifact，CI 也跑）
./gradlew :nativeShadowClearGateSelfTest

# 直接调脚本亦可：
python3 tools/native-shadow-clear-gate.py --check --snapshot <path> --require-artifact
python3 tools/native-shadow-clear-gate.py --self-test
```
