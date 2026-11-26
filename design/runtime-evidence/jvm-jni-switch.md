# 六个已迁 Rust 纯函数的 JVM JNI 调用侧切换 · 2026-11-21

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/ra-orch`，工作基线 `dd95c60e`（含六个迁移 crate + iOS cinterop spike）。
> 口径：文字入库、截图不入库。读数为本机真实执行结果，不是推算。

## 0. 结论

- 六个纯函数（`sessionTitleFor` / `dedupeRepeatedSpeech` / `eventDeliveryKey` /
  `agentSenderIdFor` / `shouldForwardAgentEventToGroup` / `eventDiagnosticLine`）的
  **6 个生产调用点已切到统一桥** `RelayRustBridge`；Kotlin 原实现全部保留为回退路径。
- 统一桥声明 6 个 `external fun` + `@JvmName`，`loadFrom(path)` 只认显式配置
  （`TENON_RUST_LIB` 环境变量 / `tenon.rust.lib` 系统属性），不写死任何个人路径。
- 真编译的 macOS cdylib 下 **30 条有效调用全部走 native**（`nativeCalls=30` /
  `nativeErrors=0` / `fallbackCalls=0` / `fallbackRate=0.0`），
  2 条非法输入按合约 native 抛错后回退，最终异常形态与 Kotlin 一致。
- 不加载 native / 坏路径注入时 **32 条调用全部回退 Kotlin**，结论与 Kotlin 原实现逐条一致
  （`fallbackRate=1.0`）。
- 门禁全绿；`cargo test` 六个 crate 全绿。

## 1. 为什么另写 JNI glue，而不是直接用 rust-anything 的 Java 绑定

六个 crate 的 `java/` 绑定确实生成了，但它们的 native 符号在 `rustanything.*` 包：
`Java_rustanything_SessionTitleNative_call`（JSON 派发）与
`Java_rustanything_<X>Native_n_1<fn>`（typed）。Kotlin `external fun` 的 JNI 符号由**声明类**
决定，本桥声明在 `com.kapp.tenon.orchestration.RelayNative`，两者对不上。
按仓内 `ProtocolNative` / `SessionNative` 的现成做法，在 `tenon-jni` 里加 thin glue
（`crates/tenon-jni/src/relay.rs`），导出 6 个
`Java_com_kapp_tenon_orchestration_RelayNative_<name>`，直接调各 crate 的 `port::` 纯函数，
不经过 JSON。Kotlin 侧不引任何 rust-anything 生成的 Java 类。

`nm -gU` 实测导出（6/6）：

```
_Java_com_kapp_tenon_orchestration_RelayNative_agentSenderIdFor
_Java_com_kapp_tenon_orchestration_RelayNative_dedupeRepeatedSpeech
_Java_com_kapp_tenon_orchestration_RelayNative_eventDeliveryKey
_Java_com_kapp_tenon_orchestration_RelayNative_eventDiagnosticLine
_Java_com_kapp_tenon_orchestration_RelayNative_sessionTitleFor
_Java_com_kapp_tenon_orchestration_RelayNative_shouldForwardAgentEventToGroup
```

## 2. 桥放在哪里、为什么

放在 `orchestration/src/main/kotlin/.../RelayRustBridge.kt`，而不是 `core/jvmSharedMain`：

- 六个原实现与全部调用点都在 `:orchestration`（纯 JVM 模块）；回退要直接调原实现，
  桥放 core 就得让 core 反向依赖 orchestration（分层反转）或在 core 复制一份逻辑
  （第二个事实来源）。
- `ProtocolRustBridge` 的回退落在 core 自己的 `Codec`，所以它能住 core；本任务的回退
  落在 orchestration，桥就跟回退同模块。形状（external fun + @JvmName + loadFrom +
  nativeCalls/nativeErrors/fallbackCalls + forceUnavailableForTest）与既有桥一致。

## 3. 真实读数

构建：`cargo build --release --manifest-path crates/Cargo.toml -p tenon-jni`
→ `Finished release profile [optimized] target(s) in 32.62s`（首次）/ `5.43s`（改 port 后增量）。

JVM 测试：
`./gradlew :orchestration:test --tests com.kapp.tenon.orchestration.RelayRustBridgeTest -Dtenon.rust.lib=<abs>/libtenon_jni.dylib --rerun-tasks`
→ `3 tests completed, 0 failures`。测试 XML 原样输出：

```
[RELAY-FALLBACK-BEFORE] calls=32 rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=32}
[RELAY-NATIVE-AFTER]    calls=30 rate=0.0 stats={nativeCalls=30, nativeErrors=0, fallbackCalls=0}
[RELAY-NATIVE-INVALID]  calls=2  stats={nativeCalls=0, nativeErrors=2, fallbackCalls=2}
```

断言语义：30 条有效输入逐条 `native == Kotlin 原实现`（含异常类型/消息），
`nativeCalls` 精确等于调用次数；任何一个 JNI 符号缺失都会抛 `UnsatisfiedLinkError`，
被桥计入 `nativeErrors` 并回退，于是「零 nativeErrors / 零 fallbackCalls」这条断言变红，
不会假绿。2 条非法输入（空 host / 无 agentId 且无 kind）native 抛
`IllegalArgumentException`，桥回退后异常形态与 Kotlin 一致。

## 4. 现场发现并修掉的 Unicode 空白缺陷

第一次真跑 native 时 `agentSenderIdFor#4` 红了：

