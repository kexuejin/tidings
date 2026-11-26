# ra-orch 批次1单元：QuestCliErrorTail.capture / merge 迁 Rust 的真实读数与诚实边界

> worktree `refactor/ra-orch`。用户裁决「继续迁剩余分支，最后统一接入」；本文记录批次1第 1 个单元的全链路证据。
> 结论：**rust-anything 完整闭环 diff 517/517 + gate 13 项全过；JVM 真调 15 条与 Kotlin 逐条一致；iOS 模拟器 2 条真调到 C ABI。全仓 cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../QuestCliErrorTail.kt` 的 `internal object`，两个成员 `capture(eventType, summary?, body?): String?` / `merge(runError?, lastEventBody?): String?` |
| 降维方案 | 源码读后确认**无 enum / 自定义类型**：参数是 `String` / `String?`，返回 `String?`。唯一「降维」是把 `object` 成员提为顶层 `public fun`；bridge 签名全是基本类型，无需 enum→Int |
| 最小副本 | `/private/tmp/ra-quest-cli-error-tail/`：`QuestCliErrorTailCopy.kt` 把 `capture` / `merge` 提顶层，`SEPARATOR = " · "` 逐字复制；另放一份未改的生产 `QuestCliErrorTail.kt` 供 gate 的 size 判据计源行 |
| 空白谓词 | 用 Kotlin `Char.isWhitespace()` 的 JVM 口径（U+00A0/U+2007/U+202F 算空白、U+0085 不算），与 agent-sender-id / reducer port 同口径；`isBlank`/`ifBlank` 均按此谓词 |
| 行为核心 | `listOfNotNull(...).filter { isNotBlank }.joinToString(" · ").ifBlank { null }`，Rust 侧逐字 translated；`eventType != "error"` 直接返回 null |

## 真实读数

### 1. rust-anything 完整闭环

```
analyze  → readiness=94, status=ready, exports=2, bridgeable=2, start_here=src/main/kotlin/com/kapp/tenon/orchestration/
bridge   → crate quest-cli-error-tail（Ffi/JNI），exports capture + merge
record   → 517 cases（0 threw）：capture 253 / merge 236；含 28 条人工 curated
           （9 例 QuestCliErrorTailTest 的输入 + NBSP / U+2007 / 分隔符 / 多行等边界）
           + 工具自动生成边界
build    → libquest_cli_error_tail.dylib
diff     → 517/517 cases match
gate     → 13 项全 pass：fmt / clippy / cargo test / unsafe / lockfile / ported /
           size (109 lines Rust / 22 Kotlin, 5.0x) / errors / panics / build / api / behavior
