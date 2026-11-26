# 插件 → 宿主 port-invoke 往返契约语义

> 本文是 [design/PLUGIN-PORT-INVOKE-SPEC.md](../design/PLUGIN-PORT-INVOKE-SPEC.md) §2 契约的
> **人类可读 typed 语义真源**：讲清请求/响应信封、端口白名单、副作用边界与错误/超时/取消
> 语义。**机器可读的字段与取值只在
> [`plugin-port-invoke-spec.json`](plugin-port-invoke-spec.json) 里定义一次**，宿主与插件都从
> 那里投影，不许各自另立清单。下文 `plugin-port-invoke-types` 代码块是字段集的**对拍投影**：
> `:pluginPortInvokeGate` 逐项比对它与 spec 的字段集，块内字段与 spec 不一致即红。
>
> 这是复用现有**已鉴权 HTTP 回环**（`TENON_CONTROL_URL` + `TENON_PLUGIN_TOKEN` Bearer）的
> **协议层**：只新增 `POST /v1/plugin/port-invoke` 路由，不是新 IPC、不开新通道；插件的
> NDJSON 任务事件流保持不动。语言无关：Kotlin / Python / Rust 插件都能投影这套契约。

## 1. 方向与传输

- **插件 → 宿主**：任务中途发一个 `RequestEnvelope`，**同步等** `ResponseEnvelope`，再继续吐
  NDJSON 事件。鉴权沿用同一 Bearer 头：共享 `TENON_PLUGIN_TOKEN` 之外，注册回执可签发一把
  memory-only 的 per-plugin token（仍走同一 Bearer 槽，不引入第二套鉴权体系）。调用方身份来源
  见 §8；**请求信封字段集不变**。
- 传输层（双向回环 + token）已存在；这里只定义「插件调宿主端口并等结果」的请求/响应语义，
  **不是新 IPC**。宿主侧路由实现属后续步，本契约只钉协议形状。

## 2. 字段集对拍块（由 gate 校验，不是第二取值域）

```plugin-port-invoke-types
RequestEnvelope: schemaVersion, callId, port, args, timeoutMs
ResponseOk: schemaVersion, callId, ok, result
ResponseError: schemaVersion, callId, ok, error
ErrorShape: code, message
PortKinds: readOnlyCompute, highRiskWrite
ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, BAD_REQUEST, PORT_EXECUTION_FAILED
ManifestPorts: ports
ManifestForbidden: argv, env, sandbox, probe, credential, token
ForbiddenPort: ffOnlyMerge, sqlDelightWrite, crossDeviceNotify, cancelResume
```

改字段：先改 spec.json，再改本块，最后跑门禁。本块多余字段或漏字段都会被
`:pluginPortInvokeGate` 报红；spec 里多一个错误码或高危端口名而本块没跟上，同样报红。

## 3. 请求信封语义

| 字段 | 语义 | 不变量 |
|---|---|---|
| `schemaVersion` | 协议版本 | 与 spec 相等，漂移即拒（fail-closed） |
| `callId` | 插件生成的唯一 id | 幂等键 + 取消关联；同一往返的响应必须回同值 |
| `port` | 端口名 | 必须在插件 manifest 声明的 `ports` 白名单内，且不是高危写端口 |
| `args` | 端口入参 | JSON 对象；具体形状由端口自己定义，不属于本协议字段集 |
| `timeoutMs` | 正值毫秒上限 | 正整数且不超过 spec 的 `timeout.maxMs`；超限拒绝，不静默截断 |

字段集是封闭的：多一个键就是第二处定义协议。

## 4. 响应信封语义（ok 两态）

- `ok = true`：字段集恰好 `schemaVersion / callId / ok / result`，`result` 是端口返回值（JSON）。
  不得出现 `error`。
- `ok = false`：字段集恰好 `schemaVersion / callId / ok / error`，`error` 是
  `ErrorShape = {code, message}`。不得出现 `result`；错误不伪装成成功结果。
- `ok` 是布尔两态，不是字符串，也不是 `0` / `1`。任一态字段集漂移或两态混用即红。

## 5. 端口白名单与副作用边界

- 插件 manifest 新增 `ports` 数组，声明本插件**可调用**的端口名。未声明端口调用 →
  宿主拒收（`PORT_NOT_DECLARED`），fail-closed。白名单按**鉴权上下文解析出的真实 pluginId**
  取该插件 manifest 的 `ports`，不是按请求 `args` 自报的 pluginId（§8）。
- `PortKinds` 二分：
  - `readOnlyCompute`（**PROXYABLE**）：`runTask` 结果查询 / `gate` 结果 / `autoMergeDecider`
    判定等只读或计算型端口可代理；结果由宿主端口**单一权威**产出，插件只消费、不写 dedup
    状态。
  - `highRiskWrite`（**FORBIDDEN_DIRECT_PLUGIN_INVOKE**）：主仓 ff-only 合流、SQLDelight 写、
    跨端通知、取消/恢复等高危副作用端口**不开放插件直调**，留宿主编排体自己执行。
    `ForbiddenPort` 里的名字出现在 manifest 声明或请求调用中即判红。
