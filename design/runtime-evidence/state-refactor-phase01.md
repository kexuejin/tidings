# 状态协调层函数式重构：阶段 0 + 阶段 1 真实读数

工作树：`.agents/worktrees/refactor/ra-orch`（分支 `refactor/ra-orch`，基线内容等同 `28177bb2`）。
设计稿：`docs/plans/STATE-COORDINATION-REFACTOR-DESIGN.md`（工作材料，不入库）。
本文只记事实与边界；判据位置用符号名引用，不写行号。

## 0. 结论

- **阶段 0 落地**：`OrchestratorState` / `Event` / `Effect` / `Decision` / `CardSpec` typed 契约、
  `decide_state_json` 新入口、`openStore`/`StoreHandle` 接缝、per-ticket 内存存储与
  `hostStoreSeamGate` 源码守卫。**旧 `decideJson` 入口与 58/58 + 528 矩阵一字未动**。
- **阶段 1 落地**：`prompt` / `invoke_prompt` 两棵树用 `entry`/`kind` 合并进同一张事实驱动分支表，
  覆盖席位授权、团队目标、委派计划/阶段链、终局化、唤醒分流、方向卡、受阻卡重试、
  自愈每轮 verdict、看门狗/定时器/审批/合并/验收/研讨回送；reducer 保持纯。
- **生产行为零改变**：没有任何生产调用点切到 `decideStateJson`；`decidePromptBranch` 仍走
  旧 `decideJson`，`handlePrompt` / `handlePromptAwait` 的 handler body 一字未删。
  shadow 只观测、不裁决、不执行 effects。

## 1. 契约与接缝（阶段 0）

- Rust：`crates/ticket-reducer/src/contract.rs`（BTreeMap 保字母序、`preserve_order`）、
  `src/port_state.rs`（typed 入口，投影到旧五分支表再回包）、`src/branches.rs`（扩展表）。
  两个入口同 crate、共用 `port.rs` 的判据表；`schema_version` 不匹配报 `bad-schema`，
  不静默兼容旧形状。effect_id / idempotency_key 由 `event_id + 序号 + kind` 确定性生成。
- Kotlin：`OrchestratorStateContract.kt`（typed 镜像 + JSON 子集编解码 + fallback reference）、
  `OrchestratorBranchTable.kt`（Rust 分支表的 Kotlin 镜像）、`HostStore.kt`
  （`HostAPI.openStore` / `StoreHandle{get,put,delete,list,cas}` + 内存实现 + per-ticket key/索引）、
  `ShadowParity.kt`（可注入 `EffectTraceSink` + 逐条有序比对）。
- `RelayRustBridge.decideStateJson` 复用原 native/fallback 包装；新增 JNI glue
  `Java_com_kapp_tenon_orchestration_RelayNative_decideStateJson`，生产未调用。

## 2. rust-anything 闭环（真实读数）

最小干净副本仓 `/private/tmp/ra-ticket-reducer`，`JAVA_OPTS="-Xmx6g -Xms512m"`，
`--count 0 --inputs inputs.jsonl`（全部确定性手工用例，不随机生成）：

| 阶段 | 录制 | diff | gate |
|---|---|---|---|
| 阶段 0 | Recorded 82 cases（0 threw）：`decideJson` 58 + `decideStateJson` 24 | **82/82 cases match** | **13/13 pass** |
| 阶段 1 | Recorded 132 cases（0 threw）：`decideJson` 58 + `decideStateJson` 74 | **132/132 cases match** | **13/13 pass** |

gate 13 项：fmt / clippy（`-D warnings` 无告警）/ cargo test / unsafe（16 处均有 SAFETY 注释）/
lockfile / ported / size（1675 Rust : 1407 Kotlin ≈ 1.2x）/ errors / panics / build /
api（exports `decideJson, decideStateJson`）/ behavior（132/132）。
录制中两次真实红并已修复：Kotlin `LinkedHashMap` 与 Rust `BTreeMap` 的键顺序差异、
`TicketState` 字段声明顺序 `rev`/`review_by_json` 与字母序不符——两处都按「key 字节一致」纪律修正，
而不是用 `--ignore-key-order` 绕过。

## 3. JVM 与全量门禁（真实读数）

- 新 JVM 判据全绿：`HostStoreTest`（namespace 隔离、put/get/delete、cas 拒绝陈旧版本、
  per-ticket 索引丢失后从 live key 重建、receipt 幂等键）、`OrchestratorStateContractTest`
  （typed 镜像往返、确定性 effect 身份、native↔fallback 逐字节一致）、
  `HostStoreSeamGateTest`（真实源码零命中 + 反向注入 file/process/绝对路径必红，注释与
  不透明 key 不误报）、`ShadowEffectParityTest` + `ExtendedShadowParityTest`（见 §4）。
