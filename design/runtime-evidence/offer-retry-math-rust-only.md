# OfferDelivery 投递重试纯计算：可行性判断 + Rust 唯一实现（真跑证据）

## 0. 可行性判断（先做，结论：可行）

目标是把 `TransferManager` 投递重试里**两处纯计算**抽成 top-level 纯函数并迁到 Rust，
不碰 suspend 状态机主体。逐条核对原码（`core/src/commonMain/kotlin/com/kapp/tenon/core/transport/TransferManager.kt`）：

| 计算 | 原表达式 | 抽取后的纯函数 | 调用点改动 |
|---|---|---|---|
| 退避（原 1721） | `minOf(offerRetryBackoffMs shl (queued.attempt - 1), OFFER_RETRY_MAX_BACKOFF_MS)` | `computeOfferRetryBackoffMs(attempt: Int, baseMs: Long, capMs: Long): Long = minOf(baseMs shl (attempt - 1), capMs)` | `val backoff = computeOfferRetryBackoffMs(queued.attempt, offerRetryBackoffMs, OFFER_RETRY_MAX_BACKOFF_MS)` |
| 预算（原 1738） | `elapsed = nowMillis() - queued.startedAt; elapsed >= offerDeliveryBudgetMs` | `isOfferBudgetExhausted(elapsedMs: Long, budgetMs: Long): Boolean = elapsedMs >= budgetMs` | `if (isOfferBudgetExhausted(elapsed, offerDeliveryBudgetMs))` |

**为什么抽取不改变任何行为**：

1. 两处原本就已经是纯表达式：输入只有 `queued.attempt` / 构造参数 / 常量 / 已算出的 `elapsed`，
   没有副作用、没有协程、没有 IO。抽取只是把表达式搬进同名 top-level fun，逐字保留运算符。
2. `scheduleOfferRetry` 本身不是 suspend（它只 `scope.launch { delay(backoff); attemptOfferRetry(...) }`）；
   退避计算在 launch 之前，改动只在 `backoff` 的右值。
3. `attemptOfferRetry` 是 suspend，但 `elapsed` 的计算与 `nowMillis()` 调用**原样留在主体**；
   被抽走的只有最后那个 `>=` 比较。suspend 主体一行未动，协程/超时/状态转换全部不变。
4. 不改 `OfferDeliveryStates` 任何取值（`offering` / `offered` / `queued-awaiting-reconnect` /
   `gave-up` / `ack-timeout` 是协议事实），不改 `recordDelivery` / `queuedOffers` / `outgoing` /
   `deliverOffer` / `withTimeoutOrNull`。
5. `minOf` 是 Kotlin 默认导入，移除它不产生未使用 import（`:unusedImports` 已复跑绿）。
6. 命名冲突规避：构造字段就叫 `offerRetryBackoffMs`，所以纯函数命名为 `computeOfferRetryBackoffMs`，
   调用点按名传参，语义一一对应。

若抽取会迫使改状态机主体，则按任务要求如实报 blocker、不迁。这里没有这种情况，故继续。

## 1. 工作树与构建纪律

| 项 | 读数 |
|---|---|
| 工作树 | `refactor/ra-orch` @ `e5cc12d3`（复用，未新建 worktree；本轮改动已提交） |
| 工具链 | rustc/cargo `1.100.0`、rust-anything `2.1.0`、kotlinc `2.4.21` |
| rust-anything 副本仓 | `/private/tmp/offer-retry-probe`（最小干净副本：常量 + 两纯函数原样 + 无损 String carrier） |
| cargo target | host `/private/tmp/tenon-rust-target`；iOS sim `/private/tmp/tt-cabi-target`（复用已有 sim target，只编 `aarch64-apple-ios-sim`，**未编 device**） |
| JNI dylib | 3,260,720 B，sha256 `9f8311d4d6f5f023c749e7df95cdb131c089d6af301a92afff60a1eb9c6752cf`；只放回 `desktopApp/resources/common/native`（预置路径，不入 git） |
| iOS sim staticlib | `libtenon_transport.a` 30,032,280 B，sha256 `86f9d8a3998d41e66f62c444103d141ff8b959d0ad337cf05a14077e78872775`；**复用现有 c_abi 装配，未新建 staticlib** |
| 源码盘 | cargo target 全程在 `/private/tmp`；对拍门禁的 oracle 编译时显式 `CARGO_TARGET_DIR=/private/tmp/...`（`TMPDIR` 指向源码盘，不放这个变量会把 target 落在源码盘 —— 实测发生过一次并已清理） |

