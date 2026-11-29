# P2-A 第一个可验证切片：Quest 生命周期 trace 级影子（真跑证据）

> 工作树：`refactor/ra-orch` @ `22923933`（HEAD 起点，未新建 worktree、未合并 main）。
> 口径：用户裁 A、先不合并 main；本步在授权边界内（默认关 / fail-closed / 不接生产 / 不下线原路径）。
> 规格来源：`design/runtime-evidence/p2a-quest-externalization-spike.md` §3.1。

## 0. 一句话结论

**四段行为轨迹可被进程外 oracle 对拍 —— 这一条已被真跑证明；编排体外移没有被证明，也没有发生。**
5 个代表性场景 × 4 段有序 trace，宿主真 QuestRunner（注入假端口）与独立 python oracle
（经 `/v1/plugin/task` 真派单过 NDJSON 通道）逐段一致；反向注入逐条红；开关默认关且关时零调用零记账。
spike §4 的 5 个 blocker（外加影子期 dedup 双权威）**全部依然存在**，本步不宣称 A 已完成。

---

## 1. 交付面（全部为新增/测试侧，生产编排零改动）

| 文件 | 作用 |
|---|---|
| `examples/plugins/quest-lifecycle-shadow/main.py` + `manifest.json` | 独立最短状态机，重放脚本吐 NDJSON `card` trace；不开真仓、不连 DB、不执行 effect |
| `orchestration/src/test/kotlin/com/kapp/tenon/orchestration/QuestLifecycleShadowProbe.kt` | 测试侧 probe：用注入假端口跑**真** QuestRunner，记录四段 trace；开关 + 记账；SQLite 触发器实录台账写入 |
| `orchestration/src/test/kotlin/com/kapp/tenon/orchestration/QuestLifecycleShadowPluginGatewayTest.kt` | 真路径网关：managed python 插件经宿主唯一派单路由；快照导出；反向注入；默认关 |
| `tools/quest-shadow-parity-cases.json` | 用例/`scenario` 覆盖集/四段期望的唯一源（宿主和插件都只读它） |
| `tools/quest-shadow-parity-gate.py` + `.gradle.kts` + `tools/quest-shadow-apply.sh` | 对拍门禁 + 量具自检 + 一键入口 |
| `tools/quest-shadow-parity-snapshot.json` | 网关测试真跑导出的快照（提交入库，供门禁读取） |

**生产代码零改动**：`QuestRunner.kt` / `DesktopExtension` / `QuestAutomationExecutor.kt` /
`QuestSerialMergeLock.kt` / `QuestAuthWaitDetector.kt` 一行未动。probe 全部位于 `src/test`。
`QuestRunner` 的构造参数里本就有 `runTask` / `runGateChecks` / `autoMergeDecider` 三个注入点，
本步只是复用它们，没有新增端口、没有新增生产路由。

---

## 2. 四段 trace 在「端口结果全注入」下确定性可产（第一项任务的确证）

读透 spike §1/§2/§3 与 `QuestRunnerTest`（618 行）后确认：`QuestRunner` 的编排分支只依赖
注入端口的返回值 + 受控临时 git 仓状态，没有内部随机源。`newQuestId()` 是唯一的 UUID 源，
按 §3.1-3 用归一化占位符 `<QUEST_ID>` 抹掉；工作树绝对路径、commit SHA、时间戳、通知
`summary` 正文同样不进对拍。五条场景的四段轨迹都能稳定重放（连续多次真跑结果一致）。

四段定义（门禁逐段比较，不合并成单一 verdict）：

| 段 | 内容 | 宿主侧取样方式 |
|---|---|---|
| (a) notices | 每条 `status/rev/clientToken/convId/questId` | `onNotice` 注入回调实录 |
| (b) ports | 有序 `runTask → gate → autoMerge → merge` + 入参摘要 | 三个注入端口实录；merge 段见 §5 边界 |
| (c) ledger | 有序 `status + op`（INSERT/UPDATE/DELETE） | 真 SQLite `QuestLedger` 上的 AFTER 触发器审计表 |
| (d) terminal | `DispatchResult.kind + terminalStatus` | dispatch 返回值投影 |

