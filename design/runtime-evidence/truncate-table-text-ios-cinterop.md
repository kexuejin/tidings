# truncate-table-text：iOS cinterop 接桥与真调用对拍

> 本轮目标：让 iOS 也能真调到 Rust 的 UTF-8 字节边界表格文字截断逻辑，
> 与 JVM/Android 的 JNI 路径共享同一份规则。**这只是铺桥**：Kotlin fallback 仍在、
> `decide()` 双跑判据未动、没有打开任何权威开关，删除 Kotlin 重复逻辑是后续一轮的事。

## 1. 工具链与构建纪律

| 项 | 读数 |
|---|---|
| 工作树 | `refactor/ra-orch` @ `4564f69f`（复用现有 worktree，未新建） |
| rustc / cargo | `1.100.0 (0ef1bc386 2026-11-09)` / `1.100.0 (3acc79c0c 2026-11-05)` |
| Kotlin / KGP | `2.4.0`（`gradle/libs.versions.toml`） |
| Xcode | `26.3 (17C529)` |
| 目标 | `aarch64-apple-ios-sim`（真调）、`aarch64-apple-ios`（只编译，不在真机跑） |
| cargo target | `CARGO_TARGET_DIR=/private/tmp/tt-cabi-target`（系统临时盘；源码盘仅 1.8 GiB 空闲，未落任何 `target/`） |
| 模拟器 | `iPhone 17 Pro (iOS 26.2)`，已 Booted |

`.a` 被 `.gitignore` 的 `*.a` 规则排除，未入库；构建脚本不含任何个人绝对路径，
target 根通过 `-PrustNativeRoot=/private/tmp/tt-cabi-target` 显式传入。

## 2. 装配（复用 `docs/desktop-rust-core-to-mobile-cabi-template.md`）

- `crates/truncate-table-text/src/c_abi.rs`：`truncate_table_text_wire_c` /
  `truncate_table_text_free` 两个 `#[unsafe(no_mangle)] extern "C"` 导出。
  - 入参 `(const char *text, size_t len, int32_t present, size_t *out_len)`：
    `present=0` 表示 `None`（wire `"N"`），`present=1` 表示 `Some(text)`；
    `NULL + len>0` 拒收；非法 UTF-8 拒收；`present` 域外值拒收。
  - 返回值是 caller-owned UTF-8 buffer + `*out_len`，配套 `free(ptr,len)`；
    panic / 非法形状返回 NULL 且 `out_len=0`，`catch_unwind` 不跨 C 边界。
  - 业务空结论照 JNI/oracle 编码为普通字符串 `"N"`，**不是** NULL 指针。
  - 纯规则模块 `pure.rs` 保留 `#![forbid(unsafe_code)]`；unsafe 只在 c_abi 接缝。
    常量 `TABLE_TEXT_LIMIT_BYTES` 刻意留在 `lib.rs`（`transportTableTextParityGate`
    从该文件读单一真源），`pure.rs` 只 `use crate::TABLE_TEXT_LIMIT_BYTES`，没有第二份字面量。
- `crates/truncate-table-text/Cargo.toml`：`crate-type = ["rlib", "staticlib"]`；
  rlib 保留既有 JNI/oracle 消费者，JNI 调用点与 oracle 二进制零改动。
- `crates/truncate-table-text/src/cinterop/truncate_table_text.h`：类型映射
  `const char*`/`size_t`/`int32_t`/`size_t*`，`extern "C"` 包裹，注释写明 NULL 与业务结论的区别。
- `rust-interop/src/nativeInterop/truncate_table_text.def`：
  `package=com.kapp.tenon.rust.truncatetabletext`，`staticLibraries=libtruncate_table_text.a`。
- `rust-interop/build.gradle.kts`：`rustCrates` 增加 `truncate_table_text`；
  沿用既有 cinterop / `-libraryPath` / `-l` / `.a` 任务输入追踪（反向验证已证明库更新会被重链）。
- `core/src/iosMain/.../TransferTableTextIosNative.kt`：把 C wire 翻译成
  `TruncateTableTextVerdict`，cinterop 抛错 / 未知 wire / 强制缺席一律返回 null。
- `core/src/iosMain/.../TransferTableTextShadow.ios.kt`：`install(null)` → 装真 cinterop verdict。
  `TransferTableTextSupport.decide()`、Kotlin `truncateTableText` fallback、JVM/Android
  路径、对拍门禁及其量具均**未改动**。

## 3. 真跑读数

### 3.1 C ABI 编译与符号

```
cargo test --manifest-path crates/Cargo.toml -p truncate-table-text
  test result: ok. 8 passed; 0 failed

nm -gU .../libtruncate_table_text.a | grep ' T _truncate_table_text'
  aarch64-apple-ios-sim:  T _truncate_table_text_free
                          T _truncate_table_text_wire_c
  aarch64-apple-ios:      T _truncate_table_text_free
                          T _truncate_table_text_wire_c
```

最终 staticlib sha256：

| target | sha256 |
|---|---|
| `aarch64-apple-ios-sim` | `7d211552b5df2940b30519d379ee15fb1aa18fd26761c276aca20a9559bbf376` |
| `aarch64-apple-ios` | `db6814068d88aa5ef6e687da8d7548cc640139620c8cacf790c1b03a94b950bc` |

（Xcode 自带 `nm` 对新 rustc LLVM 的对象文件会打印 attribute 警告，但导出符号读数正常；
不改变产物，也不放宽判据。）

### 3.2 iOS 模拟器真调用（`-PrustNativeRoot=/private/tmp/tt-cabi-target --rerun-tasks`）

