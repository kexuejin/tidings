# 批1·app 四个 P0 静默丢失：根因、反向验证与诚实边界

> 依据：`design/runtime-evidence/IM-DEEP-REVIEW-2026-11-24B.md` §1 P0-1~4。
> 工作树：`refactor/ra-orch`（HEAD 基线 8269897e），不新建 worktree、不合并 main。
> 纪律：每条先补「能区分对错」的测试（当前 bug 下必须红），再修代码转绿，最后把代码回退到 HEAD 版本复测必须再红。

## P0-1 远程中继收件箱 100% 静默丢弃 + 游标误前推

**根因（两处叠加）**

1. `RelayControllerSettingsComponent.handleRemoteInboxItem` 从 `item.envelope` 的**顶层**读 `text`/`body`/`content`。但 agentNode 的 `ControlPlaneInboxRoutes.inbox()` 把 `Codec.encode(envelope)` 解析后的**完整 Envelope** 放进 `envelope` 键：顶层只有 `v/type/id/from/ts/payload`，正文在 `payload.text`。三个顶层键全无 ⇒ `text=""` ⇒ 早退。
2. 轮询循环在调用处理函数**之前**就把 `lastRemoteSeq` 前推到 `item.seq`。于是这条消息既没进会话，又从下一轮 `since` 窗口里消失 ⇒ 永不重取。全程无异常、无回执、无日志。

**测试怎么区分对错**（`app/src/jvmTest/.../RemoteRelayInboxSilentLossTest.kt`）

- 夹具用 `makeEnvelope` + `Codec.encode` + `Json.parseToJsonElement` 构造 agentNode 真正写出的那种 Envelope JSON。若用 `{text: "..."}` 这种假信封，判据就落在半路上——那正是本仓最贵的假绿形态。
- `aRealEnvelopeFromAgentNodeBecomesAnIncomingBubble`：断言会话里出现且仅出现一条 `mine=false`、`text` 正确、`id="remote-7"` 的消息。
- `cursorAdvancesOnlyAfterTheItemIsHandled`：成功处理后游标 = item.seq；再喂一条解析不出正文的行，断言游标**不**前推。这两条一起把「解析对了」与「游标时机对了」分开钉住。

**读数**

| 阶段 | 结果 |
|---|---|
| 加测试、未修源码（当前 bug） | 2 tests completed, 2 failed — `expected:<1> but was:<0>`（消息缺失）；`expected:<7> but was:<0>`（游标未随成功前推） |
| 修复后 | 2 tests, 0 failures |
| 源码回退到 HEAD（反向钉） | 2 tests, 2 failed — 与上表同样的两条断言 |
| 恢复修复 | 2 tests, 0 failures |

**修复**

- 用现成的 `Codec.decodeEnvelopeObject(item.envelope, Protocol.TEXT_TCP_LIMIT)` 走与线上收帧同一条入站校验，再以 `RelayController.textOf(decoded.env)` 取正文；不再另造键读取，也不保留顶层 `text`/`body`/`content` 兜底（兜底会让「解析失败」这条判据失效）。
- 游标前推移进 `handleRemoteInboxItem`，**只在成功 append 之后**发生；轮询循环不再提前推游标。失败行留在下一轮 `since` 窗口等重取。

**诚实边界**

- `Protocol.TEXT_TCP_LIMIT` 而非 UDP 预算：中继收件箱是 TCP/HTTP 路径，与队列重放一样不能拿 UDP 上限削消息。
- 同一批里若失败行排在某条成功行之前且 seq 更小，成功行仍会把游标推过去，那条失败行本轮不会被单独重试（不会 100% 丢，但不保证当轮重试）。彻底做法是逐行死信台账，超出本批范围，未做。
- 未跑真机；本批只做静态判据 + JVM 测试。

## P0-2 冒名结果帧吃掉真结果

**根因**：`RelayControllerAgentInvokeLeases.handleOnAgentInvokeResult` 先 `leases.markDone/markFailed`，
再 `if (envelope.from != lease.targetNode) return`。`AgentInvokeLeaseTable.transition` 只从 RUNNING 迁终态且不可逆，
于是任何拿着同 `invokeId` 的冒名/延迟重放帧都能先把租约翻成 done/failed（带伪 summary）；
真承接节点后报的结果因租约已终态被幂等丢弃，看板卡永不出。「没验到」被当成「已验到」。

**测试怎么区分对错**（`app/src/jvmTest/.../SpoofedInvokeResultTest.kt`）

- 用 `FakeAgentHost` + 真 `RelayControllerAgentInvokeLeases`，租约表的 `targetNode=node-b`。
- 观测点选 `leaseTable.snapshot()`（单一事实源），不是 UI 镜像：冒名帧在旧实现里翻完租约就 return，
  连 `mirrorLeases()` 都没走，读镜像会误判成「没翻」。这个观测点的选择本身就是判据的一部分。
