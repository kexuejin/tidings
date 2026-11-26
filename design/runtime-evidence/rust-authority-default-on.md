# Rust 权威开关默认反转 · 证据

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支：`refactor/ra-orch`。前提：当前是开发阶段、不存在兼容性约束，目标是 core 逻辑「全部用 Rust」。
> 本证据记录三端权威开关默认值从 `false` 反转为 `true` 的代码事实、真实测试读数、
> 显式关闭能力、fail-closed 仍生效的证明，以及反向验证与诚实边界。

## 0. 结论

三端（桌面/JVM、Android、iOS）权威开关与四个 `*Shadow` 接缝默认全部改为
**「未设置即 true，默认采信 Rust」**；显式 `false` 仍可关闭（开发期临时回 Kotlin 调试）；
`decide()` 的 fail-closed 分支**一行未改**，缺 native / 两侧分歧 / 异常一律回 Kotlin 并计数报红。

## 1. 真实测试读数（本机实跑）

| 项 | 命令 | 读数 |
|---|---|---|
| JVM 全量（core） | `./gradlew :core:jvmTest --no-daemon` | 1233 tests completed / 10 failed / 34 skipped → **1189 passed**。10 failed 全是 `DeviceTrustPolicyStoreTest`(4) + `SecretlessPairingAdmissionTest`(6) 的 `UnsatisfiedLinkError` |
| 上述 10 条失败的归因 | 暂存本次改动后对 pristine HEAD 单独重跑同两条测试类 | **10/10 同样失败** ⇒ 是缺 luciola 原生库（本机 `TENON_LUCIOLA_NATIVE` 未设置、约定目录无 dylib）的既有环境失败，**不是本次改动引入** |
| iOS 模拟器全量（core） | `./gradlew :core:iosSimulatorArm64Test --no-daemon` | **946 tests / 0 failed / 0 skipped / 946 passed**（Xcode 26.3 + booted iPhone 17 Pro 模拟器；真 cinterop 在场） |
| 八模块测试全集 | `./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1` | `:core` 10 条既有环境失败（同上）；`:agentNode:test` 800 tests / 1 failed（`AgyAuthProbeTest` 外部 agy 依赖）；`:desktopApp:test` 389 tests / 1 failed（`LuciolaNativeDirResolutionTest` 构建脚本变更敏感性自测）。两条也已暂存本次改动在 pristine HEAD 复现，**同样失败** ⇒ 既有环境问题 |
| 门禁全集 | AGENTS §1 声明的全部 `:cjkLiteralGate` … `:nativeShadowClearGateSelfTest`（含全部 parity / selfTest 门）`--continue` | **BUILD SUCCESSFUL**，无一把门变红；对拍门禁未删、断言未放宽、基线未刷 |
| 源码/配色检查 | `python3 tools/unused-imports.py --check` / `python3 tools/check-design-palette.py --css-vars` | 均 `OK` |
| Rust 侧 | `cd crates && cargo test` | **186 passed / 0 failed / 1 ignored**，无回退 |
| 默认反转专项（JVM） | 见 §5 反向验证 | 8/8 新「默认采信」测试：默认改回 false 时 **8/8 红**，恢复 true 后 **8/8 绿** |

说明：JVM 本机未装 luciola dylib，依赖真引擎的 34 条用例按仓库约定 SKIP（不是失败）；
上面 12 条失败（core 10 + agentNode 1 + desktopApp 1）与本任务无关，均已在 pristine HEAD 上复现确认。
四门裁决本身走 fake hook / 平台 bridge 的「native 缺席返回 null」路径，因此 failover 判据仍被真跑覆盖。

## 2. 三端默认反转（代码事实）

### 2.1 桌面 / JVM（`jvmMain`，四开关）

```
enabled() = !isFalse(System.getProperty(PROPERTY)) && !isFalse(System.getenv(ENV))
isFalse(v) = v?.equals("false", ignoreCase = true) == true
```

