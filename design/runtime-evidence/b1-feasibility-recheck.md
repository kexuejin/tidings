# B1（编排主体移除）当前状态只读复核

> **性质声明（必读）**：本文是**只读核实**。未改任何源码、未删任何文件、未修改
> `refactor/ra-orch` 工作树中的任何文件（所有源码读取与门检查均在该工作树以只读方式
> 进行）、未合并 main、未做 B1 删除。只提交这一份 md。
>
> **基准**：HEAD `1b6a2785`（`git rev-parse HEAD` 实测），位于主检出 `main` 与工作树
> `refactor/ra-orch`（后者 `git status --short` 为空，HEAD 同一提交）。备份
> `.agents/backups/before-b1.bundle` 已在库外建好。任务书「222 提交」与实测
> `git rev-list --count HEAD` = **268** 口径不同（旧分析在 `1b6a2785` 记为 259，
> 其后 9 个提交到本 HEAD），**以 HEAD 哈希为准**，不影响下面 file:line 结论。
> 旧分析 `remove-noncore-analysis.md:7` 的基准是 `1b6a2785`；本 HEAD 在其后 9 提交，
> 其中 `1b6a2785`（bot 生产接线）、`1b6a2785`（A1 删 9 屏）、`1b6a2785`（A1 设计债清理）
> 改变了旧分析的部分前提，本文按当前磁盘源码重新核实。
>
> 所有 file:line 均为 `refactor/ra-orch` 工作树当前磁盘实测；四道门与 cutover 门的
> 退出码是本文直接跑只读 `--check` 的读数（`--check` 不改文件）。

---

## 0. 判定（先给结论）

**判定：需先重构桌面装配，不能按「一个 commit 纯删除编排」执行。**

不是因为 IM 核心依赖编排——`app`/`core`/`composeApp` 生产源码对编排的编译依赖是 **0**
（§5）；而是因为 **bot→IM 生产桥本身住在编排模块里**，且桌面壳的总装配、UI 读取面、
42 个桌面测试 + 2 个 CLI 测试都直接依赖它（§1）。旧分析说「bot 通道替代未就位」
（`remove-noncore-analysis.md:29-33`）这一条**已经失效**：替代已接生产
（`1b6a2785`），但它的**宿主是编排**，所以「删编排」从「没有替代」变成了
「替代要搬家」。这是与旧分析相反的新障碍，必须如实报。

可以退役的：4 道 shadow parity 门（使命已完成，§3）。必须与删除同批处理但不能
静默留旧路径的：`orchestratorCutoverGate`（§4）。可以不管或顺手清的：app/composeApp
的 3+2 处引用（§5）。**绝对不能碰的**：`.sqm` 迁移历史与 `BoardCardRev`（§6）。

---

## 1. Q1 — 桌面装配依赖有多深？删编排后桌面壳能编译吗？IM + bot 还能跑吗？

### 1.1 编译边（真实存在，不是语义猜测）

| 位置 | 事实 |
|---|---|
| `desktopApp/build.gradle.kts:31` | `implementation(project(":orchestration"))` |
| `settings.gradle.kts:76` | `include(":orchestration")` |
| `cli/build.gradle.kts:33` | `testImplementation(project(":orchestration"))` |
| `orchestration/build.gradle.kts:43,45` | 编排 `api(project(":agentNode"))` / `api(project(":app"))` —— 依赖方向是**编排 → app/agentNode**，反向 0 条 |

**结论**：删编排当日若不改这 3 个 Gradle 点 + 下面 4 处生产 import，`desktopApp` 与 CLI 测试**编译不过**。
`app`/`core`/`composeApp` 不需要改依赖即可编译（§5）。

### 1.2 生产源码对编排的 4 处 import（全在 desktopApp）

- `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/Main.kt:8` `import ...DesktopExtension`
- `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopWindow.kt:59` `import ...DesktopExtension`
- `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopWindow.kt:60` `import ...RelayLog`
- `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopTrustedDevicesPanel.kt:40` `import ...GrantDecision`

另有 `desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopServices.kt:159` 的 KDoc
提到 `RelayLog.lines`（注释，非编译依赖，但要随改以免 staleCommentRefGate）。

