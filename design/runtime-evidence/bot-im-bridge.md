# bot 插件输出 → IM 消息流投影桥 · 真跑证据

> 工作树 `refactor/ra-orch`（起点 HEAD `f48c4acb`；复用 ra-orch，未新建 worktree、未合并 main、
> 未下线原路径、未开生产开关）。任务：让一个简单 bot（ping-bot）经 `/v1/plugin/task` 派单产出
> 的结果，作为**一条普通 IM 消息**出现在会话里（bot 是群成员身份、走通用消息通道，不是 agent
> 专用卡片）。这是插件地基被产品消费的最小验证，也是后续安全移除编排（B1）的前置。

---

## 1. 可行性 + 接缝设计（逐处 file:line）

| 环节 | 真实接缝 | 佐证 |
|---|---|---|
| 谁触发 | **最小可判定触发：宿主给 ping-bot 发一条 `message` 交互**，经 `/v1/plugin/task` 派单。路由唯一入口在 `ControlPlanePluginGateway.kt` 的 `pluginDispatch`，`prompt` 从请求体取后交给 `executePluginTask` → `driver.executeTask`。不做完整 @bot UI。 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlanePluginGateway.kt:284-297`、`:355-382`、`:420-421` |
| bot 输出什么 | ping-bot 把交互过契约后吐**typed bot 交互信封** as NDJSON `card`，再吐 `finished`；报错吐 `error`。字段/版本/幂等键全部运行时从 spec 单源读。 | `examples/plugins/ping-bot/main.py:282-351`（`:307` build_response、`:326-332` envelope+card、`:336-343` error/finished）；`agent-contract/bot-contract-spec.json:15-44`、`:63-77` |
| 插件事件到 driver event | 生产 `ExternalPluginDriver.parseEventLine` 把一行 NDJSON 翻成 `DriverEvent`：`card → DriverEvent.Card(cardJson)`、`finished → Finished`、`error → Error`。**现状只进台账，不进 IM 消息流** —— 这正是要补的缺口。 | `agentNode/.../drivers/ExternalPluginDriver.kt:196-221`（`:209-213` card、`:214-218` finished/error）；`ControlPlanePluginGateway.kt:431`、`:449-458`（card 只做 `sessions.recordEvent` + `onEvent`） |
| 映射成通用消息 | `BotMessageBridge`（测试装配）接收 `DriverEvent`，只投影**一条成功的 `message` 交互的 `response.text`** 成 `MessageUi` 纯文本行；字段集/取值域从 spec 真源读，不另立第二份枚举。`card=null`、`agentSessionId=null`。 | `desktopApp/src/test/.../botbridge/BotMessageBridge.kt`（`project()` / `projectCard()` / `write()`） |
| 写入哪个会话 | `MessageUi.peerId = conversationId`（Tenon 会话键；bot 以群成员身份出现时用 `group:<id>`），与真人消息共用同一张会话表、同一条写路径。 | `app/.../model/MessageUi.kt:253-289`；`app/.../RelayControllerOps.kt:40-73` |
| 消息写入口 | `RelayController.appendMessage(msg, incoming=true)`（public）→ `handleAppendMessage`：按 `at` 插进 `core.threads[peerId]`，再 `handlePersistThreads()` → `messageStore.save(snapshot)`。空正文不进流（`hasRenderableContent`）。 | `app/.../RelayController.kt:913`；`app/.../RelayControllerOps.kt:40-73`、`:145-157` |
| 真 IM 消息 Store | JVM 上 `createMessageStore(platform)` = SQLDelight `relay.db`（不是内存替身）；本轮测试用它真落盘、真读回。 | `app/.../MessageStore.kt:67-78`、`:645`；`app/src/jvmMain/.../MessageStore.jvm.kt:48-52` |
| senderId 单一源 | `AgentSenderId.of(hostNodeId, botKey, botKey)` → `agent:<host>:<botKey>`；与 `agentSenderIdFor` 是**同一份 core 实现**（后者只是委托），不是第二种 `"agent:" + key` 拼接。 | `core/.../AgentSenderId.kt:35-73`；`orchestration/.../ChatCopyFormatter.kt:123-127`；`app/.../SenderIdentity.kt:218-230` |
| 桌面壳是唯一能看见两端的层 | desktopApp 同时依赖 `:agentNode`（控制面/PluginHost）与 `:composeApp`（`api(project(":app"))` ⇒ domain 消息 Store）；Main 已经 `createMessageStore(platform)`。移动端 composeApp 不依赖 agentNode、无生产 HTTP 客户端、无本地控制面 ⇒ 读不到插件列表，不能造假 UI。 | `desktopApp/build.gradle.kts`（`implementation(project(":agentNode"))` / `:composeApp`）；`composeApp/build.gradle.kts:62`；`desktopApp/src/main/.../Main.kt:109` |

**结论：现有架构下可以真跑。** 不需要改生产 decider、不需要新 IPC、不需要动协议白名单：
bot 的回复本来就是一段 `text`，通用 `msg` 文本消息本来就支持 `senderId` 归属，桌面壳本来就
同时握着控制面与消息 Store。缺的只是**那一段投影与一次真跑钉子**，本轮补的就是它。

---

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `desktopApp/src/test/.../botbridge/BotMessageBridge.kt`（新） | 最小投影桥：spec 驱动的 fail-closed 校验 + bot 身份 senderId + 走 `appendMessage` 写通用 text 消息。**只在测试源集，零生产调用点。** |
| `desktopApp/src/test/.../botbridge/BotImBridgeE2ETest.kt`（新） | 7 条真跑测试：1 正向 + 5 反向注入 + 1 超时；真 PluginHost → ping-bot → Store 读回。 |
| 本文（新） | 真跑读数、诚实边界、B1 前置意义。 |

未改：bot/port-invoke/writeScope 契约 spec、orchestration 生产代码、编排主体、那 6 个 agent
卡片模型、任何生产开关、main。未碰未跟踪的 `PluginCatalog.kt`（编译期临时移出，结束按
sha256 原样移回）。

---

## 3. 端到端正向读数（真 python 插件，不是 replay）

`./gradlew :desktopApp:test --tests '...BotImBridgeE2ETest'` → **7 tests / 0 failed / 0 errors / 0 skipped**。

链路逐段都被断言到（不是合成输入塞给断言）：

1. 插件由**生产 `PluginHost` spawner** 拉起（`TENON_CONTROL_URL` / `TENON_PLUGIN_TOKEN` 由宿主注入）；
2. 宿主经 `/v1/plugin/task` 把一条 `message` 交互派给 ping-bot（只作为测试触发，路由行为未改）；
3. 插件按 bot 契约吐 `card` + `finished` 事件，经 NDJSON 通道回宿主；
4. 测试把真事件映射成 `DriverEvent`（镜像 `ExternalPluginDriver.parseEventLine` 的 card/error/finished 翻译）；
5. `BotMessageBridge` 校验后落成 `MessageUi` 纯文本；
6. `RelayController.appendMessage(incoming=true)` 真写进 JVM 的 SQLDelight `relay.db`；
7. 从 `messageStore.load()` **读回**逐字段断言。

正向测试原文读数（system-out）：

```
[bot-im][positive] stored=bot-msg-d6b3fabb472d1c8c9ddd655ff2c1ec1cef4ad438106b99cf70055dbfe4e810c5 \
  sender=agent:410b4d44-6205-4ac5-b0f7-1f34baa6cc36:ping-bot text=echo hello from the bridge
