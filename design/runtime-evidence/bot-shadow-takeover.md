# bot 影子接管：插件经现有契约接管一个 agent 生命周期决策点的受控验证

> worktree `refactor/ra-orch`（起点 HEAD `e5cc12d3`），复用既定工作树、未新建 worktree。
> 本轮只加一条**影子对账受控路径**，orchestration 一行未删、26 个消费点未动、IM 路由/
> 协议/对拍门禁未改。这是影子验证，不是上线切换。

---

## 1. 选点：为什么是 `decideStateJson` / `OrchestratorBranchTable`

### 1.1 只读候选与淘汰理由

| 候选 | 输入/输出 | 副作用可观测性 | 淘汰或入选 |
|---|---|---|---|
| `DesktopWorkerOrchestrator.handlePrompt`（live 路径） | 真会话状态 + 协程 + 宿主回调 | 副作用要落到会话台账与消息帧 | **淘汰**：直接包它需要在热路径引入插件 IPC，且副作用牵连 IM 路由存活依赖，不满足「不涉及 IM 路由」 |
| `GrantDecision` / `CutoverAdmission` | 是数据模型 / 准入位，不是完整决策 | 只产出一个布尔或 verdict | **淘汰**：副作用太薄，不足以表达 5 Intent 的关键组合 |
| `TicketVerification.verify` | 依赖仓库测试命令与临时 worktree | 会把环境问题混入判定 | **淘汰**：不是纯函数，输入含机器状态 |
| **`OrchestratorStateContract.decideStateJson`（含 `OrchestratorBranchTable`）** | `stateJson + eventJson → decisionJson`，纯函数、无 IO/时钟/协程/随机 | effect 列表是**数据**：`PublishCard`/`FlipCard`→卡片状态，`CompleteTicket`→完成判定，`StartWorker`→派工，`RequestApproval`→审批，`RunTeamDispatch`→移交 | **入选** |

### 1.2 承重理由

1. **边界清晰**：入口只有两个 JSON 字符串；Kotlin 权威表 `OrchestratorBranchTable` 是纯函数；
   `RelayRustBridge.decideStateJson` 只在 native 与 Kotlin fallback 之间选一个实现，结论等价。
2. **副作用可用宿主能力端口表达**：effect 的 payload 已带 `card_spec.state` / `outcome` /
   `agent_key` / `approver` / `team_id`，正好一对一映射到脑契约五个 Intent 的 `detail` 维度；
   宿主写盘仍走原有 HostAPI/effect 执行器，插件不碰库、不构造协议帧。
3. **不涉及 IM 路由存活依赖**：本决策点当前只被测试与 shadow 调用（`RelayRustBridge` 注释即
   "no production caller is switched"），包装它不改变任何消息收发路径。
4. **覆盖五种 Intent**：代表性输入逐条覆盖 `AssignIntent` / `UpdateCardIntent` /
   `RequestApprovalIntent` / `CompleteIntent` / `HandoffIntent`（见 §3 的 5 条用例）。

---

## 2. 路径形状（真实通路）

```
fixture(tools/bot-shadow-parity-cases.json)
  ├─ 原路径：decideStateJson(state,event) → OsEffect 列表 → BrainIntentProjection → Intent 签名序列
  └─ 插件路径：BotShadowSwitch(默认 false)
       └─ 显式开 → PluginIntentDecider(注入)
            → POST /v1/plugin/task {pluginId=brain-contract-engine, prompt=WorkRequest}
            → 生产 ExternalPluginDriver 的 NDJSON 通道
            → card{brain-intent-envelope}（字段集仍由 brain-contract-spec.json 投影）
            → BrainIntentProjection.fromIntentEnvelope → Intent 签名序列
  对账：逐条有序相等 → adopted++ / 否则 fail-closed 返回原决策 + diverged++ 红账
```

- 签名格式：`IntentType|workItemId|decisionDetail`。原决策侧从 effect payload 取 detail，
  插件侧从 Intent 字段取同一维度；两条投影共用 Kotlin 的 `BrainIntentProjection` 一个规则。
- `AbortWorker` 这类宿主内部 effect 没有对应的宿主 Intent，明确不计入签名（其可观测结果由
  随后的翻卡与 Complete 承载），不是「漏映射」。
- 开关：`TENON_BOT_SHADOW_TAKEOVER` / `-Dtenon.bot.shadow.takeover`，**只有显式 true 才开**；
  未设置 = false。测试用 `BotShadowSwitch.force()` 注入，避免结论依赖机器环境。

