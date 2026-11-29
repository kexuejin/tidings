# 桌面发布包含入并校验带符号的 libtenon_jni · 2026-11-22

> **归档注（3c-2 完整剥离）**：本文记录的 `copyTenonJniNative` / `verifyTenonJniNative` /
> `verifyPackagedTenonJniNative` 任务与 `tools/verify-tenon-jni-native.py` 已在 3c-2 第三批
> 整体删除。luciola 那条链（`copyLuciolaNative` / `verifyLuciolaNative`）未动、仍为上游门。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §7。

> 工作树 `refactor/ra-orch`，本批起点 HEAD `01a2b572`（`git status` 干净）。
> 本文是**真跑读数 + 源码证据 + 反向验证**，不是设计意图；口径：文字入库、截图不入库。
> 本机绝对路径一律以 `<cargo-target/release>` 等占位表示，个人路径不入库。

## 0. 结论（一句话）

`libtenon_jni.dylib` 现在能按显式配置进入 `resources/common/native` 并被打进桌面
`.app`，打包前后各验一次 crypto JNI 符号集与 sha256；真跑 `createDistributable` 成功，
包内 11/11 符号命中、sha256 与 staged 一致，原有 luciola 校验仍 **85 checked / 0 mismatch**。
**这是判据 2 生效的必要前提，不是判据 2 本身**：权威切换开关仍默认 `false`，运行时加载
仍只认显式 `TENON_RUST_LIB` / `tenon.rust.lib`，本批未碰。缺库默认 `SKIP` 并打印
「这不是通过」，CI 可用 `-PtenonJniNative.requireArtifact=true` 升为 `FAIL`。

## 1. 改了什么 / 没改什么

| 维度 | 本批 | 位置 |
|---|---|---|
| 库来源 | 显式 `-PtenonJniNativeDir` / env `TENON_JNI_NATIVE` → 仓库相对约定目录 `desktopApp/native/tenon-jni` → 找不到 `SKIP` | `desktopApp/build.gradle.kts` `desktopTenonJniNativeDir()` |
| 复制 | 新任务 `copyTenonJniNative`；include `libtenon_jni.{dylib,so,dll}`（+ Windows 别名 `tenon_jni.dll`），源=目标时跳过自复制 | 同上 |
| 校验 | 新任务 `verifyTenonJniNative` + 打包后 `verifyPackagedTenonJniNative`；`tools/verify-tenon-jni-native.py` 做符号/大小/sha | 同上 + 新工具 |
| 打包依赖 | `createDistributable` / `prepareAppResources` / `package*` 依赖新复制+校验；`createDistributable` finalizedBy 包后校验 | 同上 |
| luciola 那条链 | **零改动**：`copyLuciolaNative` / `verifyLuciolaNative` / `verifyPackagedLuciolaNative` 只有原来的 192 行新增、0 行删除/修改 | `git diff -U0` 只有一个 `@@ -658,0 +659,197 @@` 新增块 |
| 权威切换代码 / 开关默认值 | **未碰** | — |
| Android / iOS 打包 | **未做** | — |

`copyTenonJniNative` 故意是普通任务而不是 `Copy`：它与 `copyLuciolaNative` 共用输出目录
`resources/common/native`；若也声明该目录为 output，Gradle 9.8 的隐式依赖校验会咬住
「把它声明为 input 的 `verifyLuciolaNative`」（真跑过一次，报 `Property has implicit
dependency`）。普通任务不声明 output，两侧都干净，无需改 luciola 一行。

## 2. 真跑读数

### 2.1 校验器本体（独立调用，退出码 0=PASS / 1=FAIL / 2=SKIP）

```
$ python3 tools/verify-tenon-jni-native.py --lib <cargo-target/release>/libtenon_jni.dylib
[tenon-jni] 库=libtenon_jni.dylib 大小=2974688 B sha256=2b4650d505730deea62cae7f7626ced92afed5950b3cebcd941edcfff9bcea89
[tenon-jni] bindings 声明 11 个 crypto JNI 符号
[tenon-jni] 符号校验 11/11 命中（nm 形态：nm -gU）—— PASS
EXIT=0
```

反向验证（每条都按预期变色）：

