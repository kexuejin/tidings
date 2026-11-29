# agent→bot 全范围收敛 · 批 D：控制面路由改名（2026-11-24）

> 工作树：`refactor/ra-orch`（起点 HEAD `e9610a8b`，与 main 同步），未新建 worktree、未合并 main。
> 上游：批 A `e9610a8b`（身份前缀）、批 B `e9610a8b`（会话键）、批 C `e9610a8b`（协议文档措辞）已落，本批未回退任何一项。
> 用户裁决：`/v1/agent/*` 一起改成 `/v1/bot/*`（含 scripts 客户端）。影响面来自 agent-153 的精确定位报告与本次全仓逐文件核实。
> **本批只改路由路径字符串与客户端调用**：handler 行为、`agentXxx` 函数名（批 E）、其它路由前缀、entity-spec 字段、生产 decider 算法一律未动。
> 补修（lead 复核发现 parity 红）：Rust `KNOWN_ROUTES` 的 22 条路径数据同步为 `/v1/bot/*`，并同步两处前缀标记常量，使 native/base 判据语义保持不变；判据算法与生产 decider 逻辑未改。

## 1. 路由注册：22 条（`ControlPlane.kt`）

`agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane.kt` 的 `when(path)` 分派表。`agentXxx` handler 名一个字未改。

| # | 行 | 方法 + 新路径 | handler |
|---|---|---|---|
| 1 | 576 | `POST /v1/bot/session` | `agentSession` |
| 2 | 577 | `POST /v1/bot/event` | `agentEvent` |
| 3 | 578 | `POST /v1/bot/approval` | `agentApproval` |
| 4 | 579 | `POST /v1/bot/hook/session` | `agentHookSession` |
| 5 | 580 | `POST /v1/bot/hook/approval` | `agentHookApproval` |
| 6 | 581 | `POST /v1/bot/hook/inject` | `agentHookInject` |
| 7 | 582 | `POST /v1/bot/hook/inject-feed` | `agentHookInjectFeed` |
| 8 | 583 | `POST /v1/bot/hook/card` | `agentHookCard` |
| 9 | 584 | `POST /v1/bot/hook/question` | `agentHookQuestion` |
| 10 | 585 | `POST /v1/bot/hook/dispatch` | `agentHookDispatch` |
| 11 | 586 | `GET  /v1/bot/sessions` | `agentSessions` |
| 12 | 587 | `POST /v1/bot/workspace` | `agentWorkspace` |
| 13 | 588 | `GET  /v1/bot/workspaces` | `agentWorkspaces` |
| 14 | 589 | `GET  /v1/bot/session-pages` | `agentSessionPages` |
| 15 | 590 | `POST /v1/bot/session-pages` | `createAgentSessionPage` |
| 16 | 591 | `POST /v1/bot/session-pages/resolve` | `resolveAgentSessionPage` |
| 17 | 592 | `GET  /v1/bot/grants` | `readGrants` |
| 18 | 593 | `PUT  /v1/bot/grants` | `writeGrants` |
| 19 | 595 | `GET  /v1/bot/tools` | `listTools` |
| 20 | 596 | `POST /v1/bot/tools` | `invokeTool` |
| 21 | 597 | `GET  /v1/bot/tools/employees` | `listToolEmployees` |
| 22 | 618 | `POST /v1/bot/channel` | `agentChannel` |

`git grep -c 'path == "/v1/bot/'` 实测 22，`/v1/agent/` 在 `ControlPlane.kt` 为 0。

## 2. handler 实现与运行时响应串（只改路径字面量）

