# 四门权威开关 · 受控启用清单

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 适用分支：`refactor/ra-orch`。本清单既是**操作手册**，也记录当前默认值口径。
> 开发阶段已反转三端（桌面/JVM、Android、iOS）权威开关默认值：**未设置即 true，默认采信 Rust**；
> 这是**开发阶段决策**，不是生产发布结论（见 §7 诚实边界）。显式置 `false` 可随时临时回 Kotlin。

## 0. 一句话纪律

打开权威开关 = 让「native 在场 + 两侧逐字节一致」的生产调用点真正采信 Rust verdict；
**不改帧字节、不改字段语义、不放宽 fail-closed**。缺 native / 两侧分歧 / 异常一律回 Kotlin 并计数报红。
默认值反转只改「未设置时采信谁」，**不动 `decide()` 的 fail-closed 分支** —— Rust 算不出来时绝不把空结果推进生产。

## 1. 开关唯一真源与三端口径

### 1.1 桌面 / JVM（`jvmMain` 四开关）

| 门 | PROPERTY（JVM `-D`） | ENV（进程启动时注入） | 声明文件 | 生产受影响入口 |
|---|---|---|---|---|
| crypto | `tenon.crypto.nativeDecide` | `TENON_CRYPTO_NATIVE_DECIDE` | `core/src/jvmMain/.../crypto/CryptoDecisionSwitch.kt` | `ArtifactVerification.verify` / `CodecAgent.validateAgentArtifact` / `QrEncodeAuthority.encode` / `TlsPinAuthority.parse` / `aes256GcmSealAuthoritative` |
| protocol(codec) | `tenon.protocol.nativeDecide` | `TENON_PROTOCOL_NATIVE_DECIDE` | `core/src/jvmMain/.../protocol/ProtocolDecisionSwitch.kt` | `Codec.decode` / `Codec.decodeTcp`（`decideAndObserve`） |
| session | `tenon.session.nativeDecide` | `TENON_SESSION_NATIVE_DECIDE` | `core/src/jvmMain/.../session/SessionDecisionSwitch.kt` | `clampUtf8`（`decideUtf8`，clampGroupText/clampDirectText 等全部汇流于此） |
| persist | `tenon.persist.nativeDecide` | `TENON_PERSIST_NATIVE_DECIDE` | `core/src/jvmMain/.../persist/PersistDecisionSwitch.kt` | `escapeField` / `unescapeField`（`decideField`）；标签路由与定长头本轮不切 |

`enabled()` 机制四门一致：`!isFalse(System.getProperty(PROPERTY)) && !isFalse(System.getenv(ENV))`，
`isFalse` 为大小写不敏感的 `"false"` 比较。语义是**「默认 true，除非显式 false」**：

- 两个入口都未设置 ⇒ `true`（默认采信 Rust）；
- 任一入口显式 `"false"` ⇒ `false`（关闭，开发期临时回 Kotlin 调试）；
- 显式 `"true"` ⇒ `true`（与缺省同值，保留显式表达）。

注意**不再是或关系**：只要任一入口显式 `false` 就关闭，避免环境变量误配把已手动关闭的门重新打开。

### 1.2 Android / iOS（移动端两开关）

| 端 | 声明文件 | 入口 | 未设置语义 | 显式关闭 |
|---|---|---|---|---|
| Android | `core/src/jvmSharedMain/.../native/MobileDecisionSwitch.kt` | `tenon.mobile.<域>.nativeDecide` 系统属性 | true | `false` |
| iOS | `core/src/iosMain/.../native/IosDecisionSwitch.kt` | `tenon.ios.<域>.nativeDecide` UserDefaults 键 | true | 存 `false` |

- Android 四函数：`!isFalse(System.getProperty(...))`，未设置即采信。
- iOS 四函数：`objectForKey` 区分「键不存在」与「显式 false」——键不存在 ⇒ `true`，
  显式 `false` ⇒ `false`。**不能只用 `boolForKey`**：它对两者都返回 `false`，这正是反转能成立的关键。

### 1.3 接缝默认

