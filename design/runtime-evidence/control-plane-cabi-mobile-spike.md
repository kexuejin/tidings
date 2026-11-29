# 第二个可复制 spike：桌面混合 crate `tenon-control-plane` 纯规则 → 移动端 Kotlin/Native 真调用 + 双端对拍

> worktree `refactor/ra-orch`，HEAD `094aa60d`。本轮只做一件事：给 `tenon-control-plane`
> 加 C ABI、把**纯规则判据**链进 Kotlin/Native，在 iOS **模拟器**上真调，并把 Kotlin 现有
> `AppFlavor` / 控制面路由判据与之对拍。未改权威、开关、判据 crate、既有门禁；
> 通用配方见 `docs/desktop-rust-core-to-mobile-cabi-template.md`（transport spike 写的，
> 本轮只补了「混合 crate」一节 §4）。

---

## 1. 改了什么（范围边界）

| 位置 | 改动 |
|---|---|
| `crates/control-plane/src/c_abi.rs`（新） | 9 个 `#[unsafe(no_mangle)] extern "C"`：`control_plane_{flavor_fields, flavor_from_id, check_binding, check_request_flavor, known_route, is_native_route, base_routes, all_routes, free}`。全部直接 `use crate::{...}` 调权威纯规则函数，**没有第二份判据**；`catch_unwind` 包裹；`int32_t` flavor（0=release/1=debug）、UTF-8 `(const char*, size_t)` 文本、`size_t* out_len`、caller-owned buffer；非法形状 null + `out_len=0` |
| `crates/control-plane/Cargo.toml` | `[lib] crate-type = ["rlib","staticlib"]`；新增 `[features]`：`default=["full"]`，`full` 含 axum/tokio/reqwest/tenon-plugins/tenon-transport/tenon-platform-io/tenon-protocol/tenon-ui-data 且全部 `optional`；`serde_json` 保持非 optional（C ABI verdict JSON 要用） |
| `crates/control-plane/src/lib.rs` | `pub mod c_abi;`；给 `pub mod native` / `ControlPlaneState` / `dispatch` / `build_router` / 框架 `use` 加 `#[cfg(feature="full")]`。**纯规则函数与 ROUTES 无 `cfg`** —— 权威构建与 C ABI 构建编译的是同一份函数体 |
| `crates/control-plane/src/cinterop/control_plane.h`（新） | 上述符号声明；`extern "C"` 包裹；逐条列出**不导出**的有状态/异步函数及理由 |
| `rust-interop/src/nativeInterop/tenon_control_plane.def`（新） | `package = com.kapp.tenon.rust.controlplane`，`staticLibraries = libtenon_control_plane.a` |
| `rust-interop/build.gradle.kts` | `rustCrates` 加 `tenon_control_plane`、`rustCrateDirs` 加目录映射；新增 `generateKotlinControlPlaneRoutes` 构建任务：从**真实 Kotlin 生产源码** `ControlPlane.kt` 的 `method ==` / `path ==` 判据抽成 Kotlin 常量表 `KotlinControlPlaneRoutes`（放 generated commonMain，两个模块的 iosTest 都能用）；其余 cinterop / `-l` / `.a` 输入追踪沿用既有逻辑 |
| `rust-interop/src/iosTest/.../ControlPlaneCabiIosCinteropTest.kt`（新） | 4 组：golden native 真调、fail-closed、route 对拍（52 条）、invalid shape |
| `core/src/iosTest/.../ControlPlaneFlavorParityIosTest.kt`（新） | 3 组**真跑 Kotlin `AppFlavor` ↔ Rust C ABI** 逐字段对拍（`:core` 的 iosMain 本来就依赖 `:rust-interop`，不成环） |
| `docs/desktop-rust-core-to-mobile-cabi-template.md` | 只新增 §4「混合 crate：带 axum/tokio/插件运行时如何只导出纯规则子集」+ 复制清单增补；已有七步未重写 |

**明确不导出**（header 注释逐条写明）：`tauri_probe_value`（`OnceLock<Mutex<Option<String>>>` 全局状态）、
`build_router` / `dispatch` / `native::dispatch`（axum/tokio/reqwest 异步运行时）。它们是状态/IO，
不是纯规则，导出就要造第二种 wire 形状且无 oracle 可对拍。

**为什么必须 feature gate**：整 crate 交叉编译 iOS 模拟器直接失败 —— `tenon-plugins → rquickjs-sys`
没有 `aarch64-apple-ios-sim` bindings（rustc 报 `couldn't find file .../bindings/aarch64-apple-ios-sim.rs`，
并提示 "rquickjs probably doesn't ship bindings for platform aarch64-apple-ios-sim(n/a)"）。
把重依赖置入 `full`，用 `--no-default-features --lib` 构建静态库，只把 `serde_json` 编进来。
**默认 `full` 构建一字未改**，权威行为不受影响（见 §6）。