测试侧：`desktopApp/src/test/**` 有 **42** 处 `import com.kapp.tenon.orchestration.*`
（如 `EventRouterDiagnosticsTest.kt:6`、`DesktopWorkerWatchdogTest.kt:6-12`、
`botbridge/BotImProductionSeamTest.kt:23-24`、`botbridge/BotImBridgeE2ETest.kt:23`），
`cli/src/test/**` **2** 处；还有一批源码级守卫直接读编排目录
（`HighRiskLeaseGateGuardTest.kt:16`、`AgentSessionIdOnBothPathsTest.kt:34`、
`DesktopStageChainAuditTest.kt:19-20`、`DesktopInvokeWiringGuardTest.kt:24,285`、
`PatchBundleWiringGuardTest.kt:21-24` 等）。删编排必须同批删/迁这些测试，不能只删生产源码。

### 1.3 启动路径：DesktopExtension 不是「一个 UI 扩展」，是桌面总装配

`Main.kt` 的顺序（file:line）：

- `:110-124` 构造 `RelayController`（IM 运行时由它拥有，`advertiseAgent = true`）；
- `:125` `controller.pluginCatalog = ControlPlanePluginCatalog(...)`（插件管理屏的只读源）；
- `:128-148` 构造 `DesktopExtension`（注入 `controller` / `scope` / `httpPort` /
  `liveEventSink` / `schedulerStore` / `directoryPicker`）；
- `:151,154` 保存引用并 `extension.start()`（**必须早于** `controller.start()`；KDoc `:30-31`）；
- `:159-163` 把 `extension` 交给 `DesktopHost`；
- `:248-256` 退出时先 `extensionRef?.stop()` 再 `controllerRef?.stop()`；
- `:261` 文件级 `private var extensionRef: DesktopExtension?`。

`DesktopExtension` 自身 **2041 行**，其 `start()` / `stop()` / `syncOnce()`
（`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/DesktopExtension.kt:323,348,360`）
在跟随循环里装配：

| 装配项 | file:line | 删编排后的后果 |
|---|---|---|
| ControlPlane 挂载与跟随 | `DesktopExtension.kt:360,493`（`syncOnce()` 与 `ControlPlane(...)` 构造） | 没有控制面：8788 无响应，插件派单 `/v1/plugin/task` 不存在，设置页插件目录读到「无控制面」 |
| **bot→IM 生产桥** | `DesktopExtension.kt:531-540`（`BotMessageBridge(...)`、`created.botTaskPluginIds`、`created.onBotTaskEvents`）；`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/botbridge/BotMessageBridge.kt:1-197`（类本体）；`agentNode/.../ControlPlane.kt:214,217`（注入口）、`ControlPlanePluginGateway.kt:466-468`（触发点） | **bot 任务输出不再投影成 IM 消息**。桥的落点理由是依赖可见性（提交 `1b6a2785`、证据 `design/runtime-evidence/bot-im-production-seam.md:72-80`「只有 orchestration 同时可见 DriverEvent / RelayController / core 身份」）——删编排必须先把桥搬到可同时看到三者的模块 |
| 三个域层端口注入 | `DesktopExtension.kt:646,649,677` → `RelayController.kt:1420,1431,1471` | 端口静默变 null（有 null 降级语义，非崩溃），对应 UI 不画 |
| 授信设备授权帧 | `DesktopExtension.kt:303-317`（`sendGrantReply`）；`DesktopTrustedDevicesPanel.kt:59,64,92,137,165,176,181,260` | 「设为我的设备」按钮无出口；旧分析记过「手机侧状态纹丝不动」的真机缺陷（`remove-noncore-analysis.md:209`）会回归 |
| webhook 持久出口 | `DesktopExtension.kt:1001`（`created.sourceWebhooks.durableSink`）；`agentNode/.../SourceWebhookRoute.kt:418-426` | 无 sink 时 webhook 回 503 `no-consumer`（fail-closed，不静默丢，但功能停用） |
| 触发队列 / cron 调度 | `DesktopExtension.kt:934,959`（`TriggerEventDrain` / `DesktopHostScheduler`） | webhook 事件与定时任务不再执行 |
| 诊断日志 | `DesktopWindow.kt:1048` `RelayLog.lines()`；`DesktopServices.kt:159` | 诊断导出「过程节」缺一段；不能伪造内容 |
| UI 读宿主状态 | `DesktopWindow.kt:76,447,767,891,1039`、`DesktopHosting.kt:1218,1221,1224`、`DesktopPeerWindow.kt:248` | 这些读取点都要改为新装配对象 |

