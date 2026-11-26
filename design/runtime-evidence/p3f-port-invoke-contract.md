# P3-FOUNDATION port-invoke 契约层 · 单一源 + 真跑证据 · 2026-11-23

> 工作树 `refactor/ra-orch` @ `d375a00a`（复用 ra-orch 工作树，未新建 worktree，未动 main）。
> 任务：把已入库的 `design/PLUGIN-PORT-INVOKE-SPEC.md` §2 契约与 §4 第一步落成机器可读单一真源 +
> gate + self-test。**本步只做契约层**：不实现宿主路由、不写 SDK、不开端口、不下线原路径、
> 不合并 main。

---

## 1. 上游调研结论（动手前硬纪律，已完成）

设计文档 §0/§1 已在磁盘上完成调研，本轮逐条复核并把它固化进 spec，不重复调研、不凭空改结论：

| 来源 | 结论 | 在契约里的落点 |
|---|---|---|
| `kapp-lib` CAPABILITY-MAP / 目录 | 无 IPC / RPC / JSON-RPC 模块，无 `rpc` / `ipc` 包 → 无现成可复用 | 不引入外部依赖 |
| `klibs.io` MCP 实查 `kotlinx-rpc` | transport 是 ktor HTTP / WebSocket，无 stdio / 子进程 NDJSON 传输 | 不引为依赖 |
| `klibs.io` MCP 实查 `kmp-process` | 只是进程启动库（本仓已用 `ProcessBuilder`） | 不构成协议层复用 |
| 现有回环（已核实 file:line） | 插件持 `TENON_CONTROL_URL` + `TENON_PLUGIN_TOKEN`（Bearer）POST `/v1/plugin/*`（`PluginHost.kt:372-373`、`:140-141`）；`PluginTokenGate` 验 token（`:72-74,254`）；NDJSON 事件 thought/token/tool/card/finished/error 单向（`ExternalPluginDriver.kt:199-218`） | spec `transport` 钉 `REUSE_AUTHENTICATED_HTTP_LOOPBACK` + route + auth |

**判断（关键洞察）**：传输层（双向 HTTP 回环 + token）已经存在；缺的是「插件调宿主端口并等返回值」的
**请求/响应语义**——这是**协议层，不是传输层**。所以本步产协议契约 + gate，不造 IPC。spec 的 `note`
把「复用现有已鉴权 HTTP 回环的协议层，**不是新 IPC**」写成 gate 校验断言（note 必须含
「唯一真源 / 投影 / 回环 / 不是新 IPC」四要素，缺一即红）。

与既有 upstream 证据一致：`design/runtime-evidence/p2a-quest-externalization-spike.md` §2.1 把
`runTask` / `runGateChecks` / `autoMergeDecider` 的反向有返回值调用记为 **blocker #1（需新增宿主反向
port-invoke 路由）**；§2.3 建议「宿主主仓 ff-only 合流、台账读写、跨端通知、取消/恢复留宿主代理」——
本契约把这些结论固化为 `portKinds.highRiskWrite` 的 `FORBIDDEN_DIRECT_PLUGIN_INVOKE` + 点名端口名。

---

## 2. 契约设计（共享协议单一真源 + 每插件配置）

- 机器真源 `agent-contract/plugin-port-invoke-spec.json`：`schemaVersion` / `note` / `ownership` /
  `transport` / `requestEnvelope` / `responseEnvelope` / `errorShape` / `portKinds` /
  `manifestPorts` / `errorCodes` / `timeout` / `callId`。
- 请求信封封闭字段集 `schemaVersion, callId, port, args, timeoutMs`；响应信封 **ok 两态互斥**：
  `ok=true → result`、`ok=false → error{code,message}`，两态字段集各 4 项且互不夹带，`ok` 必须是
  JSON 布尔（不是字符串或 0/1）。
- **端口白名单 fail-closed**：manifest 的 `ports` 是引用名，未声明端口调用 =
  `PORT_NOT_DECLARED` 拒收；`ports` 夹带 `argv/env/sandbox/probe/credential/token` 即红（第二处
  定义宿主事实）。
