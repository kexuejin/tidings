# Android 侧 native 全链路 · 判据 2 前置增量 · 2026-11-22

> **归档注（3c-2 完整剥离）**：本文记录的 `libtenon_jni` 交叉编译 / 打包 / 校验链已在
> 3c-2 第三批整体删除（`scripts/build-android-jni.sh`、`tools/verify-android-jni-apk.py`、
> `app`/`androidApp` 的 native 打包任务、`jni-glue/`）。本文作为**历史读数**保留，叙述的事实
> 不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §7。

> 工作树 `refactor/ra-orch`，起点 HEAD `f963cc56`（桌面 native 打包已完成的那条）。
> 口径：**真跑读数 + 源码证据 + 诚实边界**，文字入库、截图不入库；
> 本机绝对路径只以 `<sdk>/<ndk>` 占位，个人路径不入库。

## 0. 结论（一句话）

`libtenon_jni.so` 现在能用一条命令从 Rust 源码交叉编译到 `app/src/androidMain/jniLibs/<abi>`，
两个 ABI（arm64-v8a / armeabi-v7a）各 11/11 crypto JNI 符号命中；`.so` 经 AGP 合并进
`:app` 的 native libs 与 `:androidApp` 的 debug 合并产物；进程启动时
`TenonNativeAutoLoader` 先让显式配置优先，无配置才 `System.loadLibrary("tenon_jni")`，
缺库则打 SKIP「NOT A PASS」并继续运行（fail-closed 回 Kotlin）。
**这是判据 2 在 Android 生效的必要前提，不是判据 2 本身**：权威切换开关仍默认 `false`，
Android 四个 shadow 的 `installPlatform*Shadow()` 仍装 `null`，本批一字未碰。

## 1. 改了什么 / 没改什么

| 维度 | 本批 | 位置 |
|---|---|---|
| 编译 | 新脚本 `scripts/build-android-jni.sh`（cargo-ndk，ABI/输出目录/profile 全参数化，无个人绝对路径） | 新增 |
| Android 构建前置 | `rquickjs-sys` 在 Android 上改用 `bindgen`（它只随包带桌面 C 绑定）；`libsqlite3-sys` 在 Android 上 `bundled`（NDK sysroot 无 `libsqlite3`） | `crates/plugins/Cargo.toml` / `crates/ui-data/Cargo.toml` 仅加 `[target.'cfg(target_os = "android")'.dependencies]` |
| 产物 | `app/src/androidMain/jniLibs/<abi>/libtenon_jni.so`，`.gitignore` 新增 `*.so` 与该目录规则（只增不删），0 个 `.so` 入库 | 新增规则 |
| 加载钩子 | `RelayApplication.onCreate()` → `TenonNativeAutoLoader.tryLoadJniLibs()`；四个 bridge 各加一个 `markLoadedFromJniLibs()`（**API 只加不改**） | `androidApp/.../RelayApplication.kt`、`core/src/jvmSharedMain/.../native/`、`.../crypto|protocol|session|persist/` |
| 依赖暴露 | `androidApp` 显式 `implementation(project(":core"))`（`composeApp`/`app` 对 `:core` 都是 implementation，不向外暴露） | `androidApp/build.gradle.kts` |
| 测试 | 新 `TenonNativeAutoLoaderTest`（6 条：显式优先 / 真系统属性 / loadLibrary 名 / 标记生效+反向验证 / 缺库 SKIP / 抛错 fail-closed） | `core/src/jvmTest/.../native/` |
| 权威切换代码 / 默认值 / 桌面 / iOS | **未碰** | — |

### 加载路径的三态（真跑见 §3）

1. **显式配置优先**：`TENON_RUST_LIB` / `tenon.rust.lib`（以及 persist 侧对应键）任一非空 ⇒
   不自动加载；bridge 自己的 `ensureInitialized()` 在首次调用时仍按显式路径 `System.load(path)`。
   这是测试注入口，优先级最高。
2. **无配置 + 加载成功**：`System.loadLibrary("tenon_jni")` 由 Android 按设备 ABI 在 nativeLibraryDir
   （APK 的 jniLibs）里找 `libtenon_jni.so`；成功后中央加载器调用一次 `markAllBridgesReady()`，
   四个 bridge 从 unavailable 翻为 ready。**只把库映射进进程一次**：JNI 符号按
   `Java_<包名>_<类名>_<方法名>` 解析，与库名无关，四个 bridge 不需要各自重复 load。