- manifest 的 `ports` 只是**引用名**：不得夹带 `argv` / `env` / `sandbox` / `probe` /
  `credential` / `token` 等运行期字段（`ManifestForbidden`），那是第二处定义宿主事实。
- **可复制形态**：协议是共享单一真源，白名单是每插件配置——接新插件、新增只读端口只改它的
  manifest `ports`，不改本协议、不改宿主协议代码、不改 gate。

## 6. 错误码 / 超时 / 取消关联

- **错误码**（`ErrorCode`）：`CANCELLED`（按 callId 取消）、`TIMEOUT`（超时/超上限）、
  `PORT_NOT_DECLARED`（未声明端口）、`UNAUTHORIZED`（token 鉴权失败）为必含四码；
  `BAD_REQUEST` / `PORT_EXECUTION_FAILED` 为通用补充。域外 code 整条判红，不降级兼容。
- **超时**：`timeoutMs` 正整数毫秒，宿主硬上限 `timeout.maxMs`；超限 fail-closed 拒绝，
  不静默截断、不降为更长等待。每插件实际预算由配置给出，spec 只钉单位/下界/上限/越界策略。
- **callId**：插件生成唯一值，宿主按它做幂等；取消时按它使在途请求返回
  `error.code = CANCELLED`。本契约只提供关联 id，**不声称解决**协程取消的跨进程实现层问题
  （blocker #4）。

## 7. 诚实边界（契约层当时的边界；运行期接线见 §8）

- 本步只产契约层（spec + typed 文档 + gate/self-test）。**不实现宿主
  `/v1/plugin/port-invoke` 路由、不改 PluginHost / PluginRegistry / ExternalPluginDriver、
  不写 SDK、不开默认端口、不下线原路径、不合并 main**。
- 宿主端口注册表 + 代理面、sidecar SDK、端到端对拍是设计 §4 的后续步；「可复制」是否达成以
  后续「接第二个插件只改配置」的真跑为准。
- blocker #2（状态恢复靠宿主台账）、#4（协程取消实现层）在契约层只做关联 id 准备，真正解决
  需后续实现层工作，本文不声称解决。
- 与 brain / bot 契约职责不重叠：brain 是编排引擎↔宿主（WorkRequest / Intent / HostAPI），
  bot 是 IM bot 插件↔宿主（四类用户交互），本契约是**插件进程调宿主端口并等返回值**的往返
  （经回环 HTTP 的请求/响应信封）。三者并存，字段集互不引用、gate 互不依赖。

## 8. 调用方身份来源（per-plugin token，**不改信封**）

- **为什么不往信封加 `pluginId`**：`requestEnvelope.fields` 是封闭字段集——多一个键就是第二处
  定义协议，会破坏 Kotlin / Python / Rust 三栈 parity 并触发整帧拒收。信封一字不改；弃用
  「args 里自报 pluginId」也是同一条纪律：`args` 是端口入参、可伪造，不能当身份凭据。
- **身份从哪来**：插件用共享 `TENON_PLUGIN_TOKEN` 完成 `POST /v1/plugin/register`；注册成功的
  回执一次性返回一个 `portInvokeToken`（这是**鉴权凭据的签发**，不是请求信封字段）。插件把它
  放进同一个 Bearer 头调 `/v1/plugin/port-invoke`，宿主用内存里的 `token → pluginId` 映射解析
  真实调用方。映射只在宿主进程内存：不写盘、不入库、不进日志；宿主重启即失效，插件重注册
  重新领取。共享 token 文件的 0600 口径只约束那把跨进程共享 token —— per-plugin token 没有
  文件，不存在落盘泄漏面。
- **身份用在哪**：① `manifestPorts` 的 `REJECT_FAIL_CLOSED` 运行期白名单——按真实 pluginId 取
  该插件 manifest 的 `ports`，未声明端口即便已注册 handler 也拒；② 受控写端口按真实 pluginId
  取 `writeScope`，杜绝「args 自报别人 id 借 scope」。
- **兼容路径（明确降级，不造假绿）**：只持共享 token、没有 per-plugin token 的既有插件仍按原
  路径鉴权通过，但**没有调用方身份**——不享受上面的 per-plugin 白名单 / 受控写身份校验
  （受控写端口生产未挂，故这不是现存能力的回退）。无 token / 无效 token / token 指向已注销
  插件一律 `UNAUTHORIZED`（fail-closed）。兼容口径与反向读数记在
  `design/runtime-evidence/port-invoke-plugin-identity.md`。
- **诚实边界**：生产端口（含受控写端口）仍待灰度注册；本节证明的是身份来源与执行点生效，
  不宣称「生产编排已外移」或「高危写已开放」。