| 输入 | 结果 | 读数 |
|---|---|---|
| 仓库内旧库 `crates/target/release` | **FAIL=1** | 2,851,552 B / sha `1b1673fc…`；缺 11/11 个 crypto 符号（旧构建，只有 75 个别的 `Java_` 符号）。自动扫 cargo target 会把坏库静默打进包，故约定目录不取它 |
| 无库 | **SKIP=2** | `SKIP：没有找到 libtenon_jni … 这不是通过 —— 库没验到` |
| 无库 + `--require-artifact` | **FAIL=1** | `FAIL：没有找到 libtenon_jni —— 已要求 --require-artifact，缺库不放行` |
| 无 `nm`（受限 PATH 模拟） | **PASS-EXISTENCE-ONLY=0** | `符号校验待 CI：本机没有 nm，只验了存在性 / 大小 / sha256 —— 这不是完整的符号校验` |
| 无 `nm` + `--require-artifact` | **FAIL=1** | CI 必须真验符号，不允许降级冒充 |

### 2.2 Gradle 默认（不给路径）：SKIP，不是通过、也不是失败

```
$ env -u TENON_JNI_NATIVE ./gradlew :desktopApp:verifyTenonJniNative \
      :desktopApp:verifyPackagedTenonJniNative --console=plain --rerun-tasks
> Task :desktopApp:copyTenonJniNative SKIPPED
[tenon-jni] SKIP copy：没解析到 libtenon_jni … 这不是通过 —— 库没有进包；补法：TENON_JNI_NATIVE=<带符号库所在目录> 或 -PtenonJniNativeDir=<目录>（也可直接指库文件）。
> Task :desktopApp:verifyTenonJniNative SKIPPED
[tenon-jni] SKIP：resources/common/native 没有 libtenon_jni … 这不是通过 —— 符号与 sha256 都没验。
> Task :desktopApp:verifyPackagedTenonJniNative SKIPPED
[tenon-jni] SKIP（打包后）：staged 与 .app 都没有 libtenon_jni —— 没验到。这不是通过。
BUILD SUCCESSFUL in 900ms
```

### 2.3 显式给路径（目录形态与文件形态都验过）

```
$ TENON_JNI_NATIVE=<cargo-target/release> ./gradlew :desktopApp:copyTenonJniNative \
      :desktopApp:verifyTenonJniNative --rerun-tasks
> Task :desktopApp:copyTenonJniNative
> Task :desktopApp:verifyTenonJniNative
[tenon-jni] 库=libtenon_jni.dylib 大小=2974688 B sha256=2b4650d505730deea62cae7f7626ced92afed5950b3cebcd941edcfff9bcea89
[tenon-jni] 符号校验 11/11 命中（nm -gU）—— PASS
BUILD SUCCESSFUL
```

产物落在 `desktopApp/resources/common/native/libtenon_jni.dylib`，sha 与源库一致；
sha256 证据写入 `desktopApp/build/tenon-jni-native/sha256.txt`（`status=PASS` /
`bytes=2974688` / `symbol-check=PASS` / `expected-symbols=11`）。

文件形态（`-PtenonJniNativeDir=<cargo-target/release>/libtenon_jni.dylib`）配
`-PtenonJniNative.requireArtifact=true` 同样 PASS。

### 2.4 严格模式（CI 升为失败）

把 staged 库临时移走后（验证完即原样恢复）：

```
$ env -u TENON_JNI_NATIVE ./gradlew :desktopApp:verifyTenonJniNative \
      -PtenonJniNative.requireArtifact=true --rerun-tasks
[tenon-jni] FAIL：缺库且 -PtenonJniNative.requireArtifact=true —— 不放行。
[tenon-jni] FAIL：没有找到 libtenon_jni —— 已要求 --require-artifact，缺库不放行。 …
> Process 'command 'python3'' finished with non-zero exit value 1
BUILD FAILED
```

### 2.5 真跑打包（本机允许）

```
$ TENON_JNI_NATIVE=<cargo-target/release> ./gradlew :desktopApp:createDistributable \
      --console=plain --rerun-tasks
BUILD SUCCESSFUL in 1m 25s
44 actionable tasks: 44 executed
```

产物 `desktopApp/build/compose/binaries/main/app/Tenon.app/Contents/app/resources/native/`：

```
-rwxr-xr-x  libluciola_uniffi.dylib  6739168 B  sha 5b307a66e2c2e3ce60ef81e02aa4aad6437f56c4ac6ba4344cc8480279432e41
-rwxr-xr-x  libtenon_jni.dylib       2974688 B  sha 2b4650d505730deea62cae7f7626ced92afed5950b3cebcd941edcfff9bcea89
```