| 文件 | 改动数 | 内容 |
|---|---|---|
| `ControlPlaneAgentRoutes.kt` | 7 | KDoc 中的 `session / workspace / workspaces / event / sessions / session-pages/resolve` 路径；无函数改名 |
| `ControlPlaneHookRoutes.kt` | 7 | KDoc 中 `hook/session / approval / inject / inject-feed / card / dispatch / question` |
| `ControlPlaneGrantRoutes.kt` | 4 | KDoc 中 `GET/PUT grants` 与共用实现说明 |
| `ControlPlaneToolRoutes.kt` | 7 | 5 处 KDoc（含 `hook/…` 边界说明）+ 2 条运行时错误文案里的 `GET /v1/bot/tools/employees` |
| `ControlPlaneApprovalRoutes.kt` | 2 | KDoc 中 `POST /v1/bot/approval` |
| `ControlPlaneInvokeRoutes.kt` | 3 | `channel` KDoc、`grants` 说明；**特例**：原第 203 行写「经 POST `/v1/agent/grant-request` 申请，那条路由不存在」——那是 B1 已删、从未上线的路由，若机械替换会凭空造出不存在的 `/v1/bot/grant-request`，故改写为「经 POST 一条 grant-request 路由申请」，去掉路径字面量但保留历史含义 |
| `ControlPlaneMetaRoutes.kt` | 8 | `helpJson` **运行时响应体**（`GET /`）：`:222 session` / `:228 event` / `:235 sessions` / `:241 workspace` / `:245 workspaces` / `:246 grants` / `:249 PUT grants` / `:320 curl 示例 event`。这不是文档，错一处则 `GET /` 自述与分派表自相矛盾 |

其余生产 `.kt` 中的注释路径（`ControlPlaneTypes` / `AgentGrants` / `AgentSessionRegistry` / `AgentInbound` / `ReadOnlyToolPolicy` / `RosterTools` / `ControlPlanePluginGateway` / `AgentDriver` / `RosterWriteSection` / `MessageTypes`）以及全部测试 `.kt` 的路径断言同步改名。函数名、类名、wire 键、`agent:`/`bot:` 身份前缀未动。

## 3. scripts 客户端

指定清单 7 个文件 / 53 处，全部 `/v1/agent/` → `/v1/bot/`（含文件头说明性注释与运行时调用）：

| 文件 | 处数 |
|---|---|
| `scripts/antigravity-tenon-hook.py` | 8 |
| `scripts/tenon-mcp-server.py` | 8 |
| `scripts/bridge/agent_relay_bridge_template.py` | 4 |
| `scripts/run-live-dsh-flow.py` | 3 |
| `scripts/verify-dsh-workspace-session.py` | 17 |
| `scripts/e2e-team-pipeline.py` | 9 |
| `scripts/sdlc-lifecycle.py` | 4 |

全仓核实时另发现 3 个活客户端，同属「客户端调用」，一并按同一规则改：

| 文件 | 处数 | 说明 |
|---|---|---|
| `scripts/e2e/e2e_agent.py:24` | 2 | 同一行的 `POST /v1/agent/session`、`POST /v1/agent/event` 说明串 |
| `scripts/sdlc-compare.py:29,501` | 2 | `hook/dispatch` 是 live 路由；其 `single-entry-real` 静态断言读 hook 脚本内容，不改就会因本批改名而假红 |
| `tools/runtime-matrix-collect.sh:63,69` | 2 | `curl` 走 `/v1/agent/sessions` 与 `POST /v1/agent/session`，且 `-s -o /dev/null || true`——不改会静默 404（AGENTS §3 形态） |

## 3a. Rust 判据层路由表同步（lead 复核补修）

初次提交后 lead 复核发现 `cd crates && cargo test -p tenon-control-plane non_plugin_route` 红：
`non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` 直接解析 Kotlin `ControlPlane.kt` 的
`path == "..."` 注册与 Rust `ROUTES` 逐项对拍（不是 mock、不是第二份真源），Kotlin 改名而 Rust 未跟就会红。
故同步**路由表数据**，不动判据算法：

