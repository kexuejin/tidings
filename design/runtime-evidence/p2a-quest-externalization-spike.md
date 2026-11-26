# P2-A 可行性 spike：Quest 自动化闭环「有状态编排体整体进程外化」

> 口径 A（用户已裁）：决策点 **+ 调用者（有状态编排体）** 一起搬进插件。本轮是 A 的第一步——
> **只探查、只给证据、不改生产代码、不开开关、不下线原路径、不合并**。
>
> 工作树：`refactor/ra-orch` @ `d375a00a`（HEAD 已核对，探查前后 `git status` 均为空）。
>
> **一句话结论：部分可行（Partial）。** 影子级 trace 对拍可行且代价可控（与已交付的三层无状态
> 决策影子同构，只是对拍对象从「单 verdict」升级为「trace」）；但「决策点 + 调用者整体外移」的
> 真切换在**当前插件底座上不成立**——存在 5 个具体 blocker，其中最硬的是：现有 NDJSON 协议是
> **宿主发起、插件应答的单向事件流，没有「插件调宿主端口并等结果」的通道**，而 QuestRunner 的
> `runTask`/`runGateChecks`/`autoMergeDecider` 三个 suspend 端口全部要求返回值。要跨过去必须新增
> 宿主反向端口与一批代理面——那是一个新工程，不是一个 slice。不给出「可行」的乐观结论。

---

## 0. 承重背景（不推翻，作为判据）

- 已交付三层影子层：`bot` / `ticket` / `auto-merge`，均为**无状态决策点**的进程外对拍。
  三者成功的共同前提是：**宿主把所有输入一次性准备好 → 单次派单 → 插件算完吐一个 verdict →
  宿主对拍**。插件从不回调宿主，也从不执行 effect。证据：
  `examples/plugins/ticket-reducer-shadow/main.py:3-12`（"receives a decision input …
  re-implements … emits … as an NDJSON card event … never executes an effect"）。
- 本轮候选 = Quest 自动化闭环。`QuestRunner`(698) + `QuestSerialMergeLock`(129) +
  `QuestAutomationExecutor`(126) + `QuestAuthWaitDetector`(87) + `QuestGitCli`(74) +
  `QuestCliErrorTail`(35)，行数与 handoff 逐字吻合（本机 `wc -l` 实测）。
- 装配点单一：`orchestration/.../DesktopExtension.kt:704` 构造 `QuestRunner`，
  四个 suspend 端口在 `:706` / `:728` / `:820` 就地注入。

---

## 1. 依赖分析（逐类，文件:行号佐证）

### 1.1 总表