`:rust-interop:iosSimulatorArm64Test` — `TruncateTableTextIosCinteropTest` 3/3 通过：

```
[TABLE-TEXT-IOS-CABI] 235/235 golden 逐字节一致
```

235 条用例全部来自 `crates/truncate-table-text/cases/golden.jsonl`（与
`transportTableTextParityGate` 同一份 Kotlin 录制权威），含 `case-215..235` 的
UTF-8 边界 / 超长 / 多字节（4095/4096/4097 ASCII、`é`/`中`/`😀` 边界、
组合字符 `e\u0301`、混合 `中😀ab`）。长重复输入在测试源里以 `unit.repeat(n)` 存放，
拼接后与录制值逐字节相同；测试路径上没有 Kotlin 重实现。

`:core:iosSimulatorArm64Test` — `TransferTableTextIosNativeChainTest` 4/4 通过：

```
[IOS-TABLE-TEXT-GOLDEN]    {nativeCalls=12, fallbackCalls=0, nativeDecisions=12, divergences=0}
[IOS-TABLE-TEXT-FAILCLOSED]{nativeCalls=0, fallbackCalls=12, nativeDecisions=0, divergences=0}
[IOS-TABLE-TEXT-REVERSE]   tableText nativeCalls=1 fallbackCalls=0 nativeDecisions=0 divergences=1
```

12 条子集覆盖 null / 空串 / ASCII / 希腊字母 / 组合字符 / emoji / 超长与多字节边界；
每条都经生产入口 `TransferTableTextSupport.decide()`，证明 iOS 侧确实装上了 verdict 且
与 Kotlin 权威一致。强制缺席时 `nativeCalls=0`、`fallbackCalls=12`：fail-closed 生效，
没有把「没调到」冒充通过。

### 3.3 反向注入（证明 Kotlin 真链到 Rust，而不是假绿）

临时把 `truncate_table_text_wire_c` 的委托改成常量 `"0REVERSE-INJECTION"`，
重建 sim `.a`（sha256 `3c54f2a8418fcc97cda7e658e3c807a841e4378fe94259650d194dd42ba3793b`），
**不加** `--rerun-tasks` 跑 `:rust-interop:iosSimulatorArm64Test`：

```
all235GoldenCasesReplayThroughCAbi ... FAILED
invalidShapeIsFailClosedNotACrash ... FAILED
81 tests completed, 2 failed
```

恢复源码 + 重建（sha256 回到 `7d21155…f376`）后同样命令 `BUILD SUCCESSFUL`，
再以 `--rerun-tasks` 全量重跑两个 iOS 测试套件仍全绿。库字节变化会被 cinterop 的
`.a` 任务输入追踪捕获并重链，排除了「klib 沿用旧 archive」的假绿形态。

## 4. 不回退读数

| 检查 | 结果 |
|---|---|
| `transportTableTextParityGate` | `PASS 235/235 条 Kotlin 录制 golden 与 Rust oracle 逐条一致` |
| `transportTableTextParityGateSelfTest` | 正向 1 绿 + 反向 7 红 + 缺库 SKIP，量具自检通过 |
| `cargo test -p truncate-table-text` | 8 passed / 0 failed |
| AGENTS §1 门禁全集（59 项） | 逐项 PASS/SKIP（按设计），唯一失败任务见下 |
| `tools/unused-imports.py --check` | OK |
| `tools/check-design-palette.py --css-vars` | OK |
| `:core:jvmTest --tests '*TransferTableTextBridgeTest'` | 通过（JVM 桥未回退） |

门禁全集中唯一失败任务是 `:desktopApp:verifyTenonJniNative`：仓库内预置的
`libtenon_jni.dylib`（sha256 `2b4650d5…9bcea89`）缺
`Java_com_kapp_tenon_core_crypto_CryptoNative_truncateTableText` 符号。
**已用 `git stash` 回到干净 `4564f69f` 复跑同一任务，得到完全相同的失败**，
确认是工作树既有的陈旧预置库问题，与本轮改动无关（本轮没有重建或替换该 dylib）。

同样在干净 HEAD 上复跑确认的既有失败：
`:core:jvmTest` 的 `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`
（缺 `libluciola_uniffi.dylib`）、`:agentNode:test` 的 `AgyAuthProbeTest`
（本机 CLI 探测结果）、`:desktopApp:test` 的 `LuciolaNativeDirResolutionTest`
（脚本行敏感度断言）。这些都不在 iOS/表格文字截断路径上。

## 5. 诚实边界

- 本轮**只接桥**：iOS 生产路径现在能真调 Rust，但 `TransferTableTextSupport.decide()`
  仍每次先算 Kotlin fallback 再算 native verdict，两份都执行；**Kotlin fallback 未删除**，
  也不是本轮可以删的（删它需要先有两端都真调 Rust 的前提，本轮正是铺这个前提）。
- 没有打开任何「Rust 权威」开关，没有改 `decide()` 的 fail-closed 语义，
  没有改任何 golden / 基线 / 断言 / 用例，JVM/Android 的 JNI 路径零改动。
- 只在 iOS **模拟器**（`iosSimulatorArm64`）真调；`aarch64-apple-ios` 只完成编译与
  `nm` 验符号，**未在真机运行**。
- C ABI 只导出纯函数 `truncate_table_text_wire` 的 wire 形式（与 JNI/oracle 同编码），
  没有为没有 Kotlin 对应物的函数另造第二 wire。
- 235 条用例是已录制的固定 golden；随机差分 / 真机双跑 / 切权威均不在本轮范围。