---

## 3. 真实读数（命令 → 输出）

| 命令 | 结果 |
|---|---|
| `./gradlew --no-daemon :orchestration:test --tests '*BotShadowTakeoverTest'` | BUILD SUCCESSFUL，6/6 通过（oracle 覆盖 5 种 Intent、开关关零变化、一致采信、分歧回退、缺插件/插件异常 SKIP） |
| `./gradlew --no-daemon :orchestration:test --tests '*BotShadowPluginGatewayTest' -Dtenon.botShadow.export.out=tools/bot-shadow-parity-snapshot.json` | BUILD SUCCESSFUL，3/3 通过；真 python brain 插件经 `/v1/plugin/task` 派单 5 次 + 1 次真插件反向注入 |
| 真跑快照 `tools/bot-shadow-parity-snapshot.json` | `adopted=5 diverged=0 skipped=0`；5 条用例 plugin/original/oracle 三方逐条一致 |
| `./gradlew --no-daemon :orchestration:test` | BUILD SUCCESSFUL，`tests=682 failures=0 errors=0 skipped=1`（skip 为既有 `QuestRunnerHostFaceAcceptanceTest`；新增 1 条为真插件路径分歧注入） |
| `python3 tools/bot-shadow-parity-gate.py --check --root .` | 退出 0：`bot-shadow parity PASS: 5 cases, all five Intents covered, adopted=5 diverged=0 skipped=0 (shadow only; no cutover)` |
| `python3 tools/bot-shadow-parity-gate.py --self-test --root .` | 退出 0：`SELF-TEST PASS: 8 bad injections red + missing SKIP + require-artifact FAIL + corrupt FAIL + good snapshot green` |
| `./gradlew --no-daemon :botShadowParityGate :botShadowParityGateSelfTest :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :brainContractGate :brainContractGateSelfTest :orchestratorCutoverGate :orchestratorCutoverGateSelfTest :envDependentTestGate` | BUILD SUCCESSFUL，10/10 tasks executed |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |
| `./gradlew :orchestration:test --tests '*OrchestratorStateContractTest' -Dtenon.rust.lib=<预置 dylib 路径>` | BUILD SUCCESSFUL，4/4；`[STATE-NATIVE] native 在场已验：... 加载成功；3 个 case 的 native 与 fallback 逐字节一致；nativeCalls=3 nativeErrors=0`（真实 native 调用，不是 SKIP） |
| `./gradlew :orchestration:test --tests '*OrchestratorStateContractTest' --tests '*BotShadowTakeoverTest' --tests '*BotShadowPluginGatewayTest' -Dtenon.rust.lib=<预置 dylib 路径> -Dtenon.botShadow.export.out=tools/bot-shadow-parity-snapshot.json` | BUILD SUCCESSFUL，4/4 + 6/6 + 4/4；`[BOT-SHADOW-NATIVE] native 在场已验：5/5 对拍一致；adopted=5 diverged=0 skipped=0; nativeCalls=5 nativeErrors=0`；快照 5 条 `original==plugin` |
| 不带 `-Dtenon.rust.lib` 跑新增 native 在场变体用例 | 如实打印 `[BOT-SHADOW-NATIVE] 没验到：未配置 tenon.rust.lib，不冒充通过`（fail-closed，绝非通过） |
| 源码体量 | `orchestration/src/main` 由 84 文件 / 21990 行变为 **85 文件 / 22204 行**（新增一个文件 214 行；既有 84 文件零删除、零改动） |

### 3.1 快照里的五条签名（真跑原文）

| case | original == plugin == oracle |
|---|---|
| seat-denial-approval | `RequestApprovalIntent\|t-1\|codex` → `UpdateCardIntent\|t-1\|blocked` |
| team-hit-handoff | `HandoffIntent\|t-1\|team-9` |
| card-start-assign | `AssignIntent\|t-1\|codex` |
| worker-answered-complete | `UpdateCardIntent\|t-1\|done` → `CompleteIntent\|t-1\|done` |
| card-cancel-complete | `UpdateCardIntent\|t-1\|aborted` → `CompleteIntent\|t-1\|aborted` |

### 3.2 全量门禁的环境性红（如实记录）

