# 剩余桌面 core crate 的 C ABI 收尾：先分类，再接该接的

> worktree `refactor/ra-orch`；分类在 HEAD `094aa60d` 完成，接/platform-io 提交 `aedc586d`，
> 接/tenon-contract-rs 为后续提交。transport / control-plane 两个 spike 之后，对**剩余 11 个
> 未接 c_abi 的 crate** 逐一判断"该不该接"，把能接的接完。
> 未改权威/开关/判据/既有对拍门禁；只加 c_abi + 装配 + 测试 + 两把新 parity 门禁。
> 通用配方见 `docs/desktop-rust-core-to-mobile-cabi-template.md`（补 §5 判断树 + §6 薄兄弟 crate 配方）。

## 1. 分类表（逐一判断，不无脑全套）

| crate | 真实内容（读了全部 src，不只 lib.rs 首行） | 裁决 | 理由 |
|---|---|---|---|
| `tenon-platform-io` | `lib.rs` 354 行：3 个确定性纯函数（`is_virtual_interface_name` / `fp` / `fps`）+ 私有 `order_candidates` / `derive_broadcasts` + `NetworkSnapshot::changed` / `NetworkMonitor::evaluate`；4 个**无参**入口读 luciola 实时网卡 | **接（纯规则子集）** | 纯规则有 Kotlin 权威（`isVirtualInterfaceName`）或 SHA-256 已知答案；无参枚举入口不导（见 §4） |
| `tenon-contract-rs` | `lib.rs` 268 行：source/keys/cooldown 三组纯函数（12 个入口），2639 条 rust-anything 录制用例逐条重放；顶层 `#![forbid(unsafe_code)]` | **接（薄兄弟 crate `tenon-contract-cabi`）** | forbid 不削弱：新建兄弟 crate 依赖纯 crate、只放 unsafe extern "C"；录制用例是 Kotlin 真跑权威，真调重放 2639/2639 差异 0。详见 §5 |
| `tenon-core-api` | `lib.rs` 233 行：`FrontDoorTable`（`RwLock<BTreeMap>` + 2 个 `AtomicU64` + `OnceLock` 进程表）；纯 helper 只有 `smoke_add` / `smoke_label` / `bytes_identical` | 不接 | 主体是有状态 S0 机制验证；三个纯 helper 仅 smoke/量具，无生产 Kotlin 判据，接了等于造第二个无 oracle 的 wire |
| `tenon-front-door` | `lib.rs` 191 行 + `main.rs`：axum `Router` + `reqwest::Client` + 每实例 `FrontDoorTable`；纯 helper（`is_hop_by_hop` 等）是私有 | 不接 | 桌面专用 HTTP 前门，状态 + 异步运行时 + 反向代理，移动端没有对应能力；S0 机制验证物 |
| `tenon-jni` | 8 个 src 文件 1422 行，`cdylib` + `jni` crate，全部是 `#[no_mangle] extern "system" fn Java_...` | 不接 | **JNI 桥本身就是它的职责**，Android 已经在用；再包一层 C ABI 是同一能力的第二种 wire，且无 oracle |
| `tenon-ui-data` | `lib.rs` 506 行：5 个取值域常量 + 私有 `valid()`；主体 `Store { Mutex<Connection> }` + rusqlite + 文件系统 + 时钟 | 不接 | 库/IO/时间全是状态；常量已有 `entitySpecParityGate` 从 `entity-spec.json` 三栈对拍，搬过桥没有新增可验证行为 |
| `tenon-plugins` | 9 个 src 文件 1564 行：`card_contract.rs` / `manifest.rs` / `driver.rs` / `seams.rs` 有纯规则（`validate_card` / `is_known_event` / `required_permission`）；`worker.rs` / `slots.rs` / `events.rs` / `PluginHost` 是 rquickjs 运行时 + `Mutex` 状态 | 不接（本轮） | 有纯子集，但 rquickjs 无 iOS-sim bindings（control-plane spike 实测），必须先做 §4 式 feature gate；且这些规则在 Kotlin 侧没有可调用的纯函数权威，接了就只能造自造 golden |
| `tenon-drivers` | `lib.rs` 374 行，`#![forbid(unsafe_code)]`：`Command::new` / `std::env::var` / 插件 worker 运行时，单一真源从 `driver-specs.json` 读 | 不接 | 进程/env/插件 IO + forbid(unsafe_code)；真源是 JSON 配置，C ABI 无新判据 |
| `effect-store` | 7 个 src 文件 798 行：crash-journal/outbox/receipt 状态机 + `FileStore`（0600/原子写/fsync）；少量纯 codec（`OutboxEntry::to_bytes/parse`） | 不接 | crate 头自己写明"**没有 diff source for this new capability**"；正确性靠 crash 矩阵与反向注入，无 Kotlin 对拍物；导出 codec 不等于导出能力 |
| `effect-executor` | 4 个 src 文件 477 行：`adapter::adapt` 是纯的，但 `runner` 经 `effect-store` + `tenon-ui-data` 做 commit/receipt，handler 写 `ui.db` | 不接 | 核心是 rusqlite/文件 IO 的副作用执行；只导 `adapt` 会把纯函数从状态机里抠出来造第二份 wire；无 oracle |
| `migration-coverage` | `lib.rs` 99 行：`root()` 用 `env!("CARGO_MANIFEST_DIR")` 拼仓库路径，读 `tools/migration-coverage-ledger.json` + 夹具计数 | 不接 | 构建机只读审计工具；编译期把作者仓库路径钉进二进制，手机上读不到仓库，接了必然空转 |

