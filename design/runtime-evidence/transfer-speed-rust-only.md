# nextTransferSpeed：判据 3 落地——Rust 唯一实现 + 缺库 fail-fast

> 复用 `truncate-table-text-rust-only.md` / `truncate-table-text-ios-cinterop.md` /
> `docs/desktop-rust-core-to-mobile-cabi-template.md` 三步范本，把
> `TransferManager.nextTransferSpeed`（传输速度 EMA 采样）迁成 Rust 唯一实现。
> Kotlin 只剩薄桥；`resolveAfterAcceptGrace` 是 suspend，本轮不碰。

## 1. 工作树与构建纪律

| 项 | 读数 |
|---|---|
| 工作树 | `refactor/ra-orch` @ `4564f69f`（复用，未新建 worktree；本轮改动未提交） |
| 工具链 | rustc/cargo `1.100.0`、rust-anything `2.1.0`、kotlinc `2.4.21` |
| rust-anything 副本仓 | `/private/tmp/transfer-speed-probe`（最小干净副本，只放目标纯函数 + class/常量原样副本 + 无损 carrier） |
| cargo target | `CARGO_TARGET_DIR=/private/tmp/ra-transfer-speed-target`（host）、`/private/tmp/tenon-jni-target-tt`（JNI）、`/private/tmp/tt-cabi-target`（iOS，复用上一轮 sim target） |
| iOS | 只编 `aarch64-apple-ios-sim`，**未重编 device target**；sim staticlib `libtransfer_speed.a` 18,679,800 B，sha256 `e5c2d00aac06d2a8e3a0e5a0a155d3005d39659aa8f859402b4f29aabd68a818` |
| JNI dylib | 3,259,408 B，sha256 `98fa873a3c2cb8ba2bd9fdd78657c8cafd8aaf300d11476749428eecf6409b3d`；只放回本机预置目录 `desktopApp/resources/common/native` 与 `/private/tmp/libtenon_jni.dylib.speed-stage`，**不入仓** |
| 源码盘 | 全程未在 `crates/**/target` 落构建产物（源码盘仅 2.5 GiB 空闲） |

## 2. 迁移闭环（工具真跑）

| 步 | 判据 | 读数 |
|---|---|---|
| analyze | `rust-anything analyze . --lang kotlin --json` | 1 unit，readiness 68，status ready，bridgeable 1，parse_errors 0 |
| bridge | `rust-anything bridge . <unit> --name transfer-speed-rs` | 导出 `nextTransferSpeedWire(6 args) -> List<String?>` |
| record | `record --count 200 --inputs inputs-boundary.jsonl` | **304 cases**（266 生成 + 38 自定义边界），0 threw |
| build | `rust-anything build` | `libtransfer_speed_rs.dylib` |
| diff | `rust-anything diff` | **304/304 cases match** |
| gate | `rust-anything gate` | **13/13 pass**（fmt/clippy/cargo test/unsafe/lockfile/ported/size/errors/panics/build/api/behavior） |

### 2.1 无损 carrier（为什么 Double 能逐字节对拍）

- `TransferSpeedSample` / `Map<String, Long>` / `Double?` 是 rust-anything 2.1.0 无法直接导出的形状，
  仿上一轮 `Pair -> List<String?>` 做法做无损 carrier：`[nowMs, emaBps 原始位(signed Long 十进制), encodedPerFile]`。
- EMA 以 **IEEE-754 原始位**承载，不走 `Double.toString()` / Rust `Display`，避开两边浮点文本
  格式差异；`Map` 编码为 `hex(utf8(key))=value` 规范串并按 hex 字节排序（避开 Kotlin UTF-16 与
  Rust UTF-8 排序差异）。Kotlin 侧用 `toBits()` / 平台 `doubleFromBits`（JVM `longBitsToDouble`，
  iOS cinterop `reinterpret`）逐位还原。
- 自定义 38 条边界含：prev=null、elapsed 0/1/499/500/501、多文件 Map（含中文/emoji/含分隔符 key）、
  done 回退触发 `coerceAtLeast`、`Long.MAX/MIN` 与 i64 回绕、`emaBps` 的 0/负/-0/NaN/±Inf/次正规/DBL_MAX、
  以及畸形 carrier（无 `=`、坏 hex、坏 long、重复键）。304 条全部逐字节一致，**Kotlin Double 与
  Rust f64 的乘加舍入在本机同 CPU 上完全一致，没有出现位差**。
- **踩过并修掉的坑（不可回退）**：Kotlin `Double.toBits()` 会把非规范 NaN 载荷折叠成规范 NaN
  （`0x7ff8000000000000`），导致 98 条带 NaN 载荷的 golden 在生产薄桥上失败，虽然 oracle 重放
  全绿。修法是 commonMain 声明 `transferSpeedDoubleFromBits` / `transferSpeedDoubleToRawBits`
  两个 expect/actual：JVM 用 `java.lang.Double.longBitsToDouble/doubleToRawLongBits`，iOS 用
  cinterop 内存 reinterpret。修完 `:core:jvmTest --tests '*Transfer*'` 89/89 绿，iOS 12 条子集
  与 C ABI 304 条全绿。**这是「Double 逐字节」判据里最容易被假绿掩盖的一层，必须有原始位
  通道，不能只靠 oracle 对拍。**