按 AGENTS §1 全量跑一次（110 tasks）时出现 6 条失败，全部与本增量无关：
`:desktopApp:verifyPackagedTenonJniNative`（jpackage 产物校验）、`:groupTitleParityGateSelfTest`、
`:transportRandomDiffGateSelfTest` 等依赖 cargo/native oracle 的门。当次运行期间源码卷
可用空间从 2.6Gi 掉到 45Mi（并发 cargo + jpackage 写盘），磁盘恢复后单独重跑
`:groupTitleParityGateSelfTest`（12 红 + 缺库 SKIP，BUILD SUCCESSFUL）与
`:transportRandomDiffGateSelfTest`（全部注入判红，BUILD SUCCESSFUL）均绿。
本轮新增两门与全部源码/契约门在同一全量运行中也均为绿；不刷基线、不放宽断言。

复查（round 2）时源码卷余量已从 2.6Gi 进一步降到约 1.3Gi，在不写爆盘的前提下仍无法取得
「110 tasks 单次全绿」的读数。本轮改为对**增量相关**门禁 + 全量 `:orchestration:test`
单独复跑，均为绿（见上表）；把环境性失败当作环境问题如实记录，不冒充全量已绿。

复查（round 3）源码卷余量约 1.4Gi，且卷上同时有其它工作树的 Gradle/Kotlin daemon 在跑
（`GRADLE_USER_HOME` 18Gi 与该卷共享）。此时强行单次跑全量门禁不仅仍会撞磁盘红，还会把
最后一个可用Gi 吃掉、连累其它 agent 的构建，因此**不冒充已绿**。本轮再次单独复跑
增量 10 门（BUILD SUCCESSFUL，10/10 executed）、`bot-shadow-parity-gate --check` /
`--self-test`（退出 0）、`unused-imports --check`（OK），全量 `:orchestration:test`
UP-TO-DATE（输入未变，沿用 round 2 的 682/0/0/1 读数）。「110 tasks 单次全绿」仍是唯一
未取得的环境性判据，需待该卷可用空间恢复后再由人工执行。

### 3.3 反向注入（逐条判红，不是靠断言自觉）

`:botShadowParityGateSelfTest` 与 `:botShadowTakeoverTest` 已钉：

- 翻转某一条 Intent（`BogusIntent`）→ 红；
- 插件恒错（全部 case 换野 Intent）→ 红；
- 开关关却记插件采信（`adopted=0` 但快照带 plugin）→ 红；
- 分歧计数非 0 / `skipped` 非 0 / 少一条 case / 多一条 case / schema 漂移 → 红；
- 缺快照 → **SKIP** 并打印 `this is NOT a pass`（`--require-artifact` 升 FAIL）；插件缺席 →
  原路径返回、ledger 记 `SKIPPED`、零 adopted。

### 3.4 真插件路径反向注入（分歧红账也来自真 `/v1/plugin/task`）

上一轮的分歧红账只来自 fake decider 与 gate 快照注入。本轮补上**真插件路径**的反向注入：
`BotShadowPluginGatewayTest.realPluginFaultIsFailClosedAndRed` 用插件自带的 opt-in
`TENON_BRAIN_FAULT=wild-intent` 启动受管 python 插件，让一个错误的 `BogusIntent` 真的穿过
`/v1/plugin/task` 的 NDJSON 桥回到宿主，再走同一条 `decideStateJsonWithBotShadow` 对账。

真跑读数（JVM 测试报告原文）：

```
[BOT-SHADOW][real-fault] diverged=1 record=ShadowRecord(caseId=seat-denial-approval,
  verdict=DIVERGED, original=[RequestApprovalIntent|t-1|codex, UpdateCardIntent|t-1|blocked],
  plugin=[], detail=) (real /v1/plugin/task path, NOT a pass)
```

- 测试先断言原始 card 信封里**确实出现** `BogusIntent`，排除「其实是测试替身/根本没注入」的假红；
- 返回值逐字等于原决策（fail-closed），`adopted=0 / diverged=1 / skipped=0`；
- `BogusIntent` 无宿主投影 ⇒ 插件签名序列为空，与原序列分歧被记红，不是被当成「一致」。

> 口径边界：`brainContractGate` 会把 `BogusIntent` 判为**非法插件输出**并拒收；本门刻意不复用
> 那条校验——这里要测的是「插件确实给出了错误结果时，宿主对账是否 fail-closed 并记红」，
> 不是再验一遍契约字段合法性（那条由 `brainContractGateSelfTest` 守）。两门互补，不互相替代。

### 3.5 CI 里 SKIP 不得冒充绿（round 3 加固）