- `CryptoDecisionSwitch` / `ProtocolDecisionSwitch` / `SessionDecisionSwitch` / `PersistDecisionSwitch`
  四份同构：`PROPERTY` / `ENV` 都未设置 ⇒ `true`；任一显式 `"false"` ⇒ `false`；显式 `"true"` ⇒ `true`。
- 与旧式的差异：旧 `isTrue(P) || isTrue(E)` 未设置即 `false`；新 `!isFalse(P) && !isFalse(E)`
  是「非或」——任一入口显式 false 即关闭，避免环境变量误配把已手动关闭的门重新打开。
- 四 `*Shadow` 接口的 `nativeDecideEnabled()` 默认同步从 `false` 反转为 `true`，
  保证「未接线 / 裸 hook」场景也默认采信，与三端开关同口径。

### 2.2 Android（`jvmSharedMain`）

`MobileDecisionSwitch` 四函数：`!isFalse(System.getProperty("tenon.mobile.<域>.nativeDecide"))`，
未设置即 `true`，显式 `false` 关闭。安装器产出的四个平台 shadow 覆盖 `nativeDecideEnabled()` 读该开关。

### 2.3 iOS（`iosMain`）

`IosDecisionSwitch` 四函数走 `read(key)`：

```
testOverrides[key] ?: run {
    defaults = NSUserDefaults.standardUserDefaults
    if (defaults.objectForKey(key) == null) true else defaults.boolForKey(key)
}
```

关键点：`boolForKey` 对「键不存在」与「显式 false」**都返回 false**，不能单独用它实现反转；
必须用 `objectForKey` 判断键是否存在——不存在 ⇒ 默认 `true`，存在 ⇒ 取 `boolForKey` 的显式值。
`setForTest(key, null)` 表示「撤销覆盖回默认 true」，`setForTest(key, false)` 才是显式关闭。

## 3. 显式 false 可关（测试钉住）

| 端 | 测试 | 断言 |
|---|---|---|
| JVM crypto | `CryptoShadowTest.nativeDecideCanBeExplicitlyDisabled` | property `false` ⇒ `enabled()==false`；clear ⇒ `true` |
| JVM protocol | `CodecShadowTest.nativeDecideCanBeExplicitlyDisabled` | 同上 |
| JVM session | `SessionShadowTest.nativeDecideCanBeExplicitlyDisabled` | 同上 |
| JVM persist | `PersistShadowTest.nativeDecideCanBeExplicitlyDisabled` | 同上 |
| Android | `MobileAuthoritySwitchWiringTest.mobileSwitchesCanBeExplicitlyDisabled` | 四门逐一 `false` ⇒ 四开关与四真 shadow 全 `false`；clear ⇒ `true` |
| Android | `MobileAuthoritySwitchWiringTest.mobileSwitchIsExplicitAndSecondsReversible` | 未设置 `true` → 显式 `false` 关 → 显式 `true` 开 → clear 回默认 `true` |
| iOS | `IosAuthoritySwitchWiringTest.iosSwitchesCanBeExplicitlyDisabled` | 四键 `setForTest(key,false)` ⇒ 四开关全 `false`；clear ⇒ `true` |
| iOS | `IosAuthoritySwitchWiringTest.platformShadowsReadTheSwitchAndAreReversible` | 显式 true 采信一次 → 显式 false 不采信且记回退 → clear 回默认 true |

原有「开关关 → 回 Kotlin」的用例（如 `*ProductionFallsBackWhenSwitchOff`、
`dualRunFourGatesFourCriteria` 的显式关分支）已改为**显式设 false**，保留原断言强度，不放宽。

## 4. fail-closed 仍生效（安全底线）

`decide()` / `decideAndObserve()` / `decideUtf8()` / `decideField()` 的分支顺序一行未改：

