# Android 侧 libtenon_jni.so 接入生产 APK 构建 · 2026-11-22

> **归档注（3c-2 完整剥离）**：本文记录的 `:app:buildTenonJniAndroid` 任务、
> `scripts/build-android-jni.sh`、`tools/verify-android-jni-apk.py` 与 release lane 的
> `-PtenonJniAndroid.requireArtifact` 步骤已在 3c-2 第三批整体删除。本文作为**历史读数**保留，
> 叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §7。

> 工作树 `refactor/ra-orch`，起点 HEAD `af238e4d`。口径：**真跑读数 + 构建链改动 + 诚实边界**，
> 文字入库、截图不入库；本机绝对路径只以 `<worktree>` / `<sdk>` / `<ndk>` / `<main-disk>` 占位，
> 个人路径不入库。本轮只接「库进 APK」这条构建链，**不切权威、不开开关、不装 shadow**。

## 0. 结论（一句话）

`scripts/build-android-jni.sh` 现在是 `assembleDebug` / `assembleRelease` / `bundleRelease`
的**前置任务**：Gradle 在 AGP 第一次快照 jniLibs 之前就编出 `.so`，AGP 再按默认规则把库模块的
`androidMain/jniLibs` 合并进 APK。本机真跑：两个 ABI 的 `.so` 11/11 JNI 符号命中，
debug 与 release 两个 APK 内 `lib/<abi>/libtenon_jni.so` 的 sha256 与全部字节**逐项等于**编译产物。
缺 NDK / cargo-ndk 时默认 **SKIP 并打印「这不是通过」**（debug 本地迭代照常出包）；
release 发布 lane 传 `-PtenonJniAndroid.requireArtifact=true` 把缺库升为 **FAIL**，并在打包后逐字节验 APK。
**接了构建 ≠ 开了开关**：权威切换仍默认 `false`，四个 bridge 仍 `install(null)`，真机双跑未做。

## 1. 缺口确认（承重，未推翻前一份证据）

`design/runtime-evidence/android-native-chain.md` §4 已经真跑证明：

- `:app` 用 AGP 的 `com.android.kotlin.multiplatform.library` 插件，`src/androidMain/jniLibs`
  被默认当作 native 库源集，**无需再写 sourceSets**；
- `:app` 的合并产物经 `:androidApp:mergeDebugNativeLibs` 进 APK，`System.loadLibrary` 按 ABI 能找到。

**唯一缺口**：`jniLibs` 是 `.gitignore` 的构建产物，干净克隆里没有 `.so`；而没有任何构建/CI 步骤
调用那条脚本。于是加载链（`RelayApplication.onCreate` → `TenonNativeAutoLoader.tryLoadJniLibs` →
`System.loadLibrary("tenon_jni")`）在干净克隆打出的 APK 里空转，四个 bridge 永远 unavailable，
生产 fail-closed 回 Kotlin，**而构建一路是绿的**。这是本仓 §3 那类「没验到 ≠ 通过」的静默缺口。

`--dry-run` 也确认了依赖边必须挂在 merge 上而不是只挂 assemble：
`:androidApp:mergeDebugJniLibFolders` → `:app:mergeAndroidMainJniLibFolders` →
`:app:mergeAndroidMainNativeLibs` → `:app:copyAndroidMainJniLibsProjectOnly` →
… → `:androidApp:mergeDebugNativeLibs`。只挂 `assembleDebug` 会让前面的 merge 先快照空目录。

## 2. 改了什么 / 没改什么

