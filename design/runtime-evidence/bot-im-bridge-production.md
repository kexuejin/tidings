# bot→IM 桥接「生产接线」· 可行性核实与 BLOCKER 证据

> 工作树 `refactor/ra-orch`（HEAD `1b6a2785`，未新建 worktree、未合并 main、未改任何代码）。
> 任务目标：把测试装配真跑通的 `BotMessageBridge` 接进生产任务流，经 `Main.kt` 的
> `liveEventSink` 把 bot 输出投影成通用 IM 消息，作为安全移除编排（B1）的前置。
>
> **结论：BLOCKER —— 指定的承重接缝 `liveEventSink` 根本不承载 bot 事件，不能当桥入口。**
> 按任务的 escape clause（「若发现 liveEventSink 的签名根本不承载 bot 事件……如实报 blocker
> 并列：bot 事件真正从哪个口出、该接在哪——不硬把一个不匹配的 sink 当桥」），本轮**不做**
> 生产接线、不造假的"生产路径测试"、不改 `Main.kt`、不提升桥到生产源集。下文给出逐处
> file:line 佐证、真实接缝地图与需要人决策的接线方案。

---

## 1. 可行性核实（逐处 file:line）

### 1.1 `liveEventSink` 的签名：两个参数都不是事件对象

- 定义：`orchestration/.../DesktopExtension.kt:103`
  `private val liveEventSink: ((sessionId: String, line: String) -> Unit)? = null`
  —— 两个参数是 **(sessionId: String, line: String)**，即「会话 id + 一行诊断文本」。
  KDoc（:96-102）明写它是「agent 实时输出的**诊断落点**（桌面 Inspector 的环形缓冲）」，
  null = 静默无诊断、**不影响业务**。它是日志口，不是事件总线。
- 装配：`desktopApp/.../Main.kt:130` `liveEventSink = { _, _ -> Unit }`（Batch A1 的显式 no-op）。
- 唯一调用点：`orchestration/.../DesktopExtension.kt:1540-1544`
  ```kotlin
  scope.launch { created.liveAgentEvents.collect { event ->
      liveEventSink?.invoke(event.sessionId, event.body ?: "")
  } }
  ```

### 1.2 它实际收到什么：只有 thought/token 诊断增量，**没有 card/finished/error**

`liveAgentEvents` 的**全部** emit 点（全仓 grep，仅 4 处，都在 agentNode）：

| emit 点 | 事件类型 | 载荷 |
|---|---|---|
| `ControlPlanePluginGateway.kt:423`（executePluginTask） | `thought.delta` | `DriverEvent.ThoughtDelta.delta` |
| `ControlPlanePluginGateway.kt:427`（executePluginTask） | `token.delta` | `DriverEvent.TokenDelta.delta` |
| `ControlPlanePluginGateway.kt:609`（executeCliTask） | `thought.delta` | `delta` |
| `ControlPlanePluginGateway.kt:613`（executeCliTask） | `token.delta` | `delta` |

`LiveAgentEvent` 定义（`ControlPlaneTypes.kt:89-95`）是 `(nodeId, sessionId, eventType, body, at)` 的
进程内诊断文本载荷，**不进任何协议帧**。`DriverEvent.Card` / `Finished` / `Error` 在
`executePluginTask` 的事件映射里（`ControlPlanePluginGateway.kt:431/442/444`）**从不** emit 到
`liveAgentEvents`。

**因此**：`liveEventSink` 永远只能拿到 thought/token 的增量文本。桥的输入是
`List<DriverEvent.Card/Finished/Error>`（`BotMessageBridge.project`，
`desktopApp/src/test/.../botbridge/BotMessageBridge.kt:74-88`），两者类型与语义都不匹配。
把桥接到这个 sink，等于把不匹配的口硬当桥 —— 任务明令禁止，且会产出「测试绿、真机上
bot 回复永远不进 IM」的静默丢失（AGENTS §3）。

### 1.3 bot 事件真正从哪个口出（DriverEvent 生产链路，file:line）