1. 没装 shadow（hook 为 null）⇒ 回 Kotlin、`decisionFallbacks++`；
2. **native verdict 为 null（缺 native / 抛错）⇒ 回 Kotlin、`fallbackCalls++`**；
3. 开关显式 false ⇒ 回 Kotlin、`decisionFallbacks++`；
4. **Rust 与 Kotlin 分歧 ⇒ 回 Kotlin、`decisionDivergences++`、台账报红**；
5. 全过才返回 Rust 值、`nativeDecisions++`。

默认值反转只影响第 3 步「未设置算开还是关」，第 1/2/4/5 步未动。专门钉子（均为 JVM 真跑绿）：

- 四门 `*ShadowTest.defaultOnFailsClosedWhenNativeAbsent`：hook 不覆盖 `nativeDecideEnabled`（走默认 true），
  verdict 返回 `null` ⇒ 结果仍是 Kotlin、`nativeDecisions==0`、`fallbackCalls>0`、`decisionFallbacks>0`。
- 四门 `*ShadowTest.defaultOnFailsClosedWhenRustDiverges`：默认 true + verdict 与 Kotlin 相反 ⇒
  结果仍是 Kotlin、`nativeDecisions==0`、`decisionDivergences>0`、台账含分歧条目。
- 三个 `*CutoverTest.defaultSwitchStillFailsClosedWhenNativeAbsent`：开关默认 true + bridge 强制不可用
  ⇒ Kotlin 结论逐条不变、`nativeDecisions==0`、`decisionFallbacks>0`。
- iOS `dualRunFourGatesFourCriteria` 第 4 判据：默认开 + 强制 native 不可用 ⇒ 回 Kotlin 不崩、
  `nativeCalls==0`、`fallbackCalls>0`；第 3 判据分歧 ⇒ `decisionDivergences>0` 且不采信。

结论：**默认采信不等于硬用 Rust 空结果**；Rust 算不出来或算错时一律不进生产。

## 5. 反向验证（本仓纪律 §4）

操作：用 `git stash push -- <10 个开关/接缝文件>` 暂存本次默认反转，使工作树回到默认 false，
执行 8 条新「默认采信」测试；随后 `git stash pop` 恢复并重跑。

- 默认 false 时：**8 tests completed, 8 failed**（8 条新测试全红）。
  红的类：`CryptoShadowTest` / `CodecShadowTest` / `SessionShadowTest` / `PersistShadowTest`
  的 `nativeDecideDefaultsToTrustRust`、`MobileAuthoritySwitchWiringTest` 的
  `mobileSwitchesAndWiredShadowsDefaultToTrustRust`、三个 `*CutoverTest` 的
  `defaultSwitchStillFailsClosedWhenNativeAbsent`。
- 恢复默认 true 后：**BUILD SUCCESSFUL**，同一 8 条全绿。
- 判定：新测试确实在测「默认值」，不是假绿。

## 6. 诚实边界

- **开发阶段决策**：默认反转基于「当前不存在兼容性约束、目标全部用 Rust」。**生产发布前必须重新
  评估默认值**，并重跑双跑门禁、随机差分门禁与真机观察期（见
  `native-decision-switch-controlled-enablement.md` §2 / §7）。
- 本机 JVM 未装 luciola dylib：34 条真引擎用例 SKIP、12 条既有测试失败（core 10 + agentNode 1 + desktopApp 1，pristine HEAD 同样失败）；
  这**不等于**「native 裁决在 JVM 真机上已验」。iOS 的 946 条是真 cinterop 在场跑的，但与真机发布流量仍有距离。
- 双跑门禁 / 随机差分门禁只证明「快照内 / 录制输入内差异为零」，不证明穷尽，也不证明快照外无分歧。
- 本次只改开关默认值、接缝默认、测试与文档；**未改 `decide()` / 对拍门禁 / 录制夹具**；
  未删用例、未放宽断言、未刷基线、未改个人路径。