3. **缺库 / ABI 不匹配 / 符号不对 / 加载器抛错**：SKIP，打印 `NOT A PASS`，bridge 保持
   unavailable，生产 fail-closed 回 Kotlin；**不崩、不冒充通过**。

## 2. 编译：一条命令，两个 ABI

```
$ ./scripts/build-android-jni.sh
==> crate=tenon-jni profile=release jniLibs=<worktree>/app/src/androidMain/jniLibs
==> targets=aarch64-linux-android,armv7-linux-androideabi
==> [build] aarch64-linux-android -> arm64-v8a/libtenon_jni.so
    OK .../jniLibs/arm64-v8a/libtenon_jni.so (4192488 B)
==> [build] armv7-linux-androideabi -> armeabi-v7a/libtenon_jni.so
    OK .../jniLibs/armeabi-v7a/libtenon_jni.so (2485412 B)
==> done.
EXIT=0
```

参数化入口（同一脚本，无副本）：
`TENON_ANDROID_ABIS`（默认 `aarch64-linux-android,armv7-linux-androideabi`，也接受 ABI 名）、
`TENON_ANDROID_PROFILE`（默认 release）、`TENON_ANDROID_JNILIBS`（默认仓库相对
`app/src/androidMain/jniLibs`）、`TENON_JNI_CRATE` / `TENON_JNI_LIB_NAME`。
`ANDROID_HOME` / `ANDROID_NDK_HOME` 从 env 读取，缺了在入口就大声报错，
**不塞个人路径当兜底**（AGENTS §2.7-2）。

真跑遇到的两个前置障碍（都已修，都是 Android 交叉编译专有，桌面端零影响）：

| 现象 | 根因 | 修法 |
|---|---|---|
| `couldn't find file .../rquickjs-sys-0.9.0/src/bindings/aarch64-linux-android.rs` | rquickjs-sys 0.9 只随包带桌面预生成 C 绑定 | Android 目标开 `rquickjs/bindgen`；脚本把 NDK sysroot 经 `BINDGEN_EXTRA_CLANG_ARGS --target=<triple> --sysroot=<ndk>/.../sysroot` 喂给 bindgen（32 位 armv7 尤其需要，否则布局错） |
| `ld.lld: error: unable to find library -lsqlite3` | NDK sysroot 没有 libsqlite3；生产侧 sqlite 只经 `tenon-ui-data` 引入（persist 的 bundled 只在 dev-dependencies） | Android 目标给 `libsqlite3-sys` 开 `bundled`，把 vendored SQLite 编进 .so |

工具链读数：`cargo-ndk 4.1.2`；NDK 26.0.10792818 / 26.3.11579264 / 27.0.12077973；
`rustup target list --installed` 含 `aarch64-linux-android` 与 `armv7-linux-androideabi`。

## 3. 符号：库名与 JNI 包名各自独立，已核实能解析

库名只决定 `System.loadLibrary` 找哪个文件（`libtenon_jni.so` ← `[lib] name = "tenon_jni"`）；
符号解析用的是**声明 external 方法的 Kotlin 类的全限定名**，不是库名。
真跑 `nm -gU` 在两个 ABI 上都是 **11/11**：

```
$ file app/src/androidMain/jniLibs/arm64-v8a/libtenon_jni.so
ELF 64-bit LSB shared object, ARM aarch64, dynamically linked, not stripped
$ nm -gU <.so> | grep -c Java_com_kapp_tenon_core_crypto_CryptoNative_
11
```

映射逐条对上（`CryptoNative` 的 Kotlin 包 = `com.kapp.tenon.core.crypto`）：

| Kotlin 声明 | ELF 导出符号 |
|---|---|
| `CryptoNative.sha256Hex` | `Java_com_kapp_tenon_core_crypto_CryptoNative_sha256Hex` |
| `...hmacSha256Hex` / `pbkdf2HmacSha256Hex` | 同名后缀 |
| `...aes256GcmSealHex` / `aes256GcmOpenHex` | 同名后缀 |
| `...isSha256Hex` / `tlsPinOfSpki` / `tlsPinParse` / `tlsPinMatches` / `artifactVerify` / `qrEncode` | 同名后缀 |

期望符号**不是另抄一份常量**：`tools/verify-tenon-jni-native.py` 从
`CryptoRustBridge.kt` 的 `CryptoNative` 里 `@JvmName` 逐条投影，Kotlin 多声明一条而 .so
没跟上就判红。两个 ABI 的读数：