| 类 | 进程内专属状态/副作用 | 可经端口/NDJSON 承载 | 判定 |
|---|---|---|---|
| `QuestRunner` | `active`/`dedup`/`mergeMutex`/`inFlightJobs`（`:125-132`）；`database` 直读直写（`:8,73,142,166,179,201,224,363,492,658`，共 8 处 `relayDatabaseQueries`）；`File` 工作树/patch（`:65,267-268,285,616-640`）；门禁 `ProcessBuilder("/bin/sh","-c",…)`（`:433`）；`Job.cancel()` 取消链（`:132,334,470-479,471-474`） | `onNotice`（`:66`，单向事件）；`runTask`/`runGateChecks`/`autoMergeDecider`（`:75-82`，**需返回值**） | **主体必须留宿主代理**：状态可随插件走，但 DB / 取消链 / 主仓写不可 |
| `QuestSerialMergeLock` | `mergeMutex`（`:34`）；`git merge --ff-only` 推进**宿主主仓 HEAD**（`:105-119`）；`mainWorkspace` 脏态断言（`:59-76`） | `runGateChecks`（`:26,93`，需返回值） | **留宿主代理**：ff-only 合宿主主仓 = 宿主级高危写 |
| `QuestAutomationExecutor` | 无自有状态；直接调 `mergeLock` + `onNotice`（`:21-30`） | 通知是单向事件；`handleQuestCompletion` 的 outcome 是返回值 | **可随编排体走**（前提是 mergeLock/通知代理就位） |
| `QuestAuthWaitDetector` | 纯函数 object，`isAuthWaitLine`/`decorateError`（`:42,59`），无状态 | 入参/出参都是字符串与枚举 | **可整体外移**（纯逻辑，零副作用） |
| `QuestGitCli` | 无状态 object，但 `ProcessBuilder("git")` + 环境加固 + 超时杀进程（`:34-73`） | `GitOutput(exitCode,stdout,stderr)` 可作端口返回 | **边界项**：执行体可随插件走（插件是普通子进程），但操作对象若是宿主主仓则必须代理 |
| `QuestCliErrorTail` | 纯函数 object，`capture`/`merge`（`:23,31`），无状态 | 字符串进字符串出 | **可整体外移**（纯逻辑） |
| （邻接）`QuestInterventionHub` | `pendingInputs: ConcurrentHashMap<String, CompletableDeferred<String>>`（`:37`）；直写 `QuestSuspendedState` 表（`:57-61`）；超时/重入 CAS（`:48,87,97`） | `submitHumanInput` 等入口需宿主 UI 触发 | **留宿主代理**：协程原语不可序列化 + DB 直连 |
| （邻接）`TicketDedupStore` | 纯内存 `LockedMap`（`:16,36-44`）；KDoc 明写「单进程内」（`:7-10`） | `claim`/`findQuestId` 可端口化 | **随编排体走**（影子双跑期须保证唯一权威，见 §2.2） |

### 1.2 「能整体外移」清单

1. **纯决策/变换逻辑**：`QuestAuthWaitDetector`（auth 行检测 + 失败改写）、
   `QuestCliErrorTail`（error tail 归一）、`QuestAutomationExecutor` 的 outcome→notice 映射
   （`QuestAutomationExecutor.kt:39-125` 的状态机分支）。这些无状态、无副作用，
   与已交付三层影子的形态完全一致。
2. **易变编排状态**：`active` / `dedup` / `mergeMutex` / `inFlightJobs`
   （`QuestRunner.kt:125-132`）。**这正是 A 相对 B 的优势**：整体搬进插件进程后，
   这些状态随编排体一起走，不需要像 B 那样跨进程同步。
3. **worktree 内的 git/file 操作**：`landCommit`（`QuestRunner.kt:616-640`）、
   `QuestGitCli.run`（`QuestGitCli.kt:34-73`）、门禁子进程（`QuestRunner.kt:431-449`）——
   **技术上**可在插件进程执行（插件是普通子进程，见 §2.3），前提是操作对象仅限 quest worktree，
   不碰宿主主仓。

### 1.3 「必须留宿主代理」清单

1. **`database` / 台账**：`RelayDatabase` 是宿主 SQLDelight 单写者，
   `QuestRunner` 有 8 处直接查询调用（`:142/166/179/201/224/363/492/658`），
   `recoverFromLedger`（`:198-248`）/ `resumeQuest`（`:488-555`）全部围绕它。
   插件不能直连（两进程写同一 SQLite + SQLDelight 单写者 = 损坏风险）。
2. **`runTask` 端口的真实实现**：`DesktopExtension.kt:728-817` →
   `createdPlane.executeCliTask`（`:758`），内含沙箱（`WorktreeSandboxExecutor`，
   取消沿挂起链 TERM CLI 进程树，见 `QuestRunner.kt:129-131,464-468`）、
   日志泵 `controller.acceptQuestStreamLine`（`:769`）、artifact patch 捕获（`:765`）、
   auth 探针与驱动词表（`:733-746,793-799`）。**这不是薄端口，是宿主控制面的半壁**。
3. **`onNotice` 端口的真实实现**：`DesktopExtension.kt:706-726` →
   `controller.handleAssistantQuestNotice`（`:707`）+ 跨端
   `controller.sendQuestNoticeTo(target, notice)`（`:719`）+ 本地
   `wireNoticeTargets` ConcurrentHashMap（`:703,709,724`）。跨设备投递是宿主能力。
