# P3-FOUNDATION port-invoke 宿主路由 + 端口注册表 + 代理面 · 真跑证据 · 2026-11-23

> 工作树 `refactor/ra-orch` @ `d375a00a`（复用 ra-orch，未新建 worktree、未动 main、未下线原路径）。
> 任务：把上一轮已入库的 port-invoke 契约落成**宿主代理面**——`POST /v1/plugin/port-invoke`
> 路由、端口注册表、fail-closed 矩阵、callId 关联、Rust 清单同步。**只注册测试端口，生产端口
> 一律不注册；默认关闭（路由存在但不接任何生产任务流）。**

---

## 1. 实现范围（逐接入点，file:symbol）

| 接入点 | 落地 |
|---|---|
| `agent-contract/build.gradle.kts` | `processResources` 直接打包模块根 `plugin-port-invoke-spec.json`（与 `driver-specs.json` 同一纪律：不复制到 resources，不产生第二份真相） |
| `agent-contract/.../plugins/PortInvokeProtocol.kt`（新） | 运行期投影 spec：schemaVersion / 请求字段集 / 响应两态字段集 / errorShape / 错误码 / `timeout.maxMs` / 高危端口名全部从 classpath 资源读；`parse(raw)` 是封闭请求信封的唯一解析入口，`okResponse` / `errorResponse` 分构两态，`ok` 是布尔不是字符串 |
| `agent-contract/.../plugins/PluginPortRegistry.kt`（新） | `map<portName, handler>`；**init 只注册 `echo` / `ping` / `sum` 三个测试端口**；`registerTestPort` 硬性拒绝 spec 点名的高危端口名；在途表 + 取消 + 超时预算 + 端口执行失败映射 |
| `agentNode/.../ControlPlanePortInvokeRoutes.kt`（新） | `POST /v1/plugin/port-invoke` handler：先过**插件 token**（复用 `pluginTokenGate` + 同包共享的 `presentedPluginToken`，不另造鉴权），再解析信封，最后查注册表 |
| `agentNode/.../ControlPlanePluginGateway.kt` | `presentedPluginToken` 提为 internal 供同包路由复用**唯一**头解析；追加注释指向新路由文件（见 §5 拆分理由） |
| `agentNode/.../ControlPlane.kt` | 构造参数 `portRegistry`（默认只装测试端口，可注入替身）；分发器 `when` 中排在 `authorized()` **之后**新增路由 |
| `agentNode/.../ControlPlaneMetaRoutes.kt` | `/` 帮助清单加一行英文描述（不新增中文生产文案） |
| `crates/control-plane/src/lib.rs` | `ROUTES` 常量加 `("POST", "/v1/plugin/port-invoke")`，使三处清单层面可发现 |
| `crates/control-plane/src/native.rs` | dispatch 加一条诚实分支：返回 501 `not-implemented`，注明真实实现在 Kotlin（token-gated），**Rust 不重复实现、不放行假成功** |

**为什么 handler 单独成文件**：`ControlPlaneRouteSplitTest.everyControlPlaneFileStaysUnderTheLineBudget`
是仓库硬门禁（每个 `ControlPlane*.kt` ≤ 800 行，超了就「按资源再切一刀，而不是继续往里塞」）。
直接塞进 785 行的 `ControlPlanePluginGateway.kt` 会把它顶到 839 行判红；因此按仓库明写纪律
切成同包 `ControlPlanePortInvokeRoutes.kt`——仍是宿主网关层、仍复用同一把 token 门与头解析，
不是绕过门禁的新实现。

### 双层（Kotlin vs Rust）如何避免重复实现 / 鉴权绕过

- **鉴权顺序**：分发器里 `/v1/plugin/register|unregister` 排在 `authorized()` 之前是特例（它们认插件
  token，与控制面 `token` 是两套体系）；`port-invoke` **不是特例**，排在 `authorized()` 之后，
  handler 内再过一遍 `TENON_PLUGIN_TOKEN` 门——双锁，解析前就挡住。Rust 侧那条 501 分支没有任何
  放行路径。**未发现鉴权绕过**。
- **不重复实现**：Kotlin 才是权威实现；Rust 只登记 ROUTES（可发现性）+ dispatch 显式 501
  （诚实拒绝），没有第二份信封校验、没有第二份端口注册表。`cargo test -p tenon-control-plane
  non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` 真跑绿，证明 Kotlin 分发器清单
  与 Rust ROUTES 逐项相等（两侧都含新路由）。

---

## 2. 只注册测试端口（硬边界）+ 生产端口未注册的诚实边界

`PluginPortRegistry.declaredPorts()` 实测恰好 `{"echo", "ping", "sum"}`。测试逐名断言：

