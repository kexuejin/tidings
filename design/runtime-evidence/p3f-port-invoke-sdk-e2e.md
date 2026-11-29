# P3-FOUNDATION port-invoke sidecar SDK + 端到端真实往返对拍 · 真跑证据 · 2026-11-23

> 工作树 `refactor/ra-orch`（起点 HEAD `22923933`；复用 ra-orch，未新建 worktree、未动 main、
> 未下线原路径、未开生产开关）。任务：把已交付的 port-invoke 契约与宿主路由补上**共享 Python
> SDK** 与**端到端真实往返对拍**，并用反向注入逐条证明 fail-closed 不是假绿。

---

## 1. 交付物（逐接入点）

| 接入点 | 落地 |
|---|---|
| `examples/plugins/port-invoke-sdk/port_invoke_client.py`（新） | 共享 SDK 模板：`PortInvokeHost.call_port(port, args, timeout_ms)` + `PortInvokeError(code,message)`；信封 / uuid4 callId / `TENON_CONTROL_URL` + `TENON_PLUGIN_TOKEN` / Bearer / POST / 超时 / 两态响应解析全在这一份文件；字段集、错误码、超时上限运行时从 `plugin-port-invoke-spec.json` 读，不另立第二份枚举 |
| `examples/plugins/port-invoke-sdk/README.md`（新） | 插件作者三步法：引入模块 → `call_port` → 处理 `PortInvokeError`；manifest `ports` 只写引用名；环境变量与诚实边界 |
| `examples/plugins/port-invoke-e2e/{manifest.json,main.py,README.md}`（新） | 端到端最小示例插件：`ports=["ping","echo","sum"]`；main.py **零协议样板**（只有一次 SDK import + 场景选择 + `call_port` + 吐 card）；8 个场景（正向三端口 + 野端口 / 无 token / 错 token / 超时 + 可复制第二插件） |
| `agentNode/src/test/.../PortInvokeE2ETest.kt`（新） | 6 条真跑测试：真 python 插件经生产 `PluginHost` spawner 拉起 → 真发 port-invoke → 宿主真路由 → 真注册表 → 真响应 → SDK 解码 → card 经 NDJSON 落台账 → 逐字段对拍；反向四条逐条断言 card 里的 spec 错误码 |
| `agentNode/.../PluginManifest.kt` | 增补可选 `ports: List<String> = emptyList()` 并把 `ports` 加进 `KNOWN_TOP_LEVEL_KEYS`——否则 e2e 插件的 manifest 在注册期被 `unknown-field` 拒（实测见 §5）。旧清单不写该键照常解析，向后兼容 |
| `tools/plugin-manifest-gate.py` | `KNOWN_MANIFEST_KEYS` 同步加 `ports` + 自检新增一条正向钉子；与 Kotlin 顶层键集保持同一份清单（两处注释互指） |
| `agentNode/.../PortInvokeProtocol.kt` | 新增 `echoCallId(raw)`：解析前拒绝（token 失败）也尽力回显 callId |
| `agentNode/.../ControlPlanePortInvokeRoutes.kt` | 401 两分支改用 `echoCallId`——**契约要求响应 callId 与请求同值**，原来固定空串导致 SDK 严格校验报 `BAD_REQUEST` 而不是 `UNAUTHORIZED`（e2e 真跑发现的缺陷，见 §4） |

**为什么改宿主这两处**：不是扩生产面，而是补齐已交付契约的「callId 与请求同值」语义。改动只涉及
拒绝响应里的关联 id，不解析端口、不执行端口、不注册任何新端口、不接任务流。e2e 之前该缺陷被
同进程合成信封测试掩盖（它们不断言鉴权失败的 callId）。

---

## 2. SDK 设计：为什么是「共享模板」而不是「每插件一份协议」

- **协议单一源**：`plugin-port-invoke-spec.json` 是机器真源。SDK 只读
  `schemaVersion` / `requestEnvelope.fields` / `errorCodes.values` / `timeout.maxMs`；构造信封后
  用 `set(envelope) == request_fields` 自校验，字段集漂移即 `BAD_REQUEST`，不复制字段清单。
- **超时不夹紧**：`timeout_ms=None` 时用 spec 的 `maxMs`；显式超限值**原样透传**，由宿主按契约
  返回 `TIMEOUT`（fail-closed，不静默截断）。SDK 自己的 HTTP 读超时只是传输预算，不是协议超时。
- **错误单一形状**：除 transport 异常映射 `TIMEOUT` 外，所有失败分支都从响应 `error.code` 取码，
  且只允许 spec 域内码（域外降级为 `BAD_REQUEST`）；不伪造成功 result。
- **接第二个插件只改配置**：main.py 与 SDK 逐字节复用；只改 manifest 的 `pluginId` / `ports`
  和一次 `call_port(...)` 调用。§4 的第二插件测试断言了两份 main.py 字节相等，且独立拉起后
  result 正确。SDK 文件在仓库里只有一份（`<ROOT>/examples/plugins/port-invoke-sdk/`），
  测试通过 `TENON_PORT_INVOKE_SDK` 指给第二个插件，没有复制协议样板。