---

## 2. 真跑读数

### 2.1 工具链 / 编译 / 符号 / 产物

```
rustc 1.100.0 (0ef1bc386 2026-11-09) / cargo 1.100.0 (3acc79c0c 2026-11-05)
aarch64-apple-ios-sim 与 aarch64-apple-ios 均已安装
CARGO_TARGET_DIR=/tmp/tenon-transport-spike-target   （磁盘 3.9 Gi 的外接卷不建 target；
  该目录已有其余 22 个 cinterop 静态库，复用它作为 :rust-interop 的 -PrustNativeRoot）

cargo build -p tenon-control-plane --release --target aarch64-apple-ios-sim \
       --no-default-features --lib                  → exit 0（2.78s）
cargo build -p tenon-control-plane --release --target aarch64-apple-ios \
       --no-default-features --lib                  → exit 0（设备库只编译，未在真机跑）

nm -gU libtenon_control_plane.a | grep ' T _control_plane_'  → 9 个 T 符号（sim/device 一致）：
  _control_plane_{all_routes, base_routes, check_binding, check_request_flavor,
                  flavor_fields, flavor_from_id, free, is_native_route, known_route}
  没有 tauri_probe / build_router / native::dispatch 等有状态符号（见 §1）

模拟器库 sha256 cd362170fdea898d2c1d2d122313de74c8c1b28c313f2e5f9cadd17d3a35a9a9（18 MB）
设备库   sha256 f686f2e6db8d4da9fe5e7116c6c8d75ecaf2fb0e5f2ac84439377046843b10b5（18 MB）
.a 由 .gitignore 的 *.a 排除、可重建，未入库。
```

Xcode `nm` 对 rustc 1.100 的 LLVM 23 对象仍可能报 `Unknown attribute kind` 警告，
符号列出与链接正常；与既有 transport / ios-native-chain 证据同一工具链差异。

### 2.2 双端对拍（真跑 Kotlin 与 Rust，逐条一致）

**flavor（可执行判据，真跑 Kotlin）**：`:core` 的 iosTest 里真实例化
`AppFlavor.of(FlavorMode.RELEASE/DEBUG)`，读它的每个字段，与同一二进制里 cinterop 真调
Rust C ABI 的 `flavor_fields` JSON 逐字段比。期望值**全部来自 Kotlin 生产对象**，不是手抄常量。

| 字段 | Kotlin `AppFlavor.Release` | Rust C ABI | Kotlin `AppFlavor.Debug` | Rust C ABI |
|---|---|---|---|---|
| id | release | release | debug | debug |
| controlPlanePort | 8788 | 8788 | 18788 | 18788 |
| udpPort | 17878 | 17878 | 27878 | 27878 |
| tcpPort | 17879 | 17879 | 27879 | 27879 |
| mdnsServiceType | `_relay._udp` | `_relay._udp` | `_relay-debug._udp` | `_relay-debug._udp` |
| scheme | relay | relay | relay-debug | relay-debug |
| dataDirSuffix | `""` | `""` | `" Debug"` | `" Debug"` |

`from_id`、`check_binding`、`check_request_flavor` 也逐条一致：本轨端口/声明 `"ok"`；
串轨端口/声明与未知声明 `"err"`；无声明（Rust `None`，C NULL+0）`"ok"`；未知 id 返回普通字符串
`"null"`（不是 NULL 指针）。**没有发现 Kotlin/Rust 分歧**（见 §5）。

**route（源码派生判据，从 Kotlin 真源生成）**：`ControlPlane.handle()` 里路由是私有 `when`
分支，没有可调用的纯 Kotlin 路由函数。构建任务从 `ControlPlane.kt` 真源抽 `method ==` /
`path ==` 判据生成 `KotlinControlPlaneRoutes.ALL`（52 条），iosTest 与 Rust C ABI 对拍：
- `all_routes` 的 52 条 `(method,path)` 与生成表**集合相等**；
- 每条 Kotlin 路由经 `known_route` 都是 `"true"`；`is_native_route` 对 `/agent/` 路由 `"false"`、
  其余 `"true"`；`DELETE /healthz` `"false"`；
- `base_routes` 与生成表去掉 `/agent/` 后的 `"METHOD PATH"` 集合相等。

