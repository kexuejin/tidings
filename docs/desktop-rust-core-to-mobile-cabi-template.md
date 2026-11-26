# 模板：把任意纯逻辑桌面 core crate 接成移动端可真调用的 C ABI

> 可复制配方。已知落地实例见 `design/runtime-evidence/transport-cabi-mobile-spike.md`
> （transport 一个 crate + iOS 模拟器）；本文件只讲**通用步骤**，不把某一 crate 的
> 函数名、常量或 golden 值写进模板。
>
> 查重记录：`dual-impl-parity-gate` skill 的 references（golden-parity-gate /
> random-differential / single-source-guards / native-shadow-dualrun-closed-loop）
> 均不覆盖 C ABI / cinterop 装配，因此模板落在 `docs/`，未重复造同主题 reference。

## 0. 适用范围（先判断能不能用本模板）

| 条件 | 要求 |
|---|---|
| crate 形态 | 纯函数、无平台耦合（不依赖 JVM/JNA、socket、文件系统、全局状态） |
| 对拍前置 | 已有固定 golden + 随机差分门禁证明与权威实现逐字节一致 |
| 本模板**不做** | 改权威切换/开关/判据 crate、改门禁、接 shadow、切生产实现 |
| 目标 | 移动端 Kotlin/Native 通过 cinterop 真调到与桌面同一份 Rust 逻辑 |

若 crate 里有 async/网络/IO 函数，**只导出其中纯函数子集**，其余如实标注不导出，
不要为了"覆盖全部"硬凑一个第二 wire 形状。

## 1. 七步装配

下面所有 `<...>` 是占位符，按目标 crate 替换：

- `<crate-dir>`：目录名，如 `foo`
- `<crate-name>`：Cargo 包名，如 `tenon-foo`
- `<lib-stem>`：静态库名去掉 `lib`/`.a`，如 `tenon_foo`
- `<API>`：导出符号的统一前缀，如 `foo`
- `<pkg>`：cinterop Kotlin 包名，如 `com.kapp.tenon.rust.foo`

### Step 1 — `crates/<crate-dir>/src/c_abi.rs`（新增）

wire 规则（与 `crypto-stdlib` / `protocol` / `session` / `persist` 现成模板同构）：

| 规则 | 具体做法 |
|---|---|
| 导出标记 | `#[unsafe(no_mangle)] pub unsafe extern "C" fn <API>_<name>(...)` |
| 字节数组入参 | `(const <elem> *ptr, size_t len)`；`ptr == null && len > 0` 直接返回 null；`null + 0` 视为空数组 |
| 文本入参 | UTF-8 `(const char *ptr, size_t len)`；非法 UTF-8 返回 null |
| 数值/标志入参 | 保持 Rust 原类型对应的定宽 C 类型（`int64_t` / `int32_t`），不要为了对称把 Int 提升成 Long |
| 返回值 | 调用方持有的 UTF-8 buffer；字节长度写 `*out_len`；配套 `<API>_free(char* ptr, size_t len)` |
| 失败语义 | panic 或非法形状 → null 且 `*out_len = 0`；**绝不跨 C 边界 unwind**（`catch_unwind` 包住函数调用和序列化） |
| "真实空结论" vs "缺席" | 业务上的 `None` / `null` 必须序列化成**普通字符串**（如 `"null"`）返回；只有 panic/非法形状才返回 NULL 指针，两者不可混用 |
| 与 golden 对齐 | 返回字符串直接用对拍 oracle 的 verdict 编码，Kotlin 侧零翻译即可与 golden 对拍 |

骨架：

```rust
use std::ffi::c_char;
use std::panic::catch_unwind;
use std::slice;

fn input_i64(ptr: *const i64, len: usize) -> Option<Vec<i64>> {
    if ptr.is_null() {
        if len == 0 { Some(Vec::new()) } else { None }
    } else { Some(unsafe { slice::from_raw_parts(ptr, len) }.to_vec()) }
}

fn ret(value: Option<String>, out_len: *mut usize) -> *mut c_char {
    if !out_len.is_null() { unsafe { *out_len = 0 } }
    let Some(text) = value else { return std::ptr::null_mut() };
    let boxed = text.into_bytes().into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut c_char;
    if !out_len.is_null() { unsafe { *out_len = len } }
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn <API>_<name>(
    input: *const i64, input_len: usize, out_len: *mut usize,
) -> *mut c_char {
    let Some(owned) = input_i64(input, input_len) else { return ret(None, out_len) };
    // 先把裸指针变成 owned 值，再 catch_unwind：闭包不捕获裸指针。
    let wire = catch_unwind(|| call_pure_function(&owned));
    ret(wire.ok().flatten(), out_len)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn <API>_free(ptr: *mut c_char, len: usize) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(slice::from_raw_parts_mut(ptr as *mut u8, len))) };
    }
}
```