- **副作用边界**：`readOnlyCompute`（runTask 结果查询 / gate / autoMerge 判定）可代理；
  `highRiskWrite`（`ffOnlyMerge` / `sqlDelightWrite` / `crossDeviceNotify` / `cancelResume`）
  `FORBIDDEN_DIRECT_PLUGIN_INVOKE`，manifest 声明或请求调用均 fail-closed。结果由宿主端口单一权威
  产出，插件不写 dedup 状态。
- **错误码**：`CANCELLED` / `TIMEOUT` / `PORT_NOT_DECLARED` / `UNAUTHORIZED` 必含四码 +
  `BAD_REQUEST` / `PORT_EXECUTION_FAILED` 通用补充；域外 code 整条判红。
- **超时**：`timeoutMs` 正整数，`maxMs=60000` 宿主硬上限，超限 `REJECT_FAIL_CLOSED`，不静默截断。
- **callId**：插件生成唯一值 → 幂等 + 取消关联；取消返回 `CANCELLED`。只提供关联 id。
- `plugin-port-invoke-types.md` 是人类可读 typed 语义，`plugin-port-invoke-types` 代码块是字段集
  **对拍投影**（9 个设置：RequestEnvelope / ResponseOk / ResponseError / ErrorShape / PortKinds /
  ErrorCode / ManifestPorts / ManifestForbidden / ForbiddenPort），由 gate 逐项比对，不另立取值域。

**职责边界核验**：本契约与 brain 契约（编排引擎↔宿主：WorkRequest / Intent / HostAPI）、bot 契约
（IM bot 插件↔宿主：四类用户交互）是三件不同的事——port-invoke 是**插件进程调宿主端口并等返回值**
的往返。两者 spec 字段集互不引用、gate 互不依赖；**未发现契约职责冲突，不需要 blocker 上报，也没有
硬造第二份 brain 契约**。

---

## 3. 门禁与反向注入读数（真跑）

| 命令 | 结果（真实读数） |
|---|---|
| `python3 tools/plugin-port-invoke-gate.py --check --root .` | 退出 0：`schemaVersion=1、5 个请求字段 / 4+4 个响应两态字段 / 6 个错误码 / 4 个高危端口；typed 文档字段集逐项一致` |
| `python3 tools/plugin-port-invoke-gate.py --self-test` | 退出 0：`56/56 条坏注入逐条判红，4 条良性输入放行（总计 60 条检查）` |
| `bash tools/plugin-port-invoke-apply.sh` | `BUILD SUCCESSFUL`（9 actionable tasks；gate + self-test + `:agent-contract:test`） |
| `./gradlew :agent-contract:test --rerun-tasks` | `BUILD SUCCESSFUL`（7 tasks executed）；测试报告 7 个 XML / **30 tests / 0 failures / 0 errors / 0 skipped**——既有测试真跑不回退 |
| `python3 tools/brain-contract-gate.py --check --root .` | 退出 0：`2 类请求 / 5 类意图 / 5 个 HostAPI…字段集逐项一致`——brain 契约不回退 |
| `python3 tools/bot-contract-gate.py --check --root .` | 退出 0：`4 类交互 / 4 个交互取值…字段集逐项一致`——bot 契约不回退 |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |

**56 条反向注入逐条必红的覆盖**：缺 spec / 缺 typed 文档 / 坏 JSON（三条整条 `--check` 入口，**全红
不 SKIP**）；schemaVersion 漂移（spec + request + 信封集合三处）；顶层多键缺键；note 丢单一源/回环/
非新 IPC 断言；transport mode/route/auth 漂移；requestEnvelope 缺字段多字段；response 缺 error 分支；
ok 非布尔域；okTrue 混入 error / okFalse 混入 result；errorShape 缺 message；portKinds 缺
high-risk-write forbidden；highRiskWrite policy 放宽；forbiddenPortNames 空；manifest field 漂移、
forbiddenFields 缺 argv/env、undeclaredPolicy 放宽；errorCodes 缺必含码/重复；timeout maxMs 非正、
positiveInteger 放宽、onExceed 放宽；callId cancelledErrorCode 野值 / idempotency 与 cancellation 放宽；
文档缺块重复块、字段集少字段多字段少码；野端口（未声明）、manifest 夹带 argv/env、manifest 声明高危
端口、request 缺 callId、timeoutMs 非正与超上限、args 非对象、response ok 非布尔、error 分支缺失、
野错误码、error 缺 message、response 缺 callId、calls 空、非 JSON 文件。

