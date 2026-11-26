# 真机诊断包挂接四门快照 — 实测证据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

<!-- 本文件是 native-shadow-clear-gate.md 的增量：那一篇交付「ledger API + jvmTest 导出 + 判定门禁」，
     这一篇补上最后一块「真机诊断导出通路」，让 人工双跑 → 导出 → 门禁判定 这条链接得上。 -->

## 1. 做了什么（只做一件：诊断导出挂接）

把 `NativeShadowLedger.snapshot()` 作为**一项**挂进既有的手机端诊断包导出机制，产出 zip 内的
`native-shadow-snapshot.json`。文件名与门禁默认 artifact `build/native-shadow/native-shadow-snapshot.json`
的**文件名**一致，人工从包里取出后可直接 `--snapshot <path>` 喂给门禁。

挂接点（都在 `commonMain`，`:app` 依赖 `:core`，无 expect/actual、无平台分叉）：

| 文件 | 改动 |
|---|---|
| `app/src/commonMain/kotlin/com/kapp/tenon/domain/DiagnosticsExport.kt` | 生产导出路径 `exportDiagnosticsPackageOrThrow()` 在调用 `buildDiagnosticsBundle` 时传 `nativeShadowSnapshot = NativeShadowLedger.snapshot()` |
| `app/src/commonMain/kotlin/com/kapp/tenon/domain/DiagnosticsPackage.kt` | 新增常量 `DiagnosticsPackage.NATIVE_SHADOW_SNAPSHOT_ENTRY`；`buildDiagnosticsBundle` 新增可选入参，非 null 时追加一个 `DiagnosticsEntry`；`buildSummary` 的 `sources:` 段如实写 included/missing |
| `app/src/jvmTest/kotlin/com/kapp/tenon/domain/DiagnosticsPackageTest.kt` | 两条新用例（逐字节断言 + 落盘导出供门禁真跑） |

**双源避免**：快照 JSON 的格式、门名、键序、schemaVersion **完全由 `NativeShadowLedger.snapshot()` 产出**。
诊断导出只做两件事：拿到字符串、按 `encodeToByteArray()` 写进包。没有重新拼 JSON、没有硬编码
crypto/codec/persist/session 门名、没有复制六计数字段清单。常量只定义**文件名**，不定义内容。

**既有文件零改动**：`summary.txt` / `environment.json` / `link.json` / `logs/queue.jsonl` /
`logs/messages.jsonl` 这五个条目的路径与内容生成逻辑都没动；只是在末尾**多一项**。
`nativeShadowSnapshot` 为 null 时（纯函数测试未传）不追加、也不编造空文件 —— 符合「如实：要么说清楚、要么不存在」。

**无 native 平台不崩**：`androidMain` / `iosMain` 未装 native shadow（`install(null)`）时，
`snapshot()` 仍输出四门、计数全 0。新用例显式把四门 `resetForTest()` + `install(null)` 后验证这一点。

## 2. 真实读数

### 2.1 逐字节一致性 + 无 native 全零（jvmTest 真跑）

`./gradlew :app:jvmTest --tests '*DiagnosticsPackageTest*' --no-build-cache` → BUILD SUCCESSFUL。
`DiagnosticsPackageTest` 共 **14 用例 / 0 失败**（原 12 + 新 2），新增两条：

- `nativeShadowSnapshotIsExportedByteForByteFromLedger[jvm]` — 断言：
  - 条目名 == `native-shadow-snapshot.json`；
  - 包内该条目的 `ByteArray` 与 `NativeShadowLedger.snapshot().encodeToByteArray()` **`contentEquals`**；
  - schemaVersion == 1、`gates` 恰好四门且顺序为 crypto/codec/persist/session；
  - 每门六项计数全 0（无 native 路径，不崩）；
  - summary 含 `native shadow snapshot: included`。
- `exportNativeShadowSnapshotFromDiagnosticsPackage[jvm]` — 把包内快照条目原样落盘，打印
  `[KOTLIN-NATIVE-SHADOW-DIAG-SNAPSHOT] ... bytes=514`。

