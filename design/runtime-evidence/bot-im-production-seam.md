# bot→IM 桥接生产路径 · 接缝设计、去重方案与真跑证据

> 工作树 `refactor/ra-orch`（HEAD `1b6a2785`，未新建 worktree、未合并 main）。
> 用户 2026-11-24 明确授权「改生产代码接桥」（ask_user_question 选「授权改生产代码接桥」），
> 因此 agent-134 在 `bot-im-bridge-production.md` 里报的 blocker 由授权解除，采用其 §4 的
> **方案 A（新增 agentNode→壳的 bot 任务事件监听口）**。本文是动手前先写清的接缝设计，
> 实施后的真跑读数与逐条判据在 §6 起补齐。

---

## 1. 事件流（真实出口，file:line 为动手前基线）

```
examples/plugins/ping-bot/main.py  stdout NDJSON
  └─ ExternalPluginDriver.executeTask
       ExternalPluginDriver.kt:137             onEvent(parseEventLine(read.value))
       ExternalPluginDriver.kt:196-220         parseEventLine: card → DriverEvent.Card (:209)
                                                             finished → DriverEvent.Finished (:214)
                                                             error → DriverEvent.Error (:218)
  └─ ControlPlane.executePluginTask 的 driver.executeTask 回调
       ControlPlanePluginGateway.kt:420-460
         :421-448  DriverEvent → (eventType, summary, body)；Card.body = cardJson (:431)
         :449      cursor.incrementAndGet()
         :450-457  sessions.recordEvent → AgentSessionRegistry.onRecordEvent
                       → AgentEventForwarder.handleRecordEvent (DesktopExtension.kt:377)
                       → 老路径（本任务保留，不删）
         :458      onEvent(...) → HTTP /v1/plugin/task 响应 events[] (pluginDispatch :308-315)
         ★新增    :460 之后 onBotTaskEvents(convId, 本次任务 DriverEvent 序列)
                       → BotMessageBridge.project(events, convId)
                       → controller.appendMessage → 真写 relay.db
```

**承重纠正**：`liveEventSink` 是诊断文本口（`DesktopExtension.kt:103`，签名
`(sessionId, line)`，只收 thought/token delta，`:1540-1544`），**不承载 Card/Finished/Error**，
全程不碰。桥入口是上面 ★ 的任务级事件口，不是 sink。

## 2. convId 传递（动手前）

- `executePluginTask` 已有 `convId: String? = null`（`ControlPlanePluginGateway.kt:365`），
  并在 `:409-413` 写 `sessionId → convId` 台账（内存 + 落盘）。
- **缺口**：HTTP `/v1/plugin/task`（`pluginDispatch :289-341`）派单请求体没有 convId，
  `:308` 调用 `executePluginTask` 时不传 ⇒ 这一路无从知道写哪个会话。
- **改法**：`pluginDispatch` 解析请求体可选 `convId` 字段并传给 `executePluginTask`；
  其余调用点（TriggerExecutor.kt:112、DesktopExtension.kt:1484）本就有/可取 convId，
  由 `executePluginTask` 统一经 `onBotTaskEvents(convId, events)` 交给桥。
- **默认安全**：`onBotTaskEvents` 默认 no-op、`botTaskPluginIds` 默认为空集，未装配时
  `executePluginTask` 一行行为都不变。

## 3. 去重方案（双跑期只一条）

老路径 `AgentEventForwarder.handleRecordEvent` 的 IM 投影走
`formatAgentEventForChat` 白名单（`ChatCopyFormatter.kt:143-155`），白名单只含
`assistant.text / assistant.message / text / message / turn.end / user.message`。
驱动事件的 eventType（`card / finished / error / thought.delta / token.delta / tool.started / artifact`）
**全部不在白名单** ⇒ `agentChatMessageFor` 返回 null（`ChatCopyFormatter.kt:83`）⇒
老路径今天对 bot card **不写任何 IM 消息**。id 形如 `agent-ev-…`（`AgentEventForwarder.kt:253`）
只是那条分支存在时才会用到。因此「双写」不是现状，而是**未来有人把 card 加进白名单就会
悄悄出现的风险**——这正是不能靠假设、必须有测试钉住的原因。