```
expected:<agent:node-a[]:cdx> but was:<agent:node-a[ ]:cdx>
```

Kotlin 原实现把 host 末尾的 U+00A0 剥掉，Rust port 保留 → 同一个 agent 会产出两个
不同 senderId，正是「一个说话者显示成两个人」那类静默缺陷。根因：
`agent-sender-id/src/port.rs` 的 `kotlin_is_whitespace` 按
`Character.isWhitespace` 写，**漏了 `Character.isSpaceChar`**。本机 kotlinc 实测
Kotlin/JVM `Char.isWhitespace()` 的完整集合是
`U+0009..U+000D, U+001C..U+0020, U+00A0, U+1680, U+2000..U+200A, U+2028..U+2029, U+202F, U+205F, U+3000`
（`isWhitespace(U+00A0/U+2007/U+202F) = true`，`isWhitespace(U+0085) = false`）。
把 U+00A0 / U+2000..U+200A（含 U+2007）/ U+202F 补齐后重建 cdylib 重跑，30/30 通过。
回归钉子就是这条 JVM differential 测试本身（用真 Kotlin 原实现做 oracle，比录制语料更强）。

## 5. 门禁与回归

- `./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :commonJvmApiGate :envDependentTestGate --continue` → **BUILD SUCCESSFUL**（5/5）。
- `python3 tools/unused-imports.py --check` → OK。
- `:orchestration:test` 全量 **绿**。
- `cargo test -p agent-sender-id -p session-title -p dedupe-speech -p event-delivery-key -p should-forward-agent-event -p event-diagnostic-line` → 全绿（这些 crate 自身没有 cargo 单测，判据来自本 JVM 测试与外部录制语料）。
- 源码形状守卫（`AgentEventForwardingTest` / `AgentChatMessageConvergenceTest` /
  `EventDeliveryKeyTest` / `EventRouterDiagnosticsTest`）随 `:desktopApp:test` 全量运行，
  **没有一条因本次调用侧切换变红**。
- 一条**与本改动无关的存量红**：`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （断言 `desktopApp/build.gradle.kts` 里 `project.rootDir.resolve(` 拿掉后判据应变红，实测仍绿）。
  本改动未触碰该文件；在未改动的基线 HEAD 上重跑同一条同样失败，属存量问题，不在本任务范围。

## 6. 诚实边界

- **只验了 macOS cdylib**（`libtenon_jni.dylib`，arm64 本机）；**Android arm64 `.so` 未交叉编译、未上真机**。
  本六个函数的调用点都在纯 JVM 的 `:orchestration`，当前没有 Android 调用点；
  若将来下沉到 Android，需另做 `aarch64-linux-android` 交叉编译与真机 JNI 加载验证。
- native 库的发布/加载**沿用现有机制**：`TENON_RUST_LIB` / `tenon.rust.lib` 显式传路径，
  未新增自动打包或明文路径；没配置时桥如实走 Kotlin 回退，不冒充「native 已验」。
- 逐条一致性断言覆盖的是 **30 条有效 + 2 条非法代表输入**，不是六个函数的全部输入空间；
  各 crate 的 `cases.jsonl` 录制语料仍是更广的输入对拍来源。本次额外补的是 JVM 真调用这一层。
- 非法输入下 native 抛错属于合约内行为（桥计 `nativeErrors` 后回退），
  所以「零错误」断言只作用于有效输入集；两条非法输入单独断言回退后的异常形态。