## 2. rust-anything 迁移闭环（工具真跑）

| 步 | 判据 | 读数 |
|---|---|---|
| analyze | `rust-anything analyze . --lang kotlin --json` | 1 unit，readiness **92**，status ready，bridgeable **2**，parse_errors 0 |
| bridge | `rust-anything bridge . core/src/main/kotlin/.../transport/ --name offer-retry-rs` | 导出 `offerRetryBackoffWire(String): String`、`offerBudgetWire(String): String` |
| record | `record --count 60 --inputs inputs-boundary.jsonl` | **381 cases（0 threw）**：60 生成/函数 + 239 自定义数值边界 |
| diff | `rust-anything diff` | **381/381 cases match** |
| gate | `rust-anything gate` | **13/13 pass**（fmt/clippy/cargo test/unsafe/lockfile/ported/size/errors/panics/build/api/behavior） |

### 2.1 无损 carrier 与自定义边界

- 退避入 `"attempt|baseMs|capMs"` → 出十进制 Long；预算入 `"elapsedMs|budgetMs"` → 出 `"1"`/`"0"`。
  畸形 wire 一律出 `"E"`，与合法输出不同形（Kotlin `getOrNull` 与 Rust `parse().ok()` 同口径），
  因此工具生成的随机字符串也是可比较的 case，而不是抛异常（记录阶段 0 threw）。
- 退避边界覆盖：attempt=1/2/3/4/5/6/7/8/10/31/32/33/63/64/65/66/127/0/-1/-2/-64/-65/Int.MAX/Int.MIN；
  base/cap 取 0/1/2000/60000/60001/±1/±60000/Long.MAX/Long.MIN/2^32；随机组合 30 条。
  注意 `Long.shl(Int)` 把位数截到低 6 位：attempt=64 时 `2000 shl 63` 在 Kotlin 与 Rust 都回绕成 `0`
  （不是 cap），381 条逐字节一致已经覆盖这个反直觉边界。
- 预算边界覆盖：elapsed=0/1/-1/119999/120000/120001/Long.MAX/Long.MIN/±120000；
  budget=0/1/-1/200/120000/Long.MAX/Long.MIN；含恰好等于预算的包含边界。

## 3. Rust 唯一实现与双端接入

- **复用 crate**：`tenon-transport`（已有 `rlib + staticlib + c_abi + cinterop header`，未新建 staticlib）。
  纯规则在 `crates/transport/src/offer_retry.rs`；`c_abi.rs` 只加两个 `catch_unwind` 薄出口；
  `transport.h` 增两条声明；`bin/offer-retry-oracle.rs` 是门禁唯一 oracle。
- **JVM**：`CryptoRustBridge.nativeOnlyOfferRetryBackoff/OfferBudget` → `tenon-jni` 两个 JNI 导出
  （`Java_com_kapp_tenon_core_crypto_CryptoNative_offerRetryBackoff` / `..._offerBudget`）。
  `verifyTenonJniNative` 从 bindings 的 `@JvmName` 投影：**18 → 20 符号，20/20 命中**，
  sha256 `9f8311d4…`，nm 形态 `nm -gU`。
- **iOS**：`TransportOfferRetryIosNative` 经 cinterop 真调同一份纯函数；
  `TransportOfferRetryShadow.ios.kt` 装真 wire。
- **删 Kotlin 算法**：生产只剩 `computeOfferRetryBackoffMs` / `isOfferBudgetExhausted` 两行转发；
  `TransferManager` 活代码里不再有 `shl` / `minOf` / `elapsed >=`。`TransferOfferRetrySupport`
  无 fallback、无双跑；缺库/异常/非法 wire 一律 fail-fast，异常文案含 `TENON_RUST_LIB` 与 iOS staticlib 补库方法。