方案（双跑、不删老路径）：
1. **桥是 bot card 的唯一写入方**：新接缝只在 `convId` 非空且 pluginId 在
   `botTaskPluginIds` 白名单里时触发；桥写通用 text（`bot-msg-<idem>`）。
2. **老路径显式让权**：`AgentEventForwarder` 加注入判据
   `botCardProjectionOwnedByBridge: () -> Boolean`（默认 `{ false }`，不影响任何既有装配）；
   DesktopExtension 在桥真正注册后返回 true。命中时老路径**仍记台账、仍保留转发器**，
   只是不再试图把 `card` 事件投影成 IM 消息，并留一条稳定原因诊断。这是最小 orchestration
   改动，带注释说明「桥双跑期接管 card 投影」。
3. **测试证明而非假设**：真跑测试同时装配桥与老转发器，断言该会话只有一条消息、
   id 前缀为 `bot-msg-`、没有任何 `agent-ev-` 行；再把白名单回退注入（测试内断言该守卫
   能区分对错）证明测试不是永远为真。

## 4. 桥的生产落点（避免循环依赖）

`BotMessageBridge` 从 `desktopApp/src/test/.../botbridge/` 提到
`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/botbridge/`。理由：依赖方向
`agent-contract ← agentNode ← orchestration ← desktopApp`、`core ← app ← orchestration`，
只有 `orchestration` 同时可见 `DriverEvent`（agentNode/契约）、`RelayController`/`MessageUi`
（app）与 `AgentSenderId`（core），且桌面壳在这里装配。放 `agentNode` 会反向依赖 app；
放 `app` 会依赖 agentNode 并破坏 `:domainComposeFreeGate` 的领域层边界。桥保持纯函数式
（输入事件 + convId + 注入的 controller，输出 Outcome），不改任何可测试性。

spec 单一真源仍为 `agent-contract/bot-contract-spec.json`：把它**原样**加入 agent-contract 的
classpath 资源打包（与 driver-specs.json 同一纪律，不改文件字节），桥从 classpath 读取，
字段集/取值域没有第二份。

## 5. 硬边界（本任务不做）

- 不下线 `AgentEventForwarder`、不动生产 decider 灰度开关、不合并 main。
- 不做 B1 编排删除；老路径所有既有测试与 4 道 shadow parity 门 + orchestratorCutoverGate 保持绿。
- 不动 6 个 agent 卡片模型、不动 bot/port-invoke/writeScope spec 内容、不碰 PluginCatalog.kt。
- 新口默认 no-op（fail-safe）；文案不硬编、颜色走主题；fail-closed 不造假绿；不放宽断言/不刷基线。

## 6. 实施清单（逐处）

| 文件 | 改动 |
|---|---|
| `agentNode/.../ControlPlane.kt` | 新增 `onBotTaskEvents(convId, events)`（默认 no-op）+ `botTaskPluginIds`（默认空集）两个注入口；未装配时派单行为逐字不变 |
| `agentNode/.../ControlPlanePluginGateway.kt` | `pluginDispatch` 解析请求体可选 `convId` 并传给 `executePluginTask`；`executePluginTask` 收齐本次任务的 `DriverEvent` 原语，任务完成后「convId 非空 ∧ pluginId 在白名单」才 `runCatching { onBotTaskEvents(...) }` |
| `agent-contract/build.gradle.kts` | `processResources` 原样打包 `bot-contract-spec.json`（与 driver-specs.json 同纪律；spec 字节零变化） |
| `orchestration/.../botbridge/BotMessageBridge.kt` | 桥从 desktopApp 测试源集**提到生产源集**；新增 `loadSpecFromClasspath()`（缺资源即失败，不用副本兜底）；投影逻辑逐字保留 |
| `orchestration/.../AgentEventForwarder.kt` | 类由 internal 改 public（供双跑测试真装配）；新增 `botCardProjectionOwnedByBridge`（默认 `{ false }`），命中时**仍记台账、仍保留转发器**，只让出 `card` 的 IM 消息投影，并留 `bot-bridge-owned-card` 诊断 |
| `orchestration/.../DesktopExtension.kt` | 装配桥（spec 从 classpath 真源读、hostNodeId 取当前运行时、botKey = `ping-bot`）；设置白名单与 listener；`detach()` 清桥引用；老转发器接上让权判据 |
| `desktopApp/.../BotImProductionSeamTest.kt` | **新增 6 个真跑测试**：走新接缝、真写 relay.db、读回、双跑只一条、反向注入逐条 fail-closed |
| `desktopApp/.../BotImBridgeE2ETest.kt` | 仅更新 import（桥换包），原 7 个测试零改动 |