**汇总：11 个里接了 2 个（platform-io 纯规则子集、tenon-contract-rs 经薄兄弟 crate）；明确不接 9 个。**
两轮的"该接"都已接完；9 个不接的都有可核查的理由（桥本身 / 状态机 / 已有单一源门禁 / 无 oracle /
平台构建机工具）。不把"分类 + 能接的都接完"说成"给 11 个都加了 c_abi"。

## 2. platform-io 接了什么 / 没接什么

接（`crates/platform-io/src/c_abi.rs`，API 前缀 `platform_io`，lib stem `tenon_platform_io`）：

| 导出 | 权威来源 / 对拍口径 |
|---|---|
| `platform_io_is_virtual_interface_name` | Kotlin 生产 `isVirtualInterfaceName`（app/commonMain QrPairing.kt）+ 17 条 golden；**真跑 differential** 保留在 `app/src/iosTest` |
| `platform_io_fp` / `platform_io_fps` | SHA-256 标准已知答案；**Kotlin 无对应函数 → 新增导出、无双端对拍基准**，不硬造期望 |
| `platform_io_order_candidates` | Rust 既有 `synthetic_algorithm_tests` 的分段不变量（合成输入，不读本机网卡）；把 `order_candidates` 提为 `pub` 供 C ABI 与桌面共用同一函数体，逻辑一字未改 |
| `platform_io_snapshot_changed` | 既有 `NetworkSnapshot::changed` 纯函数（集合指纹比较，不比顺序） |
| `platform_io_free` | 配套释放 caller-owned buffer |

所有入口 fail-closed：panic / 非法形状 / 非法 UTF-8 / 非法 JSON → NULL 且 `*out_len = 0`；
业务空结论不会伪装成 NULL。

**不导**：`local_candidates` / `ipv4_candidates` / `ipv6_candidates` / `subnet_broadcasts`（无参、读实时网卡；
`cases/kotlin-parity.json` 是机器绑定手动工具、README 明确"不是门禁"，同机换网络都会红）；
`virtual_addresses` / `derive_broadcasts`（需要活的 `NetworkInterface`）；`NetworkSnapshot::capture`（IO）；
`NetworkMonitor::run`（tokio 异步循环）。移动端保留自己的平台枚举，把地址喂给上面导出的纯规则。

## 3. 真跑读数

