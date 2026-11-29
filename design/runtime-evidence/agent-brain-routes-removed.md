# Agent 大脑残留路由清理证据：`/v1/agent/chain` 与 `/v1/agent/invoke`

> 工作树：`refactor/ra-orch`，基线 HEAD `9e5d9a5d`（与 main 同步，未合并 main、未新建 worktree）。
> 承接 `CORE-CODE-REVIEW-2026-11-24.md` 的 agent 归类判断：编排已随 B1 删除，宿主只做 IM 底座；
> `chain`（责任链）与 `invoke`（派活执行 prompt）是大脑语义，必须清掉。
>
> **本轮是清理空壳路由，不是功能回退** —— 见文末「诚实边界」。

---

## 1. 删除清单（逐项 + 为什么是大脑）

| 符号 / 位置（删前） | 处置 | 为什么是大脑语义 |
|---|---|---|
| `POST /v1/agent/chain` handler `ControlPlane.agentChain`（`ControlPlaneInvokeRoutes.kt:108-151`） | 删 | 载荷是 `stages:[{role, agentKey, instruction}]`，调用 `chainDispatcher.start(...)` 跑完整条责任链、回 `chainId` —— 任务编排/派活，纯大脑 |
| `POST /v1/agent/invoke` handler `ControlPlane.agentInvoke`（`ControlPlaneInvokeRoutes.kt:39-95`） | 删 | body `{groupId, agentId, prompt, wsId, deadlineMs}`，调用 `invokeDispatcher.dispatch(...)` —— 派一个人执行一段 prompt，纯大脑 |
| 路由注册 `ControlPlane.kt:632`（invoke）、`:639`（chain） | 删 | 路由表里的两条大脑入口本身 |
| `ControlPlane.chainDispatcher`、`invokeDispatcher` 字段（`:206` / `:190`） | 删 | 两个大脑执行器的宿主注入点；生产源码**零赋值点** |
| `AgentChainDispatcher` fun interface + 4 参 `start` 扩展（`StageChain.kt:998-1031`） | 删 | grep 全仓只有 chain handler 一个调用者；dispatcher 删后完全无引用 |
| `ChainPlanTrace`（`StageChain.kt:960-975`） | 删 | 只作为 `AgentChainDispatcher.start` 的 `planTrace` 形参存在；dispatcher 删后零引用 |
| `AgentInvokeDispatcher` fun interface（`ControlPlaneTypes.kt:63-74`） | 删 | 只被 invoke handler 与它的字段引用 |
| `ControlPlane.DEFAULT_INVOKE_DEADLINE_MS`（`:727`） | 删 | 只被 invoke handler 与它的专测引用；`:app` 域层另有同名常量，未动 |
| `AgentInvokeRouteTest.kt`（7 个用例） | 整文件删 | 全部断言 `/v1/agent/invoke` 的入口语义，无无关断言 |
| `crates/control-plane/src/lib.rs` 的 `ROUTES` 两条 | 删 | Rust 控制面的路由表镜像；其 parity 测试直接解析 `ControlPlane.kt` 的注册行逐项对拍，不删则红（不是改判据层逻辑） |
| 失效注释：`CarrierHold.kt:73` 标签示例、`RosterWritePort.kt:15-16` 纪律类比、`ControlPlane.kt` rosterWriter / offerToChannelOrchestrator KDoc、`RelayController.kt:1986` 派单入口 KDoc | 改写 | 它们把已删的两条路由当作活入口引用，留着就是说谎 |

**`ControlPlaneInvokeRoutes.kt` 没有整文件删**：同文件还活着底座 `/v1/agent/channel` 的
`agentChannel`，以及被 `ControlPlaneAgentRoutes.kt` / `ControlPlaneApprovalRoutes.kt` 共用的
`resolveAgentTarget` / `deliverAgentFrame`。

---

## 2. 保留清单（底座 + 为什么）

| 保留项 | 为什么不能删 |
|---|---|
| `ChainStage`（`StageChain.kt:49`） | **被底座/执行模型广泛共享**：`DelegationPlan`、`ReviewerAudit`、`StepDecider`、`StageChainRunner`、`StageChainTest` 等多处生产与测试代码，以及 `cli/FakeDriverChainAcceptanceTest`。它不是只有 chain 路由在用的死契约，删了会破坏 stage-chain 执行模型 |
| `LeaderBrief` / `LeaderMember`（`StepDecider.kt`） | 属于 `StepDecider` 决策模型家族（`StageChainRunner.decider` 在用）。`LeaderBrief` 在 dispatcher 删后没有直接调用者，但删它会孤立 `LeaderMember` 等一整族 —— 按「宁可留死类型不要破坏底座」保留 |
| `/v1/agent/workspace`、`/v1/agent/tools`、`/v1/agent/session*`、`/v1/agent/grants`、`/v1/agent/event*`、`/v1/agent/approval*`、`/v1/agent/channel`、`/v1/agent/hook/*`、`/v1/plugin/*` | IM 底座与插件地基，任务明确要求保留 |
| `resolveAgentTarget` / `deliverAgentFrame` | 被 `ControlPlaneAgentRoutes.kt` / `ControlPlaneApprovalRoutes.kt` / `agentChannel` 共用；`AgentSessionSendGateTest` 还钉着 `ControlPlaneAgentRoutes.kt` 必须调用 `resolveAgentTarget(` |
| bot 身份、`AgentSenderId`、`AgentSessionRegistry`、`GrantStore`、`SettingsRoutes`、`BotContractGate` 等 | IM 底座，任务明确要求保留 |
| `agent-contract` 驱动契约（`driver-specs.json` / `brain-contract-spec.json` / `bot-contract-spec.json` 及对应 types 文档） | 驱动层纯接口与机器真源；grep `agent-contract/**` 中 `chain` 只命中 `build.gradle.kts` 的 `jvmToolchain`，没有仅服务 chain 路由的 data class |
| `:app` 域层跨端派单设施（`RelayController.dispatchCrossHostInvoke` / `dispatchDirectInvoke`、`AgentInvokeLease`、`Codec.agentInvokePayload`、P2P 网道） | 这是**底座的帧协议与租约**，不是被删的 HTTP 大脑路由；任务明确要求保留驱动契约与底座 |
| Rust/Tauri 判据层、`bot-im` 桥 | 未动；只从控制面路由表里摘掉两条已不存在的入口 |