1. 真 python ping-bot 吐 NDJSON → `ExternalPluginDriver.executeTask` 逐行读，
   `ExternalPluginDriver.kt:137` `onEvent(parseEventLine(read.value))`。
2. `ExternalPluginDriver.kt:196-220` `parseEventLine` 翻译：
   - `card → DriverEvent.Card(cardJson)`（:209-213）
   - `finished → DriverEvent.Finished`（:214-217）
   - `error → DriverEvent.Error`（:218）
3. `ControlPlane.executePluginTask` 的 `driver.executeTask` 回调
   `ControlPlanePluginGateway.kt:420-460` 把每个 `DriverEvent` 映射成 `(eventType, summary, body)`：
   - `Card → Triple("card", null, event.cardJson)`（:431）← **card JSON 在 body**
   - `Finished → Triple("finished", finishReason, null)`（:442）
   - `Error → Triple("error", null, message)`（:444-447）
4. 随后两路分流：
   - `sessions.recordEvent(...)`（:450）→ `AgentSessionRegistry.onRecordEvent` →
     `eventForwarder.handleRecordEvent`（`DesktopExtension.kt:377`）→ **老路径 AgentEventForwarder**。
   - `onEvent(eventType, c, summary, body)`（:458）→ HTTP `/v1/plugin/task` 响应的
     `events[]`（`pluginDispatch`，`ControlPlanePluginGateway.kt:308-315`、:337）。

### 1.4 老路径 AgentEventForwarder 接的是什么（对照，未删）

- 装配：`orchestration/.../DesktopExtension.kt:218-227` `eventForwarder = AgentEventForwarder(...)`。
- 入口：`AgentEventForwarder.kt:127` `handleRecordEvent(rec: AgentSessionRegistry.EventRecord)`，
  按 `(nodeId, sessionId, cursor)` 去重（:128-133），再用 `chatMessageFor` 生成
  `MessageUi`（:224-273），id 形如 `agent-ev-<sessionId>-<cursor>`（:253），
  `controller.appendMessage(...)`（:274）。
- 它接的是**台账事件记录**（含 bot card 被记成的 `eventType="card"`），**不是**
  `DriverEvent`，也不经过 `liveEventSink`。两条 Mekanism 互不重叠：sink 是诊断文本，
  forwarder 才是 IM 投影。本轮按要求**保留未删**，做对照。

---

## 2. 为什么这是 blocker（三条硬冲突）

1. **接缝类型不匹配（决定性）**：`liveEventSink` 只承载 thought/token 文本，桥要的是
   任务级 `DriverEvent` 集合。不存在「把 bot 事件交给它」的事实路径，硬接必然是假桥。
2. **保留 AgentEventForwarder 会双写**：bot card 事件经 `sessions.recordEvent` 仍进老路径，
   产出 id 为 `agent-ev-...` 的消息；桥写的是 `bot-msg-<idem>`（`BotMessageBridge.kt:146,180`）。
   `handleAppendMessage` 只按**同一 id** 去重（`RelayControllerOps.kt:51`
   `if (thread.any { it.id == message.id }) return`），两种 id 不同 ⇒ 同一条 bot 事件在会话里
   **出现两条**，直接违反本任务「同一条 bot 事件只写一条消息」的判据。要消重必须让老路径
   对 bot card 停投 —— 那是 `orchestration` 生产代码（`AgentEventForwarder` / `DesktopExtension`），
   本轮硬约束明令「不动 orchestration 生产代码」。
3. **写入会话键无来源**：桥的 `project(events, conversationId)` 必须知道写哪个 `peerId`，
   而 `/v1/plugin/task`（`pluginDispatch`）没有 `convId` 形参，`executePluginTask` 的
   `convId` 只有部分调用点传（`ControlPlanePluginGateway.kt:365,409-413`）。HTTP 派单这一路
   没有可注入的会话键 —— 这是数据模型缺口，不是一行接线能补的。

---

## 3. 真实接缝地图（bot 事件从哪个口出、该接在哪）

