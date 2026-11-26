# rust-anything 迁移 orchestration 第 4 单元：agentSenderIdFor（2026-11-21）

> 承接 `eventDeliveryKey`（见 `ra-orch-event-delivery-key.md`），同一套
> analyze → bridge → record → port.rs → build → diff → gate 流程。本单元多一步：
> 把被调的 core 纯函数实现一并带进副本仓。本文只记真实读数与边界。

## 1. 单元、依赖与录制

- 生产源：`orchestration/.../ChatCopyFormatter.kt` 的
  `agentSenderIdFor(selfNodeId: String, agentKind: String?, agentId: String? = null): String`
  （**原函数本次未改，仍在库里**）。它本身只有一行：
  `AgentSenderId.of(selfNodeId, agentId, agentKind)`——注意 2/3 参数互换：调用方的
  `agentKind` 落到 `of` 的第 3 位 `kind`，`agentId` 落到第 2 位。
- 带进副本仓的 core 依赖：`core/.../protocol/AgentSenderId.kt` 的 `of` 与
  `slugForSenderId`（纯函数），以及它闭合的两个常量
  `AGENT_SENDER_PREFIX = "agent:"`（`Payloads.kt`）与
  `Limits.ID = 64`（`Limits.kt`）⇒ `MAX_AGENT_ID = 21`。除此之外无 Gradle/kotlinx 依赖，
  所以没有触发「依赖太复杂跳过」，**本单元完成迁移**。
- 副本仓：`/private/tmp/ra-agent-sender-id`，最小干净仓，只放上述实现（改 `public` 让 bridge
  识别）；`private object AgentSenderId` 的方法不被导出，analyze 只见到 1 个 export。
- 流程读数：`analyze` → readiness **94** / exports **1** / parse_errors **0**（ready，风险标记为
  null-references medium 与 exceptions low，正是本单元要钉的两类行为）；
  `bridge` → FFI crate，两个 `String?` 都映射为 `Option<String>`；
  `record` → **253 cases（208 ok + 45 threw，0 其它异常）**。

### 45 条抛错用例把异常行为钉死了

| Kotlin 抛错分支 | 录制条数 |
|---|---|
| `agent identity is empty after normalization: <raw>` | 30 |
| `agent identity requires agentId or kind; no built-in default kind exists` | 13 |
| `agent identity requires a host nodeId (two-part ids have no reader …)` | 2 |

全部 `error_type = IllegalArgumentException`。这意味着「两个都缺就静默产出 `dsh` 幽灵身份」
那类回归会被对拍抓住——不是只测 happy path。
另：253 条里有 **71 条**参数带 `{"$undefined":true}` 标记、**20 条**只给 2 个参数（省略默认
`agentId`）；生成的桥接层正确处理了这两种形态，`agent_sender_id_for` 收到的是 `None`。

## 2. port.rs 的三个关键翻译决策

1. **参数顺序互换照抄**：`agent_sender_id_for` 把调用方的 `agent_kind` 传给 `of` 的 `kind`、
   `agent_id` 传给 `of` 的 `agentId`。弄反会把注册来的 agentId 当成驱动 kind，把两个 agent
   合成一个人——这正是仓里 §2.4 的「一个 agent 在群里显示成两个人」同族问题。
2. **`trim()` 用 Kotlin 的字符集，不用 Rust 的**：`kotlin_trim` 按 `Character.isWhitespace`
   的集合（含 U+001C–U+001F，不含 NBSP/U+2007/U+202F/U+0085）裁 host。
   Rust `str::trim()` 取 Unicode White_Space，会把 NBSP 等也裁掉，静默改变 host nodeId ⇒
   变成另一个发送者身份。
3. **异常带类型前缀**：`Err("IllegalArgumentException: <msg>")`，生成的 Java 桥据此重建同一个
   异常类型（录制的 `error_type`），gate 的 error-cases 检查因此 pass。
   `lowercase()` 直接用 `str::to_lowercase()`：实测与 Kotlin `String.lowercase()` 一致，含希腊
   词尾 sigma（录制用例 `ΣΊΣΥΦΟΣ` → `σίσυφος` 的错误消息已对上）。

## 3. 一次真实失败与修复（自诊断重试，未改判据）