**800 行预算回归与修复**：首次全量测试暴露 `ControlPlaneRouteSplitTest` 判红——新增注释把
`ControlPlane.kt` 推到 803 行、`ControlPlanePluginGateway.kt` 推到 806 行，超过 800 行硬预算。
压缩新增注释（不删判据、不放宽断言）后回到 794 / 799 行，该测试复跑转绿。**没有**拆文件绕过门禁。

## 7. 真跑读数

命令（工作树 ra-orch；`PluginCatalog.kt` 因他人未跟踪文件编译不过，每次构建临时移出并由 trap
按 sha256 原样移回，前后均为 `fede6601…3540e4`）：

```
./gradlew :desktopApp:test --tests "com.kapp.tenon.desktop.botbridge.*" --max-workers=1
```

结果：两个类共 **13 tests / 0 failures / 0 errors / 0 skipped**。生产接缝测试 6 条逐条输出：

```
[bot-seam][positive] written=bot-msg-54112fb7… sender=agent:<host>:ping-bot
[bot-seam][reverse][bad-card]        hostContractVersion mismatch: card=100 spec=1
[bot-seam][reverse][missing-fields]  response is missing spec fields: [inlineControls]
[bot-seam][reverse][reentrant]       同事件二次投接缝仍只有一条 id
[bot-seam][reverse][not-registered]  白名单收窄后接缝静默、零消息
[bot-seam][reverse][no-response]     expected exactly one card from bot task, got 0
```

**「一个事件只一条消息」的证据**（`dispatchedBotCardGoesThroughSeamAndWritesExactlyOneMessage`）：
真 python ping-bot → 真 `ExternalPluginDriver` → `executePluginTask` → `onBotTaskEvents` → 桥 →
真 SQLDelight `relay.db`；断言该会话 `thread.size == 1`、唯一消息 id 以 `bot-msg-` 开头、
**没有任何 `agent-ev-` 行**，同时断言老转发器的 `recentLines()` 含 `bot-bridge-owned-card`
（证明老路径真跑过并让权，而不是「没装配」造成的空集假绿）。

**反向验证（AGENTS §4）**：临时把生产 `executePluginTask` 里的 `runCatching { onBotTaskEvents(...) }`
整段注释掉，正向测试立刻在 `BotImProductionSeamTest.kt:171` 判红；恢复后两个文件 sha256 与改前
逐字一致（`ControlPlanePluginGateway.kt` = `3d6f8dc7…bd58a880c00`）。这条测试确实在测接缝。

## 8. 不回退对照

全量八模块测试重跑后，剩余失败**逐条在干净 main checkout（同 HEAD 1b6a2785）复现**，与本次改动无关：

| 失败 | main checkout 对照 |
|---|---|
| `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` | 同失败（本机 agy 登录态） |
| `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` | 同失败（既有源码守卫对行号敏感） |
| `HealSteeringWiringGuardTest.supersededCardHintIsLocalizedInBothLocales` | 同失败（既有中文词条缺失） |
| `:core` 的 luciola native 相关 transport 测试 | main checkout 全量跑同样失败，且每次失败集合不同（原生库未配置 `TENON_LUCIOLA_NATIVE` 的环境性波动）；两组 core 源码逐字相同，本次零改动 |