```

落位 `crates/quest-cli-error-tail/`（排除 `target/` 与 `.rust-anything/`，`Cargo.toml` 用
`version.workspace` / `edition.workspace` / `license.workspace`，`crate-type` 加 `staticlib`），
挂进 `crates/Cargo.toml` members 后在**新位置**重跑：

- `rust-anything record` 重录 517 cases（0 threw）—— 因为副本 unit 后来补了生产源文件，fingerprint 变化，必须重录；
- `diff 517/517` + `gate 13/13 全 pass`（重录后 recording 判据也转绿）。
- 加 C ABI（`src/c_abi.rs`）后 clippy 曾报 `cast_slice_from_raw_parts`，改用
  `std::ptr::slice_from_raw_parts_mut` 修复；SAFETY 注释齐备，size 升到 109/22，gate 仍 13/13。

### 2. JVM 宿主对拍

- `tenon-jni` 的 `relay.rs` 导出
  `Java_com_kapp_tenon_orchestration_RelayNative_questCliErrorTailCapture` /
  `...questCliErrorTailMerge`，直调 crate 的 `port::capture` / `port::merge`，不经 JSON 数组编组；
  `nm -g` 在 dylib 可见两个符号。nullable String 参数用 JNI null → `Option<String>` 传入。
- `RelayRustBridge.questCliErrorTailCapture/Merge` 沿用「native 优先 + 静默回退」，native 不可用时
  回退生产 `QuestCliErrorTail.capture/merge`，结论不变。
- `QuestCliErrorTailRustBridgeTest` 15 条输入逐字取自 `QuestCliErrorTailTest` 的 9 条断言并补边界：

```
tests="3" skipped="0" failures="0" errors="0"
[QCE-TAIL-NATIVE] stats={nativeCalls=15, nativeErrors=0, fallbackCalls=0} cases=15
```

回退用例另断言 `fallbackCalls=15 / nativeCalls=0`；反向探针确认「merge 只看 runError」的旧行为
与期望可区分。`:orchestration:test -Dtenon.rust.lib=<libtenon_jni.dylib> --max-workers=1`
全量绿（42s），native 用例真跑（XML 读数如上），不是跳过冒充通过。

### 3. iOS 模拟器真调

- crate 加 `staticlib` + `src/c_abi.rs` + `src/cinterop/quest_cli_error_tail.h`；三个 C 符号
  `quest_cli_error_tail_capture_c` / `..._merge_c` / `..._free` 直接调同一份 `port::`，
  nullable 参数与返回值用 null C 指针表示，`out_len` 写字节长，`catch_unwind` 挡 panic 跨 C 边界。
- `:rust-interop` 的 `rustCrates` 从 7 扩到 8，`.def` 用独立 package
  `com.kapp.tenon.rust.questclierrortail`，`.a` 注册为 link 任务输入。
- `cargo build -p quest-cli-error-tail --release --target aarch64-apple-ios-sim` 与
  `--target aarch64-apple-ios` 均成功。模拟器 `libquest_cli_error_tail.a` = 19,897,768 字节，
  sha256 `658af413130e85f6d102414bb026e87be20f97ae7138b1a571144183e4924a27`；
  设备 `libquest_cli_error_tail.a` = 19,929,968 字节，
  sha256 `ae561656b60585ad9c86ebe4ecbc2a8d14c09e5284d61ea557efb5d9fb1276ae`；
  两 target 的 `nm -gU` 都可见三个导出符号。
- 链接后的 `test.kexe` 可见三个符号；`iosSimulatorArm64Test` 累计
  **22 条**（8 个测试类：SessionTitle 5 / AgentSenderId 4 / CognitiveFlow 3 / 其余各 2），
  全部 `skipped=0 failures=0 errors=0`；新增 `QuestCliErrorTailIosCinteropTest` 2 条，
  覆盖 capture 拼装 / 非 error 忽略 / 全空白→null 与 merge 双源拼装 / 单源 / 双空→null。
  旧 20 条无回归。

### 4. 门禁与工作区

```
cargo test --workspace        → 100 passed / 0 failed
./gradlew :orchestration:test -Dtenon.rust.lib=... --max-workers=1  → BUILD SUCCESSFUL
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :commonJvmApiGate
          :envDependentTestGate :platformBoundaryGate :pluginManifestDriverRefGate --continue
                                  → BUILD SUCCESSFUL
python3 tools/unused-imports.py --check → OK
```

> 记录口径修正：`record` 默认只生成边界用例；本单元的 curated 输入已通过
> `rust-anything record <crate> --inputs <crate>/inputs.jsonl` 真正并入 cases.jsonl，
> 上面的数字是并入后的读数（重录后 diff/gate 仍全绿）。

## 诚实边界（未验到 / 有意不做）

1. **iOS 只验模拟器**：`aarch64-apple-ios-sim` 的静态库和 iOS 模拟器 `iosSimulatorArm64Test` 真调通过；
   设备 `.a` 编译通过但没有在真 iPhone 上跑 link / 启动 / 测试。
2. **不是生产调用点接线**：本步证明 `RelayRustBridge` 宿主桥和 iOS cinterop 能真调到 Rust，但没有把
   `DesktopExtension` / `DesktopWorkerOrchestrator` 里原 `QuestCliErrorTail.capture/merge` 的调用点切到桥 ——
   那是裁决里「最后统一接入」的后续步骤（与既有的六个已迁函数同口径）。native 库缺失时生产行为经回退保持原样。
3. **record 只覆盖录到的行为**：517 条是工具生成边界 + 28 条人工 curated；没有对任意长度 / 任意 Unicode
   组合做穷举。Rust port 的 Kotlin `Char.isWhitespace()` 口径靠 curated 的 NBSP / U+2007 / U+202F 边界钉住，
   与 agent-sender-id / reducer 的谓词一致；若这些谓词在某处不一致，diff 能捕获的只是录到的输入。
4. **C ABI 是独立薄封装**：`emit` / `arg` / `free` 是 ABI 内存交接，不含判定逻辑；判定只在 `port.rs`。
   `capture` 的 event_type 为 null C 指针时返回 null（对齐 Kotlin 非 null String 不可传 null 的约定），
   这是 ABI 边界的 fail-closed，不是生产行为的一部分。
5. **Cargo workspace 有 ticket-reducer 的 profile 警告**（非 root package 的 `[profile.release]` 被忽略），
   是既有状态，本次未改，不影响测试 / gate 结论。