4. **`autoMergeDecider` 端口的真实实现**：`DesktopExtension.kt:820-843` →
   读 `controller.state.value.settings.selfIterationPolicy`（`:821`）+
   `AutoMergeGate.runGate/decide`（`:825,829`）+ `AutoMergeReviewer`（AI 评审，`:834`）。
5. **调用面（A 口径里「调用者」的真正所指）**：全部是宿主生命周期，无法搬进插件——
   `scope.launch { questRunner.confirmMerge/cancelQuest/resumeQuest }`
   （`DesktopExtension.kt:1041,1074,1060,1068,1082`）、开机 `recoverFromLedger`（`:1144`）、
   派单入口（`:859-876,932`）。A 口径下宿主仍须保留一层「调插件的薄客户端」，
   只是调用方向反过来。

---

## 2. 三类关键难点判定

### 2.1 suspend 回调跨进程：**当前协议不支持，需新增反向端口（blocker #1）**

**代码事实（单向性逐条佐证）：**

- `ExternalPluginDriver`（宿主→插件的唯一驱动）四个成员的路由表见
  `agentNode/.../drivers/ExternalPluginDriver.kt:28-35`：`/session/open`、`/task/execute`（NDJSON
  **流式应答**）、`/task/action`、`/task/queryProgress`；探测 `/healthz`（`:34`）。
  **全部由宿主发起 HTTP，插件只应答**。KDoc 明写「主程序内置唯一的插件驱动 …
  把 [AgentDriver] 的会话生命周期成员转发给进程外插件的回环 HTTP IPC」（`:22-24`）。
- 事件行类型只有 `thought/token/tool/card/finished/error`
  （`ExternalPluginDriver.kt:196-220`）。它们是**单向通知**，没有 requestId / 关联 id /
  「宿主回执」信封——无法表达「插件问一句、宿主答一句」。
- `/v1/plugin/task`（宿主侧唯一派单口）实现在
  `agentNode/.../ControlPlanePluginGateway.kt:282-334`：宿主**按住一条 handler 线程等整段
  插件任务跑完**（`:297-300`，`CarrierHold.PLUGIN_TASK_MS = 10 min`，见
  `agentNode/.../CarrierHold.kt:67`），把事件收集进 `collected`（`:301-308`），
  末尾返回**一个** JSON（`:322-333`）。没有中途把请求打回宿主再等的机制。
- `/v1/plugin/action`（卡片动作回传）也是宿主→插件：`ControlPlanePluginGateway.kt:743-748`。

**逐个端口判定：**

| 端口 | 返回类型 | 现有 NDJSON 能否承载 | 判定 |
|---|---|---|---|
| `onNotice` | `Unit` | 可映射为插件事件行（效仿 `card`/`error`），宿主消费 | **可承载**（但仅在同一 `task/execute` 生命周期内；跨任务的主动通知无通道） |
| `runTask` | `CliTaskRun` | **不能**——无 request/response 关联 | **需新增宿主反向 port-invoke 路由** |
| `runGateChecks` | `Boolean` | 同上 | **需新增** |
| `autoMergeDecider` | `Boolean` | 同上 | **需新增**（且还要带宿主策略/AI 评审，见 §1.3-4） |

**不是物理不可能**：插件已有回环地址 + token——
`examples/plugins/ticket-reducer-shadow/main.py:205` 读 `TENON_CONTROL_URL`（默认
`http://127.0.0.1:8788`），并向 `/v1/plugin/register` POST（`:223`）；token 门见
`agentNode/.../PluginTokenGate.kt:12-33`。所以「加一条宿主反向路由」
在**架构上可行**，但它是**新增生产面**（新路由 + typed 契约 + gate + self-test），
不在本轮「零生产改动」范围；本轮只能如实记为 **blocker**。

**附带风险**：即使加了反向端口，调用链会变成
`宿主 → 编排插件 → 宿 port → CLI 驱动插件`，宿主在两层各按一条 handler 线程，
10 min carrier 预算叠加，嵌套/死锁面需专门验证——不是「加个端点就完」。

