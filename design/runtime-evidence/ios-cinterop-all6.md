# iOS cinterop 全 6 crate：rust-anything 迁出的函数经 KMP cinterop 在模拟器真调用

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> worktree `refactor/ra-orch`。目标：把 `ios-cinterop-spike.md`（只验了 `session-title` 一个 crate）
> 推广到 6 个已迁 Rust crate，让 iOS 侧对 6 个函数都能真调到 Rust 实现。
> 结论：**模拟器路径打通，17 条真调断言全绿，6 个 C ABI 符号全部链进测试二进制，反向验证有效**。
> 真机未实测；仍未接进 `:iosApp` 的生产调用点（见 §5）。

## 1. 改了什么

| 位置 | 改动 |
|---|---|
| 5 个 crate（`dedupe-speech` / `event-delivery-key` / `agent-sender-id` / `should-forward-agent-event` / `event-diagnostic-line`） | 各加 `src/c_abi.rs` + `src/cinterop/<crate>.h`；`Cargo.toml` 的 `crate-type` 从 `["cdylib","rlib"]` 加为 `["cdylib","rlib","staticlib"]`；`lib.rs` 加 `pub mod c_abi;`。`session-title`（spike）原样保留，未重复改。 |
| 5 个 C ABI | 一律照 spike 的 out-buffer + `size_t* out_len` + 显式 `*_free` 协议，边界用 `catch_unwind`；**函数体全部调现有 `port.rs`，不重写任何判定逻辑**。 |
| `agent-sender-id` | C ABI 调的是同一个已修过的 `port::agent_sender_id_for` —— NBSP/U+00A0/U+2007/U+202F 算空白、U+0085 不算的谓词沿用 `port.rs`，没有另写一份。`agent_kind`/`agent_id` 用可空 C 指针表示 Kotlin `String?`，参数顺序照 Kotlin `(selfNodeId, agentKind, agentId)`。 |
| `should-forward-agent-event` | C `bool` 直通 Kotlin `Boolean`，panic 时 fail-closed 返回 false；无返回值缓冲区，故无 `free`。 |
| `event-diagnostic-line` | `cursor` 为 `int64_t`（Kotlin `Long`），`text_length` 为 `int32_t`（Kotlin `Int`），传给 port 时再放宽到 `i64`。 |
| `:rust-cinterop-spike` → `:rust-interop` | 模块重命名（它已不是一次性 spike）。`settings.gradle.kts` 同步。build 脚本用 `rustCrates` 列表作唯一真源，挂 6 个 `cinterops.create` + 6 组 `-L/-l`；6 个 `.a` 全部注册为 link 任务输入，避免 Rust 重建后静默链旧库。 |
| 6 个 `.def` | 每 crate 一个，独立 Kotlin package（`sessiontitle` / `dedupespeech` / `eventdeliverykey` / `agentsenderid` / `shouldforward` / `eventdiagnosticline`），`staticLibraries = lib<crate>.a`。 |
| iOS 测试 | 保留 spike 的 5 条 `session-title`，新增 5 个测试类共 12 条，合计 **17 条**，每条都经 cinterop 生成符号进 Rust，没有 Kotlin 版实现可兜底。 |

原生库路径解析仍是 spike 的四级顺序（`-PrustNativeRoot` / 兼容别名 `-PsessionTitleNativeRoot` → env `TENON_RUST_TARGET_DIR` → `cargo metadata` → 仓库相对 fallback），没有写死任何本机绝对路径。

## 2. 真实读数

### 2.1 cargo 交叉编译 staticlib

6 个 crate 全部 `cargo build -p <crate> --release --target aarch64-apple-ios-sim` 与
`--target aarch64-apple-ios` 成功（`BUILD_EXIT=0` / `EXIT=0`，无 `error`）。

模拟器 `aarch64-apple-ios-sim`（size 为字节）：

| staticlib | size | sha256 |
|---|---|---|
| `libsession_title.a` | 19882624 | `6fd9490740911acf0121f93886e77c4aac6a68d0016f7e5f6c79a7ffcbb5b0cf` |
| `libdedupe_speech.a` | 19947208 | `6a75ee2880654a6fa339165c0c4393ff6bb8a52a2de987b19a6d0b9b5a6bee00` |
| `libevent_delivery_key.a` | 19929848 | `016480c89a1d6c46f4e986e7effdb0ca1d80ccb4296349519fa769517c93e568` |
| `libagent_sender_id.a` | 19894800 | `bbee8824bfbdb30836e503c3c0bf929013f2b8cccfc640b139a36e514263716a` |
| `libshould_forward_agent_event.a` | 19883664 | `2fbf899f796b79c2777a95ddee93641f3b53ecbfd478b0c2dc58bc95db220f73` |
| `libevent_diagnostic_line.a` | 19957152 | `7e56fe3dc7c421895cd6746d89c8426e0f4edfb04ed0d7a77a292f2efd7b7a51` |