`botShadowParityGate` 的 Python 量具在**缺快照**时返回退出码 2（打印 `SKIP ... this is NOT a
pass`），Gradle 任务把 2 映射成一条 lifecycle 信息、不算失败；只有显式 `--require-artifact`
才升为退出码 1。round 1/2 只在 `AGENTS.md` / `README` / `ci.yml` 登记了门名，`ci.yml` 的
requireArtifact 列表里**漏了本门**——后果是 CI 上若快照缺失会静默 SKIP 而整条流水线仍绿，
与其余 10 个 parity 门（都在 CI 传了各自的 `-P*.requireArtifact=true`）口径不一致。round 3
补上 `-PbotShadowParity.requireArtifact=true`（ci.yml 一行），并做反向注入验证：

```
# ci 现有参数下（不带 flag）：缺快照 -> 退出 2 / gradle BUILD SUCCESSFUL（SKIP，绝非通过）
$ python3 tools/bot-shadow-parity-gate.py --check --root . --snapshot /tmp/missing.json
SKIP: no real-path snapshot at /tmp/missing.json (...); this is NOT a pass
exit=2

# 带上 CI 新增 flag：缺快照 -> 退出 1 / gradle BUILD FAILED
$ python3 tools/bot-shadow-parity-gate.py --check --root . --snapshot /tmp/missing.json --require-artifact
FAIL: SKIP: no real-path snapshot at /tmp/missing.json (...); this is NOT a pass
exit=1
$ ./gradlew :botShadowParityGate -PbotShadowParity.requireArtifact=true \
    -PbotShadowParity.snapshot=/tmp/missing.json   ->  BUILD FAILED (exit 1)
```

正常快照在 `--require-artifact` 下仍绿（`BUILD SUCCESSFUL`，1/1 executed），排除「加固后
把正常路径也判红」。本加固只让 CI 的判据更严，不改量具的判定逻辑、不让绿变红、不删用例。

### 3.6 native 在场的影子对拍（round 4）

前几轮的读数都来自 fallback：`BotShadowTakeoverTest` / `BotShadowPluginGatewayTest` 的 `setUp()`
用 `RelayRustBridge.forceUnavailableForTest()` 强制 Kotlin 参考实现，快照里的 `original` 也是
Kotlin 决策。本轮补上 native 在场的读数，**不改任何生产代码、开关或消费点**（只动测试）。

- 预置 dylib `libtenon_jni.dylib`（3.2M，带 `Java_com_kapp_tenon_orchestration_RelayNative_decideStateJson`
  符号）经 `-Dtenon.rust.lib=<路径>` 显式传入；`OrchestratorStateContractTest.nativeTypedEntryMatchesFallbackByteForByte`
  真加载成功并打印 `[STATE-NATIVE] native 在场已验：... 3 个 case 的 native 与 fallback 逐字节一致；nativeCalls=3 nativeErrors=0`。
- 在 `BotShadowPluginGatewayTest` 新增 `nativeDecisionAgreesWithRealPluginProjectionForAllFiveIntents`
  （原用例语义不动，真插件仍经 `/v1/plugin/task` 派单）：native 决策由 `RelayRustBridge.decideStateJson`
  真调 dylib 产出，逐 case 与 Kotlin fallback 逐字节比对，再把它投影成 Intent 三元组，与真插件信封、
  独立 oracle 三方对拍，并驱动影子包装在同一批字节上仍记 AGREED。真跑读数（JVM 测试报告原文）：

```
[BOT-SHADOW-NATIVE][gateway] seat-denial-approval: native==fallback==plugin [RequestApprovalIntent|t-1|codex, UpdateCardIntent|t-1|blocked]
[BOT-SHADOW-NATIVE][gateway] team-hit-handoff: native==fallback==plugin [HandoffIntent|t-1|team-9]
[BOT-SHADOW-NATIVE][gateway] card-start-assign: native==fallback==plugin [AssignIntent|t-1|codex]
[BOT-SHADOW-NATIVE][gateway] worker-answered-complete: native==fallback==plugin [UpdateCardIntent|t-1|done, CompleteIntent|t-1|done]
[BOT-SHADOW-NATIVE][gateway] card-cancel-complete: native==fallback==plugin [UpdateCardIntent|t-1|aborted, CompleteIntent|t-1|aborted]
[BOT-SHADOW-NATIVE] native 在场已验：5/5 对拍一致；adopted=5 diverged=0 skipped=0; nativeCalls=5 nativeErrors=0
```