四个 `*Shadow` 接口的 `nativeDecideEnabled()` 默认也从 `false` 反转为 `true`，与三端开关同口径；
平台实现仍覆盖该方法读各自开关。三端开关 + 接缝默认全部反转，`core` 逻辑默认真的走 Rust。

## 2. 默认开启下的前置条件（缺一不可）

默认值反转不等于「已经验证完毕」。生产发布前必须满足：

1. **native 库在场且同版**：`nativeDecisions` 只会在 native verdict 非 null 时增加。
   桥层缺库时 verdict 返回 null，即使开关默认开也全量 fail-closed 回 Kotlin —— 这时
   `decisionFallbacks` 增长、`nativeDecisions` 不增，不许当成「Rust 真的在跑」。
   桌面需 `TENON_LUCIOLA_NATIVE` 指向已验 checksum 的 cargo 产物，
   `libtenon_jni.dylib` 与 bindings 同版（`:desktopApp:verifyLuciolaNative` 这道门不许跳）。
2. **双跑 gate PASS**：跑闭环脚本，产出「可采信」结论：

   ```bash
   python3 tools/native-shadow-dualrun.py --native-lib <libtenon_jni.dylib>
   # 缺库 → SKIP「这不是通过」→ 结论「不得采信」；各门全绿才打印「可申请开开关」
   ```

   判据：各门 `nativeCalls >= spec.minNativeCalls`（当前 200）、每门 `diffs=0`、
   每门 `decisionDivergences=0`、schemaVersion 匹配。落盘 artifact 默认
   `build/native-shadow/native-shadow-snapshot.json`；也可单独判定：

   ```bash
   ./gradlew :nativeShadowClearGate
   ./gradlew :nativeShadowClearGate -PnativeShadowClear.requireArtifact=true  # 缺输入升为 FAIL
   ```

   真跑读数与反向注入见 `design/runtime-evidence/native-shadow-dualrun-automation.md`
   与 `design/runtime-evidence/native-shadow-clear-gate.md`。
   **这份「可采信」是安全前提证明，不是「Rust 已覆盖所有输入」的证明**。
3. **真机双跑观察期结束**：闭环脚本覆盖的是代表性输入，不等于穷尽。
   真机台账要由宿主在观察期结束时调 `NativeShadowLedger.snapshot()` 落盘并人工确认
   各门 `decisionDivergences=0`；这一步仍需人工执行（见上面两篇证据的「诚实边界」）。
4. **四门采信行为测试全绿**（本分支交付）：

   ```bash
   ./gradlew :core:jvmTest --tests '*CryptoShadowTest*' --tests '*CodecShadowTest*' \
     --tests '*SessionShadowTest*' --tests '*PersistShadowTest*' \
     --tests '*MobileAuthoritySwitchWiringTest*' --no-build-cache
   ./gradlew :core:iosSimulatorArm64Test --tests '*IosAuthoritySwitchWiringTest*' --no-build-cache
   ```

   每个 ShadowTest 都有四判据：一致 → `nativeDecisions++` 且返回值与 Kotlin 逐字节等价；
   Rust 分歧 → 不采信、`decisionDivergences++`、台账报红；显式关 → 回 Kotlin、
   `nativeDecisions` 不增；缺 native → 回 Kotlin 不崩。

## 3. 默认行为与显式关闭方式

默认无需任何配置：未设置 PROPERTY / ENV / UserDefaults 键即采信 Rust。
需要**临时调试回 Kotlin** 时显式置 `false`（不是 unset）—— unset 现在等于恢复默认开。

```bash
# JVM property 方式（单测 / 本地验证）
-Dtenon.crypto.nativeDecide=false -Dtenon.protocol.nativeDecide=false \
-Dtenon.session.nativeDecide=false -Dtenon.persist.nativeDecide=false

# ENV 方式（进程启动前注入）
TENON_CRYPTO_NATIVE_DECIDE=false TENON_PROTOCOL_NATIVE_DECIDE=false \
TENON_SESSION_NATIVE_DECIDE=false TENON_PERSIST_NATIVE_DECIDE=false <桌面启动命令>

# Android（adb 系统属性，开发机可临时设置）
adb shell setprop tenon.mobile.crypto.nativeDecide false   # 其它域同理

# iOS（UserDefaults，测试用 IosDecisionSwitch.setForTest 注入；真机调试由宿主写入对应键）
```

