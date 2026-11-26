# iOS cinterop spike：rust-anything 迁出的 Rust crate 在模拟器真调用

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> worktree `refactor/ra-orch`。目标：验证「rust-anything 迁出的 Rust crate 能通过 KMP cinterop
> 被 Kotlin/Native 真调用」，为 6 个已迁 crate 的全平台接入探路。
> 结论：**iOS 模拟器路径打通并有运行时证据**；真机未实测、6 个 crate 只验了 1 个（见 §4）。

## 1. 改了什么

照抄 `luciola/bindings/luciola-kmp` 的 iOS 配置，没有重造：

| 位置 | 改动 |
|---|---|
| `crates/session-title/Cargo.toml` | `crate-type` 从 `["cdylib","rlib"]` 加为 `["cdylib","rlib","staticlib"]`（JNI 路径原样保留） |
| `crates/session-title/src/c_abi.rs`（新） | `#[no_mangle] extern "C" session_title_for_c(const char*, size_t*)` 调 `port::session_title_for`；`size_t` out-buffer + 显式 `session_title_free`，避免 NUL 截断并让「无标题」用 null 表达；panic 用 `catch_unwind` 挡在 ABI 边界内 |
| `crates/session-title/src/cinterop/session_title.h`（新） | 声明上面两个符号 |
| `rust-cinterop-spike/`（新，`:rust-cinterop-spike`） | 最小 KMP 模块，只有 `iosArm64()` / `iosSimulatorArm64()`；`.def`（package/headers/headerFilter/staticLibraries）+ `cinterops.create` + `extraOpts("-libraryPath")` + test 编译器的 `-L/-l`；`.a` 注册为 link 任务输入，防止重建 Rust 后静默链到旧库 |
| `settings.gradle.kts` | include 新模块 |

原生库路径解析顺序：Gradle property `-PsessionTitleNativeRoot` → env `TENON_RUST_TARGET_DIR`
→ `cargo metadata` 的 `target_directory` → 仓库相对 fallback。没有写死任何本机绝对路径。

## 2. 真实读数

### 2.1 cargo 交叉编译 staticlib

```
$ cargo build -p session-title --release --target aarch64-apple-ios-sim
   Compiling session-title v0.1.0
    Finished `release` profile [optimized] target(s) in 10.03s
BUILD_EXIT=0

$ nm -gU libsession_title.a
0000000000002394 T _session_title_for_c
0000000000002554 T _session_title_free
```

`libsession_title.a`：19 MB，sha256 `6fd9490740911acf0121f93886e77c4aac6a68d0016f7e5f6c79a7ffcbb5b0cf`。

设备 triple 也编译通过（只编译，未上真机执行）：
`cargo build -p session-title --release --target aarch64-apple-ios` → `Finished release ... in 5.17s`；
sha256 `c4f6ac5d62edde8c0014b4ef31ac29814268f1e70544b94c2e67b3dcb0b17fa3`。

### 2.2 模拟器 native link + 测试

```
$ ./gradlew :rust-cinterop-spike:iosSimulatorArm64Test
> Task :rust-cinterop-spike:cinteropSession_titleIosSimulatorArm64
> Task :rust-cinterop-spike:compileTestKotlinIosSimulatorArm64
> Task :rust-cinterop-spike:linkDebugTestIosSimulatorArm64
> Task :rust-cinterop-spike:iosSimulatorArm64Test
BUILD SUCCESSFUL in 3s
GRADLE_EXIT=0
```

测试报告 XML（`rust-cinterop-spike/build/test-results/iosSimulatorArm64Test/`）：

```
tests="5" skipped="0" failures="0" errors="0"
testcase stripsLeadingAtMentionAndKeepsTheTitle[iosSimulatorArm64]
testcase emptyPromptHasNoTitle[iosSimulatorArm64]
testcase blankLinesAreSkippedAndOuterWhitespaceTrimmed[iosSimulatorArm64]
testcase titleIsCappedAtEightyCharacters[iosSimulatorArm64]
testcase unicodeTextSurvivesTheCStringBoundary[iosSimulatorArm64]
```

