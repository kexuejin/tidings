# P2 第一个影子增量：`TicketReducerHost.decide` 的进程外对拍验证（不接生产）

> worktree `refactor/ra-orch`（起点 HEAD `d375a00a`），复用既定工作树、未新建 worktree。
> 本轮只加一条**影子对账受控路径**：`DecideWithPluginShadow` 包装函数 + 一个进程外 Python
> 插件 + 一道对拍门禁。生产调用链 `DesktopWorkerOrchestrator.decidePromptBranch` →
> `TicketReducerHost.decide` 一行未改、未接、未下线；任何开关默认关闭。
> 这是影子验证，不是上线切换，也与 A/B 整块外移口径的决定无关。

---

## 1. 选点理由（为什么是这个决策点）

承重事实来自 HEAD 的 `design/P2-FIRST-TARGET-ANALYSIS.md`（round 26 静态核实），本轮复核未推翻：

| 判据 | `TicketReducerHost.decide(stateJson, eventJson)` |
|---|---|
| 真实生产消费者 | 有：`DesktopWorkerOrchestrator.kt` 的 `decidePromptBranch` → `TicketReducerHost.decide`，在真实工单编排流上（区别于被否决的 `decideStateJson`——其调用点几乎全在测试） |
| 纯数据边界 | 入参两个 JSON 字符串；出参 `List<TicketEffect>`（type + 字段），`executeEffects` 只解析不落地、无 IO/协程/时钟 |
| 进程外可判定 | 五分支输出可规范化为 effect-type 序列：abort=`AbortWorker,Terminal` / blocked=`ResumeBlockedWorker` / steer=`SteerWorker` / discuss=`StartDiscussion` / new=`StartWorker`，五条互不相同 |
| 与既有范本同构 | P0 bot 契约 / P1 CLI adapter / bot 影子接管：进程外 + NDJSON + 纯数据进出 |

被否决的候选与理由见 HEAD 分析文档 §1（`decideStateJson` 生产无真实消费者 = 假增量）。
本轮**不动** `DesktopWorkerOrchestrator` / `decidePromptBranch` 的生产实现：A 整块外移 /
B 半外移的口径是用户裁决，属于授权边界外。

---

## 2. 路径形状（真实通路）

```
fixture(tools/ticket-shadow-parity-cases.json)  ── 原路径：TicketReducerHost.decide(state,event) → List<TicketEffect> → effect-type 序列
                                                └─ 插件路径：TicketShadowSwitch(默认 false)
                                                     └─ 显式开 → PluginTicketDecider(注入)
                                                          → 宿主唯一派单路由 {pluginId=ticket-reducer-shadow, prompt={stateJson,eventJson}}
                                                          → 真 python 插件独立判五分支 → card 信封过 NDJSON 通道
                                                          → TicketEffectProjection.fromPluginEnvelope → effect-type 序列
  对账：逐条有序相等 → adopted++ / 否则 fail-closed 返回原决策 + diverged++ 红账
```

- **签名口径（最小可判定子集）**：effect-type 的有序序列。只覆盖 `PromptBranch` 五类主分支；
  字段级全等（`rev` / `text` / `ticket_id` / `prompt` / `ws_id` ...）**不在本步**，仍由既有
  `TicketReducerTest` 与宿主 effect 执行器守。两条投影共用 `TicketEffectProjection` 一个规则。
- 未知 effect 类型无宿主投影（被 `KNOWN_EFFECTS` 过滤掉），因此插件给出野 effect 时签名变短 →
  记 DIVERGED 红账，绝不把「看不懂」当成「一致」。
- 开关：`TENON_TICKET_SHADOW_TAKEOVER` / `-Dtenon.ticket.shadow.takeover`，**只有显式 true 才开**；
  测试用 `TicketShadowSwitch.force()` 注入，避免结论依赖机器环境。
- 生产调用方仍直调 `TicketReducerHost.decide`；`decideWithPluginShadow` 目前只被两个测试类调用。

