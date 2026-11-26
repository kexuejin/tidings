# 双跑闭环自动化 — 实测证据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

<!-- 本文是 native-shadow-clear-gate.md / native-shadow-diag-export.md 的增量：那两篇交付
     「ledger API + 判定门禁 + 真机诊断导出通路」，本篇把「开权威开关前的双跑验证」从人工环节
     变成一条命令可重复执行的自动闭环：驱动 → 导出 → 判定 → 结论。 -->

## 1. 做了什么（三件新增，零生产风险）

| 文件 | 作用 |
|---|---|
| `core/src/jvmTest/.../shadow/NativeShadowDualRunDriverTest.kt` | 强制四个 bridge 都 `loadFrom(lib)` 装真 native + 装平台真实 shadow；跑合法/边界/畸形输入直到每门 `nativeCalls >= spec.minNativeCalls`；导出 `NativeShadowLedger.snapshot()` 到门禁默认 artifact；断言每门 `diffs=0`、`decisionDivergences=0`。 |
| `tools/native-shadow-dualrun.py` | 一条命令串起「跑驱动 jvmTest → `nativeShadowClearGate --check --require-artifact` → 打印结论」。缺 native 库先 SKIP「这不是通过」再 FAIL；两关全绿才打印「可申请开开关」。 |
| `core/build.gradle.kts` | 仅转发三个 `-D` 旋钮（spec / artifact 目录 / 注入门）给 jvmTest；不改任何测试或生产逻辑。 |

配套沉淀：skill `dual-impl-parity-gate` 新增
`references/native-shadow-dualrun-closed-loop.md`（任何有 N 个 shadow 的产品如何复制这套闭环），
先在 references 目录确认无同主题文档后才新增。

**没有碰**：真实 `nativeDecideEnabled()` 开关默认值、四门计数逻辑、任何 decide 路径、
权威/decide 实现、任何既有 ShadowTest / ledger / gate；没有刷基线、删用例、放宽断言。

## 2. 参数化（可复制到其他产品）

| 旋钮 | 来源 | 说明 |
|---|---|---|
| native 库 | `--native-lib` 或 `TENON_RUST_LIB` | 脚本不写死个人路径；传给 jvmTest 的 `-Dtenon.rust.lib` |
| 样本阈值 | `tools/native-shadow-clear-gate-spec.json` 的 `minNativeCalls`（当前 200） | 测试读它累积样本，脚本读它传给门禁，门禁自检按 spec 改即变——单一源 |
| 门列表 | 快照 JSON 的 `gates` | 测试断言与门禁判定都动态遍历，不写死 crypto/codec/persist/session |
| artifact | 默认 `build/native-shadow/native-shadow-snapshot.json`（仓库相对） | 脚本 `--snapshot` 覆盖；先删旧 artifact 再跑，避免旧好结果冒充本次通过 |

## 3. 真跑读数（native 库：`libtenon_jni.dylib`，arm64 Mach-O，2,974,688 字节）

### 3.1 一条命令（正向）

```
$ python3 tools/native-shadow-dualrun.py --native-lib <libtenon_jni.dylib>
```

驱动 jvmTest：`BUILD SUCCESSFUL`；`NativeShadowDualRunDriverTest[jvm] tests=1 failures=0 skipped=0`。
测试进程内 stdout（从 jvmTest XML 取）：

```
[NATIVE-SHADOW-DUALRUN-SNAPSHOT] .../build/native-shadow/native-shadow-snapshot.json bytes=530
[NATIVE-SHADOW-DUALRUN-STATS] {"schemaVersion":1,"gates":{ ... 见下 ... }}
[NATIVE-SHADOW-DUALRUN] PASS — 四门 nativeCalls>=200、diffs=0、decisionDivergences=0（JVM 代表性输入自动双跑）
```

落盘 artifact 真实内容（530 字节，逐字）：

