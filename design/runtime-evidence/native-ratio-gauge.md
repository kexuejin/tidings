# task-62 · native 执行占比量具（完成定义判据 4）

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/ra-orch`，工作树基线 `fdaa14ea`。
> 依据：`CORE-CONSOLIDATION-ROADMAP.md` §5 判据 4 与其「锚点（防目标偷换）」、
> AGENTS §2.7-3（缺输入 = 没验到）、§4（反向验证）、刚立的 `protocol-parity-gate.md`。
> 证据口径：文字入库、截图不入库。

## 0. 结论

判据 4 现在**可测量**：core 侧新增 `NativeExecutionRatioGauge`，真读
`ProtocolRustBridge` + `SessionRustBridge` 的计数，输出
`nativeCalls / (nativeCalls + fallbackCalls)`，并给出三态判定。

- 真跑读数：native 可用时 `ratio=1.0`（40 次 native、0 次 fallback、0 错误）；
  反向注入 native 不可用后 `ratio=0.0`（0 次 native、40 次 fallback），状态从 OK 翻为 SKIP。
- 量具能区分**没验到**与**验坏了**：没库 → SKIP 并明示 NOT_A_PASS，绝不判过；
  对拍判结果不一致（`parityOk=false`）或 native 调用报错 → ERROR 拦。
- 只加观测 API，`Codec` / 会话逻辑与所有断言一字未改；对生产没有兼容性后果。

## 1. 量具口径（判据不是「没有 ART」）

判据 4 的原文是「Android 上 core 逻辑跑在 native，不在 ART」，路线图锚点写明：
**Android 的 ART 运行时永远在（平台事实）**，排除的是「core 逻辑跑在 ART 上」，
不是「ART 运行时存在」。把「没有 ART」当判据就是永远红的假目标。

因此本量具只量**执行占比**：

```
native ratio = nativeCalls / (nativeCalls + fallbackCalls)
```

- `nativeErrors` **不进分母**（它另有 ERROR 语义），这点和既有 `fallbackRate()`
  的分母 `nativeCalls + nativeErrors + fallbackCalls` 有意不同。
- 零样本时 `ratio = null`，不编造 `0.0`。既有 `fallbackRate()` 零样本回 `1.0`，
  那是「100% 回退」的语义，直接拿它当判据 4 会造成假红/假绿，所以另立口径。
- 三态：
  - `SKIP`：native 库未加载、或没有任何 native 执行样本 —— **没验到**，
    detail 串含 `not a pass`。0% 占比是事实，但它证明的是「没测」，不是「测出坏结果」。
  - `ERROR`：native 已加载但调用报错，或外部对拍判结果不一致 —— **验坏了**，拦。
  - `OK`：native 已加载、有 native 调用、零错误且对拍未判坏 —— 占比可计算。
- 结果不一致的权威判定在 `protocolParityGate`；本量具不重复实现它，调用方
  显式喂入 `parityOk=false` 才把「不一致」升为 ERROR，绝不自己猜。

native 库路径**只从显式配置取**：`TENON_RUST_LIB` 环境变量 / `tenon.rust.lib`
系统属性，沿用两条桥既有的 `loadFrom` / `ensureInitialized` 机制；没有写死任何个人路径。
`:core:jvmTest` 新增把 `-Dtenon.rust.lib` 转发给测试 worker（与 `:orchestration` 同口径）。

## 2. 真实读数（命令原文）

### 2.1 native 可用 + 反向注入（`-Dtenon.rust.lib=<仓库内 crate 构建的 cdylib>`）

用仓库内 `crates/` workspace 的 `cargo build -p tenon-jni --release` 产出真实 cdylib
（JNI 符号 `Java_com_kapp_tenon_core_protocol_*` / `Java_com_kapp_tenon_core_session_*`
由 `nm` 核对存在），只在本机测试进程里 `System.load`，不入库、不写死路径：

```
$ LIB="$PWD/crates/target/release/libtenon_jni.dylib"
$ ./gradlew :core:jvmTest --tests com.kapp.tenon.core.nativeexec.NativeExecutionRatioGaugeTest \
      -Dtenon.rust.lib="$LIB" --console=plain --max-workers=1