```
rustc 1.100.0 (0ef1bc386 2026-11-09) / cargo 1.100.0 (3acc79c0c 2026-11-05)
aarch64-apple-ios-sim / aarch64-apple-ios 均已安装
CARGO_TARGET_DIR=/tmp/tenon-transport-spike-target（外接卷 3.8 GiB 不建 target；复用已有 23 个 .a）

cargo test -p tenon-platform-io
  → 9 passed / 0 failed / 1 ignored（后者是机器绑定的手动对拍工具，不是被跳过的功能测试）
cargo build -p tenon-platform-io --release --target aarch64-apple-ios-sim        → exit 0
cargo build -p tenon-platform-io --release --target aarch64-apple-ios            → exit 0（仅编译）

nm -gU libtenon_platform_io.a | grep ' T _platform_io_' → 6 个符号（sim/device 一致）：
  _platform_io_{fp, fps, free, is_virtual_interface_name, order_candidates, snapshot_changed}

sim  sha256 d07daea75ce40db1c5433b8c2c8090d2fd4edd037c59104f31b31fff0f212274 (29.7 MB)
dev  sha256 ee923f109c2b84f4d78fd430d2d3aa45a723c1c873a9d6cb8e08e5c08eed088b (29.8 MB)
.a 走 *.a 被 .gitignore 排除、可重建，未入库。
```

**.a 输入追踪**：把 `platform_io_is_virtual_interface_name` 临时改成恒 `false` → 只重建 sim `.a`、
**不加 `--rerun-tasks`** 直接跑 `:rust-interop:iosSimulatorArm64Test` →
`PlatformIoIosCinteropTest.virtualInterfaceVerdictsMatchKotlinAuthority FAILED`（BUILD FAILED）；
恢复源码 + 重建 `.a` → 同一任务 BUILD SUCCESSFUL。证明测试真的链到新库，不是沿用旧 archive。

```
./gradlew :rust-interop:iosSimulatorArm64Test -PrustNativeRoot=/tmp/tenon-transport-spike-target \
  --rerun-tasks --no-daemon → BUILD SUCCESSFUL
  xml_files=24 tests=74 skipped=0 failures=0 errors=0
  PlatformIoIosCinteropTest: tests=4 failures=0（Kotlin 权威语义 golden 10 条 + fp 已知答案 +
    order/snapshot 合成规则 + fail-closed 与业务空结论区分）

./gradlew :platformIoParityGate :platformIoParityGateSelfTest --no-daemon → BUILD SUCCESSFUL
  platformIoParity: 前缀 4 项一致；Kotlin 权威语义 x golden 17/17；Rust C ABI 重放 17/17 差异 0
  self-test 5 条注入逐条报红：Kotlin 前缀改一项 / Rust 前缀改一项 / golden 期望翻转 /
    缺 cargo 默认 SKIP / 缺 cargo --require-artifact 升 FAIL
```

门禁清单三处同源已同步：AGENTS.md §1 + §2.1、README「质量门禁与验证」、`.github/workflows/ci.yml`。

## 4. 诚实边界

- **真跑 Kotlin differential 本轮没跑起来**：`app/src/iosTest/.../PlatformIoVirtualParityIosTest.kt`
  （现场调用 `isVirtualInterfaceName` 与 C ABI 逐条比）已写好，但 `:app:compileKotlinIosSimulatorArm64`
  在本轮 HEAD 就红了：`QuestStreamHub.kt:234` 的 `st.pending.delete(0, cut)` 是 JVM-only API，
  该文件本轮零改动（`git show HEAD:...` 同一行）。**没有改它**（越权改生产判据），
  因此该文件只是保留给 iOS 编译恢复后启用；当前 parity 由"Kotlin 前缀源码派生 + golden 语义 +
  Rust C ABI 重放"三层门禁覆盖，不冒充"真跑 Kotlin"。