```json
{"schemaVersion":1,"gates":{"crypto":{"diffs":0,"nativeCalls":204,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":204},"codec":{"diffs":0,"nativeCalls":200,"fallbackCalls":0,"nativeDecisions":0,"decisionFallbacks":200},"persist":{"diffs":0,"nativeCalls":200,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":200},"session":{"diffs":0,"nativeCalls":200,"fallbackCalls":0,"nativeDecisions":0,"decisionDivergences":0,"decisionFallbacks":200}}}
```

| 门 | nativeCalls | diffs | decisionDivergences | fallbackCalls | decisionFallbacks |
|---|---|---|---|---|---|
| crypto | 204 | 0 | 0 | 0 | 204 |
| codec | 200 | 0 | 0 | 0 | 200 |
| persist | 200 | 0 | 0 | 0 | 200 |
| session | 200 | 0 | 0 | 0 | 200 |

crypto 是 204（6 个输入循环 34 轮 = 204，第一次超过 200 即停），其余恰好 200；
`fallbackCalls=0` 证明四个 bridge 真装上了 native（不是全 fallback 空跑）；
`decisionFallbacks=nativeCalls` 是开关默认关闭时的真实口径——**双跑只观测、不采信**。
`nativeDecisions=0` 同样说明本轮没有让任何生产调用点采信 Rust 值。

门禁判定 + 闭环结论（逐字）：

```
nativeShadowClearGate: gates=4 minNativeCalls=200 expectedSchemaVersion=1 → PASS
PASS — 导出的 snapshot 四门分歧清零且样本达标（不是穷尽；真机双跑与开开关仍需人工）
  jvmTest 退出码=0 → PASS
  nativeShadowClearGate 退出码=0 → PASS
结论：四门清零达标，可申请开开关（脚本未打开任何开关；开开关仍是人工决策）
```

脚本退出码 0。**脚本只给结论，没有打开任何权威开关。**

### 3.2 三个反向注入（fail-closed 逐条真跑）

| 注入 | 命令要点 | 关键输出 | 退出码 |
|---|---|---|---|
| 缺 native | `--native-lib /nonexistent/libtenon_jni.dylib` | `SKIP — 这不是通过：native 库不存在 …；没有可判定的双跑` → `结论：未达标/有分歧，不得开 —— native 库缺失` | 1 |
| 样本不足 | `--skip-test --min-native-calls 999999` | `min-native-calls: 4 门 nativeCalls < 999999 {'crypto': 204, 'codec': 200, 'persist': 200, 'session': 200}` → `结论：…不得开` | 1 |
| 某门有分歧 | `--inject-divergence crypto` | jvmTest `BUILD FAILED`（断言红）；artifact 里 crypto `diffs=1`、`decisionDivergences=1`；门禁 `no-decision-divergence: 1 门 decisionDivergences 非零 {'crypto': 1}` → `结论：…不得开 —— jvmTest 双跑/断言失败 + 门禁未 PASS` | 1 |

分歧注入是一次性 fake hook（`nativeDecideEnabled()=true` + 结论故意相反），跑完立即恢复真实
shadow；不碰真实 `CryptoDecisionSwitch` 默认值。三条 FAIL 都证明闭环不会把「没验到/有分歧」
混成通过。

### 3.3 既有测试不回退

带 native 跑 shadow 相关用例（同一工作树、同一 HEAD）：

```
./gradlew :core:jvmTest --tests '*CryptoShadowTest*' --tests '*CodecShadowTest*' \
  --tests '*SessionShadowTest*' --tests '*NativeShadowLedgerTest*' \
  --tests '*NativeShadowDualRunDriverTest*' -Dtenon.rust.lib=<lib> --no-build-cache --continue
→ BUILD SUCCESSFUL
CryptoShadowTest 32/0, CodecShadowTest 3/0, SessionShadowTest 4/0,
NativeShadowLedgerTest 4/0, NativeShadowDualRunDriverTest 1/0（failures/errors 全 0）
```