- 冒名 `from=node-evil` 的结果帧后断言租约仍 RUNNING；再发真 `from=node-b` 的结果帧，断言 DONE 且 summary 是真值。
  旧实现在第二条上也会红（真结果被伪帧吃掉），把「没翻」与「没吃真结果」一起钉住。
- 对照组：真 from 的结果帧在两种实现下都能翻 DONE（证明夹具本身没坏）。

**读数**

| 阶段 | 结果 |
|---|---|
| 加测试、未修源码 | 2 tests, 1 failed — `expected:<running> but was:<done>` |
| 修复后 | 2 tests, 0 failures |
| 源码回退到 HEAD（反向钉） | 2 tests, 1 failed — 同一条断言 |
| 恢复修复 | 2 tests, 0 failures |

**修复**：先从 `leases.snapshot()` 按 invokeId 读到 pending 租约，验 `envelope.from == pending.targetNode`
**之后**才调 `markDone/markFailed`。终态迁移仍由原表的原子 `transition` 负责，两个真结果并发时只有一方赢。

**诚实边界**

- 校验与迁移之间不是同一个原子临界区：两端都验过 from 的真结果并发竞争时，仍由 `transition` 保证只有一个赢，
  不会把终态改回 RUNNING；这里没有引入新的竞态窗口。
- 只挡「from 不是承接节点」的帧；若承接节点自己重放旧结果，`transition` 的幂等语义挡住第二次，行为不变。
- 未跑真机。

## P0-3 启动恢复把 1:1 排队消息折成「发送失败」

**根因**：`MessageStore.toRestored` 把 `mine && Queued/Sending` 一律折 `Failed`（这句本身对：
跨进程后那个状态确实不成立）。但 `RelayControllerMessagesComponent.handleRestoreQueuedFrom`
只把 `delivery == Sent` 且 id 在 `stillQueued` 的行贴回 Queued。core 的 1:1 排队路径只发
`QUEUED`（`Messenger`），1:1 排队行在内存里**从来不是 Sent** —— Sent 只是群扇出的形态。
于是「正确的那条」被写进通用逻辑，1:1 排队消息重启后永远停在 Failed，与
`toRestored` 的 KDoc（"重启未发出的按 Queued 处理"）直接矛盾。

**测试怎么区分对错**（`app/src/jvmTest/.../QueuedRestoreSemanticsTest.kt`）

走真实恢复流水线（落盘 → 新控制器 → `handleRestoreMessages` → `handleRestoreQueuedFrom`），
core 侧用注入了假 `QueueStore` 的真 `NodeRuntime`，只钉死「哪些 msgId 还在队列里」。
- 1:1 Queued 行 + id 在 stillQueued ⇒ 必须回到 Queued（旧实现红）。
- Sending 行 + id 在 stillQueued ⇒ 也必须回到 Queued（旧实现红）。
- 孤儿 Sending + id **不在** stillQueued ⇒ 必须保持 Failed（旧实现绿，是防止修复误伤的护栏）。

**读数**

| 阶段 | 结果 |
|---|---|
| 加测试、未修源码 | 3 tests, 2 failed — 两条 `expected:<Queued> but was:<Failed>`；孤儿护栏绿 |
| 修复后 | 3 tests, 0 failures |
| 源码回退到 HEAD（反向钉） | 3 tests, 2 failed — 同一对断言 |
| 恢复修复 | 3 tests, 0 failures |
| 既有回归 | `RelayControllerOptimisticRestoreTest` / `RelayControllerSendOptimisticTest` / `MessagePersistenceTest` 全绿 |

**修复**：`handleRestoreQueuedFrom` 不再只认 Sent，改认 `Sent/Queued/Failed` 三态
（`RESTORABLE_TO_QUEUED`）：`toRestored` 折算后的 Failed 行只要 id 还在 core 队列，
就贴回 Queued。`Recalled` 与 `null` 不在集合里 —— 撤回的与本来没徽标的不会被凭空加上排队态。
不在 `stillQueued` 的行保持 Failed，孤儿 Sending 的既有正确行为不变。

**诚实边界**

- `toRestored` 本身没改：跨进程的 Sending 仍折 Failed，KDoc 承诺不破坏。
- `Failed` 是一个宽状态（也可能来自发送抛错），但「id 还在 core 队列」是更强的凭据：
  队列里有信封就说明它确实还等着，贴回 Queued 是如实而非猜。
- 改动只在恢复路径，不影响出队/ACK 的成功判定；未跑真机。

## P0-4 重发把群消息的 @ / 卡片 / 执行状态语义全丢