| 端口 | 本步状态 |
|---|---|
| `echo`（回显 args）/ `ping`（返回 pong）/ `sum`（两个 int 相加） | **已注册**，仅供对拍 |
| `runTask` / `runGateChecks` / `autoMergeDecider` | **未注册**——生产端口待灰度授权才注册 |
| `ffOnlyMerge` / `sqlDelightWrite` / `crossDeviceNotify` / `cancelResume` | **高危写端口**：spec 点名、网关层解析即拒（BAD_REQUEST + `FORBIDDEN_DIRECT_PLUGIN_INVOKE` 说明），且 `registerTestPort` 连「显式登记」都硬拒 |

这条边界是 fail-closed 的：野端口 / 未注册端口 / 高危写端口都不可能在本步拿到一个成功 result。
**没有**因为「生产端口待授权」而给它们留一个默认空实现或占位 handler（那会变成假绿）。

---

## 3. fail-closed 矩阵（逐条真跑，测试名 = 断言）

| 场景 | 期望 | 测试 |
|---|---|---|
| echo / ping / sum 正常往返 | HTTP 200，`schemaVersion=1`、callId 同值、`ok=true`、result 逐字段；成功信封恰好 4 键、无 error | `pingRoundTripsFieldByField` / `echoRoundTripsArgsVerbatim` / `sumRoundTripsComputedResult` |
| 野端口（未声明/未注册） | `PORT_NOT_DECLARED`，ok=false，error 恰好 `{code,message}` | `wildPortIsRejectedAsPortNotDeclared` |
| timeoutMs 超 `maxMs` | `TIMEOUT`，说明不静默截断 | `timeoutOverHardLimitIsRejectedNotClamped` |
| 端口执行超过预算 | `TIMEOUT`（注入单调时钟模拟，不靠 delay） | `executionDeadlineExceededReturnsTimeoutFailClosed` |
| 无 token / 错 token | HTTP 401 + `UNAUTHORIZED` | `missingTokenIsRejectedAsUnauthorized` / `wrongTokenIsRejectedAsUnauthorized` |
| 坏信封（多字段/缺/空 callId/schema 漂移/args 非对象/timeout 非正或非整数/非 JSON/数组） | 逐条 `BAD_REQUEST`；合法 callId 尽力回显 | `badEnvelopesAreRejectedOneByOne`（9 条逐一） |
| 高危写端口（spec 四个全部） | `BAD_REQUEST` + `FORBIDDEN_DIRECT_PLUGIN_INVOKE` 文案；**不是**靠 PORT_NOT_DECLARED 蒙混 | `highRiskWritePortIsRejectedEvenIfDeclaredInRequest` |
| 端口执行抛错 | `PORT_EXECUTION_FAILED`，无 result | `portExecutionFailureIsNotDisguisedAsSuccess` |
| callId 记在途 + 取消 | 执行期 `isInFlight(callId)=true`；取消后 `CANCELLED`，执行完清表 | `callIdIsRecordedInFlightAndCancellationReturnsCancelled` |
| 预取消 callId 经 HTTP 调用 | `CANCELLED` + callId 回显 | `preCancelledCallIdReturnsCancelledOverHttp` |
| 同一 callId 重入 | `BAD_REQUEST`（不静默重入） | `duplicateInFlightCallIdIsRejected` |
| 注册生产端口 | `registerTestPort` 抛 `IllegalArgumentException`（越权即停） | `onlyTestPortsAreRegisteredProductionPortsAreAbsent` |
| 原派单路由不变 | `/v1/plugin/task` 未知 pluginId 仍 404 `plugin-not-found` | `defaultRouteIsReachableAndOldTaskRouteIsUntouched` |

**共 16 条 `@Test`，真跑全绿**（`./gradlew :agentNode:test --tests ...PortInvokeHostRouteTest`，
16 tests completed / 0 failed）。

### 反向验证（AGENTS §4）

把 `pluginPortInvoke` 的两道 token 门临时改成 `if (false)`，重跑
`missingTokenIsRejectedAsUnauthorized` → **`1 test completed, 1 failed`**（无 token 被放行）；
恢复文件后重跑 → 绿。证明「token 鉴权真生效」不是假绿。临时改动未入库。

---

## 4. 门禁 / 既有测试真跑读数

