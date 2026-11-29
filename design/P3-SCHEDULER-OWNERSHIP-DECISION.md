# P3 定时任务归属裁决（Plugin-First IM）

> 愿景：纯 IM 底座 + 万能插件宿主；用户把"定时任务"列为插件基础能力之一。
> 本文裁决：定时的哪些部分留宿主（底座基建）、哪些随编排外移（插件业务）。
> 依据：磁盘真实代码（工作线 @ 22923933），不臆测。这是裁决文档，不改变代码。

## 1. 现状：定时任务被切成三处（已核实）

| 部分 | 文件 | 规模 | 归属模块 | 被谁依赖 |
|---|---|---|---|---|
| 定时**数据+存储** | `SchedulerStore.kt` | 261 行 | `app/commonMain/domain` | Settings 组件 / MessageStore / SelfIterationPolicy（宿主领域层） |
| cron **校验** | `CronValidation.kt` | 98 行 | `core/commonMain/protocol` | 与 IM 协议同层，纯函数 |
| **执行体** | `DesktopHostScheduler.kt` | 327 行 | `orchestration` | TriggerEventDrain / DesktopExtension（编排层） |
| CLI 表达式解析 | `CronExpression.kt` | 186 行 | `agentNode` | agent 控制面 |

## 2. 裁决原则

判据只有一条：**"没有它 IM 就不能收发消息"的是底座，留宿主；"为了某种智能/业务流程而定时"的是插件业务，随插件走。**

- 定时**能力本身**（cron 校验 + 触发存储）是通用基建：任何插件（天气播报、定时提醒、定时抓 T3 Code 结果）都要用。它像消息存储一样，属于底座。
- 定时**具体做什么**（唤起哪个 agent、触发哪条编排链、产生什么卡片）是业务：属于插件。

## 3. 裁决

### 留宿主（底座基建，不随 P2 外移）
- **CronValidation（core/protocol，98 行）**：纯校验、零业务、与协议同层——**留**，且应成为 bot 契约可引用的校验原语（插件声明定时能力时复用，不另写一份 cron 解析）。
- **SchedulerStore 的存储骨架（app/domain）**：定时任务的持久化（何时触发、幂等键、上次触发时间）是底座——**留**。但它当前耦合了 `SelfIterationPolicy`（自迭代业务策略）——**这部分策略字段应随 P2 外移**，store 只保留通用 schedule 记录。

### 随插件走（编排业务，P2 外移时一并处理）
- **DesktopHostScheduler（orchestration，327 行）+ TriggerEventDrain + DesktopExtension**：这是"定时到了→唤起哪个 agent→产生什么事件"的执行体，**是编排业务，不是底座**——随 P2 外移成插件。
- **SelfIterationPolicy 的策略定义**：自迭代的业务规则，随编排插件走。

### 待定（需 P2 时一并设计）
- **CronExpression（agentNode，186 行）**：若 agentNode 控制面被插件宿主替代，它应下沉到 `core/protocol` 与 CronValidation 合并为单一 cron 真源；不在这里单独裁决。

## 4. 对 P0/P1 的影响（无）

- P0 bot 契约的 `proactive` 交互（bot 主动推送）可声明"定时触发"，但**宿主只负责在触发时刻把消息投递给 bot**，不理解 cron 语义之外的业务——与本节裁决一致。
- P1 外部工具范本中，若某工具需要定时（如"每天抓 T3 Code 结果"），其"定时规则"走宿主 SchedulerStore + CronValidation，"抓什么/怎么处理"走 adapter 配置——零宿主改动仍成立。

## 5. 诚实边界

- 本裁决基于静态依赖核实，未跑真机；SchedulerStore 的策略字段拆分是 P2 执行细节，本文只定归属不写代码。
- "底座"与"业务"的边界有灰色地带（如 SelfIterationPolicy），本文给出判据与倾向，最终拆分在 P2 落地时按判据执行并用 platformBoundaryGate 守住。
- 未授权 P2，故本文不触发任何代码改动。