断言覆盖：`"@codex-e2e create foo"` → `"create foo"`；空串 → null；跨行空白 + `@agent` 前缀；
80 字符截断；中文直通。测试里**没有** Kotlin 版 `sessionTitleFor`，每条断言都经过 cinterop 生成符号。

链进测试二进制的符号（`build/bin/iosSimulatorArm64/debugTest/test.kexe`）：

```
000000010000b41c T _session_title_for_c
000000010000b5dc T _session_title_free
```

### 2.3 反向验证（量具能区分对错）

把 `session_title_for_c` 临时改成恒返回 null → 重建 staticlib → `--rerun-tasks` 重跑：

```
5 tests completed, 4 failed
stripsLeadingAtMentionAndKeepsTheTitle FAILED
blankLinesAreSkippedAndOuterWhitespaceTrimmed FAILED
titleIsCappedAtEightyCharacters FAILED
unicodeTextSurvivesTheCStringBoundary FAILED
REVERSE_EXIT=1
```

（`emptyPromptHasNoTitle` 仍绿是符合预期的：它本来就期望 null。）

恢复 Rust 源码并重建后重跑：`tests="5" skipped="0" failures="0" errors="0"`，`FINAL_EXIT=0`。
这排除了「测试没调到 Rust」「断言恒真」两类假绿。

### 2.4 门禁

```
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :commonJvmApiGate :envDependentTestGate --continue
BUILD SUCCESSFUL in 7s
```

工具链：rustc 1.100.0；Xcode 26.3 (17C529)；aarch64-apple-ios / aarch64-apple-ios-sim target 已装。

## 3. 复用要点（给 6 crate 接入的提示）

1. 每个 Rust crate 都要单独加 C ABI + `staticlib`；现有 JNI `cdylib` 路径不动，两个 ABI 共存。
2. `.def` 的 `headers` 必须与 `includeDirs` 里的头文件名一致；`staticLibraries` 写 `lib<crate>.a`。
3. `-libraryPath` 必须放 cinterop 的 `extraOpts`，放 `compilerOpts` 只会传给 clang，link 时报
   「Could not find 'libxxx.a' binary in neither of []」。
4. native test 的 `-linker-option -L/-l` 不可省：cinterop klib 只记录函数声明，不做最终链接。
5. `.a` 要注册成 link 任务输入，否则 Rust 重建后 Kotlin 侧仍判 up-to-date，静默链旧库
   （与 AGENTS §3「装了新版本 ≠ 库也升级」同构）。
6. AGP 9 的 KMP 插件可能在配置期还没有 `iosMain` / `iosTest` 源集，按 luciola 的写法从
   `target.compilations` 挂载，不要 eager `by getting`。本 spike 用纯 KMP 插件，但也照此写法。

## 4. 诚实边界（没验到的部分）

- **设备 `aarch64-apple-ios` 未实测**：只编译出了 staticlib，没有在真 iPhone 上跑 native link
  或测试。真机签名/链接/启动仍是未知数。
- **6 个 crate 只验了 1 个**：只做了 `session-title`。其余五个（dedupe-speech /
  event-delivery-key / agent-sender-id / should-forward-agent-event / event-diagnostic-line）
  未加 C ABI，也未交叉编译。
- **不是生产接线**：`installPlatformCodecShadow()` 在 iOS 仍传 null；本 spike 是独立最小模块，
  `:core` / `:iosApp` 没有引用这些符号。把这 6 个 crate 真正接进 iOS 应用还需要后续工作。
- **staticlib 未 strip**（19 MB，含 serde_json + LTO + jni 依赖），体积优化不在 spike 范围。
- `kotlin.mpp.enableCInteropCommonization` 未开启（配置期有警告）；本模块只有 iOS 目标，
  不影响验证结论，但为 appleMain 共享绑定时需要再决策。
- 测试跑在已启动的 arm64 iOS 模拟器进程里，不是 JVM mock；报告里的 `skipped="0"` 是证据。