包内 tenon 库 `nm -gU | grep -c core_crypto_CryptoNative_` = **11**；sha 与 staged 一致
（这一份 jpackage 没有改写字节；luciola 那份历史上会被重签名改字节，所以两边都各自验）。
两个包后校验任务都跑过：`verifyPackagedTenonJniNative` 11/11 PASS、sha 证据写入
`packaged-sha256.txt`；`verifyPackagedLuciolaNative` 仍 **checksums: 85 checked, 0 mismatch**，
`VERDICT= MATCH (contract version 29)` —— 原行为不回退。

### 2.6 门禁

AGENTS §1 的 34 条门禁（含各 SelfTest 与 parity）一次全跑：
`BUILD SUCCESSFUL in 1m 12s`，78 tasks / **0 FAILED**；默认态下
`copyTenonJniNative` SKIP 不影响门禁。`python3 tools/unused-imports.py --check` 与
`python3 tools/check-design-palette.py --css-vars` 均 OK。

## 3. 与 bindings 版本对齐的口径

- **期望符号只有一个事实来源**：`tools/verify-tenon-jni-native.py` 从
  `core/src/jvmSharedMain/kotlin/com/kapp/tenon/core/crypto/CryptoRustBridge.kt` 的
  `internal object CryptoNative` 里逐条读 `@JvmName`，投影成
  `Java_com_kapp_tenon_core_crypto_CryptoNative_<name>`（当前 11 条）。不是另抄一份常量：
  Kotlin 多声明一条而 dylib 没跟上 ⇒ 判红；少声明一条 ⇒ 期望随之收缩。
- **sha256 是追溯，不是版本 pin**：tenon-jni 与 core 同源构建，不像 luciola 有
  UniFFI checksum manifest；sha 只证明「验的就是这一份二进制」，并在 staged / packaged
  两处各留一份读数。**逐字节行为对拍**属于 `cryptoParityGate` / `protocolParityGate` /
  `qrParityGate` / `validationParityGate`，那些门禁缺 native 默认 SKIP —— 所以本批
  「让库进包并可校验」是它们真正生效的前提，不能替代它们。
- 本机 `nm` 可用（`nm -gU`，Mach-O 前导下划线剥掉）；无 `nm` 时降级为存在性+大小+sha，
  明确打印「符号校验待 CI」，严格模式判红。

## 4. 诚实边界

- **开关仍默认 `false`**：`Crypto` / `Codec` / `Session` / `Persist` 的一致分支采信逻辑本批
  一字未改；生产默认仍 fail-closed 回 Kotlin。
- **运行时加载未接**：桌面进程仍只按显式 `TENON_RUST_LIB` / `tenon.rust.lib` 加载 JNI；
  本批只保证库在发布包里且可校验，不等于「装完就走 Rust」。这是判据 2 生效的另一前提。
- **iOS / Android 打包未做**，**真机未验**（没有安装、没有跑 native 调用链）。
- 本机之外的平台库只做了 include 名与工具侧的跨平台分支（`nm -g/--defined-only`），
  未在 Linux / Windows 实跑。
- 预存缺陷（**不是本批引入、本批未修、不放宽守卫**）：
  `:desktopApp:test` 中 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  在起点 HEAD `01a2b572` 原样失败（只 stash 本批 build.gradle.kts 后重跑同一条用例，
  仍是 1/5 失败；报错指向 HEAD 第 352 行 `luciolaVersion` 里那个非关键的 resolve 调用）。
  本批没有改任何守卫、没有刷基线；389 条用例里仅此 1 条红，且红因与起点一致。

## 5. 复现

```bash
# 默认（缺库）：三条 SKIP + 「这不是通过」
./gradlew :desktopApp:verifyTenonJniNative :desktopApp:verifyPackagedTenonJniNative

# 显式给库：复制 + 符号/sha 校验
TENON_JNI_NATIVE=<cargo-target/release> ./gradlew :desktopApp:copyTenonJniNative \
  :desktopApp:verifyTenonJniNative

# 真打包 + 包后双校验
TENON_JNI_NATIVE=<cargo-target/release> ./gradlew :desktopApp:createDistributable

# CI 严格模式（缺库不放行）
TENON_JNI_NATIVE=<cargo-target/release> ./gradlew :desktopApp:verifyTenonJniNative \
  -PtenonJniNative.requireArtifact=true
```
