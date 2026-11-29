# 核心编排器纯 reducer —— 阶段 A spike 真实读数与边界

> 验证目标（设计 `CORE-REDUCER-DESIGN` §6 阶段 A）：证明「把核心编排器的状态决策抽成
> 可迁 Rust 的纯函数、Kotlin 宿主只执行 effects」这条链端到端能走通。
> 设计文档在 `docs/plans/`（工作材料、被 `.gitignore` 排除，未入库），本文只入库读数。

## 基线与范围

- 工作树：`refactor/ra-orch`；开工 HEAD `a88d93fb`（含六个已迁纯函数 + 全平台接入）。
- 任务书称「基于 8f42f7e8」；实测 `git merge-base --is-ancestor 8f42f7e8 HEAD` 为否，
  共同祖先是 `7cc54588`，`8f42f7e8` 在兄弟分支上。本文按真实 HEAD 记录。
- 严格限定 `DesktopWorkerOrchestrator.handlePrompt` 的三分支：abort / steer / new；
  没有扩大到 blocked 唤醒、认知研讨分诊、派单授权、责任链等其余分支。

## 原 Kotlin 行为（读码结论，spike 必须等价的判据）

`DesktopWorkerOrchestrator.kt` 的 `handlePrompt`：

- abort：`active != null && isAbortSignal(prompt)` → `abortIfRequested(...)` 后 return；
  `isAbortSignal` 是 `AbortSignals.matches`：去行首 `@提及`、小写后**等于或以**关键词
  `stop/abort/cancel//stop/停/取消`**开头**。
- steer：`active != null && active.stage == "working"` 且 `stripMentions(prompt).isNotBlank()`
  → `steerActiveTicket(active, trimmed)` 后 return。
- new：其余情况落到完整新派单入口（`handlePrompt` 后半段的授权、CognitiveFlow、路由等）。

`activeTicketForConv` 取同会话 ticketId 最大者；spike 把 `active` 作为 State 入参，
不再在 reducer 里查表。

## 真实读数

### 1. Kotlin 参考实现判据（commit `f921b0cc`）

`TicketReducer.kt` 的 `decideJson(state_json, event_json): String` 是纯函数：只依赖 Kotlin
标准库，无 IO/协程/时钟/可变全局状态。`TicketReducerTest` 实测：

```
tests="10" skipped="0" failures="0"   (TEST-...TicketReducerTest.xml)
```

覆盖：abort 两 effect 序列与 rev、abort 变体（`@提及` / 中文关键词 / 大写 / 斜杠命令）、
steer 去提及文本与 rev、active 为空、stage 非 working（5 种）、`stripMentions` 后为空、
rev 单调、新工单字段透传、坏 JSON 返回 `{"error":"bad-json"}` 不抛异常。

三分支与原 Kotlin 等价的对照：`originalBranch()` 逐字复刻 `handlePrompt` 的
abort / working-steer 判据并直接调用**生产** `AbortSignals`；66 组组合
（6 种 stage × 11 种 prompt）断言 reducer 的分支结果与对照判据一致。

### 2. rust-anything 迁移（commit `e6ad7b47`）

最小干净副本仓（只放 `TicketReducer.kt` + `AbortSignals.kt`，裸 kotlinc 可编译）：

```
analyze   → status=ready, bridge=jni, exports=2（桥只接 decideJson，
            decideTicket 因自定义类型留在 Kotlin）
bridge    → crate ticket-reducer，JNI 可用
record    → 43 cases (0 threw)；--count 0 + 人工 curated inputs.jsonl
build     → libticket_reducer.dylib
diff      → 43/43 cases match
gate      → 13 项全 pass：
            fmt / clippy / cargo test / unsafe / lockfile / ported / size /
            errors / panics / build / api / behavior
```

crate 已入 `crates/ticket-reducer` 并挂进 `crates/Cargo.toml` workspace；
`cargo build -p ticket-reducer --release` 通过。`inputs.jsonl` 与 `cases.jsonl`
一并入库，录制输入可复查。

兼容细节：Rust port 复刻 Java `Character.isWhitespace`（排除 NBSP/U+2007/U+202F），
否则 `AbortSignals.stripMentions` 的 `trim()` 会在边界输入上与 Kotlin 不等价；
输出 JSON 键按字母序插入，与 Kotlin 手写 writer 逐字节一致。