落盘文件 `build/native-shadow-diag-export/native-shadow-snapshot.json` 实际内容（514 字节，逐字）：

```json
{"schemaVersion":1,"gates":{"crypto":{"diffs":0,"nativeCalls":0,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":0},"codec":{"diffs":0,"nativeCalls":0,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":0},"persist":{"diffs":0,"nativeCalls":0,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":0},"session":{"diffs":0,"nativeCalls":0,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":0}}}
```

这是**没有双跑**的真实读数，不是伪造：四门都在场、零分歧，但 `nativeCalls=0`，所以按设计必须判红。

输出目录刻意与门禁 artifact 路径 `build/native-shadow/` 分开（前者 `build/native-shadow-diag-export/`）：
否则 CI 跑完 jvmTest 后门禁会读到测试夹具快照而误判。与 core 侧 `-Dtenon.nativeShadow.snapshot.out`
同一纪律；可用 `-Dtenon.nativeShadow.diag.export.out=<dir>` 覆盖。

### 2.2 把「真导出的空快照」喂给门禁 → FAIL（正确行为）

```
$ python3 tools/native-shadow-clear-gate.py --check \
    --snapshot build/native-shadow-diag-export/native-shadow-snapshot.json
nativeShadowClearGate: gates=4 minNativeCalls=200 expectedSchemaVersion=1 → FAIL
  - min-native-calls: 4 门 nativeCalls < 200 {'crypto': 0, 'codec': 0, 'persist': 0, 'session': 0}
  - native-present: 4 门 nativeCalls <= 0（全是 fallback 空跑）{'crypto': 0, 'codec': 0, 'persist': 0, 'session': 0}
FAIL — 存在分歧 / 样本不足 / 产物损坏，禁止打开权威开关
EXIT=1
```

加 `--require-artifact` 同样 FAIL（已经是真实文件，不是缺输入升级）。走 gradle 任务同一结论：

```
./gradlew :nativeShadowClearGate -PnativeShadowClear.snapshot=build/native-shadow-diag-export/native-shadow-snapshot.json
  → > Task :nativeShadowClearGate FAILED
  → > nativeShadowClearGate 失败（退出码 1）   /   BUILD FAILED
```

**这就是「没双跑就不许开」的正确行为**：导出通路打通了，但没有真实双跑样本，门禁不放行。

| 输入 | 判定 | 退出码 |
|---|---|---|
| 无 artifact（门禁默认路径不存在） | `SKIP — 这不是通过：没有可判定的双跑快照` | gradle BUILD SUCCESSFUL / 脚本 2 |
| 真导出的空快照（本节 2.1） | `FAIL`（min-native-calls + native-present 两条红） | 1 |
| 真导出的空快照 + `--require-artifact` | `FAIL` | 1 |

### 2.3 注入假的四门清零 + 达标快照 → PASS（证明链路通）

只为证明「导出文件 → 门禁」这条链能判 PASS，在 `/tmp/native-shadow-fake-cleared.json`
（**不入仓**）合成四门、`decisionDivergences=0`、`nativeCalls=260`、schemaVersion=1 的快照，
格式沿用 ledger 的键序：

```
$ python3 tools/native-shadow-clear-gate.py --check --snapshot /tmp/native-shadow-fake-cleared.json
nativeShadowClearGate: gates=4 minNativeCalls=200 expectedSchemaVersion=1 → PASS
PASS — 导出的 snapshot 四门分歧清零且样本达标（不是穷尽；真机双跑与开开关仍需人工）
EXIT=0

./gradlew :nativeShadowClearGate -PnativeShadowClear.snapshot=/tmp/native-shadow-fake-cleared.json
  → nativeShadowClearGate: 导出的 snapshot 判定通过  /  BUILD SUCCESSFUL
```

**PASS 只说明门禁读得到、判得动这份文件**。这份数据的 260 是合成数字，不是真机双跑观测，
**不许据此打开任何权威开关**。

### 2.4 既有测试不回退

