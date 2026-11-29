# 批4·app P1 五条修复证据（2026-11-25）

> 基线：`.agents/worktrees/refactor/ra-orch` @ `8269897e`（与 main 同 HEAD，未新建 worktree、未合并 main）。
> 依据：`design/runtime-evidence/IM-DEEP-REVIEW-2026-11-24B.md` §2 app P1-1/2/3/6/7（本批取五条），
> 并按任务要求把 P1-2 的「读不到当空」三处作为一个整体处理。
> 方法：先补能区分对错的测试（当前 bug 下红）→ 修 → 逐条回退生产代码确认同一测试再红 → 恢复。
> 并发类测试用确定事件探针 `StateLockProbe.installUnlockProbe`（在 `unlock()` 里同步触发回调），
> **不用固定 delay 赌时序**（AGENTS §4 / §2.7-6）。

## 0. 总览

| 条 | 缺陷 | 反向验证（回退到 HEAD 后同一测试） |
|---|---|---|
| P1-1 | `refreshPeers()` 锁外写回 | `AppP1RefreshPeersLockTest.refreshPeersDoesNotOverwriteAConcurrentCommit` → **红** |
| P1-2① | 台账恢复读失败当空 | `AppP1RestoreFailureTest.agentLedgerReadFailureShowsErrorNotEmptyLedger` → **红** |
| P1-2② | 消息恢复先置位再读 | `AppP1RestoreFailureTest.messageReadFailureKeepsRestoreFlagUnsetAndIsRetryable` → **红** |
| P1-2③ | 恢复批解码失败静默丢 | `AppP1RestoreFailureTest.recoveryDecodeFailureShowsErrorAndKeepsPeerPending` → **红** |
| P1-3 | 成员面板去重键丢 host | `AppP1SenderDedupTest.twoHostsWithTheSameAgentKindAreTwoRows` → **红** |
| P1-4 | quest rev 锁外读判写 | `AppP1QuestRevRaceTest.concurrentHigherRevNoticeWins` → **红** |
| P1-5 | actionId 超长截断 | `AppP1ActionIdRejectTest.overlongActionIdIsRejectedWithoutAFrame` → **红** |

补测阶段 7 条判据全红；`AppP1ActionIdRejectTest.normalActionIdStillSendsAFrame` 最初也红，原因是夹具只写了候选端点、
没有在 registry 里登记当前记录（`Messenger.endpointsFor` 先要 `registry.get(peerId)`）。补上
`NodeRuntime.rememberPairedPeer(...)` 后**对照组恒绿**，证明捕获传输真的能看见帧 —— 之后「超长不发帧」
才是一个有区分力的断言，而不是「反正也发不出去」的假绿。

---

## 1. P1-1 `refreshPeers` 锁外写回

**根因**：`RelayController.refreshPeers()` 在 `stateLock.withLock` 内取 `threads/unread/pending` 快照，
出锁后才 `_state.update { copy(messages = snapshot…) }`。轮询协程取完旧快照后，另一 worker 上的
`appendMessage → publish` 可以先把新快照落地；轮询恢复时用旧快照把新值盖掉，UI 闪回旧消息。
与已修的 `RelayStateWriter.commit` P1-2 同型，只是漏在这一条写路径。

**修法**：把 `_state.update` 整体搬进 `stateLock.withLock`，形状照 `RelayCoreState.commit`。
**死锁/语义核实**：`StateLock.kt` 明示 jvm=`ReentrantLock` / ios=`NSRecursiveLock`，且
`appendMessage` 本来就持锁调 `refreshPeers`；`MutableStateFlow.update` 是非 suspend 的 CAS 循环，
持锁期间不挂起、不做 IO；不改表、不写盘，只写 UI 快照字段。无新锁序。

**判据**：探针在解锁瞬间同步做一次 `core.threads` 改表 + `writer.publish()`，随后读
`state.value.messages[peer]`。旧实现必为 `["old"]`（被盖掉），新实现含 `"new"`。

**反向读数**：把 `RelayController.kt` 换回 HEAD → 测试在
`assertTrue("new" in ids)` 处红；恢复修复后绿。

**边界**：只修这一条写路径的快照落地原子性；2 秒轮询周期、`remoteRelay` 判定与备注逻辑未动。

## 2. P1-2 「读不到当空」（三处）

**根因（共同形态）**：`runCatching{}.getOrNull().orEmpty()` / `?: return` 把「读失败」伪装成
「本来就空」，界面画空态，且游标/标志还提前推进，用户既看不到失败也没有重试机会（AGENTS §3）。