设备 `aarch64-apple-ios`（**只编译，未上真机执行**）：

| staticlib | size | sha256 |
|---|---|---|
| `libsession_title.a` | 19914832 | `c4f6ac5d62edde8c0014b4ef31ac29814268f1e70544b94c2e67b3dcb0b17fa3` |
| `libdedupe_speech.a` | 19979368 | `0588f900dece32dbf8ec265ad7c15e7bc5132279461e4a3ee6a10462f1d7e6d7` |
| `libevent_delivery_key.a` | 19962016 | `714a1fbf5cbd1764ed6344b0985f6b8ec7559928653558ab0ccc07466175ea43` |
| `libagent_sender_id.a` | 19926944 | `ce21dc38a7b7664e66cf7dad968be037328a7960b1c089265bf41e2b00c7a4bb` |
| `libshould_forward_agent_event.a` | 19915880 | `b87245c1b0da7291075b98a4f041e001aab32d00b627fdef802d15f5ccc21c7b` |
| `libevent_diagnostic_line.a` | 19989336 | `eddfc3214d101a34f6caa0e3cd7ffb646a45fc24579ddd2c891faacbb60ab41a` |

每个模拟器和设备 staticlib 的 `nm -gU` 都能查到自己的导出符号（例：
`_dedupe_repeated_speech_c` / `_event_delivery_key_c` / `_agent_sender_id_for_c` /
`_should_forward_agent_event_to_group_c` / `_event_diagnostic_line_c`）。

### 2.2 模拟器 native link + 测试

```
$ ./gradlew :rust-interop:iosSimulatorArm64Test
> Task :rust-interop:cinteropAgent_sender_idIosSimulatorArm64
> Task :rust-interop:cinteropDedupe_speechIosSimulatorArm64
> Task :rust-interop:cinteropEvent_delivery_keyIosSimulatorArm64
> Task :rust-interop:cinteropEvent_diagnostic_lineIosSimulatorArm64
> Task :rust-interop:cinteropSession_titleIosSimulatorArm64
> Task :rust-interop:cinteropShould_forward_agent_eventIosSimulatorArm64
> Task :rust-interop:compileTestKotlinIosSimulatorArm64
> Task :rust-interop:linkDebugTestIosSimulatorArm64
> Task :rust-interop:iosSimulatorArm64Test
BUILD SUCCESSFUL in 24s
GRADLE_EXIT=0
```

6 个 staticlib 各带一份 Rust std / compiler-rt（低层符号如 `_atomic_thread_fence`
在 6 个 archive 里各有一份），ld64 按需从 archive 抽取成员，最终链接**没有出现重复符号错误**。
测试二进制 `build/bin/iosSimulatorArm64/debugTest/test.kexe`（3,079,928 字节）里 11 个 C 符号全部在：

```
_agent_sender_id_for_c  _agent_sender_id_free
_dedupe_repeated_speech_c  _dedupe_speech_free
_event_delivery_key_c  _event_delivery_key_free
_event_diagnostic_line_c  _event_diagnostic_line_free
_session_title_for_c  _session_title_free
_should_forward_agent_event_to_group_c
```

测试报告 XML（`rust-interop/build/test-results/iosSimulatorArm64Test/`）逐类读数：

| 测试类 | tests | skipped | failures | errors |
|---|---|---|---|---|
| `SessionTitleIosCinteropTest` | 5 | 0 | 0 | 0 |
| `DedupeSpeechIosCinteropTest` | 2 | 0 | 0 | 0 |
| `EventDeliveryKeyIosCinteropTest` | 2 | 0 | 0 | 0 |
| `AgentSenderIdIosCinteropTest` | 4 | 0 | 0 | 0 |
| `ShouldForwardAgentEventIosCinteropTest` | 2 | 0 | 0 | 0 |
| `EventDiagnosticLineIosCinteropTest` | 2 | 0 | 0 | 0 |
| **合计** | **17** | **0** | **0** | **0** |

断言覆盖（每条都经 cinterop 符号）：

- `session-title`：`@` 提及剥离、空串→null、跨行空白 + `@agent` 前缀、80 字符截断、中文直通（spike 5 条）。
- `dedupe-speech`：`>=12` 字符重复折叠到第一份；代码围栏剥离 + ASCII 空白折叠。
- `event-delivery-key`：`nodeId:sessionId:cursor` 拼接；`Long.MIN_VALUE` / `Long.MAX_VALUE` 精确十进制、冒号与空白原样穿透。
- `agent-sender-id`：kind 兜底 + 小写；agentId 优先 + slug 化连字符；**host 两侧 NBSP 被 trim、U+0085 不被 trim**（与 JVM JNI 切换同一谓词）；空 kind 返回 null。
- `should-forward-agent-event`：`alreadyInChat=true` 一律不转发；用户自己写的 prompt（`isUserAuthoredPrompt=true`）仍转发。
- `event-diagnostic-line`：五字段顺序拼装；`cursor=Long.MIN/MAX` 与 `textLength=Int.MIN/MAX`。

