# 阶段 2 EffectExecutor 最小闭环真实读数：reducer → Rust 执行 → ui.db → receipt → 重放恰好一次

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，基线 HEAD `fbc021cb`，全程未新建 worktree）。
新增 crate：`crates/effect-executor/`（package `effect-executor`），已注册 workspace members 并更新 `crates/Cargo.lock`。
前置：`fbc021cb` 已落地的 `crates/effect-store/` 地基（outbox + 四阶段提交 + 崩溃恢复 + 幂等 + receipt + 0600），本轮不改它的行为，只加一个具名 claim 接缝。

设计依据：任务给出的 §3.1/§3.2 算法与顺序不变量，以及本仓的
`docs/plans/STATE-COORDINATION-REFACTOR-DESIGN.md §3.2`（该文档被 `.gitignore` 排除，
在 ra-orch 工作树里没有物理副本；本轮在同级工作树 `refactor/im-agent-decouple` 中找到一份，
**只读**查阅 §3.2/§3.3，未复制、未修改、未把它入库。这是对上一份 `rust-effect-executor-spike.md`
§0「逐一找过但没有」的更正：它不在本工作树，但在同级工作树里）。

> 本轮**不是** rust-anything 迁移：没有 Kotlin diff 源可 record→port→diff。验证口径是
> 功能级闭环 + 反向注入 + 顺序/并发观测 + cargo test / clippy / 门禁。**不能写「diff N/N 通过」**。

---

## 0. 结论

- **最小闭环已真跑通**：一个真实 `Event` 经 `decide_state_json` 产出 `PublishCard` effect →
  适配成 `EffectSpec` → Runner 提交 outbox 并调用 handler → `ui-data::Store::create_task` +
  `task_action` 在真实 `ui.db` 里建卡 → receipt 写 `done` → 重放后卡/消息都没多建。
- **幂等键单一源**：digest 由 `ticket-reducer::contract::canonical_payload_sha256` 唯一定义，
  `effect_identity` 改为调用它（字节输出不变，原门禁断言的字符串原样保留）；adapter 复用同一函数，
  并用一份测试内独立 canonicalizer 对拍，防两处漂移。
- **反向注入逐条成立**：失败 → `failed` receipt 且无 success；uncertain → 不写 success 且不重发；
  同键不同 payload → adapter 层 `ContractViolation` + 持久化层 `ContractViolation`；
  顺序敏感 effect 即使标记 `ParallelSafe` 也不并行、不乱序；默认串行；声明安全的独立 effect 真并行。
- **只实现 1 种真 effect**：`PublishCard`。其余种类（`StartWorker` / `InvokeCli` / `RunGit` /
  `MergePatch` / ...）走 fail-closed 的 `DefaultHandler`，返回 error 并写 `failed` receipt，**不假成功**。
- **没有接桌面路由、没有 HostAPI 生产切换**：这是 spike 能力，生产调用点零改动。

---

## 1. 实现清单

