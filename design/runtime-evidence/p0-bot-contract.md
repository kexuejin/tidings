# P0 通用 bot 契约 · 单一源 + 真跑证据 · 2026-11-23

> worktree `refactor/ra-orch` @ `d375a00a`（复用 ra-orch 工作树，未新建 worktree）。
> 任务：Plugin-First IM 愿景 P0 第一刀——定义**语言无关通用 bot 契约**，bot 不限于 agent bot，
> 要像 Telegram bot 一样有命令 / 消息 / 回调 / 内联交互形态。这是全新契约增量，
> **不动 orchestration / brain 契约 / 现有插件 / IM 核心协议帧**。

---

## 1. 上游调研结论与判断（USER.md 硬纪律：先调研再动手）

按 `USER.md` 的上游纪律，用 klibs.io MCP 查了候选库，结论固化为 spec 的
`lineage` 字段（运行期不依赖外部库或网络）：

| 坐标 | 版本 | 形态 |
|---|---|---|
| `eu.vendeli:telegram-bot` | 9.8.0 | KMP；command / input / callback 交互模型 |
| `love.forte:simbot` | 3.3.0 | 事件调度框架 |

**判断（不是同一问题）**：这两者是**平台连接器**——解决「怎么连 Telegram / KOOK 服务器、
怎么收平台事件」。本契约解决的是「IM 内**进程外插件 ↔ 宿主**怎么交互」——承载在已有的
`/v1/plugin/task` NDJSON 通道上，双向 typed 信封，宿主是唯一投递与落库者。前者连外部平台，
后者是宿主内部插件接口，**不是同一个问题**，因此：

- **借鉴**：command handler / callback query / inline 按钮的**交互形态抽象**（四类交互、
  callbackData 不透明回送、控件携带数据）；
- **不引入**：不引入两者任何运行时、不依赖外部平台库、不连任何外部服务器；
- spec 的 `note` / `lineage.judgment`、typed 文档 §8、gate 自检都把这条判断钉住
  （`lineage.judgment` 必须含「不是同一问题」，否则 gate 红）。

与 brain 契约的职责边界：brain 是**编排引擎 ↔ 宿主**（WorkRequest / Intent / HostAPI），
bot 是 **IM bot 插件 ↔ 宿主**（command / message / callback / proactive）；两份 spec 并存、
字段集互不引用、gate 互不依赖。没有发现 intent 重叠；`/v1/plugin/task` 已能承载 callback
（见 §4 真跑），无需 blocker。

## 2. 契约设计（单一真源）

- 机器真源 `agent-contract/bot-contract-spec.json`：`schemaVersion` / `ownership` /
  `hostContractVersion` / `versionCompatibility` / `interactionTypes` / `domains` /
  `callbackCorrelation` / `botManifest` / `idempotencyKey` / `delivery` / `lineage`。
- 四类交互各钉 `request` / `response` 字段集与方向：
  - `command`（host→plugin）：`/ping` 去斜杠的 `command` + `args` 字符串数组；
  - `message`（双向）：普通文本/事件的收发；
  - `callback`（host→plugin）：`callbackId` + 不透明 `callbackData`（宿主只搬运不解释）；
  - `proactive`（plugin→host）：主动推送，宿主只投递并回 `deliveredTo`。
- 取值域唯一来源在 `domains`：`interactionType` **恰好等于**四类 id、`direction` /
  `responseStatus` / `inlineControlKind` 封闭集合。gate 校验「键对、值不在域里」整条判红——
  与本仓「取值域白名单漏一个在用值」的血泪教训同构，避免第 7 种静默丢失。
- `botManifest` 只许 `key` / `hostContractVersion` / `capabilities`；夹带
  `socket` / `token` / `sessionStore` / `protocolFrame` / `credential` 即红（第二处定义宿主事实）。
- 幂等键 `sha256(interactionId + type + conversationId + payload)`（四成分），
  `delivery.ackRequired=true`，超时 `REJECT_AND_ALERT` fail-closed。