### 2.3 反向验证（量具能区分对错）

把 `event_delivery_key_c` 的 `Ok(Ok(key)) => string_to_out(key, out_len)` 临时改成
恒返回 `"SABOTAGE"`，重建 staticlib 后 `--rerun-tasks` 重跑：

```
com.kapp.tenon.rust.EventDeliveryKeyIosCinteropTest.joinsIdsAndCursorWithColons FAILED
com.kapp.tenon.rust.EventDeliveryKeyIosCinteropTest.preservesLongExtremesAndPassesCharactersThrough FAILED
17 tests completed, 2 failed
GRADLE_EXIT=1
```

恢复 Rust 源码、重建、再次 `--rerun-tasks` 重跑：`BUILD SUCCESSFUL` / `GRADLE_EXIT=0`，
17 条 XML 计数回到 `failures="0" errors="0"`，且恢复后文件 sha256 与改动前一致
（`5a68f0da…163716a`），无 sabotage 残留。
这排除了「测试没调到 Rust」「断言恒真」两类假绿 —— 尤其是链了 6 个 staticlib 之后，
能确认每条断言落到的是各自 crate 的 C ABI。

### 2.4 门禁

```
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :commonJvmApiGate :envDependentTestGate --continue
BUILD SUCCESSFUL in 11s
GATES_EXIT=0
```

`cjkLiteralGate` 当前 90 处 / 基线 90 处（+0）；`constructionTraceGate` 命中 0 条；
`staleCommentRefGate` broken 0 / ambiguous 0；`commonJvmApiGate` 扫 727 个 common 文件 0 处；
`envDependentTestGate` 扫 856 个测试文件、A/B 类 0 个。

工具链：rustc / cargo 1.100.0；Xcode 26.3 (17C529)；Kotlin 2.4.10 / Gradle 9.8.0；
`aarch64-apple-ios` 与 `aarch64-apple-ios-sim` target 均已安装。测试跑在已启动的 arm64
iOS 模拟器里，不是 JVM mock（报告 `skipped="0"`）。

## 3. 复用要点

1. 6 个 Rust crate 各自加 C ABI + `staticlib`，原 JNI `cdylib` 路径不动，两个 ABI 共存。
2. 每个 `.def` 用独立 `package`，避免 6 份 cinterop 生成符号在 Kotlin 包里打架。
3. `-libraryPath` 必须在 cinterop 的 `extraOpts`；native test 的 `-L/-l` 不可省。
4. 6 个 `.a` 都要注册成 link 任务输入；否则 Rust 重建后 Kotlin 侧判 up-to-date，静默链旧库。
5. 6 个 Rust staticlib 各带一份 std，但 ld64 按 archive 按需抽取，实测无重复符号错误（前提：导出符号名各 crate 唯一）。

## 4. 与 spike 的关系

`:rust-cinterop-spike` 已重命名为 `:rust-interop`。历史证据 `ios-cinterop-spike.md` 中的
Gradle 命令仍指向旧模块名，那是 spike 当时的真实读数，保留原样；本文是重命名后的正式读数。

## 5. 诚实边界（没验到的部分）

- **设备 `aarch64-apple-ios` 未实测**：6 个 staticlib 都为设备 target 编译通过，但没有在真
  iPhone 上跑 native link / 启动 / 测试。真机签名、链接、启动仍是未知数。
- **只验了模拟器**：`iosSimulatorArm64Test` 绿；`iosArm64Test` 的设备侧执行未跑。
- **不是生产接线**：`installPlatformCodecShadow()` 在 iOS 仍传 null；`:core` / `:iosApp`
  没有引用这 6 个符号。本文证明的是「iOS 侧能真调到这 6 个 Rust 函数」，把它接进 iOS 应用
  的生产调用点仍是后续工作。
- **staticlib 未 strip**：每个约 19 MB（含 serde_json + LTO + jni 依赖）；6 份的体积优化不在范围。
- `kotlin.mpp.enableCInteropCommonization` 未开启（配置期有警告）；本模块只有 iOS 目标，
  不影响验证结论，但要抽 appleMain 共享绑定时需再决策。
- build.gradle.kts 沿用了 spike 的 `compilation.compilerOptions.configure`（KGP 报了弃用警告）；
  这是非阻塞告警，未改动以免偏离已验证的链接配置。