```

逐字段断言：消息 id 来源幂等键（稳定、可去重）、`peerId == conversationId`、
`senderId == agent:<hostNodeId>:ping-bot`、`text == "echo hello from the bridge"`、
`mine == false`、`card == null`、`agentSessionId == null`（**通用文本消息，不复用 agent 专用卡片**）。

**反向验证（AGENTS §4）**：把桥里 `hostContractVersion` 校验临时删掉，重跑
`versionMismatchCardWritesNothing` → **`1 test completed, 1 failed`**；恢复桥文件
（sha256 `5741ce30…d37e6` 校验一致）后重跑 → 7/7 绿。证明反向注入真的量到了桥的判据，
不是摆设。临时改动已还原，桥文件与提交版逐字节一致。

---

## 4. 反向注入逐条 fail-closed（真跑读数）

| 场景 | 触发 | 真跑拒绝原因（system-out 原文） | 断言 |
|---|---|---|---|
| 插件报错 | 宿主发字段集不符的交互，插件按契约报 `error`、不吐 card | `plugin reported error: bot contract refused task: bot interaction field set mismatch: ['interactionId', 'text', 'type']` | `pluginErrorEventWritesNothing` |
| 交互类型域外 | `TENON_BOT_FAULT=wild-type` | `wild interaction type: bogus` | `wildInteractionTypeCardWritesNothing` |
| 版本不符 | `TENON_BOT_FAULT=version-mismatch` | `hostContractVersion mismatch: card=100 spec=1` | `versionMismatchCardWritesNothing` |
| response 缺字段 | `TENON_BOT_FAULT=missing-field` | `response is missing spec fields: [inlineControls]` | `missingSpecFieldCardWritesNothing` |
| 缺幂等载荷 | `TENON_BOT_FAULT=idem-missing-component` | `card has no payload (idempotency key component missing)` | `missingIdempotencyPayloadCardWritesNothing` |
| 预算内无响应 | 调桥的超时入口 | `bot task produced no response within 60000ms` | `taskTimeoutWritesNothing` |

每条都断言 `Outcome.Rejected`（带原因）**且 Store 里该会话没有任何消息**（`assertNothingStored`
给 400ms 异步落盘窗口后查库）—— 不写脏消息、不伪造成功。

---

## 5. 门禁 / 既有测试真跑读数

| 命令 | 结果 |
|---|---|
| `./gradlew :desktopApp:test --tests '...BotImBridgeE2ETest'` | 7 / 0 / 0 / 0 |
| `./gradlew :desktopApp:test` | 396 tests / 1 failed：`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（源码守卫的变异敏感性自测，`desktopApp/build.gradle.kts` 一行，与本轮无关）。**在干净的同 HEAD 主工作树单跑同样红**（`5 tests / 1 failed`）—— pre-existing，未放宽断言、未改该用例。 |
| `./gradlew :agentNode:test` | 846 tests / 1 failed / 1 skipped：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（本机装了 agy，用例假设未装）与 p3f 证据同一读数 —— pre-existing 环境依赖红，非本轮回退。 |
| `./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate :botContractGate :botContractGateSelfTest :pluginPortInvokeGate :pluginPortInvokeGateSelfTest :platformBoundaryGate :platformBoundaryGateSelfTest :domainComposeFreeGate :commonJvmApiGate --continue` | `BUILD SUCCESSFUL`（13/13 绿） |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |
| `python3 tools/check-design-palette.py --css-vars` | 原型 + 桌面 Web UI CSS 变量/色值均通过 |

