# Plugin-First IM：从"带 Agent 的 IM"到"纯 IM 底座 + 万能插件宿主"

> 愿景定义：用户 2026-11-24 直接 turn。这是产品的**北极星文档**，回答"IM 核心该是什么、什么该做成插件、外部工具怎么进来"。
> 本文是**设计路线图**，不是实现；每阶段的验收判据都要求可判定，避免又一次"自造需求再自己实现"。
> 全部现状读数来自磁盘真实代码（工作线 `refactor/im-agent-decouple` @ 6d5d59b9），未跑真机，诚实边界见 §6。

## 0. 愿景（用户原话提炼）

1. **最终产品 = 纯粹的 IM，但天然支持 bot、支持插件。** IM 核心只做消息与连接。
2. **agent、编排器、super-agent 大脑——都只是插件。** IM 核心代码里不应该有这些东西。
3. **对标 dsh：通过插件获得各种增强能力。** 我们自己不一定做得好 super agent，别的工具（如 T3 Code / Claude Code 类）可能做得更好——**那就用插件把它们集成进来**，而不是自己重写。
4. **bot 不限于 agent bot。** 要像 Telegram bot 那样：命令、消息、回调、内联交互——任何形态的 bot 都能接。
5. **我们只做基础建设**：强大的 IM 插件底座（定时任务、bot 集成方式、能力声明、沙箱），不被任何具体业务绑死。

一句话判据：**宿主里出现任何"具体智能/编排/业务"逻辑，就是架构违背愿景。**

## 1. 现状家底（已核实，2026-11-24）

| 资产 | 现状 | 位置/证据 |
|---|---|---|
| 插件 HTTP 路由 | 9 个（install/register/uninstall/unregister/enable(toggle)/settings/states/task/action） | `crates/control-plane/src/lib.rs` ROUTES |
| 进程外插件驱动 | `ExternalPluginDriver` + `/v1/plugin/task`，manifest 声明 `entrypoint`（如 `python3 main.py`）+ `capabilities` | `agentNode/.../drivers/ExternalPluginDriver.kt` |
| driver 引用机制 | `provider.driver` 是对 `driver-specs.json` 的**引用**；加外部 CLI 只改 JSON，零 Kotlin | `pluginManifestDriverRefGate` 守 |
| 大脑契约 | 5 Intent（Assign/UpdateCard/RequestApproval/Complete/Handoff）+ 5 宿主端口 | `agent-contract/brain-contract-spec.json` |
| 示例插件 | 3 个（echo-team / llm-task / brain-contract-engine，均 Python） | `examples/plugins/*/manifest.json` |
| 定时调度基础 | CronValidation / SchedulerStore / CronExpression / DesktopHostScheduler（**都在宿主侧**） | `core/.../protocol/CronValidation.kt` 等 |
| 待外移的编排层 | **85 文件 / 22204 行**，仍是宿主内的 Kotlin 模块 | `orchestration/src/main` |

> **退役补记**：上表是 2026-11-24 的定点家底快照；其中「大脑契约 / brain-contract-engine」两项已随 brain 契约簇整簇退役（生产消费者 0、非防御资产）。现行防重引入由 `platformBoundaryGate` 的 deniedMarkers 承担，见 `design/runtime-evidence/brain-contract-retired.md`。§2 D2 与 §3 P0/P2 中对 brain 契约的提法同属当时的设计语境，不再作为现行资产声明。

**判断**：插件底座的"骨架"（路由+驱动+契约+引用机制）已就位，但"血肉"很薄——只有 3 个示例插件、5 个 Intent；真正的智能逻辑仍 22204 行压在宿主里。**愿景方向对，距离还差一次大的架构外移。**

## 2. 核心差距（愿景 vs 现状）

| 差距 | 现状 | 愿景要求 |
|---|---|---|
| D1 宿主不纯 | orchestration 22204 行在宿主 | 编排层外移为插件进程 |
| D2 bot 太窄 | 只有 agent bot（大脑契约 5 Intent） | Telegram 式通用 bot（命令/消息/回调/内联） |
| D3 外部工具接入无范本 | driver-specs 有引用机制，但无"任意 CLI→插件"可复制教程 | 一份模板，接 T3 Code 类工具零宿主改动 |
| D4 定时在宿主 | Cron/Scheduler 在 core/app | 定时任务作为插件能力或宿主最小基建（需裁决归属） |
| D5 核心边界无守卫 | platformBoundaryGate 守"无编排依赖"，但不守"核心零业务" | 硬化门禁：IM 核心出现业务标记即红 |

## 3. 分阶段路线图（每阶段可判定）