同一文件加 `#[cfg(test)] mod tests`：至少覆盖 (a) 一条 golden 形状、
(b) `null + len>0` 对所有入口都返回 null 且 `out_len=0`、(c) 业务空结论返回普通字符串而非 NULL。
本机 `cargo test -p <crate-name>` 必须全绿。

### Step 2 — Cargo.toml + lib.rs

```toml
[lib]
# rlib 保留既有 Rust/JNI 消费者；staticlib 供 Kotlin/Native 链接。
crate-type = ["rlib", "staticlib"]
```

```rust
/// 移动端 Kotlin/Native cinterop 的 C ABI 出口（原路径不受影响）。
pub mod c_abi;
```

### Step 3 — `crates/<crate-dir>/src/cinterop/<api>.h`（新增）

类型映射（cinterop 据此生成 Kotlin 签名）：

| C | Kotlin/Native |
|---|---|
| `const unsigned char *` / `const uint8_t *` | `CPointer<UByteVar>?` |
| `const int64_t *` | `CPointer<LongVar>?` |
| `size_t *out_len` | `CPointer<ULongVar>` |
| `char *`（返回） | `CPointer<ByteVar>?` |
| `int32_t` | `Int` |

必须 `#include <stddef.h>` / `<stdint.h>`，用 `#ifdef __cplusplus extern "C"` 包裹，
并在注释里写明 null 指针与业务空结论的区别。

### Step 4 — `rust-interop/src/nativeInterop/<lib-stem>.def`（新增）

```properties
package = <pkg>
headers = <api>.h
headerFilter = <api>.h
staticLibraries = lib<lib-stem>.a
```

要点：`package` 决定 Kotlin import 前缀；`staticLibraries` 的文件名必须与 cargo 产物
`lib<lib-stem>.a` 逐字一致；`headerFilter` 防止把系统头一起生成进 klib。

### Step 5 — `rust-interop/build.gradle.kts`（改 2 处）

```kotlin
val rustCrates = listOf(
    // ...
    "<lib-stem>",
)
val rustCrateDirs = mapOf(
    // 仅当包名带前缀而目录名不带时才需要，例如 tenon-foo -> foo
    "<lib-stem>" to "<crate-dir>",
)
```

其余逻辑（cinterops.create / `-libraryPath` / `-l<lib-stem>` / `.a` 作为任务输入）
已由现有 17+ crate 验证，不要另写一套。`.a` 输入追踪尤其不能省：库更新后 klib 沿用旧
archive 是"装了新版本但库没升级"的同形缺陷。

### Step 6 — `rust-interop/src/iosTest/kotlin/<pkg 路径>/<Name>IosCinteropTest.kt`（新增）

调用范式（每段都可独立复制）：

```kotlin
@file:OptIn(ExperimentalForeignApi::class)
package com.kapp.tenon.rust

import <pkg>.<API>_<name>
import <pkg>.<API>_free
import kotlinx.cinterop.*

private inline fun <R> ByteArray.withLongs(block: (CPointer<LongVar>?, ULong) -> R): R =
    if (isEmpty()) block(null, 0uL)
    else usePinned { block(it.addressOf(0).reinterpret<LongVar>(), size.toULong()) }

private fun takeOut(ptr: CPointer<ByteVar>?, len: ULong): String? {
    if (ptr == null) return null
    return try { ptr.readBytes(len.toInt()).toKString() } finally { <API>_free(ptr, len) }
}

private fun callOut(call: (CPointer<ULongVar>) -> CPointer<ByteVar>?): String? = memScoped {
    val len = alloc<ULongVar>()
    takeOut(call(len.ptr), len.value)
}
```

测试分三组（缺一不是完整 spike）：