- `fp` / `fps` 是 Rust 独有证据助手：只有 SHA-256 已知答案自检，**没有双端对拍基准**。
- `order_candidates` / `snapshot_changed` 的期望来自 Rust 既有合成不变量，不是 Kotlin 运行期调用。
- 只在 iOS **模拟器**上真调，未在真机跑；未接权威切换/开关，未做 shadow 双跑；
  其余 crate 的处理见 §1（另一个已接的 tenon-contract-rs 见 §5、9 个不接），不声称"每个都加了 c_abi"。
- **tenon-contract-cabi 的录制权威是 2639 条 JSONL，不是此刻现场调用的 Kotlin**：这些行是
  rust-anything 从 agent-contract 生产函数录下的真跑输出，门禁独立重算期望再与 C ABI 比对；
  它证明"Rust C ABI 与录制时的 Kotlin 一致"，不等价于"当前 Kotlin 源码逐字一致"（若有人改了
  Kotlin 生产函数而未重录，门禁不会自动发现）。这是录制型 oracle 的固有边界。
- 只在 iOS **模拟器**真调，未在真机跑；未接权威切换/开关，未做 shadow 双跑。
- **八模块 JVM 测试全跑（--max-workers=1）有三处红，均非本轮引入**：用 `git stash -u` 把本轮
  改动全部暂存后在干净的 `aedc586d` 上重跑同样三条，逐条同样红 —— `core` 的
  `DeviceTrustPolicyStoreTest` 等 10 条（`UnsatisfiedLinkError: libluciola_uniffi.dylib`，本机原生库缺失，
  AGENTS §1 配置阶段已提示）、`agentNode` 的 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
  （本机 `agy` 环境相关，期望 UNKNOWN 实得 AUTHENTICATED）、`desktopApp` 的
  `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（量具脆弱，指向未改动的
  `desktopApp/build.gradle.kts`）。本轮未越权改这些生产判据/环境；门禁全集 102 tasks BUILD SUCCESSFUL
  与 `cargo test --workspace` 全绿才是本轮的可交付判据。

## 5. tenon-contract-rs：薄兄弟 crate 的接法与读数

纯 crate `tenon-contract-rs` 顶层 `#![forbid(unsafe_code)]`（§1 已核实），`extern "C"` 与裸指针
无法在同 crate 的子模块降级。采用模板 §6 路径 (a)：**新建 `crates/tenon-contract-cabi`**，
`path = "../tenon-contract-rs"` 依赖纯 crate，`crate-type = ["rlib", "staticlib"]`；
纯 crate 一行未改、forbid 未削弱。unsafe 只存在于兄弟 crate 的 C ABI seam。

导出 12 个纯函数 + 1 个 `free`（API 前缀 `tenon_contract_`，lib stem `tenon_contract_cabi`）：

| 模块 | 导出 |
|---|---|
| source | `require_not_blank` / `normalize_summary` / `normalize_detail` / `normalize_link`（UTF-16 take 200/4000、null→业务错误） |
| keys | `canonical_key` / `strip_cli_suffix` / `cli_driver_id` / `matches_driver_id`（antigravity→agy alias 等） |
| cooldown | `canonical_key` / `strip_cli_suffix` / `is_rate_limit_message` / `cooldown_slot`（429 整词等） |

wire：参数是 JSON 数组 `(const char*, size_t)`；结果是 caller-owned JSON verdict
`{"ok":<值>}`（None→`null`）/ `{"err":"<完整 Rust 错误>"}`；NULL 只代表 panic / 非法形状且
`*out_len = 0`。业务 `{"err":...}` 不是 NULL，两者不混同。录制用例的 `{"$undefined":true}`
标记在 wire 上是 JSON `null`。

真跑读数：