### 1.4 IM 与 bot 分别能不能跑

- **IM 本体**：能。`app`/`core` 生产源码 0 处 `import com.kapp.tenon.orchestration`；
  `RelayController` 构造/start/stop 与 NodeRuntime、传输、SQLDelight 无关编排。
  但桌面**壳**不能编译（§1.1-1.2），所以「删编排后桌面 IM 照旧」只在领域层成立。
- **bot**：桥注册点 `DesktopExtension.kt:531-540` 与类本体都在编排 ⇒ **不搬迁就断**。
  `ControlPlane` 的口是通用的（`ControlPlane.kt:214,217` 默认 no-op/空集），
  桌面壳迁移桥所需依赖可见：desktopApp 直接依赖 agentNode/core，并通过
  `composeApp/build.gradle.kts:62 api(project(":app"))` 与
  `agentNode/build.gradle.kts:26 api(project(":agent-contract"))` 得到 `RelayController` /
  `MessageUi` / `DriverEvent` / bot spec 资源。**所以是重构，不是无解。**

### 1.5 「最小可运行装配」的形状（B0 前置重构目标）

只保留 IM 底座 + bot 身份/消息通道 + 插件运行时/驱动契约（对应
`tools/platform-boundary-whitelist.json:7-47` 的 baseCapabilities 七类），放进
`desktopApp/src/main`（或新建 `bot-im` 模块，避免 desktopApp 过胖）：

1. 保留 `Main.kt:110-124` 的 `RelayController` 构造与 `:154` 的 `controller.start()`；
   `Main.kt:125` 的 `pluginCatalog` 保留。
2. 轻量 `DesktopHosting`（替代 `DesktopExtension`）：跟随 `controller.activeRuntime()`
   挂载/摘除 `ControlPlane`（行为形状抄 `DesktopExtension.kt:323-360`，**不抄大脑**）。
3. 装配 `DriverRegistry.withCliDrivers` + `PluginStateManager` + `PluginHost`
   （参考 `DesktopExtension.kt:483,1192-1199`），并从 classpath 读 bot spec。
4. `BotMessageBridge` 从 `orchestration/.../botbridge/` 搬到本装配可见处，保留
   `DesktopExtension.kt:531-540` 的三行接线（`botTaskPluginIds` + `onBotTaskEvents`）。
5. `GrantReplySender` 改为直连 `ControlPlane.sendGrantReply`
   （`DesktopTrustedDevicesPanel.kt:56-72` 的函数式接口，不再经 `DesktopExtension`）。
6. UI 对 `host.extension.*` 的 8 处读取（§1.3 末行）改读新 hosting 对象；
   无宿主事实时显式 null/空，不伪造。
7. webhook：若产品仍要收，把 `durableSink` 直写 `SqlDelightSchedulerStore`
   （`DesktopExtension.kt:1001`、`SchedulerStore.kt:167`）；若产品不要收，
   明确停用并接受 `SourceWebhookRoute.kt:418-426` 的 503。
8. **不搬到**新装配：StageChain / WorkerOrchestrator / 台账 / 自愈 / 规划 /
   TriggerEventDrain / DesktopHostScheduler / AgentEventForwarder（后者已让出 card
   投影，`DesktopExtension.kt:242`）。

**判定**：Q1 = **需先重构桌面装配**；这一步是独立可绿的 B0，不是"删代码"。

---

## 2. Q2 — 6 处 speech 缺口还有生产调用者吗？

### 2.1 调用点实测（任务书 6 处，实际 7 处生产调用）