---

## 3. 真实读数（命令 → 输出）

| 命令 | 结果 |
|---|---|
| `:orchestration:test --tests '*TicketReducerShadowTakeoverTest'` | BUILD SUCCESSFUL，6/6 通过；oracle 覆盖五分支、开关关零变化、一致采信、分歧回退、缺插件/插件异常 SKIP |
| `:orchestration:test --tests '*TicketReducerShadowPluginGatewayTest' -Dtenon.ticketShadow.export.out=tools/ticket-shadow-parity-snapshot.json` | BUILD SUCCESSFUL，3/3 通过；真 python 插件经宿主唯一派单路由对五分支各派单 1 次 + 1 次真插件反向注入 |
| 真跑快照 `tools/ticket-shadow-parity-snapshot.json` | `adopted=5 diverged=0 skipped=0`；5 条 case 的 original/plugin/oracle 三方逐条一致 |
| `:orchestration:test`（全量） | BUILD SUCCESSFUL；`tests=656 failures=0 errors=0 skipped=1`（skip 为既有 `QuestRunnerHostFaceAcceptanceTest`；新增 9 条影子用例无回退） |
| `python3 tools/ticket-shadow-parity-gate.py --check --root .` | 退出 0：`ticket-shadow parity PASS: 5 cases, all five branches covered, adopted=5 diverged=0 skipped=0 (shadow only; no cutover)` |
| `python3 tools/ticket-shadow-parity-gate.py --self-test --root .` | 退出 0：`SELF-TEST PASS: 8 bad injections red + missing SKIP + require-artifact FAIL + corrupt FAIL + good snapshot green` |
| 缺快照 `--snapshot <absent>` / 加 `--require-artifact` | 退出 2：`SKIP ... this is NOT a pass` / 退出 1：`FAIL: SKIP ...`（不冒充绿） |
| `:ticketShadowParityGate :ticketShadowParityGateSelfTest` | BUILD SUCCESSFUL，两门 executed |
| `:cjkLiteralGate :constructionTraceGate :staleCommentRefGate :pluginManifestDriverRefGate :pluginManifestSelfTest :envDependentTestGate :orchestration:test --continue` | BUILD SUCCESSFUL，全部通过 |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |
| `tools/ticket-shadow-apply.sh` | 一键跑上述门禁 + 两个影子测试类 + 刷新快照 + requireArtifact 复验；工作目录由脚本位置派生，无个人路径 |

### 3.1 快照里的五条签名（真跑原文）

| case | branch | original == plugin == oracle |
|---|---|---|
| abort | ABORT | `AbortWorker`, `Terminal` |
| blocked-followup | BLOCKED_FOLLOWUP | `ResumeBlockedWorker` |
| steer | STEER | `SteerWorker` |
| cognitive-discuss | COGNITIVE_DISCUSS | `StartDiscussion` |
| new-intake | OTHER | `StartWorker` |

JVM 测试报告原文（真 `/v1/plugin/task` 回环读数）：

```
[TICKET-SHADOW][gateway] abort (ABORT): plugin=[AbortWorker, Terminal]
[TICKET-SHADOW][gateway] blocked-followup (BLOCKED_FOLLOWUP): plugin=[ResumeBlockedWorker]
[TICKET-SHADOW][gateway] steer (STEER): plugin=[SteerWorker]
[TICKET-SHADOW][gateway] cognitive-discuss (COGNITIVE_DISCUSS): plugin=[StartDiscussion]
[TICKET-SHADOW][gateway] new-intake (OTHER): plugin=[StartWorker]
```

### 3.2 反向注入（逐条判红）

- **gate 量具自检**（`--self-test`，8 条坏快照注入逐条红）：翻转某一条 effect、插件恒错、
  开关关却记插件采信、分歧计数非 0、skipped 非 0、少一条 case、多一条 case、schema 漂移。
  缺快照 → SKIP 并打印 `this is NOT a pass`（`--require-artifact` 升 FAIL）；坏 JSON → FAIL。
