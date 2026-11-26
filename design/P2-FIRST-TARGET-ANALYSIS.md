# P2 首个外移目标分析（round 26 核实）

> 目的：为 P2（orchestration 外移）选第一个**有真实生产价值**的职责，避免外移一个没人调的决策点。
> 全部基于磁盘真实代码核实（工作线 @ d375a00a），未改代码。

## 1. 被否掉的候选：decideStateJson / OrchestratorBranchTable

之前影子接管选的是 `decideStateJson`（BotShadowTakeover + OrchestratorBranchTable）。核实调用点后**否决**：
- `decideStateJson(` 的全部调用点几乎都在测试（BotShadowTakeoverTest / OrchestratorStateContractTest / ShadowEffectParityTest / ExtendedShadowParityTest / BotShadowPluginGatewayTest）
- 生产侧只有它自己的定义（OrchestratorStateContract.kt:257）和影子包装（BotShadowTakeover.kt:182）
- **结论**：生产没有真实消费者。外移它 = 外移一个测试专用决策点，没有产品价值，是假增量。影子接管的既有工作保留（它对"验证插件能否接管决策"有价值），但不作为 P2 首个外移目标。

## 2. 选中：`TicketReducerHost.decide` / `decidePromptBranch`

真实生产链（已核实）：
- `DesktopWorkerOrchestrator.kt:1007` → `decidePromptBranch(` （生产调用，在真实工单编排流上）
- `decidePromptBranch` → `TicketReducerHost.decide(stateJson, eventJson)`（orchestration/TicketReducerHost.kt:110）

**为什么适合做进程外插件边界**：
- 输入纯数据：`decide(stateJson: String, eventJson: String)`，两个 JSON 字符串
- 输出纯数据：`List<TicketEffect>`，`executeEffects` 只是把 decision JSON 摊平成可断言数据、无副作用
- 有真实生产消费者（不是测试专用）
- 与 P0 的 bot 契约 / P1 的 CLI adapter 范本同构（进程外 + NDJSON + 纯数据进出）

## 3. 一个必须先定的架构口径（需用户裁决）

`decidePromptBranch` 服务于 `DesktopWorkerOrchestrator`——而按 P3 裁决 + platformBoundaryGate，`DesktopWorkerOrchestrator` **本身就是"随 P2 整体外移"的编排业务**。于是有两种外移方式：

- **A 整块外移**：把决策点 + 调用者（DesktopWorkerOrchestrator 的工单编排/派单）一起搬成插件。方向正、价值大，但工作量大、风险高（AGENTS §3 静默丢失区）。
- **B 半外移**：只把决策点外移成插件，宿主调用者仍在。决策在插件、编排在宿主，职责被切开——边界清晰但可能制造"编排在两边"的混乱，且与"宿主不留编排业务"的愿景判据冲突（宿主还留着 DesktopWorkerOrchestrator）。

**我倾向 A**，但这正是 objective 授权边界里"动生产路径"的部分，不该无人值守定。

## 4. 在等口径前可做的无害增量（不改生产）

- 为 `TicketReducerHost.decide` 加一层影子包装（仿 BotShadowTakeover）：默认关、fail-closed、把 Kotlin 决策与插件决策对账，不接生产调用方。纯验证层，零生产行为变化。
- 这是"验证该决策点能否被进程外插件正确接管"的前提，无论最终选 A/B 都用得上。

## 5. 诚实边界

- 全部结论来自静态源码核实，未跑真机、未改代码
- 影子包装增量待用户确认口径后做（避免又一次"做了发现方向错"的返工）
- 真实切生产/打开开关/下线原路径 — 授权边界外，必须停下等用户灰度指令