| ABI | 大小 | sha256 | 符号 |
|---|---|---|---|
| arm64-v8a | 4,192,488 B | `c3012b39a3a2f7e3352d7e240ab9f218589f06c81269db0e0d4d13e66dd14f1a` | 11/11 PASS |
| armeabi-v7a | 2,485,412 B | `8c9d8eadea21f237fd50fc1bb78c3e671c4621b092586b08268325bdf8e3fcbd` | 11/11 PASS |

```
$ python3 tools/verify-tenon-jni-native.py --lib <.so>
[tenon-jni] bindings 声明 11 个 crypto JNI 符号
[tenon-jni] 符号校验 11/11 命中（nm 形态：nm -gU）—— PASS
EXIT=0
```
证据写入 `build/android-jni-native/<abi>-sha256.txt`（构建产物目录，不入库）。

## 4. 产物进包：AGP 合并链真跑

```
$ ./gradlew :app:mergeAndroidMainJniLibFolders :app:mergeAndroidMainNativeLibs \
      :androidApp:mergeDebugNativeLibs --rerun-tasks
BUILD SUCCESSFUL in 5s
```
合并后的 `.so` 实际出现位置：

```
app/build/intermediates/merged_native_libs/androidMain/mergeAndroidMainNativeLibs/out/lib/arm64-v8a/libtenon_jni.so
app/build/intermediates/merged_jni_libs/androidMain/mergeAndroidMainJniLibFolders/out/arm64-v8a/libtenon_jni.so
app/build/intermediates/library_and_local_jars_jni/androidMain/copyAndroidMainJniLibsProjectOnly/jni/arm64-v8a/libtenon_jni.so
androidApp/build/intermediates/merged_native_libs/debug/mergeDebugNativeLibs/out/lib/arm64-v8a/libtenon_jni.so
```

再真跑整包（同时证明新加的 Kotlin 启动钩子能编译）：

```
$ ./gradlew :androidApp:assembleDebug
BUILD SUCCESSFUL in 36s
$ unzip -l androidApp/build/outputs/apk/debug/androidApp-debug.apk | grep libtenon_jni
  4192488  lib/arm64-v8a/libtenon_jni.so
  2485412  lib/armeabi-v7a/libtenon_jni.so
```
APK 内两个 ABI 的字节数与 §2 编译产物逐一相等（86 MB 包，sha
`23d0a895ed60a2daabaeee746f2c121f87c9478d07aacd935a5631c21f41bbb5`）。
结论：AGP 9.4.1 的 `com.android.kotlin.multiplatform.library` 默认就把 `src/androidMain/jniLibs`
当作 native 库源集，**无需再写 sourceSets**；`:app` 的库产物再被 `:androidApp` 的
`mergeDebugNativeLibs` 收进 APK，`System.loadLibrary` 在真机上能按 ABI 找到它。

## 5. 加载三路径：jvmTest 真跑

```
$ ./gradlew :core:jvmTest --tests "com.kapp.tenon.core.native.TenonNativeAutoLoaderTest"
BUILD SUCCESSFUL
```
测试报告 `core/build/test-results/jvmTest/TEST-...TenonNativeAutoLoaderTest.xml`：`tests=6 failures=0`。

| 用例 | 断言 |
|---|---|
| `explicitConfigWinsAndDoesNotAttemptJniLibs` | 显式配置存在 ⇒ load 调用 0 次、bridge 不被标记 |
| `realSystemPropertyIsRecognizedAsExplicitConfig` | 真 `tenon.rust.lib` 属性被识别为显式配置 |
| `missingConfigLoadsTenonJniAndMarksBridgesReady` | 无配置 ⇒ 传给 loader 的名字必须恰是 `tenon_jni`，成功后标记回调触发 1 次 |
| `markingBridgesActuallyMakesThemAvailable` | 四个 bridge 各自 mark 后 `nativeAvailable()==true`，reset 后回 false（反向验证） |
| `missingLibraryIsSkipWithNotAPassAndNoCrash` | load=false ⇒ SKIP、日志含 `NOT A PASS`、bridge 不标记 |
| `throwingLoaderIsFailClosedSkip` | loader 抛 `LinkageError` ⇒ SKIP 不崩、不标记 |

## 6. 回归验证