## 3. 双端接入与判据 3

- 新 crate `crates/transfer-speed`（零第三方依赖，仅 `serde_json` 给 oracle/测试）：`pure.rs` 保留
  `#![forbid(unsafe_code)]` 且是唯一实现；`wire.rs` 是 JNI/C ABI 共用的 8 段入参 / 4 段出参 wire；
  `c_abi.rs` 只有 unsafe 接缝；`bin/transfer-speed-oracle.rs` 是门禁唯一 oracle。
- JVM：`CryptoRustBridge.nativeOnlyNextTransferSpeed` → `CryptoRustBridge.nextTransferSpeed` JNI；
  `TransferSpeedSupport` 无 fallback / 无双跑，缺 hook / hook 抛错 / 非法 wire 一律 fail-fast，文案带
  `TENON_RUST_LIB` / `-Dtenon.rust.lib` / iOS staticlib 补库方法。
- iOS：cinterop 头 + `.def` + `rust-interop` 装配，`TransferSpeedIosNative.wire` 真调
  `transfer_speed_wire_c`，`TransferSpeedShadow.ios.kt` 从 `install(null)` 换成真 verdict。
- `TransportManager.nextTransferSpeed` 只剩
  `= TransferSpeedSupport.decideNextSpeed(prev, fileId, done, nowMs)`；采样间隔常量、EMA 系数、
  `coerceAtLeast`、Map 合并全部从 Kotlin 生产源码删除；`sampleSpeed`（:329 调用点）未改，
  返回等价 `TransferSpeedSample`。

## 4. 验证（真跑）

| 判据 | 命令 / 读数 |
|---|---|
| 新 JNI 符号门红→绿 | 旧 dylib：`verify-tenon-jni-native.py --require-artifact` FAIL（缺 1/13 `..._nextTransferSpeed`）；重建后 `符号校验 13/13 命中 —— PASS` |
| 对拍门禁 | `python3 tools/transport-speed-parity.py --check` → `PASS 304/304 ...（EMA 原始位逐字节）` |
| 量具自检 | `--self-test` → 正向 1 绿 + **反向 10 红** + 缺 oracle SKIP（注入含：翻转 EMA 位、改期望、少录、两处常量漂移、把 EMA 算法写回 Kotlin、薄桥退回内联、Support 重新引入 fallback、两端 hook 绕开 Rust） |
| Gradle 门禁 | `:transportSpeedParityGate` / `:transportSpeedParityGateSelfTest` 注册于根 build，三处同源（AGENTS §1/§2.1、README、CI） |
| JVM 真调 Rust | `:core:jvmTest --tests '*TransferSpeed*' -Dtenon.rust.lib=<新库> --no-daemon` → 9/9 绿；`[SPEED-BRIDGE-NATIVE] 304/304 逐字节一致`、`[SPEED-BRIDGE-PRODUCTION] 304/304 经生产薄桥一致` |
| JVM 缺库 fail-fast | 同套件 `missingNativeFailsFast...` / `absentHookFailsFast` 绿，异常含补库方法且记 `nativeErrors` |
| iOS C ABI 真调 | `:rust-interop:iosSimulatorArm64Test --tests '*TransferSpeedIosCinteropTest*' -PrustNativeRoot=/private/tmp/tt-cabi-target` → `[SPEED-IOS-CABI] 304/304 golden 逐字节一致` |
| iOS 生产薄桥 | `:core:iosSimulatorArm64Test --tests '*TransferSpeedIosNativeChainTest*'` → `[IOS-SPEED-GOLDEN] {nativeCalls=12, nativeDecisions=12, nativeErrors=0}`、`[IOS-SPEED-FAILFAST] {nativeCalls=0, nativeDecisions=0, nativeErrors=1}`、`[IOS-SPEED-REVERSE] nativeCalls=1` |
| 纯 Rust 测试 | `cargo test -p transfer-speed` → 9 passed / 0 failed |

## 5. 兼容与诚实边界

- `sampleSpeed` 的上游语义不变：首采样 `emaBps=null`（界面不画速度）、间隔不足沿用上次采样、
  换文件按整次传输算、done 回退不产生负速率。wire 取值与录制 golden 304/304 等价。
- fail-closed 双跑改为 fail-fast：这是**全新项目 + 两端 native 就位**后的正确形态；缺库不再静默
  回 Kotlin 编一个速度，而是第一现场抛带配置提示的异常。没有打开任何「权威开关」，其它
  shadow 双跑机制未动。
- 对拍只证明「录制输入 + 38 条自定义边界上逐字节一致」，**不是穷尽证明**；随机差分、真实流量
  双跑、切权威均不在本轮范围。真机未运行（`aarch64-apple-ios` device target 未编）。
- carrier 的已知边角：`perFile` 空 key 编码为 `=value`，Rust 解码侧按录制器同口径跳过该形状；
  录制的 `fileId=""` 单步用例覆盖到，但「空 fileId 跨多次采样的往返」不在 304 条里，如实标为
  未覆盖，不冒充已证明。
- 本机坑：`-Dtenon.rust.lib` 必须用 `--no-daemon` 避免 daemon 复用串掉属性；并发 Gradle 命令会
  共享 build 目录互相踩踏，验证须串行。