可**按门单独关闭**：只给某一门设 `false`，其它门仍默认采信。关闭后该门
`nativeDecisions` 停止增长、`decisionFallbacks` 增长，帧/字段语义不变。

## 4. 回滚命令（秒级，无需重新发版）

```bash
# 显式 false 即回滚（env 需在进程启动前注入；已启动进程需重启）
TENON_CRYPTO_NATIVE_DECIDE=false <桌面启动命令>
# property 方式：-Dtenon.crypto.nativeDecide=false
# Android：adb shell setprop tenon.mobile.<域>.nativeDecide false
# iOS：写入对应 UserDefaults 键为 false
```

**关键差异**：旧版「unset = 回滚」已失效——`unset` 现在恢复默认采信。回滚必须**显式写 `false`**。
不需要改代码、不需要刷基线、不需要动默认值语义。

## 5. 验证方法（nativeDecisions / stats）

- **逐门计数**：`CryptoShadowSupport.stats()` / `CodecShadowSupport.stats()` /
  `SessionShadowSupport.stats()` / `PersistShadowSupport.stats()` 都含
  `nativeCalls` / `fallbackCalls` / `nativeDecisions` / `decisionDivergences` /
  `decisionFallbacks`；`report()` 打印最新差异条目。默认开启且 native 在场的健康读数应满足：
  `nativeDecisions > 0`（真的采信了）、`decisionDivergences == 0`（没有分歧）、
  `fallbackCalls` 不异常增长（native 在场）。
- **聚合快照**：`NativeShadowLedger.snapshot()` 一次读出各门六项计数，结构见
  `design/runtime-evidence/native-shadow-clear-gate.md` §3.1；宿主导出后可直接喂
  `:nativeShadowClearGate` 判定。
- **行为不变**：每一门的正向测试都断言「采信 Rust 的返回值与 Kotlin 逐字节等价」，
  且沿用录制 golden / 生产入口（`Codec.decode`、`clampUtf8`、`escapeField`、
  `ArtifactVerification.verify` 等）；不存在「采信了但输出变了」却仍绿的可能。
- **默认值反转的专项证明与真实读数**见 `design/runtime-evidence/rust-authority-default-on.md`。

## 6. fail-closed 边界（默认值反转后不变）

这是安全底线，不因「默认采信」而放松。`decide()` 各门一致，顺序为：

1. 没装 shadow（hook 为 null）⇒ 回 Kotlin、`decisionFallbacks++`；
2. native verdict 为 null（缺 native / 抛错）⇒ 回 Kotlin、`fallbackCalls++`，**绝不拿空结果硬采信**；
3. 开关显式 `false` ⇒ 回 Kotlin、`decisionFallbacks++`；
4. Rust 与 Kotlin 分歧 ⇒ 回 Kotlin、`decisionDivergences++`、台账报红；
5. 只有以上全过（native 在场 + 开关采信 + 逐字节一致）才返回 Rust 值、`nativeDecisions++`。

反转只改第 3 步「未设置时算开还是关」，第 1/2/4/5 步一行未动。专门测试钉住
「默认 true + 缺 native → 回 Kotlin」「默认 true + 分歧 → 回 Kotlin」，见
`rust-authority-default-on.md`。

## 7. 诚实边界

- 默认值反转是**开发阶段决策**：当前不存在兼容性约束，目标是 core 逻辑全部用 Rust；
  生产发布前必须重新评估默认值，并重跑 §2 的全部前置与新真机双跑观察期。
- 双跑门禁只证明「这一份快照里各门分歧清零、样本达标、native 在场、schema 匹配」，
  **不证明穷尽，也不证明快照之外没有分歧**。
- 随机差分门禁（`cryptoRandomDiffGate` / `protocolRandomDiffGate` /
  `sessionRandomDiffGate` / `persistRandomDiffGate` 等）是采信的安全前提，
  不是穷尽证明；真机未验的部分仍需观察期。
- 默认值反转只动开关与接缝默认，**未改 `decide()` 逻辑 / 对拍门禁 / 录制夹具**；
  未删用例、未放宽断言、未刷基线。