```
CARGO_TARGET_DIR=/tmp/tenon-transport-spike-target（复用外接卷以外的 target）
cargo test -p tenon-contract-cabi -- --nocapture
  → 3 passed / 0 failed；cabi_golden_replay 经真实 C ABI 重放 2639/2639 条录制用例
cargo build -p tenon-contract-cabi --release --target aarch64-apple-ios-sim        → exit 0
cargo build -p tenon-contract-cabi --release --target aarch64-apple-ios            → exit 0（仅编译）
nm -gU libtenon_contract_cabi.a | grep ' T _tenon_contract_' → 两 target 各 13 个符号：
  _tenon_contract_{source_require_not_blank, source_normalize_summary, source_normalize_detail,
   source_normalize_link, keys_canonical_key, keys_strip_cli_suffix, keys_cli_driver_id,
   keys_matches_driver_id, cooldown_canonical_key, cooldown_strip_cli_suffix,
   cooldown_is_rate_limit_message, cooldown_cooldown_slot, free}
sim  sha256 ee60c2bc3bb1590d71a09070ec14a8613fab3969d4d829e2c7a9c4d740af454b
dev  sha256 20d1bbc7ce2f4609d9a8de9d019b413a03019cb237dda57df405d7ab4a561fdd
.a 仍由 *.a 忽略、可重建、未入库。
（nm 对 std/compiler_builtins 目标文件报 Xcode LLVM attribute 版本警告；13 个 T 符号两 target 一致。）
```

KMP 真调用（`.def` package `com.kapp.tenon.rust.contract`，header 在兄弟 crate，
`build.gradle.kts` 的 `rustCrates` 加 `tenon_contract_cabi`）：

```
./gradlew :rust-interop:iosSimulatorArm64Test -PrustNativeRoot=/tmp/tenon-transport-spike-target \
  --rerun-tasks --no-daemon → BUILD SUCCESSFUL
  xml_files=25 tests=78 skipped=0 failures=0 errors=0（上一轮为 74，新增 4）
  TenonContractCabiIosCinteropTest 4/4：keys/source/cooldown 各一组 golden 派生期望 + fail-closed。
  期望全部取自录制用例（antigravity→agy-cli、normalizeSummary(null)→NPE、429 整词等），
  没有手造断言。
```

**反向注入（真链到新库）**：把 `tenon_contract_keys_canonical_key` 的 verdict 临时改成
恒 `{"ok":"INJECTED-WRONG"}` → 只重建 sim `.a`、**不加 `--rerun-tasks`** 跑
`:rust-interop:iosSimulatorArm64Test` → `TenonContractCabiIosCinteropTest.keysRulesMatchRecordedKotlinCases
FAILED` / BUILD FAILED（78 tests, 1 failed）；恢复源码 + 重建 `.a` → BUILD SUCCESSFUL。

新门禁 `tenonContractParityGate` / `tenonContractParityGateSelfTest`
（`tools/tenon-contract-parity.py` + `tools/tenon-contract-parity-gate.gradle.kts`）：

```
./gradlew :tenonContractParityGate :tenonContractParityGateSelfTest --no-daemon → BUILD SUCCESSFUL
  单一源 12 项委托 + 头文件声明齐全；Kotlin 录制权威重算 x C ABI 重放 2639/2639 差异 0
  self-test 7 条注入逐条报红：委托改自造结论 / 头文件删声明 / 录制期望翻转 /
    缺用例 SKIP / 缺用例 --require-artifact 升 FAIL / 缺 cargo SKIP / 缺 cargo --require-artifact 升 FAIL
门禁清单三处同源已同步：AGENTS.md §1 + §2.1、README「质量门禁与验证」、ci.yml
（ci.yml 另带 -PtenonContractParity.requireArtifact=true 把 SKIP 升 FAIL）。
```

**录制型 oracle 的门禁实现细节**（可复制）：录制行里存在 U+2028 / U+0085，Python
`str.splitlines()` 会把它当换行而 Rust `str::lines()` 不会 —— 门禁一律 `.split("\n")`；
`CASE` 四个 token 全部 JSON-quote（args 数组也 double-quote）避免空格/emoji 断词；
`keys` / `cooldown` 有同一输入录两遍的情况，重放按 `(fn, args)` **多重集合**逐条 pop。
三点都已写进模板 §6 的"踩过的坑"。