| 能力 | 落点 | 做法 |
|---|---|---|
| Effect→EffectSpec 适配 | `effect-executor/src/adapter.rs` | `effect_id` 反解 `event_id:ordinal` → 调 reducer 的 `effect_identity` 重算并比对声明值；`canonical_payload_sha256` 重算 payload_hash；不一致即 `ContractViolation`。`Effect` 的 payload 原样带进 handler，不进 outbox |
| digest 单一源 | `ticket-reducer/src/contract.rs` | 新增 `pub fn canonical_payload_sha256`，`effect_identity` 改为调用它；`format!("idem:{prefix}:{kind}:{hash}")` 原样保留（`orchestratorCutoverGate` 的断言没动） |
| 具名 claim | `effect-store/src/lib.rs::claim_pending_key` | 新增按 idempotency_key 的 CAS `pending→uncertain`；原 `claim_pending()` 按 key 字典序，不能表达 reducer 的决策顺序。不删、不改原方法 |
| 串行执行器 | `effect-executor/src/runner.rs` | 先 `commit_batch_seam`（四阶段）→ 按 `decision.effects` 顺序逐条 `claim → handler → record_receipt`；顺序敏感 kind（`Terminal`/`CompleteTicket`/`AbortWorker`/`PublishCard`/`FlipCard`）作为串行屏障 |
| 显式并行 | 同上 `ExecutionPolicy::ParallelSafe(BTreeSet<String>)` | 只有宿主声明安全**且**非顺序敏感的连续 effect 才进同一 `std::thread::scope` 批次；默认 `Serial` |
| 执行接缝 | `effect-executor/src/handler.rs::ExecHandler` | `Send + Sync`，宿主注入；`ExecContext` 带产生该决策的 `Event`，reducer 看不到宿主上下文 |
| 真落库 handler | 同上 `UiDataHandler` | `PublishCard` → 解析 `card_spec` → 以 idempotency_key 作 `issue_key` 先查重 → `create_task(...)`，终态再 `task_action`（`done`/`escalate`）。ui.db 路径由宿主传入，无绝对路径/home |
| fail-closed 默认 | 同上 `DefaultHandler` | 未实现种类返回 `Failure("unsupported effect kind: …")`，Runner 写 `failed + error`，不写 success |

---

## 2. 真跑读数

### 2.1 新 crate（`cd crates && cargo test -p effect-executor`）

| 测试二进制 | 结果 |
|---|---|
| `src/lib.rs` 单元测试（adapter 3 条） | **3 passed / 0 failed** |
| `tests/closed_loop.rs`（功能闭环 + 4 类反向注入 + 顺序/并发 + 对拍，9 条） | **9 passed / 0 failed** |
| 合计 | **12 passed / 0 failed / 0 ignored** |

`cargo clippy -p effect-store -p ticket-reducer -p effect-executor --no-deps --all-targets -- -D warnings`：
三个 crate 全部 **Finished，0 warning**（没有用 `#[allow]` 放过任何告警）。

### 2.2 全 workspace（`cd crates && cargo test --workspace`）

**135 passed / 0 failed / 1 ignored**，exit 0。地基那轮是 122，本轮新增 13 条
（effect-executor 12 + contract.rs 1）后为 135，其余 crate 无回退。

**clippy 诚实边界**：`cargo clippy --workspace --all-targets -- -D warnings` 目前 **红**，
但不是本轮引入：7 个本轮未改动的 crate 已有告警——`tenon-protocol`（5 条：可省略生命周期 ×2、
可折叠 if ×2、if guard 布尔字面量 ×1）、`agent-sender-id`、`dedupe-speech`、`event-delivery-key`
（`from_raw_parts_mut` 隐式转换）、`session-title`、`tenon-plugins`（复杂类型）、`tenon-ui-data`
（`create_task` 12 参数）。本轮不越界去改这些既有 crate，也不给它们加 `#[allow]`。
本轮改动面的 clippy 判据按 §2.1 的 `--no-deps` 口径成立。

### 2.3 门禁全集

`./gradlew … --continue`（AGENTS §1 的 27 个具名门禁 + selfTest）：
**BUILD SUCCESSFUL in 56s，70 actionable tasks：35 executed / 35 up-to-date，0 条 FAILED**。
其中 `orchestratorCutoverGate: PASS (5 checks)`、`orchestratorCutoverGateSelfTest` 5 条注入逐条报红，
`entitySpecParityGate` / `protocolParityGate`（549 条 Kotlin/Rust 对拍差异 0）与各 selfTest 全过。
`python3 tools/unused-imports.py --check` exit 0；`python3 tools/check-design-palette.py --css-vars` exit 0。

新 crate 与新增 Rust 代码**不在这些门禁的扫描根里**（它们扫 Kotlin/TS/Python 与
`crates/ticket-reducer/src`；`cjkLiteralGate` 不扫 `.rs`）。所以门禁全绿只证明「无回退」，
不证明「新 crate 被门禁覆盖」；新 crate 的纪律由自己的 12 条测试承担。生产 `.rs` 已核对
无新增硬编码中文（含注释）。

---

## 3. 功能级闭环（真实读数，`--nocapture`）

