# 移动端权威切换接线（默认关闭）：真实读数与诚实边界

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> **后续变更（开发阶段）**：本文记录的是当时「默认关闭」的历史状态。当前三端开关默认值已反转为
> 「未设置即 true，默认采信 Rust」，旧测试名 `mobileSwitchesAndWiredShadowsDefaultToOff` /
> `iosSwitchesDefaultToOff` 已分别改为 `...DefaultToTrustRust`；显式 `false` 仍可关闭，fail-closed 不变。
> 现行口径与真实读数见 `design/runtime-evidence/rust-authority-default-on.md`。

> 结论先行：**接线完成，但两端默认仍不采信 Rust**。Android 从 `install(null)` 改为「native bridge ready 才装真 bridge-backed shadow」；
> iOS 从 `nativeDecideEnabled() = false` 改为「读一个默认 false 的开关」。四门 `decide()` 的公共逻辑、`commonMain` 的
> 默认 `false`、桌面四个 `*DecisionSwitch`、既有对拍门禁一字未改。**生产行为零变化**是本增量的核心安全判据。

## 1. 环境与真实读数

- 工作树：`refactor/ra-orch`，HEAD `094aa60d`（复用，未新建 worktree）。
- 工具链：Xcode 26.3（iPhone 17 Pro 模拟器已 Booted）、JDK 21、rustc 1.100.0；cargo target 走 `/tmp/tenon-cargo-target`（磁盘约束）。
- iOS 编译前置（环境性、非本增量引入）：`aarch64-apple-ios-sim/release` 下缺 4 个静态库
  `libtenon_contract_cabi.a` / `libtenon_control_plane.a` / `libtenon_platform_io.a` / `libtenon_transport.a`，
  cinterop 初跑报 `Could not find ... binary`。用 cargo 从本仓 crates 现场构建（control-plane 带
  `--no-default-features --lib`，与 `rust-interop/build.gradle.kts` 的既有约定一致）并放入该目录后，
  `:core:compileKotlinIosSimulatorArm64` 与 iOS 测试链全绿。仓库源码未因此改动。
- 定向测试读数：
  - `./gradlew :core:jvmTest --tests com.kapp.tenon.core.native.MobileAuthoritySwitchWiringTest`：4/4 PASS（Android 侧模拟）。
  - `./gradlew :core:iosSimulatorArm64Test --tests com.kapp.tenon.core.native.IosAuthoritySwitchWiringTest`：4/4 PASS（真 cinterop，simulator）。
  - 编译：`:core:compileKotlinJvm` / `:core:compileAndroidMain` / `:core:compileKotlinIosSimulatorArm64`
    与两个测试源集全部 BUILD SUCCESSFUL。

## 2. Android 接线点（默认关闭）

| 位置 | 改动 | 为什么这样选 |
|---|---|---|
| `core/src/jvmSharedMain/.../native/MobileDecisionSwitch.kt`（新增） | 四个 `tenon.mobile.<域>.nativeDecide` 系统属性，未设置即 `false` | 桌面 `*DecisionSwitch` 住在 `jvmMain`，`androidMain` 看不见；本开关放 `jvmSharedMain`，Android 接线与 jvmTest 共用一份，桌面开关零改动。系统属性置位即生效、清掉即秒级回滚，比 BuildConfig 常量少一次重编译。 |
| `core/src/jvmSharedMain/.../native/MobileShadowInstaller.kt`（新增） | `installCrypto/Codec/Session/Persist()`：bridge `nativeAvailable()` 为真才装真 shadow，否则 `install(null)`；四个 `*BridgeShadow()` 的 verdict 全部直接复用同层 `*RustBridge.nativeOnly*` | verdict 逻辑与桌面共享 `jvmSharedMain` 一份，手机侧不抄 JNI 转发；放 `jvmSharedMain` 也让 jvmTest 能直接驱动安装器做「模拟 Android bridge ready」（真机/真 .so 都不需要）。 |
| `core/src/androidMain/.../{crypto,protocol,session,persist}/...ShadowPlatform.android.kt` | `install(null)` → 委派 `MobileShadowInstaller.installXxx()` | 唯一的 Android 平台接线点；不动任何 verdict 计算。 |