```
./gradlew :rust-interop:iosSimulatorArm64Test -PrustNativeRoot=/tmp/tenon-transport-spike-target \
  --rerun-tasks --no-daemon                       → BUILD SUCCESSFUL
  ControlPlaneCabiIosCinteropTest: tests=4 failures=0（golden / fail-closed / route 52 条 / 非法形状）
  :rust-interop 全量 xml_files=23，新增本类 4 条全绿，既有 22 个 cinterop 测试无回退

./gradlew :core:iosSimulatorArm64Test -PrustNativeRoot=/tmp/tenon-transport-spike-target \
  --tests 'com.kapp.tenon.core.controlplane.ControlPlaneFlavorParityIosTest' \
  --rerun-tasks --no-daemon                        → BUILD SUCCESSFUL
  ControlPlaneFlavorParityIosTest: tests=3 skipped=0 failures=0
    everyKotlinAppFlavorFieldMatchesRustCAbi / bindingVerdictsMatchKotlinPortSingleSource /
    requestFlavorVerdictsMatchKotlinDeclarationRule
```

测试二进制真链了 `libtenon_control_plane.a`（`:rust-interop:cinteropTenon_control_planeIosSimulatorArm64`
成功、link 阶段 `-ltenon_control_plane`；`.a` 被复制进 klib 的 `included/`）。断言值来自 native 返回。

### 2.3 fail-closed

- Rust 单测：`null + len>0` 对 4 个文本入口全部返回 null 且 `out_len=0`；非法 flavor code（9/-1）null。
- Kotlin 模拟器：`control_plane_flavor_from_id(null,1uL)` / `check_request_flavor(0,null,3uL)` /
  `known_route(null,1uL,...)` / `is_native_route(null,1uL,...)` 全部返回 null、进程不崩；
  `fromId("")` 返回字符串 `"null"`（合法 business verdict），**不是** NULL 指针。

### 2.4 反向验证（排除「测试根本没调到 native」）

```
临时把 control_plane_check_binding 改成恒返 "ok"（注入后的 lib sha256
21a6f9838b5d848e8d0ec0d073d1130ea923c8c899f0034672d7d629811e29b8）→ 重建模拟器库：

  :rust-interop iosSimulatorArm64Test（ControlPlaneCabiIosCinteropTest）
    4 tests completed, 1 failed
    bindingAndRequestVerdictsAreFailClosed：Expected <err>, actual <ok>

  :core iosSimulatorArm64Test（ControlPlaneFlavorParityIosTest）
    3 tests completed, 1 failed
    bindingVerdictsMatchKotlinPortSingleSource：cross-flavor port must be refused: RELEASE.
      Expected <err>, actual <ok>

恢复源码 → 重建两目标 → 库 sha256 回到 cd362170… / f686f2e6…（逐字节可复现），
两个测试类重新全绿（4/4 与 3/3）。
```

两层都排除假绿：有断言，且恒错注入确实变红、恢复确实回绿。
（第一次注入写成 `Option<Option<String>>` 编译失败、未产出新库，测试仍绿 —— 已修正为正确类型后重做，
上面的 sha256 变化证明这次注入真的进了二进制。）

### 2.5 不回退：权威构建 / 既有门禁

```
cargo test -p tenon-control-plane（默认 full，权威行为）
  lib 12 + 集成 1+1+3+1 = 18 passed / 0 failed
cargo test -p tenon-control-plane --no-default-features --lib（纯规则 + C ABI）
  8 passed / 0 failed

python3 tools/unused-imports.py --check                       → OK
python3 tools/check-design-palette.py --css-vars              → OK（原型 + 桌面 Web UI）
AGENTS §1 门禁全集（含 protocol/transport/session/persist/crypto/QR 各 parity +
  RandomDiff + SelfTest + nativeShadowClear 等）--continue：
  BUILD SUCCESSFUL，GATES_EXIT=0，98 actionable tasks（63 executed / 35 up-to-date）
  protocolParityGate：录制输入 Kotlin 权威 vs Rust 逐条一致
  transportParityGate 36/36、transportRandomDiffGate 500/500（高位帧两端均拒收）
  cryptoParityGate 62/62、qrParityGate 61/61、validationParityGate 73/73
  qrRandomDiffGate 500/500、cryptoRandomDiffGate 800/800、protocolRandomDiffGate 500/500
  sessionRandomDiffGate 500/500、persistRandomDiffGate 600/600
  各 *SelfTest 反向注入逐条判红；nativeShadowClearGate PASS（四门分歧清零）

八模块测试（AGENTS §1 清单，`--continue --max-workers=1`）：`BUILD FAILED in 6m 10s`，
83 actionable tasks；5 个模块绿（`:app:jvmTest` / `:cli:test` / `:agent-contract:test` /
`:orchestration:test` / `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest`），
3 个模块红共 12 条，**全部是既有环境失败，与本轮增量无关**：
  - `:core:jvmTest` 10 条（`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6）：
    `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` —— 本机未配 native 库路径；
  - `:agentNode:test` 1 条（`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`）：
    预期 UNKNOWN 实得 AUTHENTICATED —— 本机 `agy` CLI 环境；
  - `:desktopApp:test` 1 条（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`）：
    对 `desktopApp/build.gradle.kts` 的既有源码守卫，本轮未碰该文件。
交叉验证：在同一 HEAD `094aa60d` 的干净旁路工作树（无本轮改动）重跑
`LuciolaNativeDirResolutionTest`，**同样 5 tests / 1 failed**；且 `design/runtime-evidence/
phase02-local.md` 与 `native-shadow-clear-gate.md` 已逐条记录这 12 条为环境前置失败。
本轮不改它们、不刷基线、不放宽断言。
```