1. **golden 真调用**：把已有 golden 的输入/期望抽成用例表（id 保留，便于追溯），
   逐个经 cinterop 调 native，断言返回字符串 == golden verdict。
   测试路径上**不许有 Kotlin 重实现**，否则断言恒真。
2. **fail-closed**：`null + len>0` 返回 null、不崩；业务空结论返回普通字符串（不是 NULL）。
3. **反向验证**：临时把某个导出改成恒定错误值 → 重建库 → 该测试必须变红；恢复源码 +
   重建 → 必须全绿。没有这一步就无法排除"测试根本没调到 Rust"。

### Step 7 — 构建与验证（命令模板）

```bash
# 交叉编译（磁盘紧张时显式指定 /tmp target，不写死个人路径）
export CARGO_TARGET_DIR=/tmp/<spike>-target
cargo build -p <crate-name> --release --target aarch64-apple-ios-sim
cargo build -p <crate-name> --release --target aarch64-apple-ios      # 只编译，不在真机跑
nm -gU $CARGO_TARGET_DIR/aarch64-apple-ios-sim/release/lib<lib-stem>.a | grep ' T _<API>_'

# 模拟器真调用（路径通过 -P 传入，让 build.gradle.kts 的四级解析保持通用）
./gradlew :rust-interop:iosSimulatorArm64Test \
  -PrustNativeRoot=/tmp/<spike>-target --rerun-tasks

# 不回退：原 crate 的 cargo test + 既有对拍门禁 + 全量门禁清单
cargo test -p <crate-name>
./gradlew <AGENTS.md §1 的门禁全集> --continue
```

> 若用全新 `/tmp` target，须把其它已编译 crate 的 `.a` 一并放进同一目录（复制或
> `-PrustNativeRoot` 指向已有共享 target），因为 `:rust-interop` 每条 cinterop 测试
> 都会链接 `rustCrates` 里的全部静态库。

### Step 8 — 证据（诚实边界）

证据写入 `design/runtime-evidence/<name>.md`，至少含：工具链版本、两个 target 的
sha256 + nm 符号、模拟器测试计数、原对拍/门禁不回退读数、反向验证读数；并如实写明：
只验证了一个 crate、只跑模拟器、真机/生产权威切换/其它 crate 复制均未做。

## 2. 复制清单（照着勾）

- [ ] 查重：该 crate 尚无 c_abi；skill references 无同主题条目
- [ ] `c_abi.rs`：wire 规则齐、catch_unwind、null fail-closed、业务空结论有区分
- [ ] `Cargo.toml` crate-type + `lib.rs pub mod c_abi`
- [ ] C header（类型映射正确、extern "C" 包裹、注释说明 null 语义）
- [ ] `.def`（package / headers / headerFilter / staticLibraries）
- [ ] `rust-interop/build.gradle.kts` 两处登记
- [ ] Kotlin 三组测试（golden / fail-closed / 反向）
- [ ] `cargo test` + 双 target 编译 + nm 符号
- [ ] 模拟器测试通过 + 门禁全集绿
- [ ] 证据文件含真实读数与诚实边界

## 3. 常见坑（都踩过）

| 坑 | 后果 | 规避 |
|---|---|---|
| `.a` 没登记为 Gradle 任务输入 | 库更新后 klib 用旧 archive，反向验证"恢复后仍红" | 保留 `build.gradle.kts` 已有的 inputs 逻辑 |
| 把业务 `null` 与 NULL 指针混用 | 合法"非本帧"被误判为调用失败或反之 | 业务结论序列化成普通字符串，NULL 只给 panic/非法形状 |
| 把 `ByteArray` 直接 `reinterpret<LongVar>()` 传给 `const int64_t*` | C 按 8 字节/元素读，越界读到栈垃圾；测试稳定红但报错像"Rust 算错" | 先转成 `LongArray(size) { byte.toLong() and 0xFF }` 再 pin，**不要 reinterpret** |
| 裸指针直接进 `catch_unwind` 闭包 | 闭包捕获裸指针、编译失败或不安全 | 先 copy 成 owned Vec/String 再进闭包 |
| 为"完整"硬导出没有 oracle 的函数 | 造出第二 wire 形状、无法对拍 | 如实标注不导出（写进 header 注释与证据） |
| 把个人 target 路径写进构建脚本 | 别人 clone 下来编不过 | 只通过 `-P` / env 传入，脚本内不写死 |
| 模拟器测试没做反向验证 | 假绿（测试根本没 link 到 Rust） | 恒错注入 → 红 → 恢复 → 绿，读数入证据 |