| 文件 | 改动 | 为什么 |
|---|---|---|
| `crates/control-plane/src/lib.rs:124-149` | `KNOWN_ROUTES` 22 条 `/v1/agent/*` → `/v1/bot/*`，与 Kotlin 22 条逐项相等 | parity 测试的权威镜像；chain/invoke 两条已删路由**未**加回 |
| `crates/control-plane/src/lib.rs:209,215` | `!p.contains("/agent/")` → `!p.contains("/bot/")` | 这是「bot 编排路由不进 native/base 表」的前缀标记。路径改名后不同步会把 22 条 bot 路由误判为 native（行为变化），故必须随路径一起改；**比较算法本身一字未动** |
| `crates/control-plane/src/c_abi.rs:317-320` | 注释 `/agent/` → `/bot/`；两条 C ABI 断言的路径字面量 `/v1/agent/session` → `/v1/bot/session`，长度 `17` → `15` | `known_route` 断言期望 `true`，不改必然红；长度是与 `\0` 配对的参数 |
| `crates/control-plane/tests/{flavor_e2e.rs:73,n1_native_decision.rs:94-95}` | 硬编码旧路径与 `/agent/` 前缀标记同步 | 保留测试原意（bot 路由走 Kotlin 反代、不在 native 表） |
| `crates/platform-io/cases/kotlin_parity_manual.rs` | 核实无旧路径命中 | 无需改 |

`grep -rn '/v1/agent/' crates/` → **0 命中**；`grep -c '("(GET|POST|PUT)", "/v1/bot/' lib.rs` → **22**。

## 4. `sdlc-compare.py` 的 5 处为什么不改

`scripts/sdlc-compare.py:35,41,375,502,503` 仍是 `/v1/agent/chain` 与 `/v1/agent/invoke`。

- 这两条路由在 B1 已删（`agent-153`/架构续审 A5 核实：Kotlin 源码 `agent/invoke|agent/chain` 0 命中、`chainDispatcher`/`invokeDispatcher` 0 声明）。**它们不是本次要改的 live 路由**，机械对齐只会把一个已删旧路由拼成另一个不存在的 `/v1/bot/chain`。
- 这 5 处是该脚本两档「永远 unavailable + 静态断言恒 false」的历史方案记录，属于用户裁决里点名「不要为对齐新增或改它」的集合。本批仅改同一文件里真正 live 的 2 处 `hook/dispatch`（见 §3）。

## 5. 三处同源核实

`AGENTS.md` / `README.md` / `.github/workflows/ci.yml` 三个文件 `git grep 'v1/agent'` 均 **0 命中**（没有路由清单、没有测试断言），无需同步，也没有引入第四处副本。

## 6. 真跑读数与验证

| 项 | 结果 |
|---|---|
| `python3 -m py_compile`（9 个改过的 `.py`） | `PY_COMPILE_OK (9 files)`，退出码 0；无新增未跟踪文件（`__pycache__` 被 gitignore） |
| `./gradlew :agentNode:test --max-workers=1` | 编译通过（仅存量 Kotlin warning）；**845 tests completed, 1 failed, 1 skipped**，耗时 3m22s。唯一失败 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（`expected:<UNKNOWN> but was:<AUTHENTICATED>`，本机 `agy` 已鉴权导致的环境基线红，与本批改动无关，测试文件未改）；跳过 `RealCliChainEvidenceTest`（真 CLI 环境用例）。**所有路由相关测试（ControlPlaneTest / AgentHookBridgeTest / RosterToolRouteTest / AgentChannelGateTest 等）通过** |
| 全仓 `git grep -o '/v1/agent/'`（`.kt`/`.py`/`.sh`） | 改前 `.kt`=196 / `.py`=62 / `.sh`=2；改后 `.kt`=0 / `.py`=5 / `.sh`=0。改后 `.py` 的 5 处全部是 §4 的 sdlc-compare chain/invoke 豁免；改后 `/v1/bot/` 计数 `.kt`=195（196 减 1 是 §2 的 grant-request 死路由注释去掉字面量）/ `.py`=57 / `.sh`=2 |
| 反向验证 | 临时把 `ControlPlane.kt:576` 改回 `/v1/agent/session`，跑 `--tests 'com.kapp.tenon.agent.ControlPlaneTest.agentSessionAndEventArriveAsTypedFramesWithTheRightPayload'`：**1 test completed, 1 failed**，断言红在 `ControlPlaneTest.kt:300`（期望 200）——证明该测试确实在测新路径；立即恢复 `/v1/bot/session` 后同命令 **BUILD SUCCESSFUL**，并复查 grep-zero 仍成立 |
| `cd crates && cargo test -p tenon-control-plane` | 目标 parity 测试 `non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` **ok**（lib 12 个测试全过，含 `route_verdicts_and_tables_match_authoritative_rules`）；`flavor_e2e`(1) / `n1_n2_send`(1) 均过；`n1_native_decision` 3 个中 2 过、**1 红 `base_routes_are_answered_without_kotlin_backend`（`left: 29, right: 28`）**。经 `git show HEAD:...lib.rs` 复算：HEAD 的 `base_route_strings()` 也是 29，PARITY 常量只有 28 条——该红在改名之前就存在（P3-FOUNDATION 后来往 `ROUTES` 加了 `/v1/plugin/port-invoke` 但没同步 N1 录制集合，Rust 回 501），**与本批路由改名无关**，未改 PARITY 或判据逻辑 |
| `git diff -U0 \| grep -E '^[+-].*(fun \|def \|class )'` | 0 命中——没有函数/类定义被改 |
| 三处同源 | 0 命中（§5） |