不带 native 全量跑 `:core:jvmTest`（CI 口径）：新驱动用例打印
`[NATIVE-SHADOW-DUALRUN] SKIP — 这不是通过：tenon.rust.lib 未配置，未做双跑、不导出 artifact`
并跳过（tests=1 / failures=0），不写 artifact——CI 没有 native 时不会冒充通过。

全量 `:core:jvmTest`（1199 用例）有 12 条失败，全部是既有环境/时序类：
`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6（本机缺
`TENON_LUCIOLA_NATIVE`，`UnsatisfiedLinkError` / `NoClassDefFoundError`）、
`QuestStreamLinkE2ETest` 1（60s 超时）、`TlsLinkTransportTest` 1（真建连 pin 断言）。
这些类与本次新增的 shadow 驱动/脚本/文档无调用关系；`native-shadow-clear-gate.md` §5 已在
同一 HEAD 的干净旁路工作树上核对过 DeviceTrust/Secretless 等为既有失败，本轮不改它们、
不刷基线、不放宽断言。

### 3.4 门禁全集绿 + 轻量检查

```
./gradlew <AGENTS §1 全部门禁任务含 :nativeShadowClearGate / :nativeShadowClearGateSelfTest> --continue
→ BUILD SUCCESSFUL in 1m 56s，98 actionable tasks（63 executed / 35 up-to-date）
  | nativeShadowClearGate: gates=4 minNativeCalls=200 expectedSchemaVersion=1 → PASS
  | nativeShadowClearGate: 导出的 snapshot 判定通过
  | nativeShadowClearGate 量具自检全过（14 项；门列表/阈值/字段映射均非硬编码）
python3 tools/unused-imports.py --check                 → OK：没有未使用的 import。
python3 tools/native-shadow-clear-gate.py --self-test   → 量具自检 14/14 全过
python3 tools/check-design-palette.py --css-vars        → 原型与桌面 Web UI 两项 OK
```

## 4. 怎么用

```bash
# 一条命令：双跑 → 导出 → 判定 → 结论
TENON_RUST_LIB=<libtenon_jni.dylib> python3 tools/native-shadow-dualrun.py
# 或显式：
python3 tools/native-shadow-dualrun.py --native-lib <lib> [--spec <spec.json>] \
    [--snapshot <path>] [--min-native-calls N] [--test <fqcn>]
# 只判定已有 artifact（不重跑 jvmTest）：
python3 tools/native-shadow-dualrun.py --skip-test --min-native-calls 200
# 反向注入（预期 FAIL）：
python3 tools/native-shadow-dualrun.py --native-lib <lib> --inject-divergence crypto
```

换产品复用：改 spec 的阈值/门数、改 `--test` 指向该产品的驱动用例、把库路径从 env/参数传入；
脚本本身零改动。方法论见 skill `dual-impl-parity-gate` 的
`references/native-shadow-dualrun-closed-loop.md`。

## 5. 诚实边界（别把这份证据读过头）

- **这是 JVM 上用代表性输入做的自动双跑**：合法 + 边界 + 畸形几类、每门累积到 200+ 次调用。
  它证明的是「这些输入上两侧零分歧、native 在场、样本达标」，**不是穷尽证明**，
  **不等于真实用户流量 / 真机环境**。
- **真机生产环境双跑仍需人工在设备上跑观察期并导出快照**（`native-shadow-diag-export.md`
  打通的诊断包导出通路）；脚本提供的是可重复的自动化验证层，不替代真机那一步。
- **判定 ≠ 执行切换**：脚本只打印结论，绝不打开 `nativeDecide` 开关；开不开由人决策。
- 门禁只证明「这一份导出的 snapshot 里分歧清零、样本达标、native 在场、schema 匹配」，
  不证明快照之外的路径没有分歧。
- 本轮未跑 cargo（未改 Rust，闭环不依赖 cargo）；未刷新任何基线、未删用例、未放宽断言；
  未在生产源码新增硬编码中文、未写死个人路径（native 路径从 env/参数传入）。