- **影子单元测试**（fake decider 路径）：分歧 → 原路径逐字返回 + `diverged=1` 红账；
  缺插件 / 插件抛错 → `skipped=1`、零 adopted；开关关 → 插件零调用、零 ledger 写入。
- **真插件路径**（`realPluginFaultIsFailClosedAndRed`）：受管 python 插件以 opt-in
  `TENON_TICKET_FAULT=wild-effect` 启动，野 `BogusEffect` 真的穿过派单路由与 NDJSON 桥回来。
  测试先断言原始 card 信封里**确实出现** `BogusEffect`（排除「其实是测试替身」的假红），
  再验返回值逐字等于原决策、`adopted=0/diverged=1/skipped=0`、
  野 effect 无宿主投影 ⇒ 插件签名为空 → 记红，不被当成一致。真跑读数：

```
[TICKET-SHADOW][real-fault] diverged=1 record=TicketShadowRecord(caseId=abort,
  verdict=DIVERGED, original=[AbortWorker, Terminal], plugin=[], detail=) (real task route, NOT a pass)
```

---

## 4. 单一源与不变量

- 用例与期望只写在 `tools/ticket-shadow-parity-cases.json`，Kotlin 测试与 Python gate 读同一份；
  五分支覆盖集由同一文件的 `branches` 字段派生，gate 里没有第二份硬编码枚举。
- 规范化规则只有 `TicketEffectProjection` 一处：原决策侧与插件信封侧共用。
- 开关、ledger、verdict 自成一个 `TicketShadow*` 命名空间，与既有 `BotShadow*` ledger 隔离，
  互不串账。
- 门禁清单按 §2.7 三处同源同步：`AGENTS.md`（§1 清单 + §2.1 表）、`README.md`「质量门禁与验证」、
  `.github/workflows/ci.yml`（任务 + `-PticketShadowParity.requireArtifact=true`）。

---

## 5. 与 A/B 口径无关（为什么这一步不需要先裁决）

- A（整块外移）/ B（半外移）争的是「`DesktopWorkerOrchestrator` 是否随决策一起搬成插件」，
  属于**生产接线**决定。本步不接生产调用方、不改 `decidePromptBranch`、不下线原 Kotlin 路径，
  只是验证「该决策点能否被进程外插件正确对拍」——无论最终选 A 还是 B，这一步都用得上。
- 影子包装函数当前没有生产调用方；宿主若要真实接管，需要显式注册 decider 并做人工灰度，
  那是授权边界外的另一次改动。

---

## 6. 诚实边界（这不是通过就切换）

1. **这是影子验证、不接生产**：生产链仍直调 `TicketReducerHost.decide`，包装函数只被测试调用；
   原路径一行未删、未下线。开 `TENON_TICKET_SHADOW_TAKEOVER=true` 也只是让两侧都跑并对账，
   返回值永远是原决策。
2. **真机未验**：证据来自 JVM 真跑 + 真 python 插件进程 + 回环 HTTP，未在真机双跑，也未接
   桌面/移动 UI 的编排表现。
3. **子集边界（明确）**：规范化只覆盖 effect-type 序列这一最小可判定子集，覆盖五类主分支；
   不做字段级全等，不覆盖 abort 关键词的边界变体、rev 单调、ticket_id 生成等细节
   （这些仍由 `TicketReducerTest` 守）。5 条代表性输入不是穷尽。
4. **分歧形态只验一条真插件路径**：真插件反向注入只覆盖 `wild-effect` 一种；gate 的 8 条注入
   是快照级 mutated，不等于穷尽所有线上分歧。随机差分/长时间双跑未做。
5. **不是正式切换**：A/B 口径未定；任何「让插件结果成为生产结果」的改动都必须经人工评审、
   真机双跑、明确灰度后再决定。
