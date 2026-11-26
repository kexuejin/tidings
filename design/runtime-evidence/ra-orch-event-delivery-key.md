# rust-anything 迁移 orchestration 第 3 单元：eventDeliveryKey（2026-11-21）

> 承接 `sessionTitleFor` / `dedupeRepeatedSpeech`（见 `ra-orch-session-title.md` /
> `ra-orch-dedupe-speech.md`），同一套 analyze → bridge → record → port.rs → build → diff → gate
> 流程。本文只记真实读数与边界，不把过程叙述写进产品文档。

## 1. 单元与录制

- 生产源：`orchestration/.../AgentEventForwarder.kt` 的
  `eventDeliveryKey(nodeId: String, sessionId: String, cursor: Long): String`
  （**原函数本次未改，仍在库里**）。函数体是
  `nodeId + ":" + sessionId + ":" + cursor`——事件投递去重的三段式键。
- 副本仓：`/private/tmp/ra-event-delivery-key`。裸 kotlinc 没有 Gradle 的 kotlinx 依赖，
  按 skill 用最小干净副本仓，只放目标纯函数（改 `public` 让 bridge 识别）。
- 流程读数：`analyze` → readiness **100** / exports **1** / parse_errors **0**（ready）；
  `bridge` 生成 FFI crate，`cursor` 被识别为 `native_type: long`；
  `record` → **242 cases，0 threw**。

### 为什么是 242 而不是前两单元的 223

`record --count` 默认每个函数 200 条生成用例，工具再按**参数类型**追加边界用例。
前两单元是单 `String` 参数（`sessionTitleFor` / `dedupeRepeatedSpeech`），追加 23 条 ⇒ 223；
本单元是 `String, String, Long` 三参数，其中 `Long` 带来更多整数边界（`Long.MIN_VALUE`、
`Long.MAX_VALUE`、负数、零等），工具追加 42 条 ⇒ **242**。

判据是「录制到的全部用例逐字节匹配」（N/N），不是把数字凑成 223。
**没有删用例、没有改 cases.jsonl、没有放宽容差**：
`cases.jsonl` 实发 242 行，`min cursor = -9223372036854775808`、`max = 9223372036854775807`，
负数 81 条、零 17 条、抛异常 0 条；`Long.MIN_VALUE` 与 `MAX_VALUE` 都在集合里。

## 2. port.rs 的翻译与对拍依据

Kotlin `String + Long` 走 `Long.toString()`：纯十进制，负数带前导 `-`，
`Long.MIN_VALUE`/`MAX_VALUE` 取精确值。Rust `i64` 的 `Display` 是同一套十进制表示，
所以：

```rust
Ok(format!("{}:{}:{}", node_id, session_id, cursor))
```

逐字节等价。三段都不做 `trim` / 折叠 / 归一化：冒号与每个输入字符（含空白、BOM、emoji
代理对、CJK）原样穿过。录制用例确实覆盖了这些形态，例如
`["a😀b😀c","trailing.",-100]` 与 `["\uFEFFbom",…]`（JSON 里 emoji 以 `\ud83d\ude00`
代理对呈现），对拍结果均为 `nodeId:sessionId:cursor` 直连。

## 3. 真实读数

临时工作副本 `/private/tmp/ra-event-delivery-key/rust/event-delivery-key/`：

```
analyze  → readiness 100, exports 1, parse_errors 0
bridge   → Ffi crate, cursor: native_type "long"
record   → 242 cases (0 threw)
cargo fmt → ok
rust-anything build → libevent_delivery_key.dylib
rust-anything diff  → 242/242 cases match
rust-anything gate  → pass fmt / clippy / cargo test / unsafe (7, each with a `// SAFETY:`) /
                      lockfile / ported / size (8 lines Rust / 3 Kotlin, 2.7x) /
                      error cases / panics / build / api (exports eventDeliveryKey) /
                      behavior (242/242)
                      Gate passed.
```

落位到 worktree `crates/event-delivery-key/`（排除 `target/`、`.rust-anything/`），
`Cargo.toml` 的 `version` / `edition` 改为 `.workspace = true`，加入 `crates/Cargo.toml` 的
members，`crates/Cargo.lock` 自动补 `event-delivery-key` 条目。新位置重跑：

```
cargo fmt               → ok
rust-anything build     → Built .../crates/event-delivery-key/target/release/libevent_delivery_key.dylib
rust-anything diff      → 242/242 cases match
rust-anything gate      → 同样全 pass，Gate passed.
```

> 计数口径说明：`rust-anything 2.1.0` 的 `gate --json` 实发 **12** 个 check，全部
> `"passed": true`；skill 文本把结尾 `Gate passed.` 摘要行也计了一项（写「13」）。这里贴
> 工具原始输出，不改写数字去对齐旧文档。

## 4. 诚实边界

- **Kotlin 原函数暂保留**：本单元交付的是可判定证据（crate + 242 条录制用例 + 门禁），
  调用侧仍未切到 Rust；crate 目前没有 host 调用者，也没有改 `AgentEventForwarder.kt`。
- **cases.jsonl 是行为真源**：242 条随 crate 入库，任何人可重跑 diff 复现「Rust == Kotlin」。
- **覆盖到的是录制集合**：`format!` 对 i64 全值域与所有 UTF-8 字符串都成立（与 Kotlin
  `Long.toString()` / 字符串拼接同义），但「242/242 全绿」证明的是这 242 条输入上两侧一致，
  不是对无限输入空间的穷举。没有引入新的判据或放宽。
- **函数无异常路径**：录制 0 threw，`EventDeliveryKey` 不抛异常；port.rs 返回 `Result`
  只是 FFI 统一形状，`Err` 分支不会被触达。
- `rust-anything.json` 的 `root` 保留 `/private/tmp/ra-event-delivery-key`，是录制来源的溯源
  记录，不是构建输入；新位置没有搬入该目录下的 `target/` / `.rust-anything/`，diff/gate 仍全绿。
- 入库合规：crate `.gitignore` 屏蔽 `target/`、`.rust-anything/`、`ruby/*.so`、`ruby/*.bundle`；
  `git add -n` 确认待入库清单只有源码 / cases / 桥接生成物，没有任何构建产物或临时目录。
