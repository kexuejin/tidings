# ARCH-B：三栈实体/取值域单一源（task-55）· 2026-11-21

> worktree `refactor/arch-b-spec`（基于主线 5976837f）。对应架构 review A5：
> Rust ui-data `STATUSES` 4 值 vs TS `board.ts` 5 值；Rust `Message{sender_id,ts,payload}`
> vs TS `{from,text,at}`；Kotlin 又一套。移动端技术栈不动（用户裁决）。
> **新增门禁 2 把**：`:entitySpecParityGate` / `:entitySpecSelfTest`。

---

## 1. 单一源与三栈投影

新建 **`agent-contract/entity-spec.json`**（仿 driver-specs.json / AgentAckKinds 模式）：
- 7 个取值域：`taskCardStatus`（5 值，含 approval）、`taskCardSource`、`pushTarget`、`pushOn`、
  `taskAction`、`conversationKind`、`messageAgentState`；
- 3 个实体：`Conversation` / `Message` / `TaskCard` 的规范字段名、类型、可空性，
  以及每栈别名（Rust `sender_id` / TS `sender_id` / Kotlin `peerId` 等）；
- 每个域声明了**从哪个源码文件、用什么抽取模式取值**——真源告诉你去哪验，不再靠人记。

三栈都不是"各写一份"，而是**被钉住的投影**：

| 栈 | 守卫落点 | 守什么 |
|---|---|---|
| Rust | `crates/ui-data/src/lib.rs` 的 `#[test] entity_spec_domains_match_rust_single_source` | STATUSES/SOURCES/PUSH_TARGETS/PUSH_ON/ACTIONS 与 spec 逐项相等 |
| TS | `tools/entity-spec-parity-gate.py` 读 `board.ts` / `main.ts` | 看板 5 列、cmd_messages 字段别名存在 |
| Kotlin | `app/src/jvmTest/.../EntitySpecParityGuardTest.kt` | `CodecMsg.GROUP_AGENT_STATES` 四态 + `MessageUi` 的 7 个投影字段 |

Kotlin 侧只加了 jvmTest 守卫，**没有改任何移动端生产代码/技术栈**。

---

## 2. 修当前冲突

- **Rust 状态 4→5**：`STATUSES` 补 `approval`，顺序与 TS 看板列一致
  （open/doing/approval/done/blocked）；加反向测试 `approval_status_is_reachable_and_visible_to_board_projection`。
- **审批列恒 0 的结构性原因**：不是 TS 少一列，而是 Rust 拒收 approval 且**写入口只有
  create_task / task_action**，没有任何路径能产出该状态。故在 `taskAction` 取值域补
  `request_approval`，`task_action` 把它推进到 `approval`——测试证明卡可写、可在
  `task_cards()` 投影中出现。
- **TS 类型假绿一并消除**（lead 补充要求）：
  - 删掉 `envelope: m.payload as never` 与三处 `as unknown as {...}`：`Message` 类型改为与
    ui-data `Message` 同形（`payload` 就是内层 `{kind,text,...}`，不是整条信封）。
    顺带修掉一个真实逻辑 bug：旧代码读 `m.envelope?.payload?.text` 是**两层**，
    而 wire 只有一层，会话预览恒空；现改为 `m.payload?.text`。
  - `Conversation` 补 `members` 字段、`cards`/`boardCards` 改用 `UiCard[]`/`BoardCard[]`，
    去掉 `as never`；所有构造点补齐字段。
  - 新增 `src/css.d.ts`（`declare module '*.css'`）消除 side-effect import 的 TS2882；
    `SurfaceModel<unknown>` → `SurfaceModel`（官方泛型有 `ComponentApi` 约束）；
    `relay-catalog.ts` 把 AccessibilityAttributes 展开前置，让 Button 必填 `label` 真正生效
    （原来被展开覆盖且 TS2783 报警）。
  - **`tsc --noEmit` 9 → 0**。全程未用 `as any` / `as unknown` 掩盖类型错误。

---

## 3. 反向验证（量具必须能区分对错）

`python3 tools/entity-spec-parity-gate.py --self-test --root .` **7/7 ok**：
```
ok  真实真源 + 三栈投影放行
ok  真源少一个状态判红      → rust/ts 投影同时漂移
ok  真源值重复判红
ok  Rust STATUSES 退回 4 值判红
ok  TS 看板列去掉 approval 判红
ok  Kotlin agentState 少一态判红
ok  Rust Message 字段改名判红
```
`:entitySpecSelfTest` Gradle 入口同样绿。Rust 侧另有 parity 测试，把
`STATUSES` 改回 4 值即 `entity_spec_domains_match_rust_single_source` 红。

---

## 4. 验证全集（全绿）

| 命令 | 结果 |
|---|---|
| `cd crates && cargo test -p tenon-ui-data` | 7 passed / 0 failed（含 2 条新增） |
| `./gradlew :app:jvmTest --tests '*EntitySpecParityGuardTest*'` | BUILD SUCCESSFUL |
| `./gradlew :entitySpecParityGate :entitySpecSelfTest` | BUILD SUCCESSFUL |
| `./gradlew :platformBoundaryGate :platformBoundaryGateSelfTest :topicWireGate :topicWireGateSelfTest :driverSpecDrift :driverSpecSelfTest --continue` | BUILD SUCCESSFUL（8/8） |
| `python3 tools/design-web-cjk-gate.py --check` | 0 硬编码中文 |
| `python3 tools/check-design-palette.py --css-vars` | OK |
| `python3 tools/unused-imports.py --check` | OK |
| `cd desktop-native/ui && tsc --noEmit -p tsconfig.json` | **0 error** |

---

## 5. 诚实边界（没验到 ≠ 通过）

- **没有 UI 触发器会产出 approval 卡**：数据层现在能写、能投影（测试证明），但桌面 UI
  尚无"提交审批"按钮，所以实际运行里审批列仍可能是 0。要不要加触发器是产品语义裁决，
  不在本任务范围；不造假数据让列看起来非空。
- TS UI 的 `Conversation.kind` 是展示分类（`peer/group/bot`），与存储态
  `conversationKind`（`single/group`）不是同一个语义；spec 里显式标注 TS 不投影该域，
  避免把两套语义硬合并。这是**已知且显式声明**的分叉，不是漏网。
- Kotlin 的 `InvokeBoardActions`（`invoke-*`）是协议 actionId 命名空间，与
  `taskAction` 不是同一取值域，未纳入对拍（spec 的 why 字段写明）。
- 未跑全量八模块测试 / Tauri build（其他收口任务并行修改中，跑全集会把未完成态算到本任务）；
  本任务涉及的 cargo crate、jvmTest、相关门禁与 tsc 均已实跑。
- **三处同源待同步**：新门禁名 `:entitySpecParityGate` / `:entitySpecSelfTest` 需进
  AGENTS §1 / README / ci.yml（task-57 ARCH-D 已认领此项，已通知 reviewer-arch）。