### 2.2 内部状态：**易变部分可随插件走（A 的优势成立）；恢复与取消不成立（blocker #2/#3）**

- `active`/`dedup`/`mergeMutex`/`inFlightJobs`（`QuestRunner.kt:125-132`）都是进程内对象，
  整体搬进插件即随行，**A 相对 B 的优势真实存在**。
- **重启/崩溃恢复语义**：原 Kotlin 路径的这四个状态在宿主重启时**同样全部丢失**；
  恢复靠宿主 SQLDelight 台账 `recoverFromLedger`（`:198-248`）/ `resumeQuest`（`:488-555`）。
  插件进程被 `PluginHost` 管理、可被判定离线重启，脆弱性不低于宿主进程，
  所以「内存态不持久、靠台账恢复」是**同等语义，可接受**。
  但台账在宿主 DB（§1.3-1），插件无法读 ⇒ **恢复能力本身必须经新增端口代理**。
  这不是「插件也接受同等语义」就能绕过的：语义相同，物理位置不同。
- **取消链路是进程内专属、不可序列化**：`inFlightJobs` 存的是活的 Kotlin `Job`
  （`:132`），`cancelQuest` 调 `job.cancel()`（`:471-474`），取消沿挂起链传播进沙箱看门狗
  TERM CLI 进程树（`QuestRunner.kt:129-131,464-468`）；
  `QuestInterventionHub.pendingInputs` 存 `CompletableDeferred`
  （`QuestInterventionHub.kt:37`）。两者都不可能跨 NDJSON 边界。
  若编排体在插件，则 Job 与 CLI 进程必须**同在插件进程**取消才有效；
  宿主 UI 触发的 cancel（`DesktopExtension.kt:1074`）反而变成**需要一条宿主→插件信号**。
- **幂等双权威风险（仅影子双跑期）**：`TicketDedupStore` KDoc 明写「单进程内相同 clientToken
  到达时直接返回已有 questId」（`TicketDedupStore.kt:7-10`）。影子期若宿主 Kotlin 路径与插件
  路径同时活着，dedup 会分裂到两个进程，**同一 clientToken 可能被两边各开一单**。
  必须在影子设计里钉死「只有宿主是开单权威，插件只做 replay 不开真单」（§3）。

### 2.3 File / git / database 副作用与安全边界：**分片判定（blocker #4/#5）**

- **插件无 OS 级沙箱**：`PluginHost` 用 `ProcessBuilder(command).directory(workDir)`
  + `builder.environment().putAll(env)` 拉起普通子进程
  （`agentNode/.../plugins/PluginHost.kt:382-389`）。所以「插件里能不能 `File`/`git`/跑
  `/bin/sh`」——**技术上能**，没有拦截。
- **但「能」不等于「边界成立」**：
  1. `QuestSerialMergeLock.rebaseAndMerge` 的终点是在**宿主主工作区**执行
     `git merge --ff-only questCommitSha`（`QuestSerialMergeLock.kt:105-119`），推进宿主 main HEAD，
     并先断言主仓分支与绝对干净（`:59-76`）。让插件执行它 = 把宿主主工作区与 `.git` 的
     写权限交给插件进程，与 fail-closed 信任模型冲突，也直接压到本仓 §2.8 的
     符号链接/递归删除血泪禁令上。**必须留宿主代理**。
  2. `database` 是宿主 SQLDelight 单写者（§1.3-1），**必须留宿主代理**。
  3. worktree 内 git / patch / 门禁 `/bin/sh`（`QuestRunner.kt:616-640,431-449`）只作用于
      quest 自己的 worktree，**可留在插件**，但门禁命令文本来自宿主配置，需随请求传入。
- **建议的最小可信边界**：插件进程只碰 quest worktree 内的 file/git 与门禁子进程；
  **宿主主仓 ff-only 合流、台账读写、跨端通知、取消/恢复/确认入口**全部留在宿主，
  由新增的反向 port-invoke 路由转发。这样插件拿到的写权限与它承担的职责相称。

---