BUILD SUCCESSFUL in 1s
```

测试进程实际打印：

```
[GAUGE-NATIVE]      status=OK   ratio=1.0 stats={nativeCalls=40,nativeErrors=0,fallbackCalls=0}
[GAUGE-REVERSE]     status=SKIP ratio=0.0 stats={nativeCalls=0, nativeErrors=0,fallbackCalls=40}
[GAUGE-UNAVAILABLE] status=SKIP ratio=0.0 stats={nativeCalls=0, nativeErrors=0,fallbackCalls=20}
```

- `GAUGE-NATIVE`：每条桥各 20 次调用（`isKnownAckKind` / `clampGroupText`），
  全部走 native，占比 1.0。
- `GAUGE-REVERSE`（**反向注入**）：`forceUnavailableForTest()` 让两条桥不可用后再跑
  同样 20 轮 —— native 调用归零、fallback 涨到 40、占比掉到 0.0、状态翻成 SKIP。
  **量具能区分对错**，不是永远为真。
- `GAUGE-UNAVAILABLE`：坏路径加载（`/nonexistent/...`）后跑 10 轮 —— 20 次全 fallback、
  SKIP、不判过。

纯函数合成输入的口径验证（不依赖真库）：8 native / 2 fallback ⇒ `ratio=0.8`、OK；
额外 3 次 `nativeErrors` 时 ratio 仍是 `0.8`（证明错误不进分母）但状态 ERROR；
全 fallback ⇒ `ratio=0.0`、SKIP、detail 含 `not a pass`；零样本 ⇒ `ratio=null`、SKIP；
`parityOk=false` ⇒ ERROR 拦。

### 2.2 默认环境（未配置 native 库）不破坏既有测试

```
$ ./gradlew :core:jvmTest --console=plain --max-workers=1
1108 tests completed, 10 failed, 34 skipped
BUILD FAILED in 37s
```

- 新增量具测试 5 条全部通过；未配置库时如实打印
  `[GAUGE-NATIVE] 没验到：未配置 tenon.rust.lib，native 可用分支如实 SKIP，不冒充通过`。
- `ProtocolParityOracleTest`（1/0 失败）与 `CodecShadowTest`（3/0 失败）逐条核对通过，无回退。
- 10 条失败逐条核对是**本机缺 luciola native** 的环境性失败
  （`DeviceTrustPolicyStoreTest` 4 条、`SecretlessPairingAdmissionTest` 6 条，
  日志里 `UnsatisfiedLinkError` / `NoClassDefFoundError` /
  `Unable to load library 'luciola_uniffi'`），与 `protocol-parity-gate.md` §2 记录的
  既有 10 条同成因、同数量，不是本任务引入。**不冒充全绿。**
- 用例总数 1108 而非旧证据的 1106：本任务 +5，之间的死代码删除提交删掉过空壳用例，
  净 +2；失败数保持 10。

### 2.3 门禁

```
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :commonJvmApiGate :envDependentTestGate :protocolParityGate \
          --continue --max-workers=1
BUILD SUCCESSFUL in 18s
python3 tools/unused-imports.py --check
OK：没有未使用的 import。
```

其中 `commonJvmApiGate` / `cjkLiteralGate` / `constructionTraceGate` 覆盖新文件所在的
`core/src/jvmSharedMain`；生产代码没有新增硬编码中文或日期/路径/行号注释。

## 3. 诚实边界（没验到 ≠ 通过）

1. **这是占比，不是 ART 有无**。读数说的是「经这两条 JNI 桥的调用有多大比例落在 native」，
   不是「Android 上没有 ART」——ART 是平台事实，永远在。判据 4 不能被读成运行时不存在。
2. **缺 native 是 SKIP 不是通过**。未配置库/库加载失败/零样本时状态是 SKIP，
   `passed=false`，detail 明示 `not a pass`；绝不把 0% 或空样本包装成「判据达成」。
3. **只覆盖有 JNI 接缝的两条桥**：`ProtocolRustBridge`（编解码判定）与
   `SessionRustBridge`（文本钳制 / 状态迁移）。传输、存储、加密、会话编排等 core 逻辑
   目前没有对应的 JNI 转发接缝，**不在本量具口径内**。`ratio=1.0` 只说明这两条桥上的
   调用全走了 native，不等于「所有 core 逻辑都跑在 native」——那是判据 3 的迁移进度问题。
4. **结果一致性由 `protocolParityGate` 单独守**。本量具只在被显式喂入 `parityOk=false`
   时才把「不一致」升为 ERROR；它自己不做 Kotlin/native 输出对拍，也不重复那份判据。
5. **本机桌面 JVM，不是 Android 真机**。native 库是仓库内 crate 本地构建、测试进程内加载；
   Android 运行时路径未在设备上量到。移动端缺库时机制上静默回退 Kotlin（安全），
   但运行占比未实机测。
6. **只加观测，不改行为**：两条桥各加一个 `nativeAvailable()`，新增一个聚合对象与测试，
   `:core:jvmTest` 新增一条系统属性转发。没有改任何断言、Codec 语义、golden vectors 或帧预算。

## 4. 交付与提交

- 生产：`core/src/jvmSharedMain/kotlin/com/kapp/tenon/core/nativeexec/NativeExecutionRatioGauge.kt`
  与 `ProtocolNative.kt` / `SessionNative.kt` 各一个 `nativeAvailable()`；
  `core/build.gradle.kts` 转发 `tenon.rust.lib`。
- 测试：`core/src/jvmTest/kotlin/com/kapp/tenon/core/nativeexec/NativeExecutionRatioGaugeTest.kt`（5 条）。
- 证据：本文。