### 3. Kotlin 宿主接入（commit `5ecae585`）

`RelayRustBridge.decideJson` 复用既有 native 优先 + 静默回退模式；`tenon-jni`
导出 `Java_com_kapp_tenon_orchestration_RelayNative_decideJson` 直调 crate 纯 port；
`TicketReducerHost.executeEffects` 只把 decision JSON 解析成 `List<TicketEffect>`。

`TicketReducerHostBridgeTest` 实测：

```
tests="2" skipped="0" failures="0"
[REDUCER-NATIVE] stats={nativeCalls=3, nativeErrors=0, fallbackCalls=0}
```

- native 用例真加载 `libtenon_jni.dylib`，三分支各调一次，断言零异常、零回退；
  effects 依次为 `[AbortWorker, Terminal]` / `[SteerWorker]` / `[StartWorker]`，
  rev / 文本 / ticketId 逐项核对。未配置 `tenon.rust.lib` 时如实打印「没验到」并返回，
  不冒充通过。
- 回退用例强制 native 不可用，三条判决不变，fallbackCalls=3、nativeCalls=0。
- `executeEffects` 不触发任何副作用（它只做 JSON → data class 的解析）。

全量 `:orchestration:test` 通过（含原有六个函数的 JNI 桥测试，无回归）。
门禁 `cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` /
`commonJvmApiGate` / `envDependentTestGate` 全绿；`tools/unused-imports.py --check` OK。
`rust-anything gate` 在入库后的 crate 上复跑仍 13 项全 pass、43/43 diff match。

## 诚实边界（未验到 / 有意不做）

1. **只验三分支，不是完整 handlePrompt。** blocked 唤醒、CognitiveFlow 讨论分诊、
   派单授权、组队计划、责任链、卡片动作、timeout/approval/heartbeat 全未纳入；
   Event 的 `kind` 字段在 spike 中解析但不参与判据（默认都是 `prompt`）。
2. **new 分支只验「决策为 StartWorker」，不等于完整新派单。** reducer 里的
   `ticket_id`（`ticket-<conv>-<now_ms>`）、`agent_key`（`mentioned_agent_key ?: "agent"`）、
   `repo_path`（空串）是为 spike 定义的确定性占位；真实派单要走 `availableAgentKeys`、
   路由表与 StageChainGate，这些仍留在 Kotlin 宿主，阶段 B 才逐步纳入。
3. **effects 没有真执行。** `executeEffects` 只产出可断言的数据结构；没有
   `scope.launch`、没有取消 Job、没有完成 `CompletableDeferred`、没有发卡/写库/发消息。
   阶段 B 才把每种 effect 接到宿主副作用代码上。
4. **状态表与运行时句柄仍在 Kotlin。** 单一源状态表（`ConcurrentHashMap`）、
   `job/onFollowUp/done` 句柄表、`rev` 的宿主校验、`suspend` 与协程调度都未迁；
   reducer 是同步纯函数，只接收 State 入参并输出 new_state + effects。
5. **bridge 用 JSON 字符串绕开自定义类型限制。** `toJson/fromJson` 字段一致性
   目前靠录制用例与 jvmTest 对照保证，尚无独立门卫（设计 §7 的未决项仍在）。
6. **录制覆盖有限。** `record --count 0` + 43 条人工用例覆盖三分支与边界，
   不等于随机模糊测试；rust-anything 只能发现「录到的行为」里的偏差。
7. **native 只在 macOS arm64 cdylib 上验过**；Android `.so` / iOS cinterop 未为本 spike
   新增接线或上真机（既有 6 个函数的 cinterop 不受本 spike 影响）。
8. **环境依赖**：JNI 用例需要显式 `-Dtenon.rust.lib=<libtenon_jni.dylib>`；
   不传时用例如实跳过 native 断言（不是通过）。

## 结论

阶段 A 判据成立：JSON 字符串签名的纯 reducer 能被 rust-anything 桥接、录制、对拍到
43/43 + gate 全绿，Kotlin 宿主能真调 Rust 并只凭 effects 数据断言三分支。
设计 §7 里「reducer 模式在本项目能否过 diff-gate」这一未决项已由本 spike 回答：
**能**。是否进入阶段 B（扩分支 + 真执行 effects + 状态表）由用户裁决。