四个桥的 `nativeOnly*`（`CryptoRustBridge` / `ProtocolRustBridge` / `SessionRustBridge` / `PersistRustBridge`）本就在 `jvmSharedMain`，
由 `TenonNativeAutoLoader.tryLoadJniLibs()` 在 `RelayApplication.onCreate()` 里 `System.loadLibrary("tenon_jni")` 成功后逐个 `markLoadedFromJniLibs()`。
缺库 / ABI 不匹配时加载失败被 SKIP，bridge 保持 unavailable ⇒ 安装器装 `null` ⇒ 生产 100% Kotlin。

## 3. iOS 接线点（默认关闭）

| 位置 | 改动 | 为什么这样选 |
|---|---|---|
| `core/src/iosMain/.../native/IosDecisionSwitch.kt`（新增） | 四个 `tenon.ios.<域>.nativeDecide` 键，`NSUserDefaults.boolForKey` 未设即 `false`；测试用 `setForTest` 注入，不写 UserDefaults | 编译期常量改一次要重编译重装，做不到秒级回滚；UserDefaults 可置位/清零、默认 false、LIVE 默认不可达。 |
| `core/src/iosMain/.../{crypto,protocol,session,persist}/...ShadowPlatform.ios.kt` | `nativeDecideEnabled() = false` → `= IosDecisionSwitch.<域>Enabled()` | native（cinterop）已在场，只接开关；verdict 实现一字未动。 |

## 4. 默认关闭：被测试钉住（生产行为零变化）

`MobileAuthoritySwitchWiringTest.mobileSwitchesAndWiredShadowsDefaultToOff()`：四个 `MobileDecisionSwitch.*Enabled()` 与四个
`MobileShadowInstaller.*BridgeShadow().nativeDecideEnabled()` 全断言 `false`；
`mobileSwitchIsExplicitAndSecondsReversible()` 钉住「置位 true → 立刻生效，清掉 → 立刻回 false」。

`IosAuthoritySwitchWiringTest.iosSwitchesDefaultToOff()`：四个 `IosDecisionSwitch.*Enabled()` 全断言 `false`；
`platformShadowsDualRunButNeverAdoptByDefault()` 用**平台真 shadow** 跑四门：每次都断言
`nativeCalls > 0`（真 cinterop 双跑确实发生）、`diffs == 0`、`nativeDecisions == 0`、`decisionFallbacks > 0`
—— 即「native 在场也不采信」；`platformShadowsReadTheSwitchAndAreReversible()` 置位才各采信一次、清掉即回默认。

## 5. 移动端双跑闭环验证（四门 × 四判据，对齐 JVM ShadowTest 范式）

`MobileAuthoritySwitchWiringTest.dualRunFourGatesFourCriteria()`（jvmTest 模拟 Android）、
`IosAuthoritySwitchWiringTest.dualRunFourGatesFourCriteria()`（iosSimulatorArm64Test 真 cinterop）逐门跑：

| 判据 | 断言（每门） |
|---|---|
| 开关关 + native 在场 | `nativeCalls > 0`、`diffs == 0`、`nativeDecisions == 0`、`decisionFallbacks > 0`，返回值 `== Kotlin` |
| 开关开 + 两侧一致 | `nativeDecisions == 1`、`decisionDivergences == 0`，返回值仍 `== Kotlin`（等价采信） |
| 分歧 | `nativeDecisions == 0`、`decisionDivergences > 0`、台账 `report()` 出现 `rust=`，返回值仍 `== Kotlin`（fail-closed + 报红） |
| 缺 native | `nativeCalls == 0`、`decisionFallbacks > 0`（或 iOS `fallbackCalls > 0`），返回值 `== Kotlin`，不崩 |