## 3. 最小可判定实现路径（建议，本轮不实施）

### 3.1 第一个可验证切片：**trace 级影子，零反向通道、零生产写**

不要从「把整个 QuestRunner 搬进插件」起步。做与三层影子同构、但对拍 **trace** 的影子：

1. **输入**：把 Quest 生命周期切成确定性的「输入脚本」——
   `dispatch → runTask 结果（注入） → landCommit 结果（注入） → gate 结果（注入） →
   autoMergeDecider 结果（注入） → merge 结果（注入） → 终态`。
   所有端口结果**由宿主预先造好并塞进派单 prompt**（效仿
   `ticket-reducer-shadow` 把 stateJson/eventJson 塞进 prompt，`main.py:3-8`）——
   **因此不需要 §2.1 的反向端口，也不需要真 git/DB/CLI**。
2. **被对拍对象**：新增 `quest-lifecycle-shadow` python 插件，用**独立最短状态机**重放
   QuestRunner 编排逻辑（不是 Kotlin 的拷贝，是 differential oracle），吐出有序 trace。
   宿主侧用现有 `QuestRunnerTest` 的注入假端口（`orchestration/src/test/.../QuestRunnerTest.kt`）
   记录同一 trace。**QuestRunner/DesktopExtension 一行不改**。
3. **对拍什么（stateful 版「对拍」的答案）**——**不是**单个 verdict，而是四段有序序列：
   - **(a) 通知事件序列**：每条 notice 的 `status/rev/clientToken/convId/questId`
     （对应 `QuestRunner.notify` `:667-690`、`QuestAutomationExecutor` 各分支 `:47-123`）；
   - **(b) port 调用序列**：按序出现 `runTask → gate → autoMerge → merge` 及各自入参摘要
     ——这证明「编排流程」一致，而不只终态一致；
   - **(c) 台账状态转换序列**：`RUNNING → FAILED/WAITING_INPUT/COMPLETED/PAUSED/CONFLICT`
     （对应 `completeQuest` `:585-609`）——这证明「状态机」一致；
   - **(d) 终态 `DispatchResult`（Started/Duplicate/Rejected + terminalStatus）**。
   **不要**对拍 File 绝对路径、UUID questId、时间戳等非确定量：用注入固定 questId/prompt，
   与现有测试一致。
4. **门禁与默认关**：新增 `questShadowParityGate` + `SelfTest`，用例单一源
   `tools/quest-shadow-parity-cases.json`；缺快照 = SKIP 并打印「这不是通过」，
   `--require-artifact` 升 FAIL（与 `bot/ticket/autoMerge` 三门禁同纪律，
   见 `AGENTS.md §2.1` 对应条目）；开关默认关、fail-closed；插件**只 replay 不开真单**
   （钉死 §2.2 的 dedup 双权威）。
5. **判据**： trace 四段逐项一致即「影子可行」；任一分歧计数 >0 即红。此步**确实可判定**
   「有状态编排逻辑能否被进程外等价表达」——这是 A 的第一块可判定基石。

### 3.2 第二步（独立 spike，不在本轮）：反向端口往返

trace 影子证明等价后，再单独立项验证 §2.1：
新增一条 host route（形如 `/v1/plugin/port/invoke`，入参 `requestId/port/args`，
token 门 + port allowlist + 超时 fail-closed + typed 契约 + gate/self-test），
先只放 `runGateChecks: Boolean` 一个最简端口做一次真往返。
**这一步才第一次触碰生产底座**，需单独评审。

### 3.3 A 真切换的完整代价（给决策者的账单，不是本轮交付）

影子 + 反向端口之后，仍须补齐：
台账读写代理（§2.2）、宿主主仓 ff-only 合流代理（§2.3）、取消/恢复/确认/派单四类调用面
反向路由（§1.3-5）、插件侧沙箱与看门狗等价物（§1.3-2）、影子期 dedup 唯一权威（§2.2）。
**这是一个多阶段工程（≈ P2-B），不是一个可在本轮硬做的完整实现。**

---

## 4. 诚实结论与 blocker