`tests/closed_loop.rs::functional_loop_reducer_to_real_ui_db_to_receipt_to_replay`：

```
LOOP first-run: status=done receipt=Some("card:card-1795270713405563000:created") outbox_rows=1 decisions=1
LOOP ui.db: cards=1 title=fix login now status=blocked issue_key=Some("idem:evt-loop-1:0:PublishCard:d458e546a34d9e534e124a2f4615077defe56e27476910897a27820ba00fd68a") messages=1
LOOP replay: status=Skipped cards=1 messages=1 outbox=1 decisions=1
```

链路逐段：

1. **真事件**：`kind=worker_result`、`event_id=evt-loop-1`、`facts.heal_verdict=blocked`、
   `facts.card_title=fix login now`，经 `ticket_reducer::port_state::decide_state_json("null", …)`
   产出 1 个 `PublishCard` effect（`card_spec.state=blocked`）。
2. **适配**：`adapt()` 重算 `idem:evt-loop-1:0:PublishCard:d458…d68a`，payload_hash 与之逐字节一致。
3. **真落库**：`UiDataHandler` 打开宿主传入的 `<root>/ui.db`，`create_task` 写入 1 张卡 + 1 条源消息；
   `task_action("escalate")` 把状态从 `open` 推进到 `blocked`。**不是 mock，不是内存替身**——
   断言读的是重新打开的 sqlite 文件。
4. **receipt**：outbox 行 `status=done`，`receipt=Some("card:card-…:created")`，`error=None`。
5. **重放**：重新打开 store（模拟重启）+ `recover()` 干净 + 同一决策再执行 →
   `AlreadyCommitted`，effect 行 `Skipped`（无 pending 可领），ui.db 仍是 1 卡 / 1 消息，
   outbox 1 行，`decision_count=1`。恰好一次成立。

---

## 4. 反向注入（逐条成立）

| 注入 | 判据 | 实测 |
|---|---|---|
| handler 失败（`DefaultHandler` 对 `PublishCard` 报 unsupported） | `failed` receipt，不写 success，不自动重试 | 红判成立：`RunStatus::Failed`；outbox `status=failed`、`error` 含 `unsupported effect kind`、`receipt=None`；重放 `Skipped` |
| handler 返回 `Uncertain` | 写 `uncertain`，不写 success，不重发 | 红判成立：调用计数 1→重放后仍 1；outbox `status=uncertain`、`receipt=None`、`error=None`；重放 `Skipped` |
| 同 idempotency_key 不同 payload（adapter 层） | 拒绝适配 | 红判成立：篡改 payload 后 `adapt()` 返回 `Err(ContractViolation)` |
| 同键不同 payload_hash（持久化层） | `CommitOutcome::ContractViolation`，原行不变 | 红判成立：先 `Applied`，再写 `payload_hash="bb…"` 的同键 spec 得 `ContractViolation`；原行 digest 不变，`decision_count=1` |
| 决策顺序被并行打乱 | 顺序敏感 effect 必须串行且保持输入顺序 | 红判成立：见 §5 |
| 默认策略意外并行 | 默认串行 | 红判成立：3 条 `StartWorker` 默认策略下最大并发 = 1 |

---

## 5. 顺序与并行（真实读数）

```
ORDER sensitive: log=["CompleteTicket", "FlipCard"] max_concurrent=1 receipts=done
ORDER real-reducer: effects=["CompleteTicket", "FlipCard"] log=["CompleteTicket", "FlipCard"] max_concurrent=1
PARALLEL safe: max_concurrent=3 success=3
```

- 顺序敏感对（终局 → 发卡）即使**两条都被宿主标记 `ParallelSafe`**，Runner 仍把它们拆成串行屏障：
  执行日志顺序 = 决策顺序，最大并发 = 1，两条 receipt 都 `done`。
- 其中一条来自**真 reducer 决策**：`card_action` + `action_id=bootstrap-cancel` 产出
  `["CompleteTicket", "FlipCard"]`，Runner 保持该顺序、最大并发 1。这是 §3.2「先终局后发卡」的执行器侧证据。