---

## 3. 端到端正向读数（真 python 插件，逐字段一致）

`./gradlew :agentNode:test --tests '...PortInvokeE2ETest'` → **6 tests / 0 failed / 0 errors / 0 skipped**。

`threeTestPortsRoundTripFieldByFieldThroughRealPlugin` 真跑吐出的三张 card（测试 XML system-out 原文）：

```
[e2e][positive] cards=[
  {"schema":"port-invoke-e2e-card","scenario":"all","port":"ping","ok":true,"result":{"pong":true}},
  {"schema":"port-invoke-e2e-card","scenario":"all","port":"echo","ok":true,"result":{"echo":{"k":"v","n":7}}},
  {"schema":"port-invoke-e2e-card","scenario":"all","port":"sum","ok":true,"result":{"sum":42}}
]
```

链路逐段都被断言到：

1. 插件由生产 `PluginHost` spawner 拉起（`TENON_CONTROL_URL` / `TENON_PLUGIN_TOKEN` 由宿主注入）；
2. `/v1/plugin/task` 把 prompt 经 NDJSON `/task/execute` 送进插件（**只作为测试夹具**，路由行为未改）；
3. 插件调 SDK `call_port`，真发 `POST /v1/plugin/port-invoke`（Bearer token）；
4. 宿主 `pluginPortInvoke` 过 token 门 → `PortInvokeProtocol.parse` → `PluginPortRegistry.invoke`；
5. 注册表只从 `echo`/`ping`/`sum` 取 handler，result 原样回；
6. SDK 解码成 `result` dict；插件吐 card；
7. 三张 card 经宿主 NDJSON 通道原样落台账——测试断言 `card` 事件体集合与响应里的 card 逐张相等，
   不是直接把合成输入塞给断言。

**反向验证（AGENTS §4）**：把宿主 `sum` handler 临时改成 `a + b + 1`，重跑
`threeTestPortsRoundTripFieldByFieldThroughRealPlugin` → **`1 test completed, 1 failed`**；
恢复后重跑 → 绿。证明正向断言真的量到了宿主的返回值，而不是插件本地算出来的假值。临时改动已还原
（`git diff -- PluginPortRegistry.kt` 为空）。

---

## 4. 反向注入逐条红（card 里读 spec 错误码）

| 场景 | 触发 | 真跑 card（测试 XML 原文） | 断言 |
|---|---|---|---|
| 野端口（未注册） | prompt=`wild-port` → `call_port("bogusPort")` | `{"code":"PORT_NOT_DECLARED","message":"port bogusPort is not declared/registered on this host (only test ports this step)","callId":"…"}`，`ok=false`、无 `result` | `wildPortFromPluginIsRejectedEndToEnd` |
| 无 token | prompt=`no-token` → `PortInvokeHost(token="")` | `{"code":"UNAUTHORIZED","message":"TENON_PLUGIN_TOKEN is not set"}`，SDK 本地 fail-closed | `noTokenFailsClosedInSharedSdk` |
| 错 token | prompt=`wrong-token` → `PortInvokeHost(token="deliberately-wrong-token")` | `{"code":"UNAUTHORIZED","message":"port-invoke requires the plugin token: Authorization: Bearer <TENON_PLUGIN_TOKEN> or X-Tenon-Token","callId":"…"}`，宿主真 401 | `wrongTokenIsRejectedByHostEndToEnd` |
| 超时 | prompt=`timeout` → `timeout_ms=maxMs+1` | `{"code":"TIMEOUT","message":"timeoutMs=60001 exceeds host hard limit 60000 (fail-closed, not clamped)","callId":"…"}` | `timeoutOverLimitFromPluginIsRejectedEndToEnd` |

**缺陷发现 → 修复的反向证据**：修 `echoCallId` 之前，错 token 的 card 是 `BAD_REQUEST`（宿主 401
响应固定回显空 callId，SDK 严格校验判 mismatch），测试 `expected UNAUTHORIZED but was BAD_REQUEST`
**真红**；修完后同一条测试绿。这既证明反向注入不是摆设，也说明「鉴权失败也要回显 callId」是契约
的硬要求，不是本次为了过测试临时放宽——SDK 的 callId 严格校验一点没松。

---

## 5. 可复制性正向证据

`secondPluginReusesSameSdkAndOnlyChangesManifestConfig` 真跑：

- 测试把同一份 e2e 插件目录复制成 `port-invoke-e2e-2`，**只改 manifest** 的 `pluginId`
  （`port-invoke-e2e-2`，≤21 字符预算）与 `ports`（`["sum"]`）；
- 断言两份 `main.py` **字节相等**（未写一行新业务代码）、第二个 manifest 的 `ports == ["sum"]`；
- 两个插件都由同一个 `PluginHost` 拉起并在线；派 `sum` 给第二个插件得
  `{"schema":"port-invoke-e2e-card","scenario":"sum","port":"sum","ok":true,"result":{"sum":42}}`。

结论：接第二个插件的路径是「改 manifest 端口配置 + 调一次 `call_port`」，协议样板与 SDK 文件都不复制。