覆盖场景：`normal-merge`（成功合流）、`gate-failure`（门禁失败）、`automerged-rejected`
（autoMerge 拒绝→WAITING_INPUT）、`auth-wait`（认证等待改写后的失败）、`cancel-after-confirm`
（派单后取消）。

---

## 3. 真跑读数（本工作树、本次会话）

```
# 宿主 oracle 对独立 authored 期望（5 场景 × 4 段）
./gradlew :orchestration:test --tests '*QuestLifecycleShadowPluginGatewayTest.hostTraceMatchesIndependentOracleForAllCases'
  -> BUILD SUCCESSFUL；1 test, 0 failures

# 真插件经 /v1/plugin/task + NDJSON 通道对拍，导出快照
./gradlew :orchestration:test --tests '*QuestLifecycleShadowPluginGatewayTest' \
  -Dtenon.questShadow.export.out=tools/quest-shadow-parity-snapshot.json
  -> BUILD SUCCESSFUL；5 tests, 0 failures
  -> 快照：schemaVersion=1, cases=5, adopted=5, diverged=0, skipped=0

# 对拍门禁 + 量具反向自检
./gradlew :questShadowParityGate :questShadowParityGateSelfTest
  -> quest-shadow parity PASS: 5 cases, 5 scenarios covered, 4 ordered segments each,
     adopted=5 diverged=0 skipped=0 (shadow only; no cutover)
  -> SELF-TEST PASS: 4 段各自翻转 + 段缺失 + 插件恒错 + 开关关却记插件 +
     分歧/跳过计数 + 缺/多用例 + schema/场景漂移 逐条红；缺快照 SKIP +
     require-artifact FAIL + 损坏 JSON FAIL + 正确快照绿

# 缺输入纪律（直接跑 py）
python3 tools/quest-shadow-parity-gate.py --check            -> exit 0 PASS（快照在库）
python3 tools/quest-shadow-parity-gate.py --self-test        -> exit 0 SELF-TEST PASS
python3 tools/quest-shadow-parity-gate.py --check --require-artifact -> exit 0 PASS

# 默认关 / 缺插件 / 真插件故障
QuestLifecycleShadowPluginGatewayTest.switchDefaultsOffMeansNoPluginCallAndNoLedgerWrite -> PASS
QuestLifecycleShadowPluginGatewayTest.absentPluginIsSkippedNotFakeGreen                   -> PASS
QuestLifecycleShadowPluginGatewayTest.realPluginFaultIsFailClosedAndRed                   -> PASS
  （TENON_QUEST_FAULT=flip-notice 真到达 managed plugin，NDJSON 里可见 rev=99；
    记账 diverged=1 / adopted=0，宿主 trace 原样返回）

# 既有测试不回退
./gradlew :orchestration:test
  -> BUILD SUCCESSFUL；101 个测试类，670 tests, 1 skipped, 0 failures/errors

# 相关门禁
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
          :pluginManifestDriverRefGate :pluginManifestSelfTest :envDependentTestGate --continue
  -> BUILD SUCCESSFUL（6/6）
python3 tools/unused-imports.py --check -> OK
```

三处同源已同步：`AGENTS.md` §1 门禁清单 + §2.1 门禁表、`README.md`「质量门禁与验证」、
`.github/workflows/ci.yml` 均含 `:questShadowParityGate :questShadowParityGateSelfTest`；
`build.gradle.kts` 负责注册（不是第四份清单副本）。

---

## 4. 反向验证（不是只跑绿）

1. **门禁量具**：`--self-test` 对同一份快照注入 12+ 类坏输入，要求 `compare()` 逐条报红；
   任一条变绿即量具钝化，自检自身失败。
2. **真实路径故障**：不是伪造一个 decider 返回错值，而是给 managed python 插件设
   `TENON_QUEST_FAULT=flip-notice`，让错段经过真 `/v1/plugin/task` 与 NDJSON 桥；
   测试断言原始事件里真的出现 `"rev":99`，再断言 fail-closed 与 diverged 红账。
3. **默认关**：switch 未设时 `enabled()==false`，注入的 plugin provider 若被调用立即抛
   AssertionError；断言调用数 0、记账记录 0、宿主 trace 与 oracle 逐字一致。

---

## 5. 诚实边界（不得据本证据宣称 A 已完成）