### P0 — 通用 Bot 协议（最贴近用户"bot 不限于 agent bot"的诉求）
- **目标**：定义 language-无关的通用 bot 协议，覆盖 Telegram 式交互：命令（`/cmd`）、文本/事件消息、回调（按钮/内联）、主动推送。
- **交付**：`agent-contract/bot-contract-spec.json`（与 brain 契约并列的单一真源）+ 一份 `bot-contract-gate` 校验 + 一个最小示例 bot（命令 echo + 内联按钮回调）。
- **判据**：新 bot 契约有 gate + self-test（坏 spec 逐条红）；示例 bot 经 `/v1/plugin/task` 跑通命令/回调两类交互；brain 契约不受影响（并存，不冲突）。
- **上游纪律**：动手前先查 kapp-lib / klibs.io 有无现成 bot 抽象（Telegram Bot API 客户端等），确认无现成才自定义——符合"上游优先"。

### P1 — 外部工具接入范本（回答"T3 Code 能不能接"）
- **目标**：产出"任意 CLI/Agent 工具 → 插件"的**完整可复制模板**（共享模板 + 每工具一份配置）。
- **交付**：一份 adapter 模板（把 CLI 的 stdin/stdout 映射成插件 NDJSON 协议）+ 一份真实工具的配置样例 + 一份 `plugin-adapter-gate` 证明"新工具接入零宿主代码改动"。
- **判据**：用一个真实 CLI 工具跑通：安装→注册→派单→流式回执→卸载；全程不改宿主源码，只加配置 + adapter。
- **可复制性验收**：模板能套到第二个工具（换配置即可），否则不算交付（用户"完整可复制"纪律）。

### P2 — orchestration 外移（最大工程，最后做）
- **目标**：把 85 文件/22204 行的编排层从宿主搬成进程外插件。
- **交付**：编排插件（经 brain/bot 契约与宿主通信）+ 宿主侧只留"插件宿主"壳 + 影子切换（默认关、灰度）。
- **判据**：宿主 classpath 无 `com.kapp.tenon.orchestration` 生产依赖；编排功能经插件跑通原有验收；`platformBoundaryGate` 绿。
- **风险**：最高，且需人工灰度授权（当前 bot 影子接管已备好路，但真实切换未授权）。

### P3 — 定时任务归属裁决
- **目标**：决定 Cron/Scheduler 留宿主（最小基建，像消息存储一样）还是做成插件能力。
- **判据**：一份裁决文档 + 对应实现或边界声明。**倾向留宿主**：定时是通用基建，不属具体业务，且 agent 插件可能依赖它——但这是设计判断，需你确认。

### P4 — 核心边界硬化
- **目标**：把"IM 核心纯底座"变成可判定的门禁。
- **交付**：扩充 `platformBoundaryGate`：IM 核心（core/app）出现业务标记（工单/编排/自愈/台账/具体 agent 逻辑）即红。
- **判据**：gate + self-test 反向注入逐条红；现有核心代码全绿。

## 4. 第一刀：P0 通用 Bot 协议（建议的下一步增量）

为什么先做 P0：
- 它最贴近你反复强调的"bot 不限于 agent bot，要像 Telegram bot"——这是愿景里最独特的部分
- 它风险低（新契约 + gate + 示例，不动现有 orchestration/插件）
- 它为 P1（外部工具也是某种 bot）和 P2（编排插件是 bot 的一种）提供统一抽象

P0 的最小可判定范围：
1. `bot-contract-spec.json` 定义 4 类交互：command / message / callback / proactive
2. `bot-contract-gate.py` + self-test（缺字段/重复 id/空意图/未知交互类型逐条红）
3. 一个示例 bot 插件（Python）：接收 `/ping` 命令 → 回 "pong" + 一个内联按钮 → 点按钮触发 callback
4. 证据文档 + 反向验证

## 5. 复用形态（用户"完整可复制"纪律）

本路线图的方法论可提炼为**通用的"单体 → plugin-first"改造模式**，供其它产品复用：
- **契约单一源**（bot/brain/driver 三份 spec + 各自 gate）
- **进程外 + manifest 声明**（语言无关、能力声明、driver 引用）
- **影子切换默认关**（不下线旧代码、fail-closed、对拍)
- **边界门禁硬化**（核心不许出现业务）
- 这套模式应沉淀为 skill（`plugin-first-refactor`），而非只留在本项目文档——符合"流程→skill"纪律。

## 6. 诚实边界

- 愿景是新北极星，当前 objective（收口四步）已完成；本路线图是**下一阶段的方向定义**，尚未经你逐条确认优先级（P0/P1/P2 顺序是我的建议）
- 全部现状来自源码静态核实，未跑真机；示例 bot/外部工具接入的实际行为需真跑验证
- P2（orchestration 外移）需人工灰度授权，不在无人值守范围
- "上游优先"：P0/P1 动手前必须查 kapp-lib / klibs.io，确认无现成 bot/CLI 适配库才自定义——这是本仓硬纪律
- 文档放工作线 `refactor/im-agent-decouple`，未合并到 main 主干（main 仍在基线 74227b4b）
