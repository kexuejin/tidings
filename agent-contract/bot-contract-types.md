# IM bot 插件 ↔ 宿主 typed 契约语义

> 本文是通用 bot 契约的**人类可读 typed 语义真源**：讲清每类交互（command / message /
> callback / proactive）的语义与不变量。**机器可读的字段与取值只在
> [`bot-contract-spec.json`](bot-contract-spec.json) 里定义一次**，宿主与 bot 插件都从那里
> 投影，不许各自另立清单。下文 `bot-contract-types` 代码块是字段集的**对拍投影**：
> `:botContractGate` 逐项比对它与 spec 的字段集，块内字段与 spec 不一致即红。
>
> **这不是 Telegram / KOOK 的 Bot API 协议**，而是 IM 内部『插件进程↔宿主』的协议，经
> `/v1/plugin/task` 的 NDJSON 通道承载。借鉴外部框架的 command / callback / inline 交互形态，
> 但不依赖其运行时或任何平台库。语言无关：Kotlin / Python / Rust 插件都能投影这套契约。

## 1. 方向：谁发什么

| 交互 | 方向 | 触发 |
|---|---|---|
| `command` | 宿主→插件 | 用户发出斜杠命令（如 `/ping`），`command` 去掉前导斜杠，`args` 为字符串数组 |
| `message` | 双向 | 普通文本/事件消息；宿主交给插件，插件回文本 + 可选内联控件 |
| `callback` | 宿主→插件 | 用户点击内联按钮/交互控件，宿主回送 `callbackData` |
| `proactive` | 插件→宿主 | 定时/外部事件触发的主动推送，无需用户消息；宿主只投递并回执 |

四类交互恰好构成封闭的 `interactionType` 取值域；域外类型整条判红，不降级兼容。

## 2. 字段集对拍块（由 gate 校验，不是第二取值域）

```bot-contract-types
command.request: interactionId, type, command, args, conversationId, messageId, senderId, ts
command.response: interactionId, status, text, inlineControls
message.request: interactionId, type, conversationId, messageId, senderId, text, ts
message.response: interactionId, status, text, inlineControls
callback.request: interactionId, type, conversationId, callbackId, callbackData, messageId, senderId, ts
callback.response: interactionId, status, text, inlineControls
proactive.request: interactionId, type, conversationId, text, inlineControls, ts
proactive.response: interactionId, status, deliveredTo
BotManifest: key, hostContractVersion, capabilities
CallbackCorrelation: callbackId, callbackData
```

改字段：先改 spec.json，再改本块，最后跑门禁。本块多余字段或漏字段都会被
`:botContractGate` 报红；spec 里多一个交互类型而本块没跟上，同样报红。

## 3. 交互语义

- `command`：`command` 是去掉前导斜杠的命令名（`ping`），`args` 是字符串数组。插件的
  `response.text` 是回复正文，`inlineControls` 可带内联按钮；按钮的 `callbackData` 是插件
  自定义的不透明字符串。
- `message`：与 `command` 共用响应形状（文本 + 可选控件），但没有斜杠命令头；`text` 是
  用户发的正文，`messageId` / `senderId` 指向来源消息与发送者。
- `callback`：`callbackData` 是用户点击内联控件时宿主原样回送的不透明字符串，`callbackId`
  标识这次点击。宿主只搬运，不解释内容；插件据此决定回复（例如回显或改状态）。
- `proactive`：没有 `senderId` / 用户消息触发；宿主只按 `conversationId` 投递 `text`，
  回执 `deliveredTo`。插件不构造 IM 协议帧，也不自己写库。

## 4. 取值域（键对、值不在域里 = 整条判红）

- `type` ∈ spec `domains.interactionType`（恰好是四类交互的 id）；
- `status` ∈ spec `domains.responseStatus`（`ok` / `error`）；
- `inlineControls[].kind` ∈ spec `domains.inlineControlKind`（目前 `button`），按钮必须带
  `callbackData`，否则点击后无法产生 callback 关联；
- `direction` ∈ spec `domains.direction`。

这与本仓「取值域白名单漏一个在用值」的血泪教训同构：取值域只能有一份定义（spec），
编解码校验与所有消费方共同引用它。

## 5. BotManifest 与版本

`BotManifest` 只允许 `key` / `hostContractVersion` / `capabilities`：
- `key` 引用 bot 注册表；
- `hostContractVersion` 必须与 spec 相等，否则拒装（fail-closed）；
- `capabilities` 是交互类型能力集合，取值必须落在 `domains.interactionType` 内，只钉非空；
  一个 bot 可以只声明 `command` + `callback`（本仓 `examples/plugins/ping-bot` 即此例）。

manifest 夹带 `socket` / `token` / `sessionStore` / `protocolFrame` / `credential` 等宿主字段
就是第二处定义宿主事实，gate 必红。

## 6. 回调关联与幂等键

- **回调关联**：内联控件携带 `callbackData`；用户点击 → 宿主产生一条 `callback` interaction
  回送同一 `callbackData`，`callbackId` 标识这次点击。宿主不解释内容（见 spec
  `callbackCorrelation`）。
- **幂等键**：`sha256(interactionId + type + conversationId + payload)`。四成分按顺序拼接取
  sha256；gate 校验公式含全部四个必需成分，任一缺失即红。去重/写盘主体是宿主，插件不写库。

## 7. 投递与超时

宿主收到插件响应后必须回 ack；`ackRequired=true`。插件在预算内未响应 → 宿主按
`onTimeout.action = REJECT_AND_ALERT` 拒绝并告警，**不假装成功**（fail-closed）。ack 只表示
投递闭环，不代表用户已读。

## 8. 诚实边界

- 本契约只规定『IM 插件↔宿主』的 typed 信封；**不是** Telegram / KOOK 的 Bot API，也不
  负责连接任何外部平台服务器。
- 借鉴 `eu.vendeli:telegram-bot`（KMP, command/input/callback）与 `love.forte:simbot`
  （事件调度）的交互形态抽象，但**不引入其运行时、不依赖外部平台库**（调研结论见
  `design/runtime-evidence/p0-bot-contract.md`）。
- 与 brain 契约职责不重叠：brain 契约是编排引擎↔宿主（WorkRequest / Intent / HostAPI），
  bot 契约是 IM bot 插件↔宿主（四种用户交互）；两者并存、互不引用对方的字段集。