**结论：部分可行（Partial）。**

- **可行的部分**：Quest 闭环中的**纯逻辑与编排状态**（6 类中的
  `QuestAuthWaitDetector` / `QuestCliErrorTail` / `QuestAutomationExecutor` 的状态机映射，
  以及 `active`/`dedup`/`mergeMutex`/`inFlightJobs` 四个易变状态）可以整体进插件；
  以 §3.1 的 trace 影子做「最小可判定切片」是**明确可行、代价可控**的，
  且与已交付的三层影子纪律一致。**A 的第一步探查本身成功**。
- **当前底座上不可行的部分（必须作为 blocker 如实上报）**：

| # | Blocker | 代码事实 |
|---|---|---|
| 1 | **无 plugin→host request/response**：NDJSON 是宿主发起的单向事件流，`/v1/plugin/task` 宿主按线程等整段任务、末尾返回单个 JSON；三个有返回值的 suspend 端口无法承载 | `ExternalPluginDriver.kt:28-35,196-220`；`ControlPlanePluginGateway.kt:282-334,297-300,322-333` |
| 2 | **恢复依赖宿主 SQLDelight 台账**，插件不能直接读；「同等内存语义」不等于「同等恢复能力」 | `QuestRunner.kt:8,73,142,198-248,488-555` |
| 3 | **取消/挂起绑定协程原语**：`Job` / `CompletableDeferred` 不可序列化，取消沿挂起链 TERM 宿主沙箱进程树 | `QuestRunner.kt:132,129-131,470-479`；`QuestInterventionHub.kt:37` |
| 4 | **主仓 ff-only 合流是宿主高危写**，交给插件即把宿主主工作区/`.git` 写权限外授，安全边界不成立 | `QuestSerialMergeLock.kt:59-76,105-119`；`PluginHost.kt:382-389` |
| 5 | **调用面是宿主生命周期**（UI 卡动作/开机恢复/调度器），无法「随编排体搬进插件」，必须新增反向路由 | `DesktopExtension.kt:1041,1060,1068,1074,1082,1144,859-876` |
| 6（影子期） | dedup 是单进程内存态，双跑会分裂成两个开单权威 | `TicketDedupStore.kt:7-10,16,36-44` |

**对 A 口径的建议调整**（不擅改，仅供裁决）：
- 选项①：接受 §3.2/§3.3 的新底座工程（反向端口 + 台账/合流代理 + 取消恢复路由），
  把 A 重新排期为一个多阶段计划，而不是本次「整体外移」一刀切。
- 选项②：把本次 A 收敛为**「有状态编排 trace 影子层」**——验证编排逻辑可被进程外等价表达，
  保留宿主副作用执行者与开单权威。它比三层无状态影子多一层状态机对拍，仍是真实增量，
  但不宣称「整体外移已完成」。

无论哪个选项，**都不应低估难度去硬做一个假的外移**：那会复现本仓最贵的一类缺陷
（发送侧一切正常、接收侧什么都没有——此处等价于「插件吐了一串 trace、宿主主仓/台账纹丝不动」）。

---

## 5. 自检与证据状态

- **HEAD 核对**：探查前 `git rev-parse HEAD = d375a00a…`，分支 `refactor/ra-orch`；
  探查结束 `git status --short` 为空（**生产代码零改动**）。
- **apply 脚本与门禁 py 仍在 HEAD**（提交证据前自检，按硬约束逐项 `git cat-file -e HEAD:<path>`）：
  `tools/auto-merge-shadow-apply.sh` / `tools/auto-merge-shadow-parity-gate.py` /
  `tools/ticket-shadow-apply.sh` / `tools/ticket-shadow-parity-gate.py` /
  `tools/bot-contract-apply.sh` / `tools/bot-shadow-parity-gate.py` 全部 `AT-HEAD`。
- **无临时实验代码**：本轮为纯静态代码探查，未建 `tools/` 或测试目录实验文件。
- 证据去处：`design/runtime-evidence/`（符合 §6「文字入库、截图不入库」，非 `docs/`）。