- 三条互不敏感的 `StartWorker`（不同 id）被宿主声明 `ParallelSafe` 后确实并行：
  基于 condvar 的会合观测到最大并发 3、三条都成功、三条 receipt 都 `done`。
  观测用 condvar 会合（500ms 上限），不是「固定 delay 赌同步」，也不是对速度的断言。

---

## 6. 诚实边界（不要越过）

1. **只实现 1 种真 effect**：`PublishCard` → `create_task` + `task_action`。`StartWorker`/`InvokeCli`/
   `AbortWorker`/`RunGit`/`MergePatch`/`SendNotice`/`RequestApproval` 等全部走 `DefaultHandler` 报 error +
   `failed` receipt。**没有假成功**（对齐 native.rs 假成功禁令）。
2. **uncertain 只是 fail-closed，不等于外部恰好一次**：claim 把行变成 uncertain 后再调 handler；
  若 claim 后、handler 真正生效前崩溃，行停在 uncertain 且不会重试，外部效果可能是零。
   本 spike 没有外查「进程是否真的起了 / 消息是否真的发出」，只证明 receipt 不谎报成功。
3. **`ParallelSafe` 列表由宿主声明**：reducer 当前没有 `parallelSafe` 字段（加字段会改 `render()` 输出、
   破坏 58/58 与 528 组 diff 资产）。执行器把并行决策放在 API 参数里，不碰 reducer 线格式；
   「并发安全由 reducer 保证目标互斥」这条在本 spike 由宿主传入的集合承担。
4. **桌面路由 / HostAPI 生产接线没做**：没有改 `native.rs`、没有 `HostAPI.openStore` → Rust store 的桥接、
   没有把 orchestrator 生产调用点切到新执行器。生产行为零改变。
5. **没有 Kotlin diff 源，验证口径不同**：新增能力无对应 Kotlin 实现可 record→port→diff；
   判据是功能闭环 + 反向注入 + 顺序/并发观测 + cargo test / clippy / 门禁，**不能写「diff N/N 通过」**。
6. **设计稿不在本工作树**：只在同级工作树只读查阅 §3.2/§3.3，未逐条核对全文；
   这与上一份地基证据的边界一致（并更正了「找不到」的说法）。
7. **workspace 全量 clippy 红是存量**：7 个未改动 crate 的既有告警（§2.2），本轮没修也没放宽；
   本轮改动面按 `--no-deps` 口径 0 warning。
8. **只新增 + 两处必要扩展**：除新 crate、`crates/Cargo.toml` members、`crates/Cargo.lock` 外，
   既有改动仅 `ticket-reducer::contract.rs` 暴露一个纯函数（行为不变）与 `effect-store` 新增一个具名 claim 方法。
   没有删测试、没有放宽断言、没有重刷基线。
9. **guard 覆盖**：新 crate 不被 Gradle 门禁扫描（§2.3）；它的纪律靠自己的 12 条测试与 adapter 对拍守卫，
   不能拿「门禁全绿」替代。

---

## 7. 可复现命令

```bash
cd .agents/worktrees/refactor/ra-orch/crates
cargo test -p effect-executor                                   # 12 passed
cargo test -p effect-executor --test closed_loop -- --nocapture # §3/§5 逐点读数
cargo clippy -p effect-store -p ticket-reducer -p effect-executor --no-deps --all-targets -- -D warnings
cargo test --workspace                                          # 135 passed / 1 ignored
cargo clippy --workspace --all-targets -- -D warnings            # 存量红，见 §2.2

cd ..
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
  :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
  :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  :platformBoundaryGate :platformBoundaryGateSelfTest \
  :topicWireGate :topicWireGateSelfTest \
  :entitySpecParityGate :entitySpecSelfTest \
  :orchestratorCutoverGate :orchestratorCutoverGateSelfTest \
  :protocolParityGate :protocolParityGateSelfTest --continue
python3 tools/unused-imports.py --check
python3 tools/check-design-palette.py --css-vars
```
