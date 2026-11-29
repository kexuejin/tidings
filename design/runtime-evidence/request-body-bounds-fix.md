# 请求体 / NDJSON 事件流无上限修复（P1-3 / P1-4）

> 证据性质：源码级定位 + 进程内真跑（回环 HTTP + 进程内插件夹具），**未跑真机**。
> 基线：`refactor/ra-orch` @ 9e5d9a5d（与 main 同步，未合并 main、未新建 worktree）。
> 依据：`CORE-CODE-REVIEW-2026-11-24.md` §2 agentNode 段 P1-3 / P1-4。

## 1. 根因（承重事实，已复核）

### P1-3：JSON 路由与 port-invoke 的请求体无字节上限

- `ControlPlane.readJsonObject()` 用 `exchange.requestBody.readBytes().decodeToString()`；
  全部 33 个 JSON 路由调用点（`/v1/send`、`/v1/plugin/task`、`/v1/agent/*` …）都走它。
- `ControlPlanePortInvokeRoutes.pluginPortInvoke()` 在插件 token 校验**之前**也用
  `readBytes()`（为了回显 `callId`）。
- 控制面只绑 `127.0.0.1`，生产默认 `token=""` ⇒ `authorized()` 恒真。于是**任意本机进程**
  发一个超大 POST 就能把整段请求体先塞进宿主堆：不需要密钥、不需要插件 token，
  判长度时内存已经付出去了 —— 一次本地 OOM 安全面。
- 同模块 webhook 路由已经修过同一个向量：有 `readBoundedBody` + 413，注释写「本地回环不是边界」。
  JSON 路由和 port-invoke 没跟上 —— 同一向量修一处漏两处。

### P1-4：NDJSON 事件流无总量上限

- `ExternalPluginDriver.executeTask()` 只有 `BoundedLineReader` 的**单行**上限
  （`DriverLineLimits.MAX_LINE_CHARS`），没有总量预算；CLI 驱动侧早有
  `DriverLineLimits.MAX_TOTAL_CHARS`，插件驱动不对称。几百万行短输出照样能堆爆宿主。
- `IPC_TIMEOUT_MS` 是**读间隔**（socket read timeout），不是总时长：插件每 29 秒吐一行，
  可以永远不触发它。
- 宿主侧两份表也没有条数闸：`ControlPlanePluginGateway.executePluginTask()` 的
  `taskEvents += event`（bot 桥输入）与 `pluginDispatch()` 的 `collected += …`（HTTP 响应
  events 数组）都是裸 `mutableListOf`。台账 `AgentSessionRegistry` 有 `maxEventsPerSession=200`，
  但桥输入与 HTTP 响应这两份在台账之外，不受它保护。

## 2. 修法：复用同一份有界读，超限 413

没有另造第二份有界读。把 `readBoundedBody` 从 `SourceWebhookRoute.kt` **提取**到 agentNode
公共层 `com.kapp.tenon.agent.RequestBodyBounds`（单一实现，webhook 文件改为 import 它），
三条入口共用：

| 入口 | 修法 | 超限应答 |
|---|---|---|
| `ControlPlane.readJsonObject()` | `readBoundedBody(exchange.requestBody, MAX_JSON_BODY_BYTES)`，`null` ⇒ 回 413 并 `return null` | 413 `payload-too-large`，与 webhook 同码同报文口径 |
| `pluginPortInvoke()` | 同样有界读；**鉴权顺序不动**（仍先读以回显 `callId`），但读本身有界，无密钥调用方再也塞不进超大 body | 413 `payload-too-large` |
| `sourceWebhook()` | 原有实现不变，只是函数搬家 | 413（原样） |

`MAX_JSON_BODY_BYTES = 8 * 1024 * 1024`，与 webhook 同口径：对 JSON 元数据宽裕，同时把
堆占用钉在常量级。判据是「实际读到多少 > limit」，**不看 `Content-Length`**（可缺失、可撒谎）。