- 全量 `./gradlew :orchestration:test -Dtenon.rust.lib=<tenon-jni release dylib> --max-workers=1`：
  **642 tests completed, 0 failures, 0 errors, 1 skipped，BUILD SUCCESSFUL**。
  基线 624 + 本次新增 18；旧 58/58 回归网与 528 组五分支矩阵继续绿，
  `ProductionRustWiringGuardTest` 的调用点计数仍成立（生产未切）。
- `cargo test --manifest-path crates/Cargo.toml --workspace`：**72 个测试二进制，
  合计 107 passed / 0 failed**。
- 门禁 24 项 `:cjkLiteralGate … :entitySpecSelfTest --continue` 全 BUILD SUCCESSFUL；
  `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars` 均 OK。

## 4. shadow effect parity（§7 R1）

`CoordinatorMode` 默认 `KOTLIN_ONLY`；只有显式 `shadow()` 才允许 `EffectTraceSinks.gated` 记录，`LIVE` 在阶段 1 不可达，测试验证离开 SHADOW 后立刻停止记录。

| 场景 | 对照 | 结果 |
|---|---|---|
| cognitive Discuss（既有分支） | reducer effects vs 既有 `decideJson` 的 handler 轨迹 | 逐条一致；反向把 `cognitive_intent` 从 0 改成 1 → parity 红，`kind` 差异被报出 |
| 席位拒绝 | 独立手写 oracle：`RequestApproval` + `PublishCard(blocked)` | 逐条一致 |
| 团队目标命中 | 独立手写 oracle：`RunTeamDispatch`；反向把 `team_target` 从 3 改成 1 | 一致；漂移后红，`kind` 差异被报出 |
| 卡片终局化 | 独立手写 oracle：`AbortWorker → FlipCard → CompleteTicket` 全序 | 一致，顺序不变 |
| 自愈 verdict | 独立手写 oracle：`InvokeCli{ correlation_id=e1:2 }` + 同事件重复裁决逐字节一致 | 一致（幂等） |

扩展分支的 handler 轨迹是**独立手写 oracle**，不从 reducer 输出反推——否则 parity 是同义反复的
假绿（本仓明确禁止）。反向注入全部**有效**：事实快照漂移会让 parity 变红，没有出现
「diff 绿、parity 假绿」。

## 5. 诚实边界

1. **shadow 未切生产**：`EffectTraceSink` 生产默认是 no-op，parity 只在测试里跑；
   reducer effects 从未被阶段 1 的代码执行。任何 `handlePrompt` / `handlePromptAwait`
   调用点切换都属于阶段 2 越界，本轮没有发生。
2. **parity 的口径**：对照的是「决定副作用的那份判据」（既有 `decideJson` 的 effect 序列
   + handler 实际消费的字段），不是真机协程/IO/网络轨迹。真执行、重试、补偿留阶段 2。
   依赖真实 CLI/子进程/文件传输的分支只有 record→diff 证明，没有真执行 parity。
3. **事实单一源尚未完全收口**：`facts` 由宿主算（授权裁决、团队目标、执行档、计时），
   reducer 无法自证其真伪；parity 能抓住「同一事实两份取值」，抓不住「宿主算错且两侧都错」。
   R1 缓解但不消除；阶段 5 才逐判据把宿主事实收缩进 Rust。
4. **真实持久化留阶段 2**：`StoreHandle` 只有内存实现；没有 SQLDelight / 0600 文件 adapter，
   没有 outbox 真落盘，`pendingBootstraps` 重启语义按裁决 D3「如实终止」尚未接线。
5. **EffectExecutor 未实现**：effects 是纯数据，幂等键有了，receipt 只在内存 store 里登记，
   没有真执行、失败补偿、单写者邮箱与 `testStabilityGate`（3 轮）验证。
6. **typed 入口与旧入口有意不等价**：1:1 纯文本在 typed 表返回空 effects（与生产
   `handlePrompt` 的 PlainChat 口径一致），旧 `decideJson` 仍返回 `StartWorker`——
   这是保护回归网的有意分叉，不把旧入口改坏。
7. **iOS cinterop 未重跑**：本轮没有改 C ABI 符号；`ticket_reducer_decide_json_c` 与
   6 crate 链接面不变。新增的 typed 入口还没有 cinterop 用例（阶段 2 接入时再补）。
8. **卡 JSON 帧预算留宿主**：reducer 只发 `CardSpec` 数据，卡 JSON 与 `TicketCardBudget`
   不在 Rust；因此本轮没有制造第二个帧预算真源，也没有验证真机卡片渲染。
9. **`decideStateJson` 的 native↔fallback 逐字节测试**在本机配置 native 库时真跑；
   未配置时打印「没验到」并跳过，不冒充通过。本轮全量测试是**配置 native 后**的读数。