| 命令 | 结果 |
|---|---|
| `./gradlew :agentNode:test --tests ...PortInvokeHostRouteTest` | **16 tests / 0 failed** |
| `./gradlew :agentNode:test --tests ...ControlPlaneRouteSplitTest` | 绿（800 行门禁 + 令牌门/分发器在装配文件 + 路由文件无状态，三条都在） |
| `./gradlew :agentNode:test --continue` | 824 tests / **1 failed / 1 skipped**；唯一红是 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，`expected UNKNOWN but was AUTHENTICATED` |
| 上面那条在**干净基线** worktree（同为 `d375a00a`，无本次改动）单跑 | **同样红，同样读数**；`which agy` 在本机返回了一个已登录态的可执行文件（该测试假设没装 agy）→ **pre-existing 环境依赖红，非本次回退**；未放宽断言、未改该用例 |
| `./gradlew :pluginPortInvokeGate :pluginPortInvokeGateSelfTest :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate --continue` | `BUILD SUCCESSFUL`（6/6 绿；CJK 90=90 持平，注释门禁 0 命中，环境依赖测试 A/B 类 0） |
| `python3 tools/unused-imports.py --check` | OK，无未使用 import |
| `bash tools/plugin-port-invoke-apply.sh` | `BUILD SUCCESSFUL`（gate + self-test + `:agent-contract:test`） |
| `cd crates && cargo test -p tenon-control-plane non_plugin_route_table_matches_kotlin_and_excludes_plugin_routes` | `1 passed`（Kotlin 分发器清单 ↔ Rust ROUTES 逐项相等，含新路由） |

**既有 `agentNode:test` 不回退**：本次引入的唯一失败在基线 HEAD 上以相同读数失败，且与本步改动
无任何依赖路径；除此之外 823 条既有用例全绿。

---

## 5. 三处同源 + 门禁登记

本步**没有新增门禁**（契约层的 `:pluginPortInvokeGate` / `:pluginPortInvokeGateSelfTest` 上一轮已在
AGENTS.md §1 + §2.1、README「质量门禁与验证」、CI 三处登记，本轮沿用未改清单），因此三处同源
无需新增条目。路由可发现性靠 Kotlin 分发器 + Rust ROUTES + `/` 帮助清单三处对齐（§1）。

---

## 6. 提交完整性自检（在 HEAD 上执行）

```bash
git show --stat HEAD                                   # 本次改动文件全部出现在提交
git cat-file -e HEAD:agent-contract/build.gradle.kts && echo build-at-HEAD
git cat-file -e HEAD:agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePortInvokeRoutes.kt && echo route-at-HEAD
git cat-file -e HEAD:agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginPortRegistry.kt && echo registry-at-HEAD
git cat-file -e HEAD:agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PortInvokeProtocol.kt && echo protocol-at-HEAD
git cat-file -e HEAD:agentNode/src/test/kotlin/com/kapp/tenon/agent/plugins/PortInvokeHostRouteTest.kt && echo tests-at-HEAD
git cat-file -e HEAD:crates/control-plane/src/lib.rs && echo routes-at-HEAD
git cat-file -e HEAD:design/runtime-evidence/p3f-port-invoke-host-route.md && echo evidence-at-HEAD
git status --short                                     # 工作树干净（无漏 add）
```

> apply 脚本 `tools/plugin-port-invoke-apply.sh` 与门禁 py `tools/plugin-port-invoke-gate.py`
> 都是**上一轮**已入库的文件，本轮不修改；提交后仍须 `git cat-file -e HEAD:...` 确认它们仍在 HEAD。
> （上一轮证据里把「漏 add 三次」钉成硬钉子，这里沿用同一自检。）

---

## 7. 诚实边界（不夸大）

- **默认关闭、不接生产**：路由存在且能回测试端口结果，但没有接到任何生产任务流；`/v1/plugin/task`
  行为不变；原路径不下线；未合并 main。
- **生产端口未注册**：`runTask` / `runGateChecks` / `autoMergeDecider` / 任何写端口都不在这条面上；
  注册需灰度授权，本步没有「先挂上再说」。
- **CANCELLED 只是协议支持**：callId 关联 + 错误码 + 在途表已落地并有测试；**真实跨进程协程取消未实现**
  （blocker #4 仍是后续实现层工作），本步不声称解决。
- **超时**：请求侧上限与执行预算都已 fail-closed；执行预算用注入单调时钟做确定性对拍，本步没有
  引入真实异步中断机制（超时后端口函数仍在当前线程跑完再返回 TIMEOUT，不静默截断结果）。
- **没有 sidecar SDK / 端到端真实插件对拍**：本步只做宿主面；设计 §4 第 3/4 步（SDK、进程外插件
  逐字节对拍）是后续步。所有往返都是同进程 HTTP 回环 + 合成信封，不是真机、不是穷尽。
- 未引入第三方依赖；未改生产中文文案；未放宽断言、未刷基线、未删用例；未写死个人路径。
