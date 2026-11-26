# rust-anything 迁移 orchestration 第 6 单元：eventDiagnosticLine（2026-11-21）

> 承接 `shouldForwardAgentEventToGroup`（见 `ra-orch-should-forward-agent-event.md`），同一套
> analyze → bridge → record → port.rs → build → diff → gate → 落位流程。本单元是纯字符串拼接
> 函数，重点钉住两件事：Kotlin `Long`/`Int` 的十进制字符串化、以及字符串原样透传（不 trim、
> 不归一化）。

## 1. 单元、录制与判据

- 生产源：`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/AgentEventForwarder.kt`
  的 `eventDiagnosticLine(type: String, sessionId: String, cursor: Long, textLength: Int, reason: String): String`
  （**原函数本次未改，仍在库里**）。函数体只有一行字符串 `+` 拼接。
- 该函数是 agent 事件逐条诊断行的生成器（stdout 输出默认关闭，只有显式 JVM 参数
  `relay.debug.events=1` 才打）。本次只迁纯拼接本体；`EventDiagnosticBuffer` 的并发状态、
  `eventDebugEnabled` 的系统属性读取都留在 Kotlin。
- 副本仓：`/private/tmp/ra-event-diagnostic-line`，最小干净仓，函数提取成 top-level `public`，
  包 `com.kapp.tenon.orchestration`，无 Gradle/kotlinx 依赖。
- 流程读数：
  - `analyze` → readiness **100** / exports **1** / parse_errors **0**。
  - `bridge` → `String, String, long, int, String → String`；**两个整数都映射成 Rust `i64`**
    （Kotlin `Long` 与 `Int` 在 FFI 边界统一为 i64）；crate `event-diagnostic-line`。
  - `record` → **248 cases（0 threw）**；`diff` → **248/248**；`gate` → 12 项全 pass。

### 248 条用例覆盖到边界与透传

| 覆盖点 | 实测 |
|---|---|
| `cursor`（Kotlin Long → i64） | 含 `-9223372036854775808` / `9223372036854775807` / `-2147483648` / `2147483647` |
| `textLength`（Kotlin Int → i64） | 含 `-2147483648` / `2147483647` / 负数 / 0 / 255 |
| 字符串透传 | 空串、`a:b:c`、`.leading`、`a..b`、含空格、`tab\tseparated`、`line1\nline2`、BOM |
| Unicode | `İstanbul`、`日本語のテキスト`、emoji、组合字符 `ΣΊΣΥΦΟΣ`、emoji surrogate 对 |

关键点：`reason` 里带换行/制表符、type/session 里带冒号点号，录制结果都是**原样拼接**——
这钉死了「诊断行不做任何 trim/转义/归一化」。若日后有人给诊断行加 `trim()` 或去掉换行，
248 条里的透传用例会立刻变红。

## 2. port.rs 的关键翻译决策

1. **`Long`/`Int` 都用 `i64` 的 `Display`**：Kotlin 数字拼接走 `toString()`（纯十进制，负数带
   前导 `-`，无 `+`、无分组），Rust `format!("{}", i64)` 完全一致。边界用例已验证
   `Long.MIN/MAX`、`Int.MIN/MAX` 全匹配。
2. **字符串原样透传**：五个参数都按值接收、`format!` 直接内插，不做 `trim()`、不替换空白——
   对应 Kotlin 的裸 `+` 拼接。尤其不能图省事换成 `str::trim`（会改变带前后空格的字段）。
3. **无异常分支**：Kotlin 函数不抛错，`Result<String, String>` 恒为 `Ok`；gate 的
   `error cases` / `panics` 两项 pass。

## 3. 真实读数

临时副本 `/private/tmp/ra-event-diagnostic-line/rust/event-diagnostic-line/`：

```
analyze  → readiness 100, exports 1, parse_errors 0
bridge   → (String, String, long, int, String) → String（两整数映射 Rust i64）
record   → 248 cases (0 threw)
cargo fmt → ok
rust-anything build → libevent_diagnostic_line.dylib
rust-anything diff  → 248/248 cases match
rust-anything gate  → fmt / clippy / cargo test / unsafe (7, each with a `// SAFETY:`) /
                      lockfile / ported / size (12 lines Rust / 9 Kotlin, 1.3x) /
                      error cases / panics / build / api (exports eventDiagnosticLine) /
                      behavior (248/248) 全 pass
                      Gate passed.
```

落位到 worktree `crates/event-diagnostic-line/`（排除 `target/`、`.rust-anything/`），
`Cargo.toml` 的 `version` / `edition` 改为 `.workspace = true`，加入 `crates/Cargo.toml` 的
members，`crates/Cargo.lock` 自动补条目。新位置先 `cargo fmt --manifest-path <abs>/Cargo.toml`
再重跑：

```
cargo fmt               → ok
rust-anything build     → Built .../crates/event-diagnostic-line/target/release/libevent_diagnostic_line.dylib
rust-anything diff      → 248/248 cases match
rust-anything gate      → 12 项全 pass，Gate passed.
```

> 计数口径：`rust-anything 2.1.0` 的 `gate` 实发 **12** 个 check，全部 pass；skill 文本把结尾
> `Gate passed.` 摘要行也计一项（写「13」）。这里贴工具原始输出。

## 4. 诚实边界

- **Kotlin 原函数暂保留**：交付的是可判定证据（crate + 248 条录制用例 + 门禁），调用侧仍未切
  Rust，`AgentEventForwarder.kt` 未改。
- **cases.jsonl 是行为真源**：248 条随 crate 入库，任何人可重跑 diff 复现「Rust == Kotlin」。
  用例数由签名与生成器的边界集决定，判据是 N/N 全匹配。
- **诊断行的开关与缓冲留在 Kotlin**：`eventDebugEnabled`（读 JVM 系统属性）和
  `EventDiagnosticBuffer`（`ConcurrentHashMap` 状态）有副作用/状态，不属于纯函数，本次不迁。
- **`rust-anything.json` 的 `root` 保留 `/private/tmp/ra-event-diagnostic-line`**，是录制来源的
  溯源记录，不是构建输入；新位置未搬入 `target/` / `.rust-anything/`，diff/gate 仍全绿。
- 入库合规：crate `.gitignore` 屏蔽 `target/`、`.rust-anything/`、`ruby/*.so`、`ruby/*.bundle`；
  `git check-ignore` 确认 `cases.jsonl` 未被忽略。