**其它消费者核查**：逐个看过 33 个 `readJsonObject` 调用点，body 都是 JSON 元数据
（消息文本、`tableText` 已有传输层截断、文件路径、manifest、hook 信封），没有谁把文件
字节或大 blob 放进请求体，因此 8 MiB 不破坏任何既有功能。所有调用点都是 `?: return`，
413 后不会再回第二个包。
（顺带发现一处**既有**瑕疵：`resolveAgentSessionPage()` 在 `readJsonObject() ?: run { respond(400); return }`
里会对同一 exchange 回两次包。它在本次修改之前就存在，坏 JSON 时即触发；不在本次
「只修请求体/NDJSON 上限」范围内，未改，如实记在这里。）

## 3. 修法：NDJSON 总量预算 + 两份事件表条数闸

1. **驱动读循环**（`ExternalPluginDriver.executeTask`）：新增可注入的 `maxTotalChars`
   （默认 `DriverLineLimits.MAX_TOTAL_CHARS = 4 MiB`）。逐行累计 `字符数 + 行终止符`，
   超预算即 `onEvent(DriverEvent.Error("plugin … stream exceeded N chars; stream aborted"))`
   并 `break`；连接由 `finally { conn.disconnect() }` 关掉，与既有单行 `TooLong` 同一收场。
   单行超长仍走 `BoundedLineReader` 的 `TooLong` 分支，两条熔断互不替代。
2. **bot 桥输入**（`taskEvents`）：改为 `BoundedTaskEvents`（上限
   `DriverLineLimits.MAX_TASK_EVENTS = 200`，与台账 `maxEventsPerSession` 同量级）。
   到上限后不再接纳后续事件，只追加**一条** `DriverEvent.Error` 并记台账 + 转发 `onEvent`，
   会话状态与响应 status 如实变 `error`。
3. **HTTP 响应**（`collected`）：改为 `BoundedResponseEvents`（同一上限）。到上限后只追加
   一条 `eventType:"error"` 行说明原因，后续不再进内存；完整流仍可从
   `GET /v1/agent/sessions?sessionId=…` 查。

两份闸都独立成 `PluginTaskEventBudget.kt`：一是与驱动的字符预算同一纪律、便于对拍，
二是网关文件被 `ControlPlaneRouteSplitTest` 的 800 行预算钉着。为守住这条线，顺手把
只服务 CLI 的四个绑定函数（`abortRunningSandboxes` / `hasRunningSandboxes` /
`runningSandboxes` / `resolveCliDriver`）从插件网关文件切到 `ControlPlaneCliBindings.kt`
（同一包、逐字搬移、无行为变化）；网关 844 → 779 行。

**Error 收口的语义**：不静默丢。越界一定留下可查的原因（Error 事件的 message / 响应的
error 行 / 台账 error 事件），调用方看到的 status 从 `finished` 变 `error`。

## 4. 真跑读数

### 测试（`:agentNode:test`，全量）

```
845 tests completed, 1 failed, 1 skipped
FAIL: com.kapp.tenon.agent.drivers.AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown
```

- 新增/相关类全绿：`RequestBodyBoundsTest` 4/4、`ExternalPluginDriverTest` 8/8、
  `PluginDispatchTest` 7/7、`SourceWebhookRouteTest` 23/23、
  `ControlPlaneRouteSplitTest` 4/4。
- 唯一红是**基线既有**的环境依赖用例：它假设 PATH 上没有 `agy`（裸名启动失败 ⇒ UNKNOWN），
  本机装了 `agy` 所以拿到 AUTHENTICATED。已在**干净的 9e5d9a5d 主检出**单独跑同一条，
  同样红（`expected:<UNKNOWN> but was:<AUTHENTICATED>`）——不是本次改动引入，未放宽断言、
  未改该测试。1 skipped 为既有的原生库缺失跳过。

### 门禁（全部真跑）

```
./gradlew :envDependentTestGate :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :commonJvmApiGate :pluginPortInvokeGate :pluginPortInvokeGateSelfTest \
          :designSpecDrift --continue     -> BUILD SUCCESSFUL (8/8)
python3 tools/unused-imports.py --check   -> OK：没有未使用的 import
./gradlew :testStabilityGate              -> FAILED（与本改动无关，见下）
```