**根因**：`RelayControllerMessagesComponent.handleRetryMessage` 构造 core 的 `OutgoingReplay` 时
只传 `peerId/msgId/text/group*/replyTo/senderId`。core 的 `groupTextVariants` 消费
`mentions/card/agentIntent/agentState` 并把它们写回线上帧；`MessageUi` 里明明有
`mentions/card(=renderCard)/agentState/at`。结果：带 @ 的群消息发失败后点重发，
重放帧 `mentions=null` ⇒ 被点名者收不到提醒（`mentionsSelf` 恒 false）；卡片与 agentState 降级成纯文本。

**测试怎么区分对错**（`app/src/jvmTest/.../GroupReplaySemanticsTest.kt`）

- 主判据走真线：真 `NodeRuntime` + 捕获型 `DatagramTransport`（工厂把 `PeerRegistry` 交回来以登记成员端点），
  调 `controller.retryMessage(...)` 后用 `Codec.decodeTcp` 解出**实际交到传输面的那帧**，
  断言 payload.mentions == ["bob"] 且 id 仍是原 msgId。
  只断言「请求对象里有 mentions」会把判据落在半路上 —— 那是本仓反复踩的假绿形态。
- 副判据是源码守卫（剥注释后只读活代码）：`OutgoingReplay(...)` 构造块必须同时含
  `mentions =` / `card =` / `agentState =` / `createdAt =`。守卫能钉住行为测试覆盖不到的扩展键字段。

**读数**

| 阶段 | 结果 |
|---|---|
| 加测试、未修源码 | 2 tests, 2 failed — `expected:<[bob]> but was:<null>`（线上帧丢了 @）；`重放请求缺 mentions =` |
| 修复后 | 2 tests, 0 failures |
| 源码回退到 HEAD（反向钉） | 2 tests, 2 failed — 同一对断言 |
| 恢复修复 | 2 tests, 0 failures |

**修复**：`OutgoingReplay` 构造补齐 `mentions = message.mentions`、`card = message.renderCard`、
`agentState = message.agentState`、`createdAt = message.at`。`renderCard` 收口 cardPayload→card 回退，
不自行判断首帧/最新。

**诚实边界**

- `agentIntent` **没有传**：`MessageUi` 不存这个字段，内存里也拿不到，无法如实重建。
  刻意不伪造空对象冒充原意图；这是本批未覆盖的限制，需要给 MessageUi 加字段并走落盘才能补齐。
- `mentions` 在 `MessageUi` 上**刻意不持久化**（SQLDelight 映射恒空表，见其 KDoc）。
  本修复只保证「内存里的 MessageUi 重发」带上；重启后从库里读回的行没有 @ 快照，
  那条重发仍会丢 @ —— 这是存储模型问题，不是重放映射问题，本批不扩列。
- `card/agentState` 属于 attributed 扩展键：只发给声明了 `CAP_GROUP_TEXT_ATTRIBUTED` 的成员；
  这与首次发送同一门控，不是新行为。
- 未跑真机。

## 全量验证与基线红（如实标注）

| 验证项 | 读数 |
|---|---|
| `./gradlew :app:jvmTest :core:jvmTest --continue --max-workers=1` | app 1330 tests / 1 failed；core 1130 tests / 10 failed / 34 skipped |
| app 唯一红：`OfflinePatchBundleTest` | `等了 30000ms 仍未发生：B 收到 patch.diff 并传完` —— 单跑该用例 **BUILD SUCCESSFUL**，是全量串行下的已知时序抖动，与四条修复无关 |
| core 十红 | `DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6，全部是 `UnsatisfiedLinkError: libluciola_uniffi.dylib` / `NoClassDefFoundError: UniffiLib` —— 本机缺 luciola 原生库的既有基线红，不是本次引入 |
| Gradle 门禁全集（AGENTS §1 三十五项） | BUILD SUCCESSFUL（78 tasks）。`orchestratorCutoverGate` 为诚实 SKIP：守卫对象已消失、未退役/未改指向/未切灰度，需人签字 —— 不是通过 |
| `python3 tools/unused-imports.py --check` | OK：没有未使用的 import |
| `python3 tools/check-design-palette.py --css-vars` | OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过 |
| 新增四条测试自身的全量表现 | 在全量 app:jvmTest 里均通过（无一条出现在失败清单） |

**其它已知基线红**：`AgyAuthProbeTest`（`:agentNode:test`）与 `LuciolaNativeDirResolutionTest`
（`:desktopApp:test`）由父任务标明为基线红，不在本批要求的 `:app:jvmTest` / `:core:jvmTest`
验证集内，本轮未重跑，不冒充已验。

**四条反向钉汇总**：P0-1 2→2 红 / P0-2 1→1 红 / P0-3 2→2 红 / P0-4 2→2 红，
每条都在「回退源码到 HEAD 版本」后复现同一断言的红读数，再恢复转绿。

**范围自检**：`git diff main..HEAD --name-only` 只有 3 个生产文件、4 个测试文件、1 份证据文档；
apply 脚本与门禁 py 均未改动，工作树干净，HEAD = 9ca424d9。