> 诚实标注：`agentNode:test` 因本机基线用例 `AgyAuthProbeTest` 而整体退出码为 1；Rust 全套件因基线 `base_routes_are_answered_without_kotlin_backend` 而有 1 红。两者都不是本批引入的红，按任务要求如实记录，未修改相应用例或环境。**lead 点名的 Rust parity 测试已确认由红转绿。** 未跑真机；未跑全量门禁清单（本批只改路径字面量，指定验证已全部执行）。

## 7. 诚实边界与风险

1. **Rust 只同步了路由表数据与前缀标记，判据算法/生产 decider 未动**（见 §3a）：lead 复核指出 parity 测试把 Rust `KNOWN_ROUTES` 当 Kotlin 的权威镜像，Kotlin 改名后必须同步，故已同步 22 条路径、两处 `contains()` 标记与测试里的路径字面量；没有改 `dispatch` / `check_flavor_binding` / 任何裁决分支。chain/invoke 两条已删路由没有加回。
2. **历史 `.md` 未改**：`ACCEPTANCE.md` / `PROTOCOL-EXTENSION.md` / `PROTOCOL-COVERAGE.md` / `ARCHITECTURE.md` / `docs/*` / `design/runtime-evidence/*` 中仍有 `/v1/agent/` 叙述。按任务「历史 .md 除外」与 AGENTS §6「不改写历史证据」保留；它们是描述旧验收/设计的记录，不是当前路由注册。
3. `scripts/sdlc-lifecycle.py:29` 的 `/v1/bot/chain` 现在指向一个已删路由：该行原样属于指定 53 处，故按裁决做前缀同步，但语义上仍是「历史方案」说明，非 live 路由。
4. **外部消费者**：本次发现的全部调用方都在仓内且走本地回环（`127.0.0.1` / `LOOPBACK`），未发现依赖旧路径的外部不可控消费者；Rust oracle 清单已随 Kotlin 同步。
5. 本批未合并 main、未动 `design/runtime-evidence/` 既有证据（仅新增本文件并随补修更新）、未动批 A/B/C 成果、未动 entity-spec `agentIntent`/`agentState`、未动 `Agent*` 类名（批 E）、未动判据算法与生产 decider。
6. `n1_native_decision.rs` 的 PARITY 常量与新增的 `/v1/plugin/port-invoke` 不一致是早于本批的存量红（§6），本次未顺手修；要修需单独裁决 Kotlin 录制的期望状态码，不属于路由改名这一件事。