```
ping-bot NDJSON stdout
  └─ ExternalPluginDriver.kt:137 parseEventLine → :196-220 DriverEvent
       └─ ControlPlane.executePluginTask lambda（ControlPlanePluginGateway.kt:420-460）
            ├─ :450 sessions.recordEvent  ──→ AgentEventForwarder（老 IM 路径，IM 底座，本轮保留）
            └─ :458 onEvent(eventType, cursor, summary, body)
                 ├─ pluginDispatch :308-315 → HTTP /v1/plugin/task 响应 events[]
                 └─ ChannelOrchestrator / AgentInvokeExecutor（orchestration，off-limits）
```

桥真正该接的位置，是**任务级**的 bot 事件出口：即 `executePluginTask` 收齐一次任务的
`DriverEvent` 序列之后、落台账之前/之后的那一点（agentNode 侧），由桌面壳注册一个 listener
拿到「(convId, 本次任务的 card/finished/error 序列)」，再交给桥投影写 IM。它与
`liveEventSink`（诊断文本口）是两件完全不同的事。

---

## 4. 需要人决策的接线方案（本轮未实施）

| 方案 | 做法 | 冲突 / 代价 |
|---|---|---|
| A. 新增 agentNode→壳的 bot 任务事件监听口 | 在 `ControlPlane`/`executePluginTask` 增加 `onBotTaskEvents(convId, events)` 注入；`Main.kt` 注册桥 | agentNode 生产代码要改；`convId` 仍需 HTTP 派单侧补形参；属**新接缝设计**，超出「把 no-op 换成桥」的范围 |
| B. 在 orchestration 的 DesktopExtension 里接 | 复用 `eventForwarder` 的 `onRecordEvent`，按 card 事件分流给桥 | 改 orchestration 生产代码（本轮硬约束禁止）；且要同时压掉老路径才不双写 |
| C. 先只做「去重口径统一」 | 让桥复用 `agent-ev-*` id 与老路径同键，靠 `appendMessage` 去重 | 桥产出的是通用 text 消息，老路径是 agent 卡片形态，同 id 会让两种形态互相覆盖；仍需改老路径 |
| D. 维持现状、B1 时一并切换 | 本轮只交付这份 blocker 证据；等 B1 统一决定编排删除与桥上行 | 符合「先接生产再删编排」的谨慎顺序，但前置条件本身要先解决上面三冲突 |

建议：先由 lead 在 A / B / D 之间裁决接缝归属与「是否允许改 orchestration / agentNode 生产代码」，
再立项实施。**在此之前不应把桥硬接到 `liveEventSink`。**

---

## 5. 本轮未做 / 未动（诚实边界）

- **没有**改 `Main.kt:130`（仍 `{ _, _ -> Unit }`）；**没有**把 `BotMessageBridge` 提升出测试源集；
  **没有**新增任何生产路径测试；桥仍是零生产调用点的测试装配。
- **没有**删改 `AgentEventForwarder` / `DesktopExtension`（orchestration 生产代码零改动）。
- **没有**动 bot/port-invoke/writeScope spec、生产 decider 灰度开关、6 个 agent 卡片模型。
- **没有**碰未跟踪的 `app/.../PluginCatalog.kt`（agent-130 的文件）—— sha256 前后一致
  `fede6601…3540e4`；本轮全程未移出/修改。
- **没有**放宽断言、刷基线、删用例；未引入依赖、未写硬编码中文到生产源码、未改颜色/主题。
- 移动端无本地控制面，本轮不涉及；桌面端也未真正接线（blocker）。不是真机、不是穷尽。

---

## 6. 状态自检（在 HEAD 上执行）

```
HEAD = 1b6a2785（refactor/ra-orch，未合并 main）
git status --short → 仅 ?? app/.../PluginCatalog.kt（他人未跟踪文件，字节未变）
tools/bot-contract-apply.sh / bot-contract-gate.py / plugin-port-invoke-apply.sh /
plugin-port-invoke-gate.py / BotMessageBridge.kt 均 git cat-file -e HEAD:<path> 存在
```

> 本证据文档是本轮唯一新增文件（如提交）。apply 脚本 / 门禁 py 是前几轮已入库文件，本轮不改，
> 仍按硬钉子在 HEAD 上确认存在。6 个 agent 卡片模型本轮零改动。