- `bot-contract-types.md` 是人类可读 typed 语义，`bot-contract-types` 代码块是字段集**对拍投影**，
  由 gate 逐项比对；不另立取值域。

这里的 `payload` 是 IDE 信封顶层的插件附带规范化 JSON，仅参与幂等键；四个交互 request
字段集本身都不含 `payload`（已写入 typed 文档 §6 与 example README）。

## 3. 门禁与反向注入读数

| 命令 | 结果（真实读数） |
|---|---|
| `python3 tools/bot-contract-gate.py --check --root .` | 退出 0：`hostContractVersion=1、4 类交互 / 4 个交互取值 / 3 个 manifest 字段 / 4 个幂等键成分；typed 文档字段集逐项一致` |
| `python3 tools/bot-contract-gate.py --self-test` | 退出 0：`50/50 条坏注入逐条判红，4 条良性输入放行（总计 54 条检查）` |
| `./gradlew :botContractGate :botContractGateSelfTest` | `BUILD SUCCESSFUL`（2 actionable tasks） |
| `./gradlew :brainContractGate :brainContractGateSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest` | `BUILD SUCCESSFUL`，brain `38/38` 注入逐条红——**brain 契约与插件门禁不回退** |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |

反向注入逐条必红的覆盖（50 条）：`schemaVersion` 不符 / 顶层多键缺键 / note 未声明单一源 /
`hostContractVersion` 缺失或非正 / 版本兼容放宽 / 交互类型空 / 重复 id / 缺 P0 交互 /
request/response 缺字段 / direction 域外 / 交互域漏值 / 控件域空 / 状态域缺值 /
callback dataField 野值 / manifest 夹带宿主字段 / 幂等键公式漏成分 / hash 与公式不符 /
ackRequired 放宽 / onTimeout 域外 / lineage 缺失或未写明判断 / 文档缺块重复块字段漂移 /
野交互类型 / 插件 request/response 缺字段多字段 / status 域外 / 控件 kind 域外 /
按钮缺 callbackData / 版本不匹配或缺失 / 幂等键缺 payload 或被篡改 / schema 不符 /
空输出 / 非 JSON 行。`expect_check_bad` 另钉 **缺 spec / 缺文档 / 坏 JSON 全红，不 SKIP**。

## 4. 示例 bot 端到端真跑（`command → pong → inline → callback`）

`examples/plugins/ping-bot/`（Python，零第三方依赖）：`bot-manifest.json` 用 `ref:` 指针声明
`hostContractVersion`，`capabilities = ["command","callback"]`（落在 `domains.interactionType`
内）；响应字段从 spec 字段集逐项取值，未知字段 fail-closed。

真跑通路（与 brain spike 同构，零生产改动）：

```
PingBotContractSpikeTest（agentNode）→ PluginHost spawner 拉起真 python 插件
  → POST /v1/plugin/task {pluginId:"ping-bot", prompt:<bot interaction JSON>}
  → 生产 ExternalPluginDriver → POST /task/execute → NDJSON card 事件
  → DriverEvent.Card → 宿主会话台账（card body 原样 JSON）
  → bot-contract-gate --check-events <台账 card bodies>  ← 用 spec 校验过了通道的字节
```

`./gradlew :agentNode:test --tests '*PingBotContractSpikeTest' --tests '*BrainContractEngineSpikeTest'`
= `BUILD SUCCESSFUL`；`PingBotContractSpikeTest` **8 tests / 0 skipped / 0 failures**。
真实事件读数（台账 card body 原样）：

- command：`/ping`（带 `args:["x"]`）→ `text:"pong x"` + `inlineControls:[{kind:"button",
  label:"Say hi", callbackData:"ping:hi"}]`，`schema="bot-interaction-envelope"`、
  `hostContractVersion=1`、幂等键 64 位 hex；
- 从上游按钮**实际取出** `callbackData="ping:hi"` 组成 callback interaction（带 `callbackId`）
  再走一次 `/v1/plugin/task` → `text:"callback ping:hi"`；
