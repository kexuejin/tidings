# SQLDelight「死表」删除前置核实：结论为 0 张可删

工作树：`refactor/ra-orch`（HEAD `a3379e57ac6f00df0d2b54de3c0d05bb607681e4`）。

## 结论（与任务前提相反）

原计划删除 4 张表：`AgentApprovalEntity` / `AgentTaskEntity` / `AgentRunEntity` / `AgentGrantEntity`。
**前置核实发现 4 张全部有活跃写入与读取，一张都不满足「0 引用且无历史写入」的删除门槛。**
按任务的硬约束（「若发现任何历史写入或间接引用，停止删除该表并如实报告」），
本轮**没有删除任何表、没有加 `.sqm`、没有改版本断言**，工作树保持干净。

## 为什么「grep 表名 0 命中」是假信号

交接材料用表名（`AgentApprovalEntity` 等）grep 生产 `.kt` 得到 0 命中，据此判为死表。
但 SQLDelight 的生产调用点用的是**查询标签生成的函数名**，不是表名。
表名只在 `.sq` 的 DDL 里出现；Kotlin 侧只出现 `insertAgentApproval()` / `selectAllAgentApprovals()` 这类方法。

逐表核对查询标签（全部在 `app/src/commonMain/sqldelight/com/kapp/tenon/db/RelayDatabase.sq`）：

| 表 | DDL | 生成的写入/读取查询标签 | 生产 Kotlin 调用 |
|---|---|---|---|
| AgentApprovalEntity | `:482` / 索引 `:496` | `insertAgentApproval:630`, `selectAllAgentApprovals:637` | `SqlDelightMessageStore.kt:733,878` |
| AgentTaskEntity | `:498` / 索引 `:509` | `insertAgentTask:641`, `selectAllAgentTasks:648`, `deleteAgentTask:654` | `SqlDelightMessageStore.kt:749,892,903` |
| AgentRunEntity | `:511` / 索引 `:522` | `insertAgentRun:658`, `selectAllAgentRuns:665` | `SqlDelightMessageStore.kt:761,907` |
| AgentGrantEntity | `:561` | `insertAgentGrant:681`, `selectAllAgentGrants:688` | `SqlDelightMessageStore.kt:826,862` |

四张表还都出现在共享的 `clearAllAgentData`（`RelayDatabase.sq:703–711`）里，
`SqlDelightMessageStore.kt:934` 的 `clear()` 会删掉它们。

## 活跃调用链（生产 `commonMain`，不是测试、不是注释）

- `app/src/commonMain/kotlin/com/kapp/tenon/domain/SqlDelightMessageStore.kt:611` —
  `class SqlDelightAgentStore(...) : AgentStore`，上面的 `load*/save*/delete*` 全是 `override` 实现。
- `app/src/commonMain/kotlin/com/kapp/tenon/domain/AgentStore.kt:47–87` —
  接口声明了 `loadApprovals / loadTasks / loadRuns / loadGrants / saveApproval / saveTask / deleteTask / saveRun / saveGrant`。
- `app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayControllerAgentComponent.kt` —
  真正调用它们：`:401/:430 saveGrant`、`:806–813 load*`、`:877/:929/:1178/:1220/:1288 saveApproval`、
  `:945/:1302 deleteTask`、`:958 saveTask`、`:991/:1055 saveRun`。这是 PPE-1 agent 生命周期的审批/授权/排队/运行态持久化。
- `app/src/commonMain/kotlin/com/kapp/tenon/domain/AgentDomainService.kt:113` 构造该组件；
  `RelayController.kt:902` 暴露 `agentCtl`。因此它随控制器一起常驻。
- 三端生产工厂都实例化 `SqlDelightAgentStore`：
  `app/src/jvmMain/kotlin/com/kapp/tenon/domain/MessageStore.jvm.kt:56`、
  `app/src/androidMain/kotlin/com/kapp/tenon/domain/MessageStore.android.kt:56`、
  `app/src/iosMain/kotlin/com/kapp/tenon/domain/MessageStore.ios.kt:156`。
  即桌面/Android/iOS 全部走这套落库路径。