| 位置 | 调用 |
|---|---|
| `orchestration/.../DesktopStageChain.kt:381` | `controller.broadcastAgentSpeech(...)`（交棒发言） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:1541` | `broadcastAgentSpeech`（只读问答中止） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:1543` | `sendDirectAgentSpeech`（同上，私聊分支） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:1550` | `broadcastAgentSpeech`（问答答案） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:1552` | `sendDirectAgentSpeech`（同上，私聊分支） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:3799` | `broadcastAgentSpeech`（工单终答，群） |
| `orchestration/.../DesktopWorkerOrchestrator.kt:3801` | `sendDirectAgentSpeech`（工单终答，私聊） |

> 任务书只列了前 5 处，`:3799/:3801` 是同一路径的第二组，删除时一并消失，如实补记。

### 2.2 全仓交叉检索结果

- 方法定义在 app：`app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayController.kt:2054,2062`
  → 委派 `RelayControllerAgentInvokeComponent.kt:1010,1057`。
- **生产调用者全部在编排模块内**（上表 7 处），编排外 0 处。
- 唯一其它调用是 app 测试：`app/src/jvmTest/kotlin/com/kapp/tenon/domain/RelayControllerAgentSpeechTest.kt:59,70`。
- 源码级守卫 `orchestration/src/test/kotlin/com/kapp/tenon/orchestration/StageHandoffSpeechWiringGuardTest.kt:26-27,50` 也随编排消失。
- bot 桥的写入路径**不经过**这两个方法：`BotMessageBridge.kt:163` 直接
  `controller.appendMessage(message, incoming = true)`，写普通文本消息；
  `AgentEventForwarder` 已显式让出 card 投影（`DesktopExtension.kt:242`）。

**判定**：这些是**编排内部自循环**，不是外部对编排的依赖。删编排后它们成为
无生产调用者的死代码；app 侧方法留着不会破坏任何东西，删它们属于可选 A3 清理。
能力收缩：agent 拟人化交棒发言与只读问答直答消失，bot 只按契约投影
`response.text` 的普通文本（`BotMessageBridge.kt:14-35`）。**Q2 不是删除障碍。**

---

## 3. Q3 — 4 道 shadow parity 门：生产者随编排消失，门能否退役？

### 3.1 生产者实测

快照导出点（唯一活生产者）：

- `orchestration/src/test/kotlin/com/kapp/tenon/orchestration/BotShadowPluginGatewayTest.kt:211`
- `.../TicketReducerShadowPluginGatewayTest.kt:202`
- `.../AutoMergeRiskShadowPluginGatewayTest.kt:209`
- `.../QuestLifecycleShadowPluginGatewayTest.kt:237`

编排 src/test 里 shadow 相关文件实测 **10 个**（任务书「7 个」口径偏小）：
上述 4 个 `PluginGatewayTest` + `BotShadowTakeoverTest` / `TicketReducerShadowTakeoverTest` /
`AutoMergeRiskShadowTakeoverTest` / `QuestLifecycleShadowProbe` /
`ExtendedShadowParityTest` / `ShadowEffectParityTest`。

### 3.2 门的逻辑与使命

四门都把快照里的 `original`（编排原路径）与 `plugin`（进程外插件）同时对拍独立
oracle：`tools/bot-shadow-parity-gate.py:92,112,125`、
`tools/ticket-shadow-parity-gate.py:87,123`、
`tools/auto-merge-shadow-parity-gate.py:88,124`、
`tools/quest-shadow-parity-gate.py:119,153`。快照是 checked-in 文件
（`tools/*-shadow-parity-snapshot.json`，四份都在 git 中）。

AGENTS.md 对四门的定性（`AGENTS.md:140-143`）一致：**"shadow only; no cutover；
orchestration 未下线，开开关需人工决策"**；quest 门更明确写着五个 blocker
仍在（`AGENTS.md:143`）。本文直接跑只读 `--check` 的当前读数：四门均 PASS
（bot 5 cases / ticket 5 / autoMerge 22 / quest 5×4 段，diverged=0 skipped=0）。

**关键**：这些门的使命是「验证编排决策可被外移」——`original` 一侧就是编排。
编排一旦删除，`original` 没有活生产者，快照冻结成历史文件；此时门若继续跑，
它证明的是"一份已删代码的旧快照仍和 oracle 一致"，属于**假绿**
（AGENTS §4「断言了不可区分的东西」/ §2.7-3「缺输入 = 没验到」同型）。

**判定：可以且应该退役这四门，而不是保留生产者或留快照刷绿。**
退役范围（同批）：4 个 `tools/*-shadow-parity-gate.py` + 4 个 SelfTest + 4 个
`tools/*-shadow-parity-gate.gradle.kts` 注册 + 4 份 `cases.json` + 4 份 `snapshot.json`
+ 三处同源清单 `AGENTS.md:79-83,140-143` / `README.md:153-157` /
`.github/workflows/ci.yml:257-266` + `build.gradle.kts:89-109` 注释。
**不能只删 `:orchestration:test` 的生产者而留门**：那会让门 SKIP
（`tools/bot-shadow-parity-gate.py:124-127`），CI 看着"没红"其实什么都没验。

---

## 4. Q4 — orchestratorCutoverGate 的硬编码路径怎么办？

- `tools/orchestrator-cutover-gate.py:19`：`STATE_SRC = ROOT / "orchestration/src/main/kotlin/com/kapp/tenon/orchestration"`；
  `:20`：`RUST_SRC = ROOT / "crates/ticket-reducer/src"`。
- `:155-164` 的 8 个输入里 **6 个 Kotlin 文件**在编排目录
  （`OrchestratorStateContract.kt` / `FileStore.kt` / `ShadowParity.kt` /
  `CommitJournal.kt` / `SafetyInvariants.kt` / `HostStore.kt`，均实测存在），
  只有 `crates/ticket-reducer/src/contract.rs` 在 Rust 侧。
- 五项检查（`CHECKS`，`:137-143`）中：幂等键两处对拍（`:96-101`）横跨 Kotlin/Rust，
  `live-unreachable`（`:120-125`）与 `effect-has-receipt`（`:130-136`）只看 Kotlin，
  `no-generation-compat`（`:84-91`）扫所有 Kotlin，`file-store-0600`（`:108-117`）只看 Kotlin。
- 当前只读实跑：`orchestratorCutoverGate: PASS (5 checks)`。删编排后
  `real_sources()` 在 `:155-163` 抛 `FileNotFoundError`，`main()` 走 `:179-183`
  打印 `FAIL (NOT VERIFIED)` ⇒ **CI 立刻红**，不会静默绿。

**判定：必须同批处置，不能留着指向已删目录。** 两条路都需人签字（objective 明确
"不动生产 decider 灰度切换"，即不改开关状态；但这不等于必须保留这道源码守卫）：

1. **退役整门**（含 SelfTest、gradle 注册、三处同源），并在提交信息里写清
   "Kotlin 侧原路径已随编排删除，guard 对象不存在；Rust `contract.rs` 的幂等键
   约束需由其他门或新 Rust-only 门覆盖"。代价：少一道安全网，须诚实记账。
2. **改指向**：把这 6 个 seam 文件搬到 B0 新装配可见的保留模块后改 `STATE_SRC`；
   若不搬，只能缩成 Rust-only 门（5 项里仅 `idem-key-single-formula` 仍可查），
   其余 4 项无处可查——那就等于第 1 条，别伪装成"改指向后仍守 5 项"。

无论选哪条，同步 `AGENTS.md:79,138-139` / `README.md:153` / `.github/workflows/ci.yml:257-258`
和 `tools/orchestrator-cutover-gate.gradle.kts:27-41`。**Q4 是删除障碍，但不是不可解。**

---

## 5. Q5 — app(3) / composeApp(2) 引用还在吗？性质是什么？

### 5.1 app：生产 import = 0，3 处是「被编排实现的端口」

全仓 `grep '^import com.kapp.tenon.orchestration' app/src --include='*.kt'` = **0**。
任务书的 3 处落点是三个端口声明（都是"实现在编排、由壳注入"）：

| # | 声明 | 实现/注入点 | 性质 |
|---|---|---|---|
| 1 | `app/.../AgentWorkstationPort.kt:11,22` | `orchestration/.../DesktopExtension.kt:649` | 员工工位（驱动绑定）——纯 agent 耦合 |
| 2 | `app/.../AccessChannelPort.kt:21,29` | `DesktopExtension.kt:677` | 接入面只读端口——纯 agent/宿主耦合 |
| 3 | `app/.../TeamExecutionPort.kt:15,19` | `DesktopExtension.kt:646` | 团队执行档——纯 agent/团队耦合 |

`RelayController.kt:1420,1431,1471` 三 setter 默认 null，UI 有 null 降级
（`AgentWorkstationPort.kt:12-16`、`AccessChannelPort.kt:26-30`）。
其余 `app/src/commonMain` 里的 16 行 `:orchestration` 提及全是 KDoc/行注释
（例：`DispatchBlockedCode.kt:12`、`SchedulerStore.kt:22`、`TeamPromptRouting.kt:193`、
`RelayController.kt:886,1438`、`AgentDomainService.kt:64,105`），需随批改注，
不影响编译。
**方向相反**：`orchestration/build.gradle.kts:43-45` 编排 → app/agentNode；
app/core 不依赖编排，删编排后照常编译。

### 5.2 composeApp：生产 import = 0，2 处是两份 strings.xml

- `composeApp/src/commonMain/composeResources/values/strings.xml:915`
- `composeApp/src/commonMain/composeResources/values-en/strings.xml:787`

各只剩 **1** 个 `orchestration_revision_supersedes_card` 键（A1 已从 25 键降到 1）。
唯一消费者是编排测试 `orchestration/src/test/.../HealSteeringWiringGuardTest.kt:197,199`。
删编排后这两键成为孤儿；要删就**两种语言同批删**（`designLocaleParityGate` 对拍），
不删则完全无害。

**判定**：Q5 的 5 处引用**全部是纯 agent/编排耦合，不是核心 IM**；
删编排后不会断核心 IM。可选清理，不是删除障碍（只有 KDoc 与资源键要顺手处理）。

---

## 6. Q6 — .sq/.sqm 与三张边界表

### 6.1 Agent DDL：不能删

- 迁移文件实测 **24 个**（`migrations/1.sqm` … `24.sqm`），版本断言
  `app/src/jvmTest/kotlin/com/kapp/tenon/domain/ScreenHistoryRecordTest.kt:228`
  写死 `assertEquals(25L, RelayDatabase.Schema.version, ...)`。
- Agent 表 DDL 在多个历史迁移里，例：`migrations/2.sqm:18,34,47,60`、
  `4.sqm:28,41`、`5.sqm:25,44`、`6.sqm:27`、`7.sqm:28`、`8.sqm:25`、
  `9.sqm:5`、`18.sqm:37`（另 `16/17/19.sqm` 有 Agent 列引用）。
- 按 AGENTS §2.3：`.sq` DDL 只在新建库执行，删迁移会降版本/毁老库升级路径，
  且"加 `.sqm` 就等于放弃回滚"。**本次删除零 schema 改动**；老库里的 Agent 表
  是无害孤儿，留着。

### 6.2 三张边界表逐张判定

| 表 | 定义 | 生产消费者 | 删编排后 |
|---|---|---|---|
| `BoardCardRev` | `RelayDatabase.sq:427-439`；`20.sqm:6`（+ `SchemaSelfHeal.kt:39` 补建） | `RelayControllerMessagesComponent.kt:656,675,694`、`RelayControllerAgentCardActions.kt:241,289`、`SqlDelightMessageStore.kt:85-91`（`load/saveBoardCardRev`） | **不是无主表**：它是 IM 卡 rev 幂等台账，承载"重启后卡面停旧状态"的真机回归（`SchemaSelfHealTest.kt:18-19,54-61`）。**必留** |
| `SchedulerTaskState` | `RelayDatabase.sq:443-459`；`21.sqm:11` | `SchedulerStore.kt:154,157`（`SqlDelightSchedulerStore`）；写入/扫描的活调用只在编排 `DesktopExtension.kt:959`（`DesktopHostScheduler`）与 `Main.kt:137`（注入 store） | 编排删后**休眠/无主**；不删表、不加迁移，留空台账 |
| `TriggerEvent` | `RelayDatabase.sq:467-517`；`21.sqm:20,35` | `SchedulerStore.kt:167,192,203`；活消费者只在编排 `DesktopExtension.kt:934`（`TriggerEventDrain`）与 `:1001`（webhook `durableSink`）；`SourceWebhookRoute.kt:457` 明示权威消费走该 drain | 编排删后**休眠/无主**；webhook 若无替代 sink 会 503（`SourceWebhookRoute.kt:418-426`），不静默丢 |

**判定**：Q6 不是删除障碍，但**禁止把"三表无主"当成"可以顺手删表/清理迁移"**。
`BoardCardRev` 仍在核心 IM 写路径上；另两张变成休眠表，保留 schema 是对历史库
与回滚能力的尊重。

---

## 7. 可执行清单（**仅当 B0 前置重构已绿**，每步给验证方式）

> 这是条件清单，不是"现在就能一个 commit 删"的承诺。B0/B1 各自独立成 commit
> （AGENTS §7.1「一件事一个 commit」）；若坚持合成一个 commit，必须按 §7.2
> 在提交信息明说"只有末条是绿的"并自行承担评审代价。

### B0 — 前置重构（编排仍在，桌面最小装配就位）

| 步 | 动作 | 验证 |
|---|---|---|
| B0-1 | 把 `BotMessageBridge`（`orchestration/.../botbridge/BotMessageBridge.kt`）搬到 desktopApp 可见处；更新 `BotImBridgeE2ETest.kt:23` / `BotImProductionSeamTest.kt:23-24` 的 import；spec 仍从 classpath 读 | `:desktopApp:test --tests "*BotIm*"` 全绿；`botContractGate*` / `pluginPortInvokeGate*` 不红 |
| B0-2 | 在 desktopApp 写轻量 hosting：ControlPlane 跟随 + DriverRegistry + PluginHost + 桥接线（`DesktopExtension.kt:531-540`）+ grant reply + pluginCatalog（`Main.kt:125`） | `:desktopApp:compileKotlin`；集成判据：真派单后会话里只有一条 `bot-msg-` 消息、无 `agent-ev-`（`BotImProductionSeamTest` 的原判据） |
| B0-3 | 把 `host.extension.*` 8 处读取（§1.3）改为新 hosting；端口无实现时保持 null 降级 | `:desktopApp:test`；`RelayControllerAgentSpeechTest` / 端口相关守卫不红 |
| B0-4 | 裁决 webhook / 三端口 / 诊断日志的降级：要么迁 wired 实现，要么显式停用 | `SourceWebhookRoute` 相关测试；诊断导出测试；`staleCommentRefGate` |
| B0-5 | 全基线复测，确认编排仍在时一切绿 | 八模块测试 `--continue --max-workers=1` + 门禁全集（AGENTS §1） |

### B1 — 删除批次（仅 B0 完成后）

| 步 | 动作 | 验证 |
|---|---|---|
| B1-1 | 删 `orchestration/` 全模块、`settings.gradle.kts:76`、`desktopApp/build.gradle.kts:31`、`cli/build.gradle.kts:33`；删/迁 42+2 处测试 import 与源码级守卫 | `:desktopApp:compileKotlin`、`:cli:test`、八模块测试全集；`platformBoundaryGate` + SelfTest 仍逐条判红（判据清单同步清掉指向已删符号的项，不许钝化） |
| B1-2 | 按 §3 退役 4 道 shadow 门 + 快照/用例 + gradle 注册 + 三处同源 + `build.gradle.kts:89-109` 注释 | CI gate 清单不含这 8 个任务；其余门禁全绿；`git grep` 无残留任务名；**不**以"门 SKIP"当绿 |
| B1-3 | 按 §4 处置 `orchestratorCutoverGate`（退役或 Rust-only 改指向，需人签字）；三处同源同步 | `python3 tools/orchestrator-cutover-gate.py --check` 不再是 `FAIL (NOT VERIFIED)`；若保留则 SelfTest 仍逐条判红 |
| B1-4 | 清 §5 的 KDoc/注释 16 行 + composeApp 两语各 1 键（或都留）；3 个端口接口可选删 | `staleCommentRefGate` / `designLocaleParityGate` / `tools/unused-imports.py --check` / `cjkLiteralGate` |
| B1-5 | **零 schema 改动**：不删 `.sqm`、不加迁移、不动版本断言 | `git diff --stat` 无 `.sq`/`.sqm`；`ScreenHistoryRecordTest:228` 断言仍 25 |
| B1-6 | 真机/集成判据：IM 消息收发、bot 任务投影一条 `bot-msg-`、授信设备切换、webhook 期望行为；任一不成立即 `git revert` 整批 | 与 B0-5 基线逐条对照；bundle 在 `.agents/backups/before-b1.bundle` 可恢复 |

---

## 8. 不可逆收缩边界（诚实写清）

删除编排**不可通过配置恢复**的能力（除非 B0 已把对应部分迁走）：

- 工单编排 / 责任链 / 自愈循环 / 台账治理 / 规划推理（whole module）；
- agent 拟人化发言（`broadcastAgentSpeech` / `sendDirectAgentSpeech` 7 处，§2）；
- webhook → 触发执行、cron 自动任务（`TriggerEventDrain` / `DesktopHostScheduler`，`DesktopExtension.kt:934,959`）；
- 授信设备授权帧出口（除非 B0-2 迁 `GrantReplySender`）；
- 控制面插件派单与 bot 任务投影（除非 B0-1/2 迁桥与 hosting）；
- 4 道 shadow parity 的实时对拍能力（退役后只剩历史快照）。

**不受影响（核心 IM 底座）**：协议/编解码/传输/存储/会话消息流
（app/core 0 处编排 import）；bot 身份与消息通道（baseCapabilities #7，
桥迁移后继续工作）；插件运行时与驱动契约（agentNode / agent-contract）；
`BoardCardRev` 卡 rev 台账。
`SchedulerTaskState` / `TriggerEvent` 变休眠表；Agent DDL 留在历史迁移里不可删。

> **一句话**：旧分析说"bot 替代没接好，不能删"；今天替代接好了，但**替代住在
> 要删的房间里**。先把桥与最小装配搬出来（B0），删除才成为可判定动作；
> 直接一个 commit 删编排，桌面壳编译不过、bot 投影断、5 道门失去输入——
> 这不是乐观与否的问题，是 file:line 实测结果。

---

## 9. 证据索引（本文引用的在库文件）

- 装配：`desktopApp/src/main/kotlin/com/kapp/tenon/desktop/Main.kt:8,110-124,125,128-162,248-261`；
  `DesktopWindow.kt:59-60,76,447,767,891,1039,1048`；`DesktopHosting.kt:1218,1221,1224`；
  `DesktopPeerWindow.kt:248`；`DesktopServices.kt:159`；`DesktopTrustedDevicesPanel.kt:40,59,64,92,137,165,176,181,260`
- Gradle：`desktopApp/build.gradle.kts:31`；`settings.gradle.kts:76`；`cli/build.gradle.kts:33`；
  `orchestration/build.gradle.kts:43,45`；`composeApp/build.gradle.kts:62`；`agentNode/build.gradle.kts:26`
- 编排装配与桥：`orchestration/src/main/kotlin/com/kapp/tenon/orchestration/DesktopExtension.kt:65,223,242,303-317,323,348,360,483,531-540,646,649,677,934,959,1001,1192-1199,1930`；
  `.../botbridge/BotMessageBridge.kt:1-197`（尤其 `:163`）；`.../DesktopStageChain.kt:381`；
  `.../DesktopWorkerOrchestrator.kt:1541,1543,1550,1552,3799,3801`
- bot 口：`agentNode/src/main/kotlin/com/kapp/tenon/agent/ControlPlane.kt:214,217`；
  `ControlPlanePluginGateway.kt:466-468`；`agent/plugins/SourceWebhookRoute.kt:418-426,457`
- 门：`tools/{bot,ticket,auto-merge,quest}-shadow-parity-gate.py`（`:26/27/33,92/87/88/119,112/110/111/140,124/123/124/153,148/146/147/176`）；
  `tools/orchestrator-cutover-gate.py:19,20,84-143,155-164,179-183`；
  `AGENTS.md:79-83,138-143`；`README.md:153-157`；`.github/workflows/ci.yml:257-266`；`build.gradle.kts:83-109`
- 生产者：`orchestration/src/test/kotlin/com/kapp/tenon/orchestration/{BotShadowPluginGatewayTest:211,TicketReducerShadowPluginGatewayTest:202,AutoMergeRiskShadowPluginGatewayTest:209,QuestLifecycleShadowPluginGatewayTest:237}`
- app/composeApp：`app/.../AgentWorkstationPort.kt:11,22`；`AccessChannelPort.kt:21,29`；
  `TeamExecutionPort.kt:15,19`；`RelayController.kt:1420,1431,1471,2054,2062`；
  `RelayControllerAgentInvokeComponent.kt:1010,1057`；`SchedulerStore.kt:154,157,167,192,203`；
  `composeApp/.../values/strings.xml:915`；`values-en/strings.xml:787`
- SQL：`app/src/commonMain/sqldelight/com/kapp/tenon/db/RelayDatabase.sq:427-439,443-459,467-517`；
  `migrations/2.sqm:18,34,47,60`；`4.sqm:28,41`；`5.sqm:25,44`；`6.sqm:27`；`7.sqm:28`；
  `8.sqm:25`；`9.sqm:5`；`18.sqm:37`；`20.sqm:6`；`21.sqm:11,20,35`；
  `ScreenHistoryRecordTest.kt:228`；`SchemaSelfHeal.kt:39`；`SchemaSelfHealTest.kt:18-19,54-61`
- 旧分析与新证据：`design/runtime-evidence/remove-noncore-analysis.md:7,29-33,209,270-304,344-361`；
  `design/runtime-evidence/bot-im-production-seam.md:72-80`（桥落点理由）；
  提交 `1b6a2785`（桥接生产）、`1b6a2785`（A1）、`1b6a2785`（A1 设计债）。