- 两张卡的 `body` 与台账 card 逐字节相等（证明过驱动 NDJSON 通道，不是合成输入喂 gate）；
- `bot-contract-gate --check-events` 退出 0：`2 个 typed 交互信封字段集 / 取值域 /
  hostContractVersion / 幂等键四成分均与 spec 一致`；
- 6 条端到端反向注入逐条被 gate 拒：`wild-type`（野交互类型）、`missing-field`（字段集不一致）、
  `version-mismatch`（版本不匹配）、`idem-missing-component`（幂等键缺 payload）、
  `control-kind-wild`（控件 kind 域外）、`button-no-data`（按钮缺 callbackData）；
- manifest 字面量错版本 → 插件握手期打印 `REFUSING TO INSTALL: hostContractVersion
  mismatch: manifest=99 spec=1`，`/v1/plugin/task` 返回 404/502，不接单。

全量 `:agentNode:test`（805 tests）出现 **1 条与本增量无关的环境依赖失败**：
`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` 期望 `UNKNOWN`、
实得 `AUTHENTICATED`——该用例假设机器上没装 `agy`，而本机 `~/.local/bin/agy` 已安装且已认证；
单独重跑同一用例同样失败，且本增量未触碰该测试或 `drivers/` 任何文件（详见 §5 边界）。

## 5. 三处同源与提交完整性

- `AGENTS.md` §1 门禁清单 + §2.1 表、`README.md`「质量门禁与验证」、
  `.github/workflows/ci.yml` 三处均登记 **`:botContractGate` + `:botContractGateSelfTest`**
  （gate 名三处完全一致）；`build.gradle.kts` 通过
  `apply(from = "tools/bot-contract-gate.gradle.kts")` 注册两个任务。
- 一键验证入口 `tools/bot-contract-apply.sh`（工作目录取脚本所在仓库根，不写死个人路径）：
  依次跑 `:botContractGate :botContractGateSelfTest` 与 `:agentNode:test --tests
  '*PingBotContractSpikeTest'`；真实执行 `BUILD SUCCESSFUL` 两次，门禁读数同上。
- **`-PbotContract.requireArtifact=true` 不适用**：`botContractGate` 的输入是 spec + typed 文档，
  两者是版本库常驻文件，**缺 = 红（不是 SKIP）**，没有「可选快照」这种工件；
  与读可选快照、需要 `requireArtifact` 升级为 FAIL 的 `botShadowParityGate` 不同。
  因此 ci 未加该 flag，非遗漏。
- 提交前自检：`git ls-files` 中 gate 脚本 `tools/bot-contract-gate.py`、
  `tools/bot-contract-gate.gradle.kts`、spec/doc、示例插件与测试必须在 HEAD
  （前几轮有漏 `git add` 的教训，逐条核对而非假设）。

## 6. 诚实边界

- **不是 Telegram / KOOK 平台 Bot API**：只借交互形态，不连外部平台、不依赖平台库。
- **真机未验**：本证据是 JVM 控制面 + 真 python 插件进程的回环，内联按钮的原生渲染、
  真机点击链路、正式切换均未做；宿主驱动只搬运并存储信封，**不解释交互类型**。
- **不是穷尽**：gate 证明「spec 结构与取值域自洽 + typed 文档对拍 + 过通道的字节合规」，
  不证明宿主已实现四类交互的全部产品语义（如 proactive 的实际投递策略、`message`
  的事件变体）；这些属后续刀次。
- `proactive` / `message` 在 spec 与 gate 中有完整字段集和正向钉子，但本刀示例 bot
  只真跑 `command` + `callback`（P0 最小可判定范围）；其余两类由 gate 的合法信封正向注入覆盖。
- 全量 `agentNode:test` 的 `AgyAuthProbeTest` 单条失败是**本机装有已认证 `agy`** 的环境依赖，
  与本增量无关，未放宽或删除该用例；在干净 CI（无 `agy`）上按预期通过。
- 未新增硬编码中文到生产源码（新增的 Kotlin 仅测试源码，JSON/文档是契约真源，
  与既有 brain 契约同口径）。