`:testStabilityGate` 连跑 3 轮都在 `:core:jvmTest` 红 10 条，全部是
`DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 的
`NoClassDefFoundError → ExceptionInInitializerError at NativeLibrary.java:325`
—— 这台工作树没有 luciola 原生库（配置阶段也打印「luciola 原生库未找到」）。
两条提交对 `core/` 与 `app/` 的文件改动数为 **0**（`git diff --name-only 9e5d9a5d..HEAD`
逐项核过），这批红不可能由本次 agentNode 改动产生；同一条测试在主检出能绿，
差异来自工作树环境而不是源码。未改这些测试、未放宽断言；要跑通需给该工作树
配 `TENON_LUCIOLA_NATIVE`。

新增用例没有 `delay` / 固定等待：HTTP 用确定性的请求-应答，NDJSON 用注入的小预算与
有限行数的夹具脚本；`envDependentTestGate` 原样过，未改 allowlist。

## 5. 反向验证（把旧行为放回去，测试必须红）

三条修法逐条注入回旧行为、跑对应用例、再恢复（恢复后全绿复核）：

| 注入的旧行为 | 跑的用例 | 结果 |
|---|---|---|
| `readJsonObject` / `pluginPortInvoke` 改回 `requestBody.readBytes()` | `RequestBodyBoundsTest` | **2 failed**（两条 413 用例红；两条正常 body 用例仍绿） |
| 驱动总量判据改为 `if (false && totalChars > maxTotalChars)` | `ExternalPluginDriverTest.streamTotalBudgetEndsWithErrorAndStopsFurtherEvents` | **FAILED**（20 条全进事件通道、无 Error） |
| 网关两处条数闸改为 `if (false && …)` | `PluginDispatchTest.eventStreamBeyondTheLedgerBudgetEndsWithAnExplicitError` | **FAILED**（230 条全进响应、status 仍 finished） |

恢复后 `RequestBodyBoundsTest` + `ExternalPluginDriverTest` + `PluginDispatchTest` +
`SourceWebhookRouteTest` 重跑全绿（19/19，其中 webhook 23 条另计）。没有放宽断言、
没有重刷任何基线。

## 6. 诚实边界

- **不是真机验证**：所有读数是进程内回环 HTTP + `MockExternalPlugin` 夹具；真机上的
  大量并发 POST / 失控插件进程未跑。
- **没有真 OOM 机器**：有界读用例用「上限 + 4 KiB」的确界 body（约 8 MiB），证明 413
  在场、内存停在常量级；没有往测试机灌几 GB。
- **200 条事件闸的取舍**：单次任务事件超过 200 条时会以 Error 收口，后续事件不再进桥
  与 HTTP 响应。台账本来就只保留每会话 200 条，超出部分在面板上也看不到；完整流可从
  会话台账查。这是「宁可明确失败也不无限增长」，对一次吐 300 个 token 增量的插件会
  表现为任务 error —— 若将来要放宽，改 `DriverLineLimits.MAX_TASK_EVENTS` 一处即可，
  测试断言会随之跟着常量走。
- **没有第二条有界读**：`readBoundedBody` 全仓仅 `RequestBodyBounds.kt` 一份定义；
  `MAX_WEBHOOK_BODY_BYTES` 与 `MAX_JSON_BODY_BYTES` 是两个语义不同的上限，取值同为
  8 MiB 是有意的同一口径，不是两份实现。
- **port-invoke 的鉴权顺序未改**：仍在插件 token 校验之前读 body（保住 `callId` 回显契约），
  但读已经是有界的 —— 满足「不能在鉴权前无界读入堆」。
- **未触碰的范围**：bot 桥投影逻辑、agent-contract 契约、判据层 / Rust / Tauri 栈、
  大脑已清路由、生产 decider、main 合并 —— 均无改动。