> 编译期：`app/.../PluginCatalog.kt` 是未跟踪的他人文件、当前内容编译不过。按任务约束**没有
> 修改它**：每次 gradle 前后临时移出并 sha256 校验原样移回（`fede6601…3540e4`），工作树最终
> 状态里它仍是未跟踪、字节不变。

---

## 6. 诚实边界（不夸大）

- **测试装配，未接生产**：`BotMessageBridge` 只在 `desktopApp` 测试源集，零生产调用点。
  没有把投影桥接进 `/v1/plugin/task` 的返回流、没有开生产开关、没有下线原卡片路径、
  没有合并 main。把它提升成生产组件（含生产任务流接线）是后续 B1 的事。
- **触发方式最小**：只做「宿主给 bot 发一条 `message` 交互」这一条；`command` / `callback`
  / `proactive` 三类交互的 IM 投影**没有实现**，桥对它们明确 `Rejected`（不冒充消息写进会话）。
  完整 @bot UI / 斜杠命令入口未做。
- **通用消息形态**：bot 的回复落成纯 `MessageUi.text`（无 `card` / 无 `agentSessionId`），
  走的是普通人文本消息同一张 messages 表。那 6 个 agent 卡片模型是 Batch A1 的 IM 渲染底座，
  本轮一个字没动，也没有把它们复用成 bot 的载体。
- **移动端无控制面**：`composeApp` 不依赖 `agentNode`、无生产 HTTP 客户端、移动端读不到本地
  控制面（读不到插件列表）。本轮**没有**在移动端造假 UI 或假插件列表；桥放在能看见两端的
  桌面壳测试装配里。移动端是否/何时展示 bot 消息属产品决策，不在本轮范围。
- **超时读数是桥 seams，不是真跑满预算**：`taskTimeoutWritesNothing` 调桥的独立超时入口，
  没有真跑满宿主 IPC 硬上限（那是观测预算，跑满只会让测试慢且易抖）。真实 IPC 超时仍靠
  现有 `ExternalPluginDriver` 的 `IPC_TIMEOUT_MS` 兜底，本轮未改它。
- **不是真机、不是穷尽**：往返都在测试 JVM 的回环 HTTP + 真 python 子进程之间，没有真机
  验证；反向是选定子集（6 条），不是穷举。未引入第三方依赖、未新增硬编码中文到生产源码
  （新增中文只在测试断言与本文）、文案未硬编进 UI（无新增 UI 文本）、未改颜色/主题、
  未放宽断言、未刷基线、未删用例、未写死个人路径。

---

## 7. 提交完整性自检（在 HEAD 上执行）

```bash
git show --stat HEAD                                   # 本轮改动文件全部出现在提交
git cat-file -e HEAD:tools/bot-contract-apply.sh && echo bot-apply-sh-at-HEAD
git cat-file -e HEAD:tools/bot-contract-gate.py  && echo bot-gate-py-at-HEAD
git cat-file -e HEAD:tools/plugin-port-invoke-apply.sh && echo port-apply-sh-at-HEAD
git cat-file -e HEAD:tools/plugin-port-invoke-gate.py  && echo port-gate-py-at-HEAD
git cat-file -e HEAD:desktopApp/src/test/kotlin/com/kapp/tenon/desktop/botbridge/BotMessageBridge.kt && echo bridge-at-HEAD
git cat-file -e HEAD:desktopApp/src/test/kotlin/com/kapp/tenon/desktop/botbridge/BotImBridgeE2ETest.kt && echo e2e-at-HEAD
git cat-file -e HEAD:design/runtime-evidence/bot-im-bridge.md && echo evidence-at-HEAD
git status --short                                     # 只剩未跟踪的 PluginCatalog.kt（他人文件）
shasum -a 256 app/src/commonMain/kotlin/com/kapp/tenon/domain/PluginCatalog.kt  # fede6601…3540e4 原样
```

> apply 脚本与 gate py 是前几轮已入库文件，本轮不改，但提交后仍要在 HEAD 上确认它们仍在
> （沿用「漏 add 三次」的硬钉子）。6 个 agent 卡片模型未动：`git diff HEAD~N -- <那六个文件>` 为空。