| case | native == fallback == plugin 签名 |
|---|---|
| seat-denial-approval | `RequestApprovalIntent\|t-1\|codex` → `UpdateCardIntent\|t-1\|blocked` |
| team-hit-handoff | `HandoffIntent\|t-1\|team-9` |
| card-start-assign | `AssignIntent\|t-1\|codex` |
| worker-answered-complete | `UpdateCardIntent\|t-1\|done` → `CompleteIntent\|t-1\|done` |
| card-cancel-complete | `UpdateCardIntent\|t-1\|aborted` → `CompleteIntent\|t-1\|aborted` |

- **fail-closed 未放宽**：不带 `-Dtenon.rust.lib` 时新用例打印 `[BOT-SHADOW-NATIVE] 没验到：未配置
  tenon.rust.lib，不冒充通过` 并 SKIP；dylib 加载失败则 `assertTrue(loadFrom)` 直接判红。
  `nativeCalls` / `nativeErrors` 读数保证「在场」不是嘴上说——native 没真被调用或未达 5 次即红。
- 这补的是**本机 JVM 真 dylib** 的边界，不是真机；也不改变「5 条代表性输入、非穷尽」与「无生产切换」的结论。

---

## 4. 单一源与不变量

- 契约字段集、版本、幂等键成分仍只读 `agent-contract/brain-contract-spec.json`；插件决策模式
  逐字段从 spec 取 producer，spec 多一个无 producer 的字段就拒装，不造第二份契约。
- 用例与期望只写在 `tools/bot-shadow-parity-cases.json`，Kotlin 测试与 Python gate 读同一份。
- Intent 覆盖集从 spec 的 `intentTypes` 派生，不在 gate 里硬编码第二份枚举。
- orchestration 侧只新增一个文件；插件侧只在 `TENON_BRAIN_MODE=decision` 时分流，
  默认模式仍是原来的 `[UpdateCardIntent, CompleteIntent]`，既有 spike 语义不变。
- 门禁清单已按 §2.7 的三处同源同步：`AGENTS.md` / `README.md` / `.github/workflows/ci.yml`。

---

## 5. 诚实边界（这不是通过就切换）

1. **这是影子验证**：原 orchestration 决策一行未下线，26 个消费点未改；影子包装函数当前没有
   生产调用方，宿主若要真实接管需要显式注册 decider 并做人工灰度。
2. **真机未验**：证据来自 JVM 真跑 + 真 python 插件进程 + 回环 HTTP，未在真机双跑，
   也未接桌面/移动 UI 的卡片渲染。
3. **覆盖不是穷尽**：5 条代表性输入覆盖五种 Intent，不等于覆盖分支表的全部 effect 组合；
   反向注入既有 fake decider 与 gate 快照注入，也有真插件路径的 `wild-intent` 分歧，但只覆盖
   一条分歧形态，不等于穷尽所有分歧类型；随机差分/长时间双跑仍需后续轮次。
4. **native 边界：本机 JVM 真 dylib 已验（round 4）**。预置 `libtenon_jni.dylib` 经 `-Dtenon.rust.lib`
   显式加载成功：`OrchestratorStateContractTest` 打印 `[STATE-NATIVE] native 在场已验：... 3 个 case 的
   native 与 fallback 逐字节一致；nativeCalls=3 nativeErrors=0`；新增 native 在场影子变体打印
   `[BOT-SHADOW-NATIVE] native 在场已验：5/5 对拍一致；adopted=5 diverged=0 skipped=0; nativeCalls=5 nativeErrors=0`
   （见 §3.6）。缺 native 时两处都如实打印「没验到」并 SKIP，绝不冒充通过。
   边界仍在：只覆盖上述 3+5 条输入（非穷尽分支表组合）、只是本机 JVM 真跑（非真机）、不打开任何开关、
   不下线 orchestration，任何正式切换仍需人工评审与真机双跑。
5. **签名是对账口径，不是全字段相等**：比较的是 `IntentType|workItemId|decisionDetail` 三元组；
   patch 正文/idempotencyKey 由既有 `brainContractGate` 与插件 spike 分别守，不在此门重复断言。
6. **正式切换需人工**：开 `TENON_BOT_SHADOW_TAKEOVER=true` 只是让两侧都跑并对账，返回值永远是
   原决策；任何「让插件结果成为生产结果」的改动都必须经人工评审与真机双跑后再决定。