| 维度 | 本批 | 位置 |
|---|---|---|
| Gradle 前置任务 | 新增 `:app:buildTenonJniAndroid`（`Exec`，调 `scripts/build-android-jni.sh`），缺工具链 SKIP、`requireArtifact` 升 FAIL | `app/build.gradle.kts` |
| 依赖边 | 挂在 app 侧三条最早的 jniLibs 消费任务；APK 侧 debug/release 的 merge 与 assemble/bundle 再补一层显式依赖 | `app/build.gradle.kts` / `androidApp/build.gradle.kts` |
| 发布 lane | NDK + rust 两 target + cargo-ndk + libclang 安装；`assembleRelease` 加 `-PtenonJniAndroid.requireArtifact=true`；打包后逐字节验 APK | `.github/workflows/release.yml` |
| APK 校验器 | 新 `tools/verify-android-jni-apk.py`：逐 ABI 比对 APK 内 `.so` 与编译产物的 sha256 + 全部字节，带 `--require-artifact` 升级口径 | 新增 |
| 权威切换代码 / 开关默认值 / `nativeDecide` / 对拍门禁 / bot 化产物 / orchestration | **未碰** | — |
| `.gitignore` | **未改**：`*.so` 与 jniLibs 目录仍被忽略，`git ls-files | grep '\.so$'` 计数 0 | — |

**最小改动点**：库模块的 jniLibs 合并进 APK 已有官方默认行为（上一份证据 §4），所以不改插件、
不改 sourceSets、不把 `.so` 挪到 `androidApp/src/main/jniLibs`；只补「谁在打包前调用脚本」这一条边。
桌面 `copyLuciolaNative` 的教训（打包先快照 resources 再补库，装出来的包没有库）直接照搬到挂边位置：
挂在最早消费 jniLibs 的 merge 任务上，不是只挂 assemble。

**工具链检测完全走 env，不写死个人路径**：cargo-ndk 在 `PATH` 上 + `ANDROID_HOME` / `ANDROID_NDK_HOME`
任一非空；NDK sysroot / cargo home 由脚本从同一批 env 读。`-PtenonJniAndroid.targetDir=<主盘目录>`
可选地把 cargo target 指到空间充裕的卷（本轮用 `<main-disk>/tenon-jni-android-target`，不在 crate 下建 target）。

## 3. 开关口径与真跑分支

判据沿用桌面 `tenonJniNative.requireArtifact` 与各 parity 门的同一口径：**缺输入 = 没验到 ≠ 通过**。

| 场景 | 默认（无 `requireArtifact`） | `-PtenonJniAndroid.requireArtifact=true` |
|---|---|---|
| 工具链齐 | 跑脚本，产出 `.so` | 同左 |
| 缺 cargo-ndk / SDK | **SKIP**：打印「这不是通过」+ 补法，任务 SKIPPED，构建继续 | **FAIL**：`onlyIf` 放行到 `doFirst` 抛 `GradleException`，任务 FAILED |

真跑读数（本机）：

```
# 缺 SDK（env -u ANDROID_HOME -u ANDROID_NDK_HOME）
$ ./gradlew :app:buildTenonJniAndroid
> Task :app:buildTenonJniAndroid SKIPPED
[tenon-jni-android] SKIP：PATH 上没有 cargo-ndk，或没设 ANDROID_HOME / ANDROID_NDK_HOME。
  这不是通过 —— APK 里不会有 libtenon_jni.so，加载链空转、生产 fail-closed 回 Kotlin。
BUILD SUCCESSFUL in 610ms

$ ./gradlew :app:buildTenonJniAndroid -PtenonJniAndroid.requireArtifact=true
> Task :app:buildTenonJniAndroid FAILED
[tenon-jni-android] FAIL：缺 cargo-ndk / ANDROID_HOME，且 -PtenonJniAndroid.requireArtifact=true —— 不放行。
BUILD FAILED; EXIT=1
```

发布 lane 因此不能「静默出一个没库的包」：CI 装齐工具链后必产出真 `.so`，再加 `requireArtifact`
兜底（工具链检测万一失效也会红），最后用校验器验 APK 内字节。

## 4. 真跑构建读数（工具链齐）

```
cargo 1.100.0；cargo-ndk 4.1.2；NDK 26.3.11579264；
rustup targets: aarch64-linux-android + armv7-linux-androideabi 已装
CARGO_TARGET_DIR=<main-disk>/tenon-jni-android-target（冷编，不在 crate 下建 target）
```

