# 可复制 spike：桌面 `tenon-transport` crate → 移动端 Kotlin/Native 真调用

> worktree `refactor/ra-orch`，HEAD `094aa60d`。本轮只做一件事：给已对拍的纯逻辑 crate
> `tenon-transport` 加 C ABI 与 cinterop 装配，在 iOS **模拟器**上真调到与桌面同一份
> Rust 逻辑，与现有 golden 三方一致。未改权威切换/开关/判据 crate/对拍门禁；
> 通用配方见 `docs/desktop-rust-core-to-mobile-cabi-template.md`。

---

## 1. 改了什么（范围边界）

| 位置 | 改动 |
|---|---|
| `crates/transport/src/c_abi.rs`（新） | 6 个 `#[unsafe(no_mangle)] extern "C"`：`transport_key_to_hex` / `transport_encode_chunk` / `transport_decode_chunk` / `transport_encode_ack` / `transport_decode_ack` / `transport_fingerprint` + `transport_free`。`catch_unwind` 包裹；(ptr,len) 入参、`int64_t` 字节数组（每元素 1 字节值）、`size_t* out_len`、caller-owned buffer；非法形状 null + `out_len=0` |
| `crates/transport/src/cinterop/transport.h`（新） | 上述符号声明；`extern "C"` 包裹；注明 JSON `"null"`（真实"非本帧"结论）与 NULL 指针（panic/非法形状）不可混用 |
| `crates/transport/Cargo.toml` / `src/lib.rs` | `[lib] crate-type = ["rlib","staticlib"]`；`pub mod c_abi;`；JNI / 网络路径未动 |
| `rust-interop/src/nativeInterop/tenon_transport.def`（新） | `package = com.kapp.tenon.rust.transport`，`staticLibraries = libtenon_transport.a` |
| `rust-interop/build.gradle.kts` | `rustCrates` 加 `tenon_transport`，`rustCrateDirs` 加 `"tenon_transport" to "transport"`；其余装配与输入追踪沿用既有逻辑 |
| `rust-interop/src/iosTest/kotlin/.../TransportIosCinteropTest.kt`（新） | 94 条 golden 用例真调用（固定 34 + 随机 60）、fail-closed、key_to_hex；测试路径上无 Kotlin 重实现 |
| `docs/desktop-rust-core-to-mobile-cabi-template.md`（新） | 可复制配方（wire 规则 / header / .def / Kotlin 范式 / 验证 / 反向验证 / 常见坑），已查 skill references 无同主题条目 |
| 本文 | 证据 |

**没有导出 `key_from_hex`**：其 `Result<Vec<u8>, String>` 输出在 Kotlin 生产侧没有对应函数
（manifest 的 `not_covered` 已如实标注），导出就要造第二种 wire 形状且无 oracle 可对拍；
按"别硬凑"原则在 header 注释里写明不导出。其余 6 个纯函数全部覆盖。

---

## 2. 真跑读数

### 2.1 编译、符号、产物（模拟器 + 设备）

```
rustc 1.100.0 / cargo 1.100.0；aarch64-apple-ios-sim 与 aarch64-apple-ios 均已安装
CARGO_TARGET_DIR=/tmp/tenon-transport-spike-target   （磁盘 3.9 Gi 的外接卷不建 target）

cargo test -p tenon-transport                                   → 9 passed / 0 failed
  （原有 4 条 + c_abi 新增 5 条；666 条 chunk 录制用例仍全量重放）
cargo build -p tenon-transport --release --target aarch64-apple-ios-sim → exit 0
cargo build -p tenon-transport --release --target aarch64-apple-ios     → exit 0（仅编译）

nm -gU libtenon_transport.a | grep ' T _transport_'  → 7 个 T 符号（模拟器/设备一致）：
  _transport_{decode_ack, decode_chunk, encode_ack, encode_chunk,
              fingerprint, free, key_to_hex}

模拟器库 sha256 a5ed592b0ff47aff7929f56e69daf6c12feffe467b2951ae68756c5912d9e6eb（29 MB）
设备库   sha256 88a7acee46531a1414718936ac59b2d77879011128e694a67f03dfdc1e5fcb5d（29 MB）
```

Xcode `nm` 对 rustc 1.100 的 LLVM 23 对象报 `Unknown attribute kind (102/105)` 警告，
7 个 `T` 符号仍列出、链接正常；与既有 ios-native-chain 证据同一工具链差异，非缺符号。
`.a` 由 `.gitignore` 的 `*.a` 排除、可重建，未入库。

### 2.2 三方一致：golden ↔ Rust oracle ↔ Kotlin cinterop

1. 从现有 `transport-fixed-golden.jsonl` / `transport-random-golden.jsonl` 选 94 条短输入
   用例（固定 34 + 随机 60，覆盖全部 5 个函数与 32 种 shape），期望字符串逐字取自 golden。
2. `transport-parity-oracle` 对同一批输入重放：94/94 verdict 与 golden JSON 文本**逐字节相同，差异 0**。
3. Kotlin/Native 经 cinterop 逐个真调 `libtenon_transport.a`，断言返回字符串 == golden verdict。

```
./gradlew :rust-interop:iosSimulatorArm64Test -PrustNativeRoot=/tmp/tenon-transport-spike-target \
  --rerun-tasks --no-daemon                        → 第一次：link 成功，2 FAILED（见 §3）
  修正 Kotlin 入参转换后重跑                          → BUILD SUCCESSFUL
  最终全量：xml_files=22 tests=66 skipped=0 failures=0 errors=0
    TransportIosCinteropTest: tests=4 failures=0
      fixedGoldenCasesReplayThroughCAbi  OK（34 条固定 golden）
      randomGoldenCasesReplayThroughCAbi OK（60 条随机 golden）
      keyToHexMatchesGoldenBytes         OK
      invalidShapeIsFailClosedNotACrash  OK
```