门禁链：`botShadowParityGate` / `ticketShadowParityGate` / `autoMergeShadowParityGate` /
`questShadowParityGate`（含四套 SelfTest）全部 PASS，`orchestratorCutoverGate` + SelfTest PASS；
`plugin*`/`bot*`/`brain*` 契约门、`receivePersistenceGate`、`topicWireGate`、`entitySpecParityGate`
等全过。`designSpecDrift` 与 `designStateSlotGate` 两条**在干净 main checkout 同样判红**（既有 UI 设计债），
本次未改任何 UI / 设计 token，未刷基线。`tools/unused-imports.py --check` 与
`tools/check-design-palette.py --css-vars` 均 OK。

## 9. 诚实边界

- **触发不是完整 @bot UI**：本批次只在最小 `message` 交互上接线（与既有 ping-bot 契约 spike 同口径），
  command / callback / proactive 与真正群内 @bot 入口不在本批次；`BOT_TASK_PLUGIN_ID` 目前单点登记 ping-bot。
- **B1 编排删除未做**：`AgentEventForwarder` 完整保留、台账照记，只在桥注册后让出 card 的消息投影；
  生产 decider 灰度开关未动、未合并 main。
- **不是真机、不是穷尽**：真 python 插件 + 真 SQLDelight relay.db 的 JVM 真跑，不是手机/桌面真机；
  桥写的是本地 IM Store（与老路径 card 事件一样不产生群帧），跨设备可见性未在本批次改变或验证。
- **PluginCatalog.kt / 6 个卡片模型 / 三份 spec 零改动**：sha256 前后一致；PluginCatalog.kt 仍是他人未跟踪文件。

## 10. 可复用方法（可沉淀为 skill）

把「进程外插件的事件 → IM 消息」接进生产路径时，按这个顺序做，能绕开本仓最贵的静默丢失：

1. **先证伪承重接缝**：grep 目标 sink 的**全部 emit 点**与载荷类型，确认它真承载任务级事件；
   只收诊断文本的口（如 `liveEventSink`）不能当桥入口。写清 file:line 再动手。
2. **事件口与白名单双闸门**：注入 listener 默认 no-op，再配 pluginId 白名单（默认空集）。
   两者缺一不可——没有会话键就不知道写哪，白名单空就不投；回调异常在执行点兜住，
   投影失败绝不改写任务结果。
3. **convId 从派单点补齐**：沿「HTTP 请求体 → executeXxx 形参 → listener 形参 → 写入 MessageUi.peerId」
   逐段传；每段都断言读回值，别靠默认值猜。
4. **去重靠「唯一写入方」而不是同 id**：先查老路径对该 eventType 是否真的写消息（看格式化白名单，
   不要看 msgId 常量就下结论）。让老路径显式让权并留诊断，用测试断言「只有一条 + 前缀是桥的 +
   老路径前缀为零 + 老路径诊断存在」四件事同时成立。
5. **spec 单一真源走 classpath**：把 spec 原样加进契约模块的 processResources，运行时读取，
   缺资源即失败；绝不内置第二份字段集/版本常量。
6. **反向验证钉死接缝**：临时删掉生产里的 listener 调用，正向测试必须变红；恢复后 sha256 对拍。
7. **基线对照判「不回退」**：全量测试的红项逐条拿到干净 checkout 复现，不能把既有环境性波动
   误认成自己的回归，也不能用它掩盖自己的回归（第 6 步的两文件 sha 对拍是分界线）。
8. **临时移出他人未跟踪文件要带 trap**：编译前 sha256 + `mv`，退出 trap 原样移回 + sha256 再比，
   任何一步失败都不许把别人的文件留在被移动状态。