### 5.1 spike §4 的 blocker 全部仍在

| # | Blocker | 本步是否触及 |
|---|---|---|
| 1 | 无 plugin→host request/response（NDJSON 单向、宿主按线程等整段任务） | **未触及**：脚本把端口结果预先塞进 prompt，绕开而非解决 |
| 2 | 恢复依赖宿主 SQLDelight 台账 | **未触及**：probe 用宿主内存 DB，插件不读台账 |
| 3 | 取消/挂起绑定 `Job` / `CompletableDeferred`，不可序列化 | **部分取样**：只做派单后取消（有 DispatchResult），in-flight 取消抛 CancellationException、无 DispatchResult，明确列为边界外 |
| 4 | 主仓 ff-only 合流是宿主高危写 | **未触及**：真合流只在受控临时仓发生；插件侧只 replay |
| 5 | 调用面是宿主生命周期（UI/开机/调度器） | **未触及** |
| 6（影子期） | dedup 单进程内存态，双跑会分裂成两个开单权威 | **未触及**：插件只 replay，不开真单；宿主仍是唯一开单权威 |

### 5.2 相对 spike §3.1 字面口径的收窄（如实记录）

- **merge 段不是注入端口**：`QuestRunner` 没有 merge 注入点（合流在 `QuestSerialMergeLock`
  内部真跑）。在不改生产代码的前提下，宿主侧把 merge 结果从真实 rev2 automation 通知
  观测得到（COMPLETED→success / FAILED→gate-failed / PAUSED→host-dirty / CONFLICT→conflict），
  插件侧才用脚本预置结果。决定该结果的全部输入（gate 布尔、主仓脏态、受控空仓）都来自脚本，
  所以结果仍是确定性的；但这不等于「有 merge 反向端口」。
- **宿主侧确实跑了真 git 与真 SQLDelight**：`QuestRunner` 没有 worktree/DB 注入点，
  为跑真编排必须在临时目录里 `git init/worktree/commit/merge` 并用内存 JDBC 建真台账。
  这些副作用全部发生在每次用例新建、结束即安全删除的临时目录里，不碰宿主主仓或任何真实 DB；
  「不跑真 git/DB/CLI」只适用于进程外插件侧与三个注入假端口。
- **台账快照的发现**：真路径上 COMPLETED 分支是**直接删除台账行**，没有 `COMPLETED` 状态写
  （`completeQuest` 的 Merged 分支只调 `cleanupTerminal`）。这与 spike §3.1-3 举例的
  `RUNNING → … → COMPLETED` 写法不同；本切片以实录为准，不美化期望值。
- **归一化**：questId、worktree 路径、commit SHA、时间戳、通知 summary 正文不进对拍；
  对拍的是四段结构与枚举值。这是 §3.1-3 明确允许的口径。
- **场景边界**：5 个场景是最小可判定子集，不是穷尽；取消只覆盖派单后路径；
  host-dirty / conflict / 无产出（exit 0 但无提交）/ 重放 dedup / 恢复 未纳入本切片。
- **非穷尽、非真机、非切换**：门禁只证明「导出的快照里四段一致」。没有真实流量双跑，
  没有真机验证，没有生产接线，没有下线原路径，没有合并 main。开任何开关都需人工决策。

---

## 6. 提交完整性自检（硬约束）

- [x] apply 脚本 `tools/quest-shadow-apply.sh` 在 HEAD（可执行位已置）
- [x] 门禁 py `tools/quest-shadow-parity-gate.py` 在 HEAD
- [x] 用例单一源 `tools/quest-shadow-parity-cases.json` 与导出快照在 HEAD
- [x] 插件 `examples/plugins/quest-lifecycle-shadow/{main.py,manifest.json}` 在 HEAD
- [x] probe + gateway test 在 HEAD（均在 `src/test`，生产源码零改动）
- [x] 三处同源：AGENTS §1 + §2.1 / README / ci.yml
- [x] 无新增硬编码中文到生产源码（本步没有新增生产源码；插件为纯 ASCII）
- [x] 无个人绝对路径写死（导出路径由 `-D` 显式传入，缺省空串不导出）
- [ ] 未推送 main；开关默认关；未接反向端口、未接生产、未下线原路径（保持）