测试二进制 `test.kexe` 真链了 `libtenon_transport.a`（`:rust-interop:cinteropTenon_transportIosSimulatorArm64`
成功、link 阶段 `-ltenon_transport`），断言值来自 native 返回而非 Kotlin 重实现。

### 2.3 fail-closed（非法输入不崩、不跨 C 边界 unwind）

- Rust 单测：`null + len>0` 对 6 个入口全部返回 null 且 `out_len=0`；空数组走合法空结论。
- Kotlin 模拟器：`transport_decode_chunk(null, 3uL)` / `transport_encode_ack(null, 2uL)` /
  `transport_key_to_hex(null, 1uL)` 全部返回 null、进程不崩；
  `transport_decode_chunk(null, 0uL)` 返回字符串 `"null"`（合法"非本帧"结论），**不是** NULL 指针。

### 2.4 反向验证（排除"测试没调到 Rust"）

```
临时把 transport_fingerprint 改成恒返 "deadbeef" → 重建模拟器库 → 重跑：
  66 tests completed, 2 failed
  tf-0034: Expected <e3b0c442…b855>, actual <deadbeef>
  tp-0008: Expected <e3b0c442…b855>, actual <deadbeef>
恢复源码（sha256 3f82e02b… 与备份逐字节一致）→ 重建两目标 → 66/66 全绿，
库 sha256 回到 a5ed592b…（可复现）
```

两层都排除假绿：有 golden 断言，且恒错注入确实变红。

### 2.5 不回退：门禁全集 / cargo test

```
AGENTS §1 门禁全集（含 transportParity / transportRandomDiff 及两者 SelfTest）--continue：
  BUILD SUCCESSFUL，GATES_EXIT=0，98 actionable tasks
  transportParityGate:        固定 golden 36/36 verdict 对齐，差异 0；高位帧 2 条两端均拒收
  transportRandomDiffGate:    随机 500/500 对齐，未解释差异 0；seed=20261122，高位帧 6 条两端均拒收
  transportParityGateSelfTest / transportRandomDiffGateSelfTest：反向注入逐条判红
python3 tools/unused-imports.py --check           → OK
python3 tools/check-design-palette.py --css-vars  → OK（原型 + 桌面 Web UI）
```

全量 Gradle 中有既存的 `:desktopApp:copyTenonJniNative` SKIP（本机未解析到 JNI 库，
打印"这不是通过"）；它不是本次门禁清单项，本次也未改 JNI 路径。

---

## 3. 过程中发现并修掉的问题（记录以免误读为 native 缺陷）

第一轮 Kotlin 测试 2 红：`tf-0002` 期望 `…0300ff10`、实际 `…03000050`。
根因是**测试侧**把 `ByteArray` 直接 `reinterpret<LongVar>()` 传给 `const int64_t*`：
C 按 8 字节/元素读，越界读到栈垃圾。Rust 侧 wire 是对的（每元素一个字节值的 `Vec<i64>`，
与 oracle 的 `as_i64_vec` 同形）。修法：`LongArray(size) { byte.toLong() and 0xFF }` 再 pin，
不 reinterpret；已写进可复制模板的常见坑表。

---

## 4. 诚实边界（没验到的部分）

- **只验证了一个 crate**：`tenon-transport`。其它桌面 core crate 尚未复制本安装法；
  可复制步骤与坑已抽象成 `docs/desktop-rust-core-to-mobile-cabi-template.md`，但
  "模板存在"不等于"其它 crate 已接"。
- **只跑模拟器**：`aarch64-apple-ios-sim` 上 `iosSimulatorArm64Test` 真调；设备库
  `aarch64-apple-ios` 只编译出静态库（sha256 见 §2.1），**未在真机 iPhone 上 link/启动/运行**。
- **没有切权威**：未改任何开关默认值、未装 shadow、未改判据 crate；桌面/JVM/Android
  路径一字未动。C ABI 只是可调用出口，生产是否采信 Rust 值是后续独立决策。
- **94 条不是穷尽**：从 36 固定 + 500 随机里选了短输入样本（便于嵌入 Kotlin 源），
  全量 536 条仍由既有 `transportParityGate` / `transportRandomDiffGate` 在 JVM 侧守着；
  本 spike 证明的是移动端真调到同一份逻辑并逐字节对齐，不是随机/穷尽证明。
- **`key_from_hex` 未导出**：Kotlin 生产无 oracle，硬导出会造第二 wire 形状（见 §1）。
- **体积与依赖**：静态库 29 MB 未 strip（含 luciola/tokio/serde_json/sha2 依赖）；
  不入库、可重建。交叉编译与 Gradle 链接都通过显式 `/tmp` target + `-PrustNativeRoot`
  传路径，构建脚本内无个人绝对路径；因用全新 target 目录，其它 crate 的 `.a` 从已有
  共享 target 复制进同一目录后才能链接全部 cinterop（这是装配前提，不是新依赖）。
- **反向验证只注入了一个出口**（fingerprint）：足以证明测试真调到 native，但不等价于
  对 6 个出口逐一做恒错注入。

---

## 5. 复制入口

`docs/desktop-rust-core-to-mobile-cabi-template.md`：Step 1–8 + 复制清单 + 常见坑。
先查该 crate 是否已有 c_abi、skill references 是否已有同主题（本次均确认没有），
再按模板逐步装配并真跑反向验证。