## 历史写入证据（迁移 + 真机现场）

- `migrations/2.sqm:18–58` 建 `AgentApprovalEntity` / `AgentTaskEntity` / `AgentRunEntity` 及索引；
  注释里明确写了 `INSERT INTO AgentApprovalEntity …` 的旧故障现场。
- `migrations/5.sqm:44` 建 `AgentGrantEntity`。
- `migrations/9.sqm:15–33` 对 `AgentGrantEntity` 做重建：`INSERT INTO AgentGrantEntity_new … FROM AgentGrantEntity`、
  `DROP TABLE AgentGrantEntity`、改名回原表 —— 这是**真实数据搬运**，不是空壳 DDL。
- `agentNode/src/test/kotlin/com/kapp/tenon/agent/AgentApprovalAckAuthorityTest.kt:114` 记录了真机现场：
  「手机 23:40:32 点了批准、`AgentApprovalEntity` 落成 approved」。
- 持久化回归测试 `app/src/jvmTest/kotlin/com/kapp/tenon/domain/AgentStorePersistenceTest.kt`
  覆盖四张表的写入/重开读回（`:74/:86/:96/:129/:139/:143` 以及 `:556–561/:657` 的 grant）。

## 顺带扫描：没有发现可替代的死表

对 `RelayDatabase.sq` 里全部 14 张表做表名命中扫描（生产源集 app/core/agentNode/orchestration/composeApp）：

```
MessageEntity 11, ConversationSummary 7, AgentSessionEntity 1, AgentEventEntity 2,
AgentApprovalEntity 1(测试注释), AgentTaskEntity 0, AgentRunEntity 0,
AgentWorkspaceEntity 2, AgentGrantEntity 0, AgentArtifactEntity 4,
BoardCardRev 6, SchedulerTaskState 2, TriggerEvent 8,
QuestSuspendedState 3, QuestLedger 2
```

`AgentTaskEntity/AgentRunEntity/AgentGrantEntity` 的「0」与本次误判同源（只查表名）：
它们的查询标签调用见上表。`AgentSessionEntity/AgentWorkspaceEntity/AgentArtifactEntity`
同样有活跃的 `insert*/selectAll*`。**结论：当前没有一张表满足「死表」定义。**

## 未执行项与原因

| 原任务项 | 状态 | 原因 |
|---|---|---|
| 从 `.sq` 删除 4 张表定义 | 未做 | 4 张均有活跃读写，删了会在 `SqlDelightMessageStore` 生成类里直接编译失败，运行期丢审批/任务/运行态/授权 |
| 新增第 25 个 DROP `.sqm` | 未做 | 同上；不能为删而删 |
| 版本断言 25L → 26L | 未做 | 迁移数没变（仍 24 个 `.sqm`），断言保持 25L 才是对的 |
| 删生成的查询定义 | 未做 | 查询被生产代码调用 |
| 反向注入验证 | 未做 | 没有改动可注入 |
| FTS 不变量核查 | 无需 | 未改动 `MessageEntity` / `MessageFts` 及其触发器；四张 agent 表与 FTS 无关联 |
| 跑 `:app:jvmTest` / `:core:jvmTest` | 无需 | 本轮零代码改动；原门禁基线未被触碰 |

## 诚实边界 / 下一步

这 4 张表属于 PPE-1 的 agent 生命周期（审批处置、任务排队、运行态、授权状态），
是被 `RelayControllerAgentComponent` 真实使用的**活跃 agent 编排功能**，不是多轮迭代留下的死代码。
真要精简这部分 SQLDelight，前置条件是先把这些功能整体下线（bot 化替换），
再连同 `AgentStore` 接口、`SqlDelightAgentStore` 实现、`RelayControllerAgentComponent` 的调用点一起删 ——
那是另一个「功能下线」增量，不是本次的「删死表」增量。

在本前提下，本轮无法在不破坏生产功能的前提下完成删除；需要委托方先裁决：
(a) 确认改用其他确为死表的对象（当前扫描未发现），或
(b) 授权一个先下线 PPE-1 agent 持久化功能的独立任务。