- **① `RelayControllerAgentComponent.handleRestoreAgentData`**：8 个 `load*` 全 `orEmpty()`，全空就
  `return@launch`，台账空得像新装。
- **② `RelayControllerMessagesComponent.handleRestoreMessages`**：`messagesRestored = true` 在
  `launch` **之前**；`loadRecent` 失败 `?: return@launch` ⇒ 标志已置、界面永久「还没聊过」。
- **③ `RelayControllerRecoveryComponent.handleOnRecoveryData`**：解码失败 `?: return` 静默丢整批；
  拉回侧 `drainRecoveryPull` 收到 ACK 即清待拉集合 ⇒ 数据没到、集合又空，下次启动永不重拉。

**修法**：
- ① 八表各自保留 `Result`，失败表不参与合并（内存真值仍优先），但诊断面点名 + 顶一条可见横幅；
- ② `messagesRestored` 移到整条恢复链成功后才置位，`loadRecent`/`loadSummaries` 任一失败即报错返回；
- ③ payload/字段/解码三种失败都留诊断 + 可见横幅，并经新增的窄缝
  `ConversationDomainHost.markRecoveryPullPending` 把该对端**重新挂回待拉集合**（落盘仍由宿主收口）。
- 新增 `BannerMessage.RestoreReadFailed`（中英各一条文案），让「读失败」在 UI 上是错误态而非空态。

**判据**（注入读失败，不靠真磁盘故障）：① 横幅出现 + `RELAY-RESTORE` 诊断含 fail；
② `messagesRestored` 保持 false、横幅出现、撤掉故障后**同一控制器**重试成功才置 true；
③ 坏批进来后 `pendingRecoveryPeers` 重新含该 peer + 横幅 + `RELAY-RECOVERY` 诊断。

**反向读数**：分别把三个组件文件换回 HEAD → 三条用例分别在「横幅非空」「标志为 false」
「待拉集合含 peer」处红；恢复后全绿。

**边界**：
- 横幅是忠实但**通用**的「本地数据读取失败、请重试」，没有为每一类失败做专属 UI；具体类别只走诊断面。
- ②没有新增「点一下重试」的 UI 按钮；`messagesRestored` 不提前置位使既有入口可再次调用，
  但用户侧的自动重试接线不在本批范围。
- 为让组件留诊断/重挂待拉，给 `AgentDomainHost` / `ConversationDomainHost` 各加一条**带默认实现**
  的窄缝成员（`diagnosticLogSink` 默认 null、`markRecoveryPullPending` 默认 no-op），
  因此既有测试替身无需改动、既有测试不回退；生产实现分别委托到 `RelayController`。

## 3. P1-3 成员面板去重键丢 host

**根因**：`agentIdentityKey()` 用 `agentKind ?: BotSenderId.parse(id)?.second` 作键，形如 `bot:dsh`。
三段式 `bot:<host>:<agentId>` 下两台宿主的同名 agent 命中同一个 `getOrPut`，第二个从成员面板 /
`@` 候选静默消失。

**修法**：`BotSenderId.parse` 返回的 `(host, agentId)` 里把 host 一并进键：`bot:<host>:<kind>`。
同一宿主的两条来源（宿主枚举 / 三段式消息）仍同键；两段式旧形态无 host，退回原键形状。

**判据**：两条 `VirtualAgentMember`（agentId 都 `dsh`、host 不同、暴露名不同）建群上下文，
断言 `groupParticipantRows(...).agents` 有 2 行且两个暴露名都在。

**反向读数**：把 `SenderIdentity.kt` 换回 HEAD → 只剩 1 行，断言红；恢复后绿。

**边界**：只改**面板行的去重键**；@ 路由判据、bot 身份解析、host 归一化均未触碰
（`BotSenderId.parse` 是只读复用）。

## 4. P1-4 quest rev 锁外读判写

**根因**：`handleAssistantQuestNotice` 的便签分支与 questId 分支都在 `stateLock` 内取快照，
但 `questRev >= notice.rev` 判定与 `handleReplaceMessage` 在出锁之后。两条不同 rev 的通知并发时，
低 rev 协程拿旧快照被高 rev 抢先翻面后，仍按旧判据再翻一次，把卡打回旧 rev 并写回库。

**修法**：判定 + `handleReplaceMessage` 搬进同一个 `stateLock.withLock`（用局部 `FlipOutcome` 把
结果带出锁），持久化 `handlePersistThreads()` 与诊断仍在锁外（persistMutex + IO，持锁不得 IO）。