**正向钉子（4 条良性放行）**证明量具不是「见啥都红」：基线；加错误码 + 加高危端口**只改 spec + 文档**
（gate 不另立取值域）；新增只读端口**只改 manifest ports**（不碰协议、不碰 gate）；合法
request + ok + error 三件一套往返。

---

## 4. 「完整可复制」如何成立（设计目标，本层给出机制与正向钉子）

- **共享协议**：`plugin-port-invoke-spec.json` 是语言无关的单一机器真源；typed 文档是投影，gate 与
  self-test 守着它不被第二处定义。
- **每插件配置**：端口白名单只写在插件 manifest 的 `ports`。self-test 的正向钉子
  「新增只读端口只改 manifest ports」真实构造了一个 spec 从未见过的新端口 `brandNewReadOnlyPort`，
  只在 manifest 里加名字就通过往返校验——**接新插件只改 manifest ports，不改协议**在量具层已验证。
- 是否达成设计目标仍以设计 §4 第 3/4 步的真跑为准（见 §5 诚实边界）；本层只证明「机制存在且 gate
  不挡这种改法」，不声称完成可复制性端到端验收。

---

## 5. 三处同源

`:pluginPortInvokeGate` / `:pluginPortInvokeGateSelfTest` 已登记到 AGENTS.md §1 门禁清单 + §2.1 表、
README「质量门禁与验证」、`.github/workflows/ci.yml`；根 `build.gradle.kts` 通过
`apply(from = "tools/plugin-port-invoke-gate.gradle.kts")` 注册两个任务（已用 `./gradlew tasks --all`
确认任务可见）。四份清单逐字对齐，无第四处副本。

## 6. 交付可复制入口

- `tools/plugin-port-invoke-gate.py`：单一源校验器 + 量具自检（`--check` / `--self-test` / `--check-invoke`）。
- `tools/plugin-port-invoke-gate.gradle.kts`：两个 Gradle 任务。
- `tools/plugin-port-invoke-apply.sh`：一键跑门禁 + 自检 + 既有 `:agent-contract:test`（工作目录取脚本
  所在仓库根，不写死个人路径）。

## 7. 提交完整性自检

提交后逐条执行并确认（criterion 必须全部成立）：

```bash
git show --stat HEAD                       # 上述 10 个文件全部出现在本次提交
git cat-file -e HEAD:tools/plugin-port-invoke-gate.py && echo gate-py-at-HEAD
git cat-file -e HEAD:tools/plugin-port-invoke-apply.sh && echo apply-sh-at-HEAD
git cat-file -e HEAD:tools/plugin-port-invoke-gate.gradle.kts && echo gate-kts-at-HEAD
git cat-file -e HEAD:agent-contract/plugin-port-invoke-spec.json && echo spec-at-HEAD
git cat-file -e HEAD:design/runtime-evidence/p3f-port-invoke-contract.md && echo evidence-at-HEAD
git status --short                         # 工作树干净（无漏 add）
```

（前几轮曾漏 add 三次，本节是硬钉子：门禁 py 与 apply 脚本必须在 HEAD，缺一即为交付失败。）

---

## 8. 诚实边界（不夸大）

- **只做契约层**：没有实现宿主 `/v1/plugin/port-invoke` 路由，没有改 `PluginHost` /
  `PluginRegistry` / `ExternalPluginDriver`，没有写 SDK，没有开默认端口，没有下线原路径，没有合并 main。
- 设计 §4 的宿主端口注册表 + 代理面、sidecar SDK、端到端对拍、skill 沉淀都是**后续步**；本层没有
  真实 HTTP 往返、没有真机验证、没有进程外插件联调。gate 只校验 spec 结构与 typed 文档字段集对拍
  以及**合成信封**的形状，不是穷尽、不是真跑。
- **不声称解决 blocker #2 / #4 实现层**：blocker #2（状态恢复靠宿主台账）在契约层没有触碰；
  blocker #4（协程取消跨进程）这里只提供 `callId` 关联 id 与 `CANCELLED` 错误码，真正的取消链实现
  仍在后续步。blocker #1 也只完成「协议形状已定义」，宿主路由尚未实现。
- 没有引入任何第三方依赖，没有改生产 Kotlin 源码，没有新增硬编码中文到生产代码，没有放宽断言、
  没有刷基线、没有删用例、没有写死个人路径。