---

## 3. 无生产调用者证明（删前 grep 读数）

删前在 `refactor/ra-orch` HEAD 上逐符号 grep：

- `chainDispatcher`：`ControlPlane.kt:206` 字段声明、`:225` KDoc 引用、`ControlPlaneInvokeRoutes.kt:109/111` handler 读取；
  其余命中全在 `scripts/sdlc-compare.py`、`design/runtime-evidence/`。**生产源码零赋值点**。
- `invokeDispatcher`：`ControlPlane.kt:187/190` 字段声明与 KDoc、`ControlPlaneInvokeRoutes.kt:54` handler 读取；
  唯一赋值点是 `AgentInvokeRouteTest.kt:109/127/140/148`（测试替身）。**生产源码零赋值点**。
- `AgentChainDispatcher`：只有声明（`StageChain.kt:998/1026`）、字段类型（`:206`）与 handler 调用（`:137`）。
- `AgentInvokeDispatcher`：只有声明（`ControlPlaneTypes.kt:71`）、字段类型与专测 KDoc。

两个字段都是构造参数默认值 `null`，handler 在 null 时恒回：

- `503 no-chain-executor`（`if (dispatcher == null) respond(...)`）
- `503 invoke-not-wired`（同上）

**结论**：B1 删掉唯一装配方（DesktopExtension）后，这两个路由在任何生产形态里都只能回固定 503，
是纯空壳；删除不改变任何真实可达行为。

---

## 4. 真跑读数

### 4.1 Kotlin 全量八模块（`--continue --max-workers=1`，9 分钟）

```
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test \
          :desktopApp:test --continue --max-workers=1
```

| 模块 | 结果 | 读数 |
|---|---|---|
| `:core:jvmTest` | 10 红 / 1127 | 全是 `UnsatisfiedLinkError` / `NoClassDefFoundError`（luciola native 装载），与本轮零交集；本仓 `:core` 一个字节没改 |
| `:app:jvmTest` | **全绿** | 1315 用例，0 失败 |
| `:cli:test` | **全绿** | 7 用例，0 失败（`FakeDriverChainAcceptanceTest` 的 `ChainStage` 仍可编译运行 —— 共享类型保留正确） |
| `:agent-contract:test` | **全绿** | 30 用例，0 失败（驱动契约未受影响） |
| `:composeApp:jvmTest` | **全绿** | 800 用例，0 失败 |
| `:composeApp:testAndroidHostTest` | **全绿** | 0 失败 |
| `:agentNode:test` | 2 红 / 839 | `AgyAuthProbeTest` 1（环境里真有 `agy`，期望 UNKNOWN 实得 AUTHENTICATED）+ `WorktreeSandboxExecutorTest` 1（进程超时，轮转性）；`-AgentInvokeRouteTest` 后其余 837 全过 |
| `:desktopApp:test` | 1 红 / 193 | `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（未改动的 `build.gradle.kts:351` 源守卫），与本轮零交集 |

**预存红灯已实证**：把本轮改动 `git stash push -u` 后回到干净 HEAD `9e5d9a5d`，只跑这 13 条：

```
BASELINE_CORE_EXIT=1      10 tests completed, 10 failed   （同样的 10 条）
BASELINE_AGENTNODE_EXIT=1 43 tests completed, 1 failed    （AgyAuthProbeTest 同一条）
BASELINE_DESKTOP_EXIT=1    5 tests completed, 1 failed    （LuciolaNativeDirResolutionTest 同一条）
```

随后 `git stash pop` 已完整恢复本轮改动（9 个改动文件 + 1 个新证据文件，逐项核对无丢失）。
`WorktreeSandboxExecutorTest` 在基线单跑里是绿的 —— 它是轮转性超时，不是本轮引入。

### 4.2 直接受影响模块的聚焦绿灯

```
./gradlew :agentNode:test --tests "com.kapp.tenon.agent.ControlPlaneTest" \
          --tests "com.kapp.tenon.agent.CarrierHoldTest" --continue --max-workers=1