## 4. 混合 crate：带 axum/tokio/插件运行时，如何只导出纯规则子集

`transport` 是纯 crate（§0 的前提全部满足）。**混合 crate**（一个 crate 里既有纯规则、
又有状态/IO/框架代码）是新情况，按下面加一段，不要推翻上面七步。已落地实例见
`design/runtime-evidence/control-plane-cabi-mobile-spike.md`（`tenon-control-plane`）。

### 4.1 先判能不能整 crate 静态链接

整 crate 编译到 iOS target 常常**直接失败**，不是体积问题：`control-plane` 经
`tenon-plugins` → `rquickjs-sys` 就没有任何 `aarch64-apple-ios-sim` bindings
（rustc 报 `couldn't find file .../bindings/aarch64-apple-ios-sim.rs`）。
这种依赖不是"多链接几个 .o"能绕过的 —— 必须在编译期就把它们摘出去。

### 4.2 用 feature gate 把重依赖挡在 C ABI 构建之外

| 动作 | 具体做法 |
|---|---|
| `Cargo.toml` | 加 `[features]`：`default = ["full"]`，`full = ["dep:axum", "dep:tokio", "dep:reqwest", "dep:<stateful-dep>", ...]`；把这些依赖改成 `optional = true`。**判据 JSON 用的 `serde_json` 不能 optional**（C ABI 也要用） |
| `lib.rs` | 给状态/框架部分加 `#[cfg(feature = "full")]`：`pub mod native;`、`ControlPlaneState`、`dispatch`、`build_router`、框架 `use`；纯规则函数与常量**不加** `cfg`，保持与权威构建同一份函数体 |
| 不导出什么 | 有状态的函数（`OnceLock<Mutex<_>>` 探针）和异步路由入口一律不导出，在 header 注释里**逐个列出并给理由**（见 Step 3 的"别硬凑"） |
| 构建命令 | Step 7 的 `cargo build` 加 `--no-default-features --lib`（`--lib` 跳过依赖 `full` 的 bin target）；`nm` 验符号仍照旧 |
| 不回退 | `cargo test -p <crate>`（默认 `full`）必须照跑 —— 权威行为一个字节都不能变；另跑一次 `--no-default-features --lib` 的测试只覆盖纯规则+C ABI |

> 这不是"第二份判据"：纯规则函数没有复制，C ABI 直接 `use crate::{...}` 调它们；
> feature gate 只决定**哪些依赖被编译进来**，不决定规则是什么。

### 4.3 混合 crate 的对拍落点（避免循环依赖）

- 若 Kotlin 侧的可执行权威判据在某个 :module 里，而那个模块的 `iosMain` **已经依赖**
  `:rust-interop`（本仓 `:core` 就是），就把对拍测试放到 **该模块的 iosTest**，
  同时 import 生产判据与 cinterop 符号。**不要反过来给 `:rust-interop` 加该模块依赖**
  —— 那会成环，配置期就炸。
- 若 Kotlin 判据是**私有 `handle()` 里的一串 `path == ... && method == ...`**（无纯函数可调），
  不要手抄期望表：加一个构建期生成任务，从**真实 Kotlin 生产源码**抽成 Kotlin 常量表
  （放 `:rust-interop` 的 generated commonMain，两个模块的 iosTest 都能用）。
  源码改一条路由，生成物就变，对拍必须跟着红 —— 这才叫"真跑 Kotlin 判据"的近似；
  证据里要如实说明它是**源码派生**而非运行期调用。
- 两种形态分开写清：可执行判据（如 `AppFlavor`）是**真跑 Kotlin**；源码派生判据
  （如路由表）是**从 Kotlin 真源生成**。别把后者冒充前者。

### 4.4 复制清单增补（混合 crate 专用）

- [ ] 重依赖全部 `optional` + `full` feature；默认构建 `cargo test` 全绿（权威未变）
- [ ] `--no-default-features --lib` 能编出 `.a`，`nm` 只看到纯规则符号
- [ ] header 注释逐条列出**不导出**的有状态/异步函数及理由
- [ ] 对拍测试没有制造循环依赖；"真跑 Kotlin" 与 "源码派生" 在证据里分开标注