```
$ ./gradlew :app:buildTenonJniAndroid -PtenonJniAndroid.targetDir=<main-disk>/... --rerun-tasks
> Task :app:buildTenonJniAndroid
==> [build] aarch64-linux-android -> arm64-v8a/libtenon_jni.so
    OK .../jniLibs/arm64-v8a/libtenon_jni.so (4277176 B)
[tenon-jni] 符号校验 11/11 命中（nm 形态：nm -gU）—— PASS
==> [build] armv7-linux-androideabi -> armeabi-v7a/libtenon_jni.so
    OK .../jniLibs/armeabi-v7a/libtenon_jni.so (2551516 B)
[tenon-jni] 符号校验 11/11 命中 —— PASS
BUILD SUCCESSFUL in 1m 6s  (冷编两 ABI)
```

| ABI | 大小 | sha256（本轮编译产物） | 符号 |
|---|---|---|---|
| arm64-v8a | 4,277,176 B | `52b6e05fb615d36c1d767adb29759d3f81664a26755d48957462eb5f5cf2b973` | 11/11 PASS |
| armeabi-v7a | 2,551,516 B | `d2486312c6cc107cc952af0b4e2a69ed494ff01bf57cb3197281690f43e29682` | 11/11 PASS |

> 与上一份证据 §2 的 sha（4,192,488 / 2,485,412 B）不同，是因为本轮 Rust 源码/工具链已前进；
> 期望符号仍从 `CryptoRustBridge.kt` 的 `@JvmName` 单一真源投影，不是另抄常量。

## 5. APK 进包逐字节核对（真跑）

```
$ ./gradlew :androidApp:assembleDebug :androidApp:assembleRelease \
    -PtenonJniAndroid.targetDir=<main-disk>/... -PtenonJniAndroid.requireArtifact=true
BUILD SUCCESSFUL in 1m 10s
# buildTenonJniAndroid 在 merge 之前执行，且整个构建只执行 1 次（grep 计数=1）

$ unzip -l <apk> | grep libtenon_jni
  4277176  lib/arm64-v8a/libtenon_jni.so
  2551516  lib/armeabi-v7a/libtenon_jni.so     # debug 与 release 各一份，字节数相同

$ python3 tools/verify-android-jni-apk.py --apk <apk> --jni-libs app/src/androidMain/jniLibs --require-artifact
[tenon-jni-apk] arm64-v8a: APK 4277176 B sha256=52b6e05f... | jniLibs 4277176 B sha256=52b6e05f... | MATCH
[tenon-jni-apk] armeabi-v7a: APK 2551516 B sha256=d2486312... | jniLibs 2551516 B sha256=d2486312... | MATCH
EXIT=0   # debug、release 两个 APK 都 MATCH
```

APK 读数：debug 94,441,583 B / sha `a7abfbc90a088f168ac1fde96944f63ceb68afd635019c60775f1c382d156e43`；
release 81,168,503 B / sha `5cb590e3ffb461aaaaae44f3af3fb2d0e543eb2e2b33469a602321cd386ff1fd`。
AGP 的 `strip*DebugSymbols` 对 `libtenon_jni.so` 报「Unable to strip … packaging them as they are」，
即按原样打包，这正是 APK 内字节与编译产物逐项相等的原因。

校验器的反向验证（假绿钉子）：

| 夹具 | 结果 |
|---|---|
| APK 有 `.so`、字节一致 | MATCH / EXIT=0 |
| 编译产物存在但 APK 丢了 `.so` | FAIL / EXIT=1（「打包把库丢了」，与 require 开关无关） |
| APK 内 `.so` 字节被改 | MISMATCH / EXIT=1 |
| APK 与 jniLibs 都没有 `.so`，不带 `--require-artifact` | SKIP「NOT A PASS / 这不是通过」/ EXIT=0 |
| APK 与 jniLibs 都没有 `.so`，带 `--require-artifact` | FAIL / EXIT=1 |