## 4. 验证（真跑）

| 判据 | 命令 / 读数 |
|---|---|
| 对拍门禁 | `python3 tools/offer-retry-parity.py --check` → **PASS 381/381**（Kotlin 录制 golden vs Rust oracle） |
| 量具自检 | `--self-test` → 正向 1 绿 + **反向 14 红** + 缺 oracle SKIP。注入含：翻转期望 / 少录 / 三处常量漂移 / 算法写回 Kotlin / 薄桥退回内联 / Support 加 fallback / 两端 hook 绕开 Rust / 删 JNI 与 C ABI 导出 |
| Gradle 门禁 | `:offerRetryParityGate` / `:offerRetryParityGateSelfTest` 绿；三处同源已同步（AGENTS §1/§2.1、README、CI） |
| JVM 真调 Rust | `:core:jvmTest --tests '*OfferRetryBridgeTest*' -Dtenon.rust.lib=<新库>` → 5/5；`[OFFERRETRY-BRIDGE-NATIVE] 381/381`、`[OFFERRETRY-BRIDGE-PRODUCTION] 239/239`（其余 142 条畸形 wire 无数值入参，由 native wire 用例覆盖） |
| JVM 缺库 fail-fast | 同套件 `missingNativeFailsFast…` / `absentHookFailsFast` 绿，异常含补库方法并记 `nativeErrors` |
| iOS sim 真调 | `:core:iosSimulatorArm64Test --tests '*OfferRetryIosNativeChainTest*'` → `[IOS-OFFERRETRY-GOLDEN] {nativeCalls=15, nativeDecisions=15, nativeErrors=0}`、`[IOS-OFFERRETRY-FAILFAST] {nativeCalls=0, nativeErrors=1}`、`[IOS-OFFERRETRY-REVERSE] nativeCalls=2` |
| 行为不回退 | `:core:jvmTest --tests '*Transfer*' --tests '*OfferDelivery*' --tests '*OfferRetry*' --tests '*GroupTextSessionTitle*' --max-workers=1` → **109/109 绿** |
| 纯 Rust 测试 | `cargo test -p tenon-transport` 全绿（含 381 条 golden replay + C ABI 形状用例） |
| 全量门禁 | AGENTS §1 全套已跑；除两条**预先存在**的环境性失败外全绿（见 §6） |

## 5. 兼容与诚实边界

- **状态机零改动**：`OfferDeliveryStates` 取值域、`recordDelivery`、协程、`delay`、`withTimeoutOrNull`
  全部原样；投递重试的时序/幂等/预算语义不变。fail-fast 仅改变「缺库时」的失败方式，
  在「全新项目 + 双端 native 就位」前提下成立。
- 对拍只证明「录到的 381 条 + 自定义边界上逐字节一致」，**不是穷尽证明**；随机差分、真实流量双跑、
  切权威开关均不在本轮范围。
- 只跑 iOS 模拟器与本机 dylib；Android `.so` 真机加载、iOS 真机 cinterop 未验。
- 复用 `tenon-transport` 意味着这两个函数随该 crate 一起被 JNI/staticlib 链接；未新增 crate 或 staticlib，
  符合源码盘紧张约束。

## 6. 预先存在的门禁失败（与本轮无关，如实记录）

- `:protocolParityGate` / `:protocolParityGateSelfTest` 在**未改动的同 HEAD 工作树**
  （`refactor/im-agent-decouple` @ `e5cc12d3`）上同样失败，根因是其内部嵌套 Gradle 在插件解析阶段报
  `Cannot invoke "org.gradle.cache.FileLock.writeFile…" because DefaultCacheCoordinator… is null`，
  属本机 Gradle 缓存/环境故障，不是对拍差异；本轮未放宽该门禁、未删用例。
- 首次全量门禁末尾还出现 Gradle 写 `last-build.bin` 失败；源于本机 `TMPDIR` 指向源码盘，
  对拍 oracle 的 `tempfile.mkdtemp` 把 cargo target 落在紧张源码盘。已清理这些可再生 target，
  并用 `CARGO_TARGET_DIR` 指向系统临时盘重跑；除上述两条外门禁全绿。