## 5. 判断树增补：批量收尾剩余 crate 时遇到的新情况

 transport / control-plane 之后要"把剩下的 crate 都做完"，**先分类再动手**：
"做完" = 逐一判断该不该接 + 能接的接完，不是给每个目录都加 `c_abi.rs`。
已落地实例见 `design/runtime-evidence/remaining-core-crates-cabi.md`。

依次问下面五问；任一问命中"不接"就停，写明理由，不要造第二个 wire 形状：

1. **这个 crate 是桥本身吗？** `tenon-jni` 的整个职责就是 JNI bridge（`cdylib` + `jni`  crate），
   Android 已经在用它；再套一层 C ABI 是对同一能力的第二种 wire，且没有 oracle。→ 不接。
2. **入口读的是实时平台状态吗？** 无参函数如 `local_candidates()` / `ipv4_candidates()` /
   `subnet_broadcasts()` 读的是**调用那一刻本机的网卡**；其 Kotlin 对拍夹具是机器绑定的
   手动工具（README 明确"不是门禁"，换网络就红）。把它们导出到手机 = 在手机上放第二套
   平台枚举器，而且没有确定性 golden。→ **不导这些入口**，只导它们内部被拆出来的纯规则
   （`is_virtual_interface_name`、`order_candidates`、`snapshot_changed`），让移动端枚举后
   把地址喂进同一份 Rust 规则。判据：函数签名无入参 + 内部调 IO/系统 API ⇒ 平台相关。
3. **函数体真的存在吗？** "lib.rs 没有 `pub fn`" **不等于** "没有可导出逻辑"：
   `plugins` 的 `lib.rs` 只有 `struct`/`impl`，但 `card_contract` / `manifest` / `driver` /
   `seams` 子模块里有 `pub fn validate_card` / `is_known_event` / `required_permission` 等纯规则；
   `ui-data` 的 `lib.rs` 有 5 个取值域常量 + 私有 `valid()`，但主体是 `rusqlite` + `Mutex` 的
   `Store`。判断顺序：`grep pub fn` 覆盖**所有** `src/*.rs`，再看函数签名是"值进值出"还是
   "句柄/路径/时间进"；前者才可能导，后者是状态。
4. **常量已经有单一源门禁吗？** `ui-data` 的取值域由 `entitySpecParityGate` 从
   `entity-spec.json` 三栈对拍；为它再造一个 C ABI 只是搬一份常量过桥，没有新增可验证行为。
   → 不接（已有门禁守住单一源）。同理 `migration-coverage` 的 `root()` 用
   `env!("CARGO_MANIFEST_DIR")` 读仓库台账，是构建机工具，换到手机上读不到任何东西。→ 不接。
5. **crate 顶层写的是 `forbid(unsafe_code)` 吗？** `tenon-contract-rs` / `drivers` 是。
   `forbid` 无法在子模块用 `#[allow(unsafe_code)]` 降级，而 `extern "C"` + 裸指针必然 unsafe。
   三条路里选前两条，**不要改 forbid**：(a) 新建薄 `*-cabi` 兄弟 crate 依赖纯 crate 再导 C ABI；
   (b) 本轮不接，把路径写进证据；(c) 把 `forbid` 改 `deny` 是削弱 crate 级安全策略，禁止。
   同理 `rquickjs` / `axum` / `rusqlite` 这类重依赖如果 iOS 没 bindings，走 §4 的 feature gate；
   若纯规则子集本身也没有 oracle（`effect-store` 明确写着"没有 diff source"），就别为了覆盖而导。

补充两条正交判据：

- **无 Kotlin 对应函数**：`fp` / `fps` 这类 Rust 独有的证据助手可以导出，但只能用 SHA-256
  标准已知答案做自检；证据里写"新增导出、无双端对拍基准"，**不硬造一个 Kotlin 期望值**。
- **Kotlin 权威在哪个模块**：若权威函数在 `:app`（如 `isVirtualInterfaceName`）而 `:app` 的
  iOS 编译此刻是红的，就先做"前缀源码派生 + golden 语义 + Rust C ABI 重放"的门禁
  （`tools/platform-io-parity.py` 是可复制样板），并保留 `app/src/iosTest` 的真跑 differential
  等 iOS 编译恢复后启用；证据里如实写哪一层没跑起来，**别把源码派生冒充真跑 Kotlin**。