→ FOCUSED_EXIT=0，BUILD SUCCESSFUL（49s）
```

控制面路由分发与 `CarrierHold` 标签守卫照常通过；`CarrierHoldTest` 钉住「生产源里 `runBlocking`
只出现在 `CarrierHold.kt`」这条纪律，删 handler 后仍成立。

### 4.3 门禁

AGENTS.md §1 的 36 个 gradle 门禁一次跑完：

```
GATES_EXIT=0，BUILD SUCCESSFUL in 1m 35s（78 actionable tasks）
```

其中与本轮最相关的：`cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` /
`commonJvmApiGate` / `platformBoundaryGate` / `botContractGate` / `brainContractGate` 全绿；
`orchestratorCutoverGate` 按既有语义 SKIP（编排源码已消失，「这不是通过，需人签字」，本轮未退役/未改指向）。

另两项 python 检查：

```
python3 tools/unused-imports.py --check                 → OK：没有未使用的 import
python3 tools/check-design-palette.py --css-vars        → EXIT=0，原型与桌面 Web UI 全通过
```

### 4.4 Rust 控制面路由表

```
cd crates && cargo test -p tenon-control-plane
```

- `non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` **通过** —— 该测试直接解析
  `ControlPlane.kt` 的 `path == ... && method == ...` 注册行，与 Rust `ROUTES` 逐项对拍；
  它绿 = 两条大脑路由确实从两张路由表同时消失且其余底座路由未动。
- `agent_routes_still_proxy_and_are_not_in_native_table`、`base_route_strings` 相关用例通过。
- 1 条预存红：`base_routes_are_answered_without_kotlin_backend`（29 vs 28）。HEAD 上
  `base_route_strings()`=29、`PARITY`=28（`/v1/plugin/port-invoke` 从未补进 PARITY），
  本轮删的两条含 `/agent/` 被过滤，左右值未变。未修、未放宽断言。

### 4.5 路由表静态读数

```
git grep -n "/v1/agent/chain|/v1/agent/invoke" -- '*.kt' '*.rs'   → 0 命中
git grep -n "chainDispatcher|invokeDispatcher|AgentChainDispatcher|AgentInvokeDispatcher" \
          -- 'agentNode/**' 'crates/**'                            → 0 命中
```

剩余命中全在历史证据、规格文档与一次性 harness 的字符串里（见 §6.3），没有活代码。

---

## 5. 三处同源检查

按任务要求检查 `AGENTS.md` / `README.md` / `.github/workflows/ci.yml`：

- 三处**都没有** `/v1/agent/chain` 或 `/v1/agent/invoke` 的提及，也没有专门针对这两条路由的门禁/测试条目；
- 三处命中的只有 `pluginPortInvokeGate` / `pluginPortInvokeGateSelfTest`（插件→宿主 port-invoke 往返契约，
  **底座**，与 `/v1/agent/invoke` 是两回事）与 `rust-toolchain`（CI 步骤），均保留；
- 结论：三处本来就一致，无需改动（保持三处一致）。

---

## 6. 诚实边界

1. **这是清理空壳路由，不是功能回退**：删前两条路由在生产装配里恒 503，没有任何真实调用方能拿到 200。
   域层跨端派单（P2P 帧、租约、看板卡）与责任链执行体若将来复活，需要重新显式设计路由与装配，
   本轮不提供替代入口。
2. **保留的共享符号不删**：`ChainStage` 等被 stage-chain 模型/底座共享，按「宁可留死类型不要破坏底座」保留。
3. **仍有历史文档/脚本提及这两条路径，刻意不动**：
   - `design/runtime-evidence/`（历史真机证据，按仓库纪律是历史记录，不重写）；
   - `ACCEPTANCE.md` / `ARCHITECTURE.md` / `PROTOCOL-EXTENSION.md` / `docs/*` / `scripts/e2e/README.md`（规格与验收历史叙述）；
   - `scripts/sdlc-compare.py` / `scripts/sdlc-lifecycle.py`（一次性对比 harness，非门禁/CI；其 `--dry-run`
     在本基线就因 `docs/TEST-PLAN-AGENT-CALL-COMPARISON.md` 缺失而 `FileNotFoundError`，本轮未改）。
   这些是字符串与历史叙述，不是活路由注册；本次任务的「三处同源」只点名 AGENTS/README/ci，故未扩写。
4. **Rust 路由表镜像的两条已删**：这是为了让既有的
   `non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` 逐项对拍通过，不是改判据层行为。
5. **预存红灯（非本轮引入）**：`cargo test -p tenon-control-plane` 的
   `base_routes_are_answered_without_kotlin_backend` 在 HEAD `9e5d9a5d` 上即失败：
   `base_route_strings().len()` = 29，`PARITY.len()` = 28（`/v1/plugin/port-invoke` 从未补进 PARITY）。
   删掉的两条都含 `/agent/`，被 `base_route_strings()` 过滤，故该断言的左右值本轮完全未变。
   不在本轮修复范围，未改断言、未刷基线。