> `full` 构建仍包含 axum/tokio/rquickjs，在 macOS 宿主可编译；iOS 目标只编 `no-default-features`
> 的纯规则子集。feature gate 改变的是**编译进哪些依赖**，不是规则本身。

---

## 3. 过程中发现的问题（都不是 native 缺陷）

1. **整 crate 交叉编译失败**：`rquickjs-sys` 无 iOS-sim bindings（见 §1）。修法是 feature gate，
   不是硬凑绑定 —— 这是「混合 crate 只导出纯规则子集」这一新情况的由来，已补进模板 §4。
2. **cinterop 把 `const char *` 映射成 Kotlin `String?`** 而非 `CPointer<ByteVar>`（与
   `crypto-stdlib` seam 一致）；`size_t len` 仍单独传。测试侧改为直接传 Kotlin String +
   `utf8Len = encodeToByteArray().size`，不再 pin/reinterpret。Rust wire 未动。
3. **路由表数量**：Kotlin 真源抽出的路由是 52 条（不是估算的 49），测试断言按真实读数钉为 52。

---

## 4. 分歧结论

**没有发现 Kotlin/Rust 分歧**：flavor 的 7 个字段、3 类判据 verdict、52 条路由判据逐条一致
（§2.2）。因此本轮**没有**需要「以谁为准」的产品口径裁决，也没有新增钉值的 parity 门禁 ——
只在 `:rust-interop` / `:core` 的 iosTest 里放了差分测试，二者都依赖真实 Kotlin 真值/真源。
若未来任一侧端口或路由改动而另一侧没改，这两组测试会直接红。

---

## 5. 诚实边界（没验到的部分）

- **只导出了纯规则**：有状态的 `tauri_probe_value` 与异步/框架入口 `build_router` / `dispatch`
  / `native::dispatch` 一律未导出（理由见 header 与 §1）。「两端共用一份 Rust」的证明范围**仅**
  flavor 与路由纯规则，不覆盖控制面运行期裁决。
- **route 判据是源码派生，不是运行期调用 Kotlin**：`ControlPlane.handle()` 是私有 JVM handler，
  没有可在 iOS 跑的纯 Kotlin 路由函数；对拍用的是构建期从真源生成的 Kotlin 常量表。
  flavor 判据则是**真跑 Kotlin `AppFlavor`**（`:core` iosTest），两者不混为一谈。
- **只跑模拟器**：`aarch64-apple-ios-sim` 上真调；设备库 `aarch64-apple-ios` 只编译出静态库
  （sha256 见 §2.1），**未在真机 iPhone 上 link/启动/运行**。
- **没有切权威**：未改任何开关默认值、未装 shadow、未改判据 crate；桌面/JVM/Android 路径一字未动。
  C ABI 只是可调用出口，生产是否采信 Rust 值是后续独立决策。
- **静态库是 no-default-features 构建**：18 MB（只含 serde_json），与桌面 `full` 构建不是同一产物；
  同一份规则源码经不同 feature 编译。这与 transport spike（整 crate 静态库）不同，是本 crate 的硬约束。
- **反向验证只注入了一个出口**（`check_binding`）：足以证明测试真调到 native，不等价于对 9 个出口
  逐一做恒错注入。
- **体积与依赖**：`.a` 由 `*.a` 忽略、可重建；交叉编译与 Gradle 链接都通过显式 `/tmp` target +
  `-PrustNativeRoot` 传路径，构建脚本内无个人绝对路径。因复用已有共享 target，其余 22 个 cinterop
  `.a` 已在同一目录，装配前提已满足。
- **52 条不是穷尽**：覆盖从 Kotlin 真源抽出的全量路由表；对拍证明移动端真调到同一份逻辑并逐条对齐，
  不是对 `handle()` 运行期行为（鉴权、插件 token、webhook 前缀等分支）的证明。

---

## 6. 复制入口

`docs/desktop-rust-core-to-mobile-cabi-template.md` Step 1–8（通用七步）+ §4（混合 crate 专用）。
先查该 crate 是否已有 c_abi、skill references 是否已有同主题（本次均确认没有），
再按模板装配并真跑反向验证。