- `crates/`: `cargo test --workspace` → **147 passed / 0 failed**。
- AGENTS §1 的门禁全集（含各 SelfTest / parity）：`BUILD SUCCESSFUL in 2m 29s`，0 FAILED。
- `python3 tools/unused-imports.py --check` → OK；`python3 tools/check-design-palette.py --css-vars` → OK。
- 权威切换测试（Crypto/Codec/Session/Persist 的 `AuthorityTest` / Cutover 测试）在
  `:core:jvmTest` 全量里照常跑，未改一行断言、未刷任何基线。
- 八模块测试全量（`--continue --max-workers=1`）：`:core:jvmTest` 1181 条 / 11 失败、
  `:desktopApp:test` 389 条 / 1 失败，其余六个模块全过。两处失败均为预存环境问题，
  反向核实如下，**不是本批引入**：

  | 失败 | 根因 | 核实 |
  |---|---|---|
  | `:core:jvmTest` 的 `DeviceTrustPolicyStoreTest`(4) / `SecretlessPairingAdmissionTest`(6) | 本机未设 `TENON_LUCIOLA_NATIVE`，JNA `NativeLibrary.java:325` 初始化失败；这些用例没调 `LuciolaNativeGuard.assumeAvailable()`，是既有守卫覆盖缺口 | 设上 0.11.0 macos dylib 目录后重跑这三类 → **BUILD SUCCESSFUL in 9s，0 失败** |
  | `:core:jvmTest` 的 `LinkK1Test.thePhoneOpensALinkAndTheHostDownlinksTextOverIt` | 同上重跑后通过，属异步用例在全量串行下的偶发读数 | 同上重跑 0 失败 |
  | `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` | 起点 HEAD `f963cc56` 原样失败（见 `design/runtime-evidence/desktop-jni-native-packaging.md` §4），与本批无关 | 本批 0 行改动其守卫 |

## 7. 诚实边界

- **这不是判据 2 本身**：权威切换开关 `nativeDecideEnabled()` 仍默认 `false`；Android 侧四个
  `installPlatform*Shadow()` 仍 `install(null)`（生产仍 100% Kotlin）。本批只让「库存在且能加载」
  这条前提成立，不装 shadow、不翻开关——那是明确禁止触碰的权威切换代码。
- **真机未验**：没有安装 APK、没有在设备上执行 `System.loadLibrary` 或查 `nativeLibraryDir`；
  §4 证明了合并产物与 APK 里都有 `.so`，不等于「装到手机上一定能加载」。ABI 匹配与符号解析由
  `file` / `nm` 静态证明，动态加载路径尚待真机确认。
- **iOS 未做**：本轮只 Android；iOS 的 framework / shadow 安装零改动。
- **脚本前置依赖外部工具链**：`cargo-ndk`、NDK、两个 rust target、以及 bindgen 需要的
  libclang（本机 Xcode 提供）。缺任一项时脚本在入口或编译期大声报错，不静默降级。
- **`.so` 不入库**：`.gitignore` 只增两行，两个 `.so` 均被 `git check-ignore` 命中，
  `git ls-files | grep '\.so$'` 计数为 0；`build/android-jni-native/*-sha256.txt` 是构建产物目录，也不入库。
- **预存缺陷（不是本批引入、本批未修、不放宽守卫）**：见 §6 的三条核实——本机缺
  `TENON_LUCIOLA_NATIVE` 导致的 11 条 `:core:jvmTest` 失败，以及起点 HEAD 就红的
  `LuciolaNativeDirResolutionTest`。本批没有改任何断言、守卫或基线；设上 luciola native 后
  前三类测试 0 失败，证明与本批的 Android native 链路无关。

## 8. 复现

```bash
# 一条命令产出两个 ABI 的 .so + 各 ABI 11 符号校验
./scripts/build-android-jni.sh

# 只编 arm64
TENON_ANDROID_ABIS=aarch64-linux-android ./scripts/build-android-jni.sh

# 验产物进包
./gradlew :app:mergeAndroidMainNativeLibs :androidApp:mergeDebugNativeLibs --rerun-tasks

# 加载三路径
./gradlew :core:jvmTest --tests "com.kapp.tenon.core.native.TenonNativeAutoLoaderTest"

# 独立符号校验（严格版）
python3 tools/verify-tenon-jni-native.py --lib app/src/androidMain/jniLibs/arm64-v8a/libtenon_jni.so \
    --require-artifact
```