- `:app:jvmTest` 全量：**1309 用例 / 0 失败 / 0 错误**（193 个测试类），含 `DiagnosticsPackageTest` 原有
  12 条全部通过 —— 没改、没放宽、没删任何既有断言。
- `:core:jvmTest --tests '*NativeShadowLedgerTest*'`：**4 用例 / 0 失败**（ledger 本身不受影响）。
- `:nativeShadowClearGateSelfTest`：**14/14 全过**（门列表/阈值/字段映射均非硬编码）。
- AGENTS §1 全部门禁任务（含新增的 `:nativeShadowClearGate` / `:nativeShadowClearGateSelfTest`）
  加 `--continue`：`BUILD SUCCESSFUL`，96 个任务（65 executed / 31 up-to-date）。
  `:nativeShadowClearGate` 在无 artifact 时按设计 SKIP 并打印「这不是通过」。
- `python3 tools/unused-imports.py --check` → `OK：没有未使用的 import。`
- `python3 tools/check-design-palette.py --css-vars` → 原型与桌面 Web UI 两项均 OK。

### 2.5 反向验证（证明新测试确实在测东西）

临时把 `buildDiagnosticsBundle` 里追加快照条目的那段删掉（模拟挂接前的旧行为），
只跑 `nativeShadowSnapshotIsExportedByteForByteFromLedger`：

```
> Task :app:jvmTest FAILED
DiagnosticsPackageTest[jvm] > nativeShadowSnapshotIsExportedByteForByteFromLedger[jvm] FAILED
BUILD FAILED in 18s    EXIT=1
```

恢复实现后重跑 `DiagnosticsPackageTest`：BUILD SUCCESSFUL。测试能区分对错，不是假绿。

## 3. 怎么用（人手动，真机）

1. 真机做双跑观察（Kotlin 权威 vs native 双算），让四门台账累积真实样本。
2. 在设置页点既有的「导出诊断包」按钮（`:app` 的 `exportDiagnosticsPackage` 已被
   `App.kt` / `DesktopHosting.kt` 接上）；导出的 `relay-diag-<UTC>.zip` 内现在多一项
   `native-shadow-snapshot.json`。
3. 解压、取出该文件（也可用 `adb shell run-as ...` 直接看手机侧诊断目录），拉到本机：
   ```
   ./gradlew :nativeShadowClearGate -PnativeShadowClear.snapshot=<path>/native-shadow-snapshot.json
   ```
   要求「缺文件即红」时加 `-PnativeShadowClear.requireArtifact=true`。
4. 判定 PASS 后才进入**人工**开开关决策。门禁不等于决策。

## 4. 诚实边界（别把这份证据读过头）

- **导出 ≠ 双跑**。本增量打通的是「真机能把四门快照随诊断包导出来」这一环；真实双跑仍需人工
  在真机上执行（两端、真实流量、观察期），本轮**没有做真机双跑**，也**没有在真机上点过导出按钮**。
  证据里的快照是 jvmTest 进程内 ledger 的读数（四门全 0）。
- **真人拉取文件仍是人工步骤**。诊断包走系统分享面板，从包里取出 `native-shadow-snapshot.json`
  并喂给门禁需要人来做；没有新增自动拉取/自动上传。
- **开开关仍是人工决策**。本增量不改权威切换、不改任何 `nativeDecideEnabled()` 默认值、
  不改 decide 与四门计数逻辑、不碰对拍门禁 / bot 化产物 / orchestration；只是让「没双跑就开」
  变成一件需要明确越过 SKIP/FAIL 的事。
- **2.3 的 PASS 是链路证明，不是放行依据**。合成数据只证明门禁能吃下这份格式并判 PASS。
- **门禁只证明「这一份导出的 snapshot 里 divergences 清零、样本达标、native 在场、schema 匹配」**，
  不证明穷尽，也不证明快照之外的路径没有分歧。
- 本轮未跑 cargo（未改 Rust，门禁不依赖 cargo）；未刷新任何基线、未删用例、未放宽断言；
  未在生产源码新增硬编码中文、未写死个人路径。