Android 侧「接线判据」另有一条 `androidInstallerChoosesRealShadowOnlyWhenBridgeReady()`：
`forceUnavailableForTest()` 后安装 → `nativeCalls + fallbackCalls == 0`（装的是 `null`）；
`markLoadedFromJniLibs()` 后安装 → `nativeCalls + fallbackCalls > 0`（装的是真 bridge shadow）。
本机无真 .so 时后者走「native verdict 返回 null → 支撑层 fallback」，正好证明 shadow 真调到了 bridge，不是假绿。

分歧注入是一次性 fake hook（`nativeDecideEnabled() = true` + 结论故意相反），跑完即恢复真实 shadow；
**不碰任何真实开关默认值**，也不放宽任何断言、不删用例、不刷基线。

## 6. 诚实边界（接线 ≠ 启用）

1. **本增量不打开任何生产采信**：Android 属性未设置即 false；iOS 键未设置即 false。生产仍 100% Kotlin 裁决，
   与改动前逐字节一致。两端开关都不是安全策略开关，不开也不会改任何格式。
2. **真机双跑未做**：这里的是 JVM 模拟（Android）与 simulator 真 cinterop（iOS），不是真机流量。
   打开权威开关的前提条件——真机双跑期 `decisionDivergences` 清零并导出 snapshot——**尚未满足**；
   `nativeShadowClearGate` 的既有纪律不变（缺 artifact = SKIP，不是通过）。
3. **开开关仍是人工/受控决策**：即使真机 divergences 清零，置位需走灰度审批与秒级回滚预案；本增量不下发、不置位。
4. **Android 显式配置路径的边界**：`TenonNativeAutoLoader` 在 `TENON_RUST_LIB` 等显式配置存在时不标记 bridge ready
   （bridge 会在首次 `nativeOnly*` 时自加载）。该开发/CI 路径下本安装器在启动期装 `null`，双跑不启用；
   生产路径（jniLibs 自动加载）不受影响。此边界如实记录，不用假绿掩盖。
5. **回退**：Android `System.clearProperty("tenon.mobile.<域>.nativeDecide")`；iOS 清掉对应 UserDefaults 键或
   `setForTest(key, null)`。删掉本增量的接线即可完全回到 `install(null)` / `= false` 基线。

## 7. 门禁 / 回归 / 反向验证

- 门禁全集（AGENTS §1 的 60 项）`:...` 一把跑完 **BUILD SUCCESSFUL**（含 `nativeShadowClearGate` 与自检 14 项、
  `cjkLiteralGate` 当前 90 = 基线 90、`constructionTraceGate` / `staleCommentRefGate` 无新增）。
  缺 artifact 的门按仓规 **SKIP 并打印「这不是通过」**，没有刷基线、没有放宽断言。
- `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` 全 OK。
- 本增量**没有改任何 Rust 源**；四个 iOS 静态库现场 `cargo build --release --target aarch64-apple-ios-sim`
  （target 在 `/tmp`）成功，仅作为编译前置，不构成 cargo 行为变化。
- 全量模块测试的非本增量失败（环境性，非接线引起）：
  - `:core:jvmTest` 1220 例中 10 例红，全部是 `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`
    因缺 `libluciola_uniffi.dylib` 抛 `UnsatisfiedLinkError` / `NoClassDefFoundError`；与本增量文件无交集。
  - `:agentNode:test` 的 `AgyAuthProbeTest`（外部 CLI 探针）1 例、`desktopApp:test` 的
    `LuciolaNativeDirResolutionTest`（桌面 build 脚本源码守卫）1 例红，同样与本增量文件无交集。
  - 其余 `:app:jvmTest` / `:cli:test` / `:agent-contract:test` / `:orchestration:test` /
    `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` 均绿。
- **反向验证（证明测试不是恒真）**：临时把 Android `MobileDecisionSwitch.cryptoEnabled()` 与 iOS
  `IosDecisionSwitch.cryptoEnabled()` 改成恒 `true`，两端 `mobileSwitchesAndWiredShadowsDefaultToOff` /
  `iosSwitchesDefaultToOff` 立即变红；恢复后重跑两测试类重新全绿（Android 4/4、iOS 4/4）。