## 6. CI 里的验证步骤（已写进 release.yml 的发布 lane）

```yaml
# build-android job
- android-actions/setup-android@v3
  packages: "platforms;android-36 build-tools;36.1.0 ndk;26.3.11579264"
- dtolnay/rust-toolchain@stable
  targets: aarch64-linux-android,armv7-linux-androideabi
- cargo install cargo-ndk --locked
- sudo apt-get install -y libclang-dev          # rquickjs-sys 的 bindgen 需要
- ./gradlew :androidApp:assembleRelease --no-build-cache -PtenonJniAndroid.requireArtifact=true
- python3 tools/verify-android-jni-apk.py \
    --apk androidApp/build/outputs/apk/release/androidApp-release.apk \
    --jni-libs app/src/androidMain/jniLibs --require-artifact
```

本轮**本机工具链齐全，上述链路已真跑**（§4 §5），不是只写在 CI 里的计划。
`ci.yml` 的门禁 job 只跑门禁链、不出 APK，因此本批未给它加 NDK 前置；
发布 lane 才是「要求真产物」的入口，验证步骤放在那里。

## 7. 配置 phase 与回归验证

- 改 `.kts` 后 `./gradlew :app:buildTenonJniAndroid --dry-run`、`:androidApp:assembleDebug/assembleRelease
  --dry-run` 均 BUILD SUCCESSFUL，配置 phase 无报错；`buildTenonJniAndroid` 位于两个变体所有 native merge 之前。
- `:cjkLiteralGate :constructionTraceGate :staleCommentRefGate` → EXIT=0（本批新增的 .kts 注释未引入硬编码中文 /
  日期 / 个人路径 / 行号引用）。
- 未改任何断言、守卫、基线；未改 `.gitignore`；未新增硬编码中文生产文案。

## 8. 诚实边界

- **接了构建 ≠ 开了开关**：权威切换开关（各 authority / nativeDecide）仍默认 `false`；四个 bridge 仍
  `install(null)`（生产 100% Kotlin）。本批只让「干净克隆打出的 APK 里真有库、且字节可验」成立。
- **真机未验**：没有安装 APK、没有在设备上跑 `System.loadLibrary` 或查 `nativeLibraryDir`。§4 §5 静态证明了
  ABI、符号、APK 内字节，但「装到手机上一定能加载」仍需真机双跑确认。
- **切权威仍需真机双跑**：随机差分门禁只覆盖离线输入，不等于真实流量一致；本批不动那条线。
- **iOS 未做**：本轮只 Android。
- **`.so` 不入库**：`git ls-files | grep '\.so$'` 计数 0；`git check-ignore` 命中两个 ABI 的
  `libtenon_jni.so`；`build/android-jni-native/*-sha256.txt` 与 `<main-disk>` 上的 cargo target 都是构建产物，不入库。
- **pre-existing 环境问题**：本机未设 `TENON_LUCIOLA_NATIVE` 时 `:core:jvmTest` 的几个真引擎用例会 SKIP；
  configure 阶段打印了这条提示。与本批的 Android native 链路无关，本批未放宽其守卫。

## 9. 复现

```bash
# 干净克隆出带库的 APK（本机有 NDK/cargo-ndk 时）
./gradlew :androidApp:assembleDebug -PtenonJniAndroid.requireArtifact=true

# 磁盘紧张时把 cargo target 放主盘
./gradlew :androidApp:assembleRelease -PtenonJniAndroid.targetDir=<main-disk>/tenon-jni-android-target \
  -PtenonJniAndroid.requireArtifact=true

# 打包后逐字节验 APK
python3 tools/verify-android-jni-apk.py \
  --apk androidApp/build/outputs/apk/release/androidApp-release.apk \
  --jni-libs app/src/androidMain/jniLibs --require-artifact

# 观察缺工具链的 SKIP（不应误判为通过）
env -u ANDROID_HOME -u ANDROID_NDK_HOME ./gradlew :app:buildTenonJniAndroid
```