首次 `rust-anything gate` = **FAIL（clippy）**，diff 已 253/253。两条 lint：

```
error: manual check for common ascii range
  --> src/port.rs: ('a'..='z').contains(&ch) || ('0'..='9').contains(&ch)
```

修法只落一处、字符集完全等价：`ch.is_ascii_lowercase() || ch.is_ascii_digit()`。
`cargo fmt` → 重跑 build/diff/gate 后全绿。**没有删用例、没放宽 diff 判据、没动 cases.jsonl。**
（另：`gate .` 会报 `manifest path ./Cargo.toml does not exist`——macOS `/tmp` 软链的路径解析
差异，传绝对路径即正常，与上一单元同一现象。）

## 4. 修复后真实读数

临时工作副本 `/private/tmp/ra-agent-sender-id/rust/agent-sender-id/`：

```
analyze  → readiness 94, exports 1, parse_errors 0
bridge   → Option<String> × 2 (agentKind / agentId)
record   → 253 cases (208 ok, 45 threw)
cargo fmt → ok
rust-anything build → libagent_sender_id.dylib
rust-anything diff  → 253/253 cases match
rust-anything gate  → pass fmt / clippy / cargo test / unsafe (6, each with a `// SAFETY:`) /
                      lockfile / ported / size (85 lines Rust / 37 Kotlin, 2.3x) /
                      error cases / panics / build / api (exports agentSenderIdFor) /
                      behavior (253/253)
                      Gate passed.
```

落位到 worktree `crates/agent-sender-id/`（排除 `target/`、`.rust-anything/`），
`Cargo.toml` 的 `version` / `edition` 改为 `.workspace = true`，加入 `crates/Cargo.toml` 的
members，`crates/Cargo.lock` 自动补条目。新位置重跑：

```
cargo fmt               → ok
rust-anything build     → Built .../crates/agent-sender-id/target/release/libagent_sender_id.dylib
rust-anything diff      → 253/253 cases match
rust-anything gate      → 同样全 pass，Gate passed.
```

> 计数口径：`rust-anything 2.1.0` 的 `gate --json` 实发 **12** 个 check，全部 `"passed": true`；
> skill 文本把结尾 `Gate passed.` 摘要行也计了一项（写「13」）。这里贴工具原始输出。

## 5. 诚实边界

- **Kotlin 原函数暂保留**：交付的是可判定证据（crate + 253 条录制用例 + 门禁），调用侧仍未切到
  Rust；crate 目前没有 host 调用者，也没有改 `ChatCopyFormatter.kt` / `AgentSenderId.kt`。
- **cases.jsonl 是行为真源**：253 条随 crate 入库（含 45 条三种异常），任何人可重跑 diff 复现
  「Rust == Kotlin」。**没有把 253 凑成前两单元的 223**——用例数由签名与参数类型决定，判据是
  N/N 全匹配，不是固定数字。
- **`MAX_AGENT_ID = 21` 是复制来的常量**：真源仍是 core 的 `Limits.ID`（当前 64）与
  `AGENT_SENDER_PREFIX`。若上游 `Limits.ID` 改动，这份副本要同步；这是「一个事实一个来源」
  在跨语言迁移处的代价，已写进 port.rs 注释，不假装它自动同步。
- **`slugForSenderId` 刻意不与 `AgentMemberName.slug` 共用**：与 core 源码注释一致——一个守
  senderId 的字段边界（关系到帧白名单与 64 字节预算），一个守群内 @ 名，放宽代价不同。
- **防御性异常也会被录到**：真实调用链在 `agentChatMessageFor` 里对空 kind 先行 return null，
  `of` 的抛错分支正常情况下走不到；但录制覆盖了它，所以「静默产出幽灵身份」的回归会被抓住。
- `rust-anything.json` 的 `root` 保留 `/private/tmp/ra-agent-sender-id`，是录制来源的溯源记录，
  不是构建输入；新位置没有搬入 `target/` / `.rust-anything/`，diff/gate 仍全绿。
- 入库合规：crate `.gitignore` 屏蔽 `target/`、`.rust-anything/`、`ruby/*.so`、`ruby/*.bundle`；
  `git add -n` 确认待入库清单只有源码 / cases / 桥接生成物。