再补两条批量收尾中真实遇到的判断：

6. **Kotlin 权威是「录制用例」而不是「可现场调用的函数」时怎么对拍？** 若纯 crate 自带
   rust-anything 从 Kotlin 生产导出、逐条入库的 JSONL（`tenon-contract-rs/cases/*.jsonl`
   就是 2639 条），那些录制行本身就是权威输出，不必再现场调 Kotlin：`ok` / `error` /
   `error_type` 三个字段足以在门禁里**独立重算**每条期望 wire，再与 C ABI 真调重放比对。
   这不是"自造 golden"——录制来源是 Kotlin 生产 function；证据里要写清出处，
   并把"录制时的 Kotlin 版本"当作对拍基准的一部分。**不要复制录制用例到兄弟 crate**，
   兄弟 crate 通过 `../<纯 crate>/cases` 读同一份，避免两份用例各自腐坏。
7. **`Result<Option<T>>` / `Result<bool>` 的 wire 怎么不丢信息？** 统一用 JSON verdict：
   `{"ok":<值>}`（None 为 `null`）/ `{"err":"<完整 Rust 错误>"}`；NULL 只留给 panic 与
   非法形状（并写 `*out_len = 0`）。这样 `Ok(None)`（业务空结论）与 NULL（没验到）不混同，
   错误里的异常类型也留在 verdict 里可被门禁逐字对拍。

## 6. 薄兄弟 crate（`forbid(unsafe_code)` 的落地配方）

§5 第 5 问选路径 (a) 时的可复制顺序（首个落地实例：`tenon-contract-cabi`）：

1. `crates/<pure>-cabi/Cargo.toml`：`crate-type = ["rlib", "staticlib"]`，
   `dependencies` 里 `path = "../<pure>"` + `serde` + `serde_json`（JSON wire 是正常依赖，
   因为重放用例在 `cargo test` 里跑）。**不改纯 crate 的任何一行**（尤其 forbid）。
2. `src/lib.rs` 只写 `pub mod c_abi;`；`src/c_abi.rs` 每个导出函数三步：解析 JSON 数组参数 →
   `catch_unwind(|| verdict(<pure>::<module>::<fn>(args)))` → `ret(...)` 写 caller-owned buffer。
   门禁用"剥注释后必须出现 `tenon_contract_rs::<mod>::<fn>`"守住"没有第二处实现"。
3. `src/cinterop/<stem>.h` + `rust-interop/src/nativeInterop/<stem>.def` + `build.gradle.kts`
   的 `rustCrates` 列表（目录名 = stem 的 `_`→`-`，通常无需加 `rustCrateDirs` 映射）。
4. 对拍门禁三层：单一源委托/头文件守卫 + 录制权威独立重算 + cargo 真调重放；
   自检至少注入"委托改自造结论 / 头文件删声明 / 录制期望翻转 / 缺输入 SKIP 与
   `--require-artifact` 升 FAIL"逐条必红（`tools/tenon-contract-parity.py` 是可复制样板）。
5. 反向注入：临时把一个导出的 verdict 改成常量 → 只重建 sim `.a`、**不加 `--rerun-tasks`**
   跑 `iosSimulatorArm64Test` → 该测试必红；恢复源码 + 重建 → 必胜。证明 Kotlin 真链到新库。

**两个踩过的坑**（复制到别的 crate 时先验）：

- Python 的 `str.splitlines()` 会把 JSON 字符串里的 U+2028 / U+0085 当换行，把录制行或
  `CASE` 输出切成两半；Rust 的 `str::lines()` 只按 `\n` 切。**门禁里一律用 `.split("\n")`**，
  且 `CASE` 行的每个 token 都先 `serde_json::to_string` 成单个 JSON 字符串字面量
  （含空格/emoji 的 args 数组也要 double-quote），否则解析计数会莫名少几条。
- `keys` / `cooldown` 等模块的录制用例可能是同一份输入录了两遍，重放计数要按
  `(fn, args)` 做**多重集合**（每重放一条 pop 一条），不能用 dict 直接覆盖。