**死锁/语义核实**：`handleReplaceMessage → replaceMessage` 自己取同一把可重入锁，
`touchActiveConversation` / `publish` 同理，全部可重入且不 suspend；无新锁序。
这条链上没有任何地方在持锁时 `await`。

**判据**：探针在解锁瞬间同步投递 rev=3 通知，外层 rev=2 通知随后恢复；断言最终 `questRev == 3`。

**反向读数**：把 `RelayController.kt` 换回 HEAD → 最终停在 rev 2，断言红；恢复后绿。

**边界**：翻面语义（同 quest 才比 rev、首翻放行、text 不重索引 FTS）一字未改；只收紧临界区范围。

## 5. P1-5 actionId 超长截断

**根因**：`handleCardAction` 远端分支把 `actionId.take(Limits.AGENT_RUN_ID /*64*/)` 后发帧。
接收端解码通过，但按被截短后的 id 执行 —— 「合法但语义被改」的帧，用户以为点了「批准」，
实际驱动另一个动作 id，发送侧没有任何错误（与 §3 第 7 种同型）。

**修法**：超长即整条拒绝：`RELAY-CARD` 诊断写明 `actionId too long (len/max/card)` 并 `return`，
**不 launch、不发帧**；合法长度原样传 `actionId`。与卡片载荷超限「拒绝不截断」的既有纪律一致。

**判据**：夹具用捕获型 `DatagramTransport` + 真实 `NodeRuntime`（`rememberPairedPeer` 登记当前记录），
先证明正常长度动作确实发出 1 帧（对照组），再断言超长动作同步给出明确拒绝且捕获帧数为 0。

**反向读数**：把 `RelayControllerAgentCardActions.kt` 换回 HEAD → 没有拒绝诊断，
`awaitUntil` 超时红（且截断帧已发出）；恢复后绿。

**边界**：不改 `Limits.AGENT_RUN_ID`、不改编解码；这是发送侧 fail-closed，不是协议变更，
两端不需要同版本发布。拒绝目前只走诊断面，没有为这条异常卡片路径新增用户可见横幅。

---

## 6. 验证矩阵与基线（如实标注）

| 项 | 读数 |
|---|---|
| 新增判据 | 7 条先红 → 修后全绿；5 条（含三处合一）逐条回退生产文件 → 同一测试再红 |
| 新并发测试稳定性 | `AppP1*` 5 轮 `--rerun-tasks` 全绿（无 delay 探针） |
| `:app:jvmTest --max-workers=1` | 1338 条，最终 1 条红：`OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte`（30s 等不到 P2P patch，**任务已列基线红**） |
| `:core:jvmTest` | 1143 条，10 条红 + 34 skipped；10 条全是 `UnsatisfiedLinkError: libluciola_uniffi.dylib`（**任务已列基线红**，本机无原生库） |
| 门禁全集（AGENTS §1 的 35 个 Gradle 门禁） | 全绿 |
| `python3 tools/unused-imports.py --check` | 全绿（已删掉新测试里一条未用 import） |
| `python3 tools/check-design-palette.py --css-vars` | 全绿 |
| `:designScreenDiffGate` | 红：`d-home-more/d-nodes/d-settings|font-weight` 原型新增 `500`，与本批改动无关（未碰字体/原型），属工作树基线 |
| `:designDupFrameGate` | 红：`androidApp/src/screenshotTestDebug/reference` 下 0 张 PNG（main 检出同样为 0），空集按门禁定义判红，属环境基线 |

过程中的两条中间读数也已处理而非掩盖：
1. 首次全量曾因**本批新测试污染共享 `/tmp/relay-preview/stores/recovery-pending.json`**
   使 `RecoveryFullBundleTest.fullBundleRoundTripsEndToEnd` 红；已给该测试改用专属数据目录，
   之后该用例单独与全量均绿。
2. 一次全量里 `QuestSyncMultiDeviceTest.staleNoteNoticeDoesNotRegressTheFlippedCard`
   30s 等落库超时；单独跑与后续全量均绿，判为负载相关偶发，未放宽任何断言或预算。
   这条仍需要在有 luciola / 真机环境时继续观察。

## 7. 未做 / 不在本批范围

- 未改 bot 身份、路由、判据层的 Rust / Tauri / 生产 decider；未合并 main；未新建 worktree。
- 未跑真机；所有判据都是 JVM 单测 + 源码门禁。
- 基线红（luciola dylib / OfflinePatchBundle / 两条 UI 门禁）未修、未重刷任何基线。
- 未改协议帧字段与取值域，因此没有「两端同版本发布」的兼容性负担。