---

## 6. 门禁 / 既有测试真跑读数

| 命令 | 结果 |
|---|---|
| `./gradlew :agentNode:test --tests ...PortInvokeE2ETest` | **6 tests / 0 failed / 0 errors / 0 skipped** |
| `./gradlew :agentNode:test` | **830 tests / 1 failed / 1 skipped**；唯一红是 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，**与基线同读数** |
| 同一条失败用例在**干净的同 HEAD `22923933` 工作树**（`refactor/im-agent-decouple`，未含本次改动）单跑 | **同样红**（`15 tests completed, 1 failed`；`AgyAuthProbeTest.kt:202`）；`which agy` 返回本机一个已登录的可执行文件（该用例假设未安装）→ **pre-existing 环境依赖红，非本次回退**；未放宽断言、未改该用例 |
| `./gradlew :pluginPortInvokeGate :pluginPortInvokeGateSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate --continue` | `BUILD SUCCESSFUL`（8/8 绿；CJK 90=90 持平，注释门禁 0 命中，环境依赖测试 A/B 类 0） |
| `python3 tools/plugin-manifest-gate.py --check --root .` | OK：`扫描 11 份 manifest（4 份声明 provider）… manifest 无第二份驱动定义`（含新增的 `ports` 白名单） |
| `python3 tools/plugin-manifest-gate.py --self-test` | 全过，含新增正向钉子 `port-invoke 端口白名单引用`；反向注入逐条报红 |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |
| `bash tools/plugin-port-invoke-apply.sh` | `BUILD SUCCESSFUL`（gate + self-test + `:agent-contract:test`） |
| `python3 -m py_compile examples/plugins/port-invoke-sdk/port_invoke_client.py examples/plugins/port-invoke-e2e/main.py` | `PY_SYNTAX_OK` |

既有 `agentNode:test` 不回退：基线 824 条 + 新增 6 条 = 830；唯一失败在干净同 HEAD 工作树以相同
读数失败，且本轮改动无一条触及 agy 探测路径。

---

## 7. 提交完整性自检（在 HEAD 上执行）

```bash
git show --stat HEAD                                   # 本轮改动文件全部出现在提交
git cat-file -e HEAD:tools/plugin-port-invoke-apply.sh && echo apply-sh-at-HEAD
git cat-file -e HEAD:tools/plugin-port-invoke-gate.py  && echo gate-py-at-HEAD
git cat-file -e HEAD:examples/plugins/port-invoke-sdk/port_invoke_client.py && echo sdk-at-HEAD
git cat-file -e HEAD:examples/plugins/port-invoke-e2e/main.py && echo e2e-plugin-at-HEAD
git cat-file -e HEAD:agentNode/src/test/kotlin/com/kapp/tenon/agent/plugins/PortInvokeE2ETest.kt && echo e2e-test-at-HEAD
git cat-file -e HEAD:design/runtime-evidence/p3f-port-invoke-sdk-e2e.md && echo evidence-at-HEAD
git status --short                                     # 工作树干净（无漏 add）
```

> apply 脚本与 gate py 是上一轮已入库文件，本轮不改，但提交后仍要在 HEAD 上确认它们仍在
> （沿用上一轮「漏 add 三次」的硬钉子）。

---

## 8. 诚实边界（不夸大）

- **只调测试端口**：`ping` / `echo` / `sum` 是宿主注册表里仅有的三个端口；`runTask` /
  `runGateChecks` / `autoMergeDecider` 与任何写端口仍未注册、未调用。manifest 的 `ports` 只是
  声明引用名，第一权威仍是宿主注册表；本轮没有任何生产端口被注册。
- **不接生产任务流**：e2e 测试借用 `/v1/plugin/task` 作为**触发插件吐 card 的夹具**，该路由本身
  行为不变（未知 pluginId 仍 404）；port-invoke 没有接进任何生产编排/派单链路，没有开生产开关，
  没有下线原路径，没有合并 main。
- **CANCELLED 仅协议支持**：callId 关联与 `CANCELLED` 错误码在上一轮已落地；本轮端到端**没有**
  真跑跨进程协程取消（blocker #4 的实现层问题依旧），不声称解决。
- **超时读数是宿主硬上限拒绝路径**：`timeoutMs = maxMs + 1` 由宿主即时返回 `TIMEOUT`，
  不是「慢端口真跑满预算」；执行侧预算仍靠注入单调时钟的同进程测试覆盖。没有引入真实异步中断。
- **只实现 Python SDK**：设计目标是语言无关模板（字段集/错误码都从 spec 读），但本轮只交付
  Python 一份；Kotlin / Rust 插件的 SDK 未写，不声称已覆盖。
- **不是真机、不是穷尽**：全部往返都发生在测试 JVM 的回环 HTTP + 真 python 子进程之间，没有
  真机验证；场景是选定子集（三端口 + 四条反向 + 一份可复制），不是穷举。
- 未引入第三方依赖；未新增硬编码中文到生产源码（新增中文只在注释与测试断言消息里）；未放宽
  断言、未刷基线、未删用例；未写死个人路径。
