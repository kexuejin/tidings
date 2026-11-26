# rust-anything 迁移 orchestration 第 5 单元：shouldForwardAgentEventToGroup（2026-11-21）

> 承接 `agentSenderIdFor`（见 `ra-orch-agent-sender-id.md`），同一套
> analyze → bridge → record → port.rs → build → diff → gate → 落位流程。本单元是最小的
> 纯布尔函数，用来把「回声保护是唯一门槛」这条真机修复行为钉成可判定证据。

## 1. 单元、录制与判据

- 生产源：`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/AgentEventForwarder.kt`
  的 `shouldForwardAgentEventToGroup(isUserAuthoredPrompt: Boolean, alreadyInChat: Boolean): Boolean`
  （**原函数本次未改，仍在库里**）。函数体只有一行 `!alreadyInChat`。
- 该函数的真机背景：它原来把用户自己发的话整类排除掉（`!isUserPrompt`），于是宿主用户在
  DSH 里打的字只落在桌面本地、从不进群，手机端只从群里收消息 ⇒ 那条消息在手机上永远不出现。
  修复后**唯一的门槛是回声保护** `alreadyInChat`，第一参数 `isUserAuthoredPrompt` 带
  `@Suppress("UNUSED_PARAMETER")`，刻意不参与判断。
- 副本仓：`/private/tmp/ra-should-forward`，最小干净仓，把函数提取成 top-level `public`，
  包 `com.kapp.tenon.orchestration`，无 Gradle/kotlinx 依赖。
- 流程读数：
  - `analyze` → readiness **100** / exports **1** / parse_errors **0**。
  - `bridge` → 两个 `boolean` 参数、返回 `boolean`，crate `should-forward-agent-event`。
  - `record` → **4 cases（0 threw）**。这是两个布尔参数的**完整输入空间**（2×2），不是
    凑数：判据是 N/N 全匹配，用例数由签名决定。

### 4 条用例把「第一参数被忽略」钉死了

| args `[isUserAuthoredPrompt, alreadyInChat]` | ok |
|---|---|
| `[true, true]` | false |
| `[false, true]` | false |
| `[true, false]` | true |
| `[false, false]` | true |

对同一 `alreadyInChat`，`isUserAuthoredPrompt` 取 true/false 结果完全相同 ⇒ 任何把第一参数
重新拉回判断的回归（例如恢复 `!isUserPrompt && !alreadyInChat`）都会被对拍抓住。

## 2. port.rs 的关键翻译决策

1. **照抄 `!alreadyInChat`**：`is_user_authored_prompt` 用 `let _ = ...` 显式标记为有意不用，
   对应 Kotlin 的 `@Suppress("UNUSED_PARAMETER")`。把这一参数纳入判断会重新引入
   「桌面看得见、手机看不见」的真机缺陷。
2. **无异常分支**：Kotlin 函数不抛错，`Result<bool, String>` 恒为 `Ok`。gate 的
   `error cases` / `panics` 两项因此 pass。

## 3. 真实读数

临时副本 `/private/tmp/ra-should-forward/rust/should-forward-agent-event/`：

```
analyze  → readiness 100, exports 1, parse_errors 0
bridge   → boolean ×2 → boolean, crate should-forward-agent-event
record   → 4 cases (0 threw)
cargo fmt → ok
rust-anything build → libshould_forward_agent_event.dylib
rust-anything diff  → 4/4 cases match
rust-anything gate  → fmt / clippy / cargo test / unsafe (7, each with a `// SAFETY:`) /
                      lockfile / ported / size (8 lines Rust / 5 Kotlin, 1.6x) /
                      error cases / panics / build / api (exports shouldForwardAgentEventToGroup) /
                      behavior (4/4) 全 pass
                      Gate passed.
```

落位到 worktree `crates/should-forward-agent-event/`（排除 `target/`、`.rust-anything/`），
`Cargo.toml` 的 `version` / `edition` 改为 `.workspace = true`，加入 `crates/Cargo.toml` 的
members，`crates/Cargo.lock` 自动补条目。新位置首次 `gate` 只报 `fmt`（跨位置路径差异，与前几
单元同一现象），`cargo fmt --manifest-path <abs>/Cargo.toml` 后重跑：

```
cargo fmt               → ok
rust-anything build     → Built .../crates/should-forward-agent-event/target/release/libshould_forward_agent_event.dylib
rust-anything diff      → 4/4 cases match
rust-anything gate      → 12 项全 pass，Gate passed.
```

> 计数口径：`rust-anything 2.1.0` 的 `gate` 实发 **12** 个 check，全部 pass；skill 文本把结尾
> `Gate passed.` 摘要行也计一项（写「13」）。这里贴工具原始输出。

## 4. 诚实边界

- **Kotlin 原函数暂保留**：交付的是可判定证据（crate + 4 条录制用例 + 门禁），调用侧仍未切到
  Rust，`AgentEventForwarder.kt` 未改。
- **cases.jsonl 是行为真源**：4 条随 crate 入库，任何人可重跑 diff 复现「Rust == Kotlin」。
  **没有把 4 凑成前几单元的数字**——两个布尔参数的输入空间本就只有 4 种，判据是 N/N 全匹配。
- **`rust-anything.json` 的 `root` 保留 `/private/tmp/ra-should-forward`**，是录制来源的溯源
  记录，不是构建输入；新位置没有搬入 `target/` / `.rust-anything/`，diff/gate 仍全绿。
- 入库合规：crate `.gitignore` 屏蔽 `target/`、`.rust-anything/`、`ruby/*.so`、`ruby/*.bundle`；
  `git check-ignore` 确认 `cases.jsonl` 未被忽略。
