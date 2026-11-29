# agent 残留清理 · 批 4：app 域层死投影 / 策略（2026-11-25）

> 工作树：`.agents/worktrees/refactor/ra-orch`，分支 `refactor/ra-orch`，基线 `86dc9324`（已与 main 同点）。
> 未新建 worktree、未合并 main、未 rebase。来源证据：`AGENT-RESIDUE-AUDIT-2026-11-25.md` 桶 A-4。
> 硬约束遵守情况：只改 `:app` 域层、`strings.xml`（composeApp 资源）、测试与证据；
> 唯一越到 `desktopApp` 的改动是一处 KDoc 数字订正（任务第 6 条明确要求核实该处），
> 不动 core / composeApp 业务代码 / agentNode / 原型 / README。

## 1. 结论

桶 A-4 的 7 组死概念全部摘除。**判定标准是「生产活代码有没有真实消费者」**，不是名字里有没有
`Agent`：hub 屏、团队视图、编排 P2、自迭代、工位端口都只剩定义 + KDoc 自引 + 写路径/空回调 +
只自证自己的测试。被 team 清理救出的 live 能力逐一核实并保留，详见 §3、§4。

提交序列（一件事一条，每条独立绿；基线 `86dc9324`）：
`363d84fc` hub 投影族 → `e509659f` team 孤儿 → `d22e8edd` CognitiveFlow →
`30275596` 自迭代簇 → `347f3a25` 工位端口 → `f50e048e` blocked 死枚举 →
守卫与证据（本批末条）。未合并 main、未 rebase、未新建 worktree。

## 2. 逐文件删除 / 摘除清单

| # | 对象 | 处置 | 死性证据（核实口径） | commit |
|---|---|---|---|---|
| 1 | `AgentHubProjection.kt`（824 行） | 整文件删除 | `hubAgents` 38 处引用里除定义行全是 KDoc 自引；`AgentHubUi` / `agentHubDetail` / 7 个公开数据类与常量的外部引用只剩 `AgentHubProjectionTest` 与 UI 侧一处 KDoc；hub 屏已不存在 | `363d84fc` |
| 2 | `HubEmptyTier.kt` | 整文件删除 | 四档空态只被 `HubEmptyTierTest` 自证；依附的 hub 屏已删 | `363d84fc` |
| 3 | `AgentTeamProjection.kt` `pendingCountByGroup` | 整文件删除（文件仅此 32 行一个函数） | 全仓 `.kt` 唯一出现是定义行；hub 投影里同名的是局部 `val`，不是对它的调用 | `e509659f` |
| 4 | `CognitiveFlow.kt` | 整文件删除 + 删 `CognitiveFlowTest` | 全仓生产活代码零引用；`agentNode` 的 `ReadOnlyToolPolicy` 自带 `(String?) -> Boolean` 同口径实现，三处提及全是反引号裸文本 KDoc；词表还留着已删 `team:` 硬指令 | `d22e8edd` |
| 5 | `SelfIterationPolicy.kt` | 整文件删除 | 6 处引用 = 定义 + `RelaySettings` 字段 + settings 写入 + controller override + `DesktopPaneActions` 空实现(`= Unit`)，无读取执行方 | `30275596` |
| 5a | `RelaySettings.selfIterationPolicy` 字段 | 摘除 | 同上；`SettingsStore.json` 的 `ignoreUnknownKeys = true`，老 settings.json 残留键被安全忽略，新构建不再写出，无迁移无协议变更 | `30275596` |
| 5b | `RelayControllerSettingsComponent.handleUpdateSelfIterationPolicy` | 摘除 | 唯一写入口，无 UI 调用 | `30275596` |
| 5c | `RelayController.updateSelfIterationPolicy` | 摘除 | 只做 override 转发 | `30275596` |
| 5d | `DesktopPaneActions.updateSelfIterationPolicy` | 摘除 | `fun ... = Unit` 空实现 | `30275596` |
| 5e | `self_iteration_*` 文案 | 中英成对删除 | 中英各 **21** 条（审计写 19 条，实点 21 条：`values/strings.xml:2262-2282`、`values-en:2067-2087`），全仓零 Kotlin消费者；删后键集各 1809，逐键对齐 | `30275596` |
| 6 | `AgentWorkstationPort.kt`（含 `AgentWorkstationUi`） | 整文件删除 | 零实现、`workstationOf` 零调用；三处字段从无赋值也从无读取 | `347f3a25` |
| 6a | `RelayControllerAgentInvokeComponent.agentWorkstationPort`、`RelayController.agentWorkstationPort`、`DesktopPaneActions.agentWorkstationPort` | 摘除 | 同上 | `347f3a25` |
| 6b | `DesktopMinimalHosting.kt:55` KDoc | 「三个端口」→「两个端口」 | 核实它是刻意扩展缝：`AccessChannelPort` / `TeamExecutionPort` 保留，只删无用的工位端口；KDoc 订正是任务第 6 条明确要求 | `347f3a25` |
| 7 | `DispatchBlockedCode` 枚举（`:24-46`） | 摘除枚举 + 其 KDoc | 七个码全仓仅自身定义行出现，零消费者 | `f50e048e` |
| 7a | 同文件 `ATTACH_TEAM_ACTION_PREFIX` | **保留**（含 `attach-team:<teamId>` 说明） | live wire 前缀：`composeApp/feature/chat/AgentCards.kt:5` 导入、`:1123` 用于 `onAction` | `f50e048e` |

随删的自证测试（只证明已删的死代码，不是回退 live 判据）：
`AgentHubProjectionTest`、`HubEmptyTierTest`、`MintIdentityConvergenceTest`、
`EmployeeIdentityClusteringTest`、`CognitiveFlowTest`；
`SameDriverSecondEmployeeTest` 只摘掉走 hub 卡的那条探针，保留走写路径的
`aSecondEmployeeOnTheSameDriverCanBeCreated`。`EmployeeProfileLedgerTest` 全量保留。

## 3. AgentHubProjection 与 EmployeeProfileProjection 耦合的处理与理由（关键边界）

这是本批唯一可能误伤 live 能力的地方，逐个核实后按「最小保留」处理：

1. **`employeeProfileLedger(settingsSlice)`（`:60`）不依赖 `AgentHubUi`** —— 它从
   `SettingsSlice.settings.employeeProfiles` + `groups` 聚合，是 team 清理救出的员工档案登记簿，
   **原样保留**，`EmployeeProfileLedgerTest` 6 条全绿。
2. **`employeeProfileOf(card: AgentHubUi, …)`（`:99`）是唯一用 `AgentHubUi` 的生产函数** ——
   全仓 `.kt` 无任何生产 caller；其唯一调用方是两张只自证自己的测试
   （`SameDriverSecondEmployeeTest.twoSameDriverCardsGoToTheirOwnProfiles`、
   `MintIdentityConvergenceTest`）。因此不是「抽最小投影保住 card 数据」，而是连函数带卡类型
   一并退场；`sameEmployee` import 同步摘除。
3. **KDoc 悬空引用全部改中性**：`EmployeeProfileProjection.kt:14` 的 `[hubAgents]` 改成
   「运行时名录」；`EmployeeProfile.kt:16` 的 `AgentHubProjection`、`:96` 的 `hubAgents`
   改成不点名已删符号的表述，`byAgentIdentity` 的 `sameAgent` 前缀归一判据原样保留。
   `AgentWorkstationPort.kt` 的三处 hub KDoc 随该文件删除一并消失。

**没有发生「硬删导致 live 能力编译不过或失去 card 数据」**：EmployeeProfileProjection 文件仍在、
登记簿函数仍在、`AgentEmployeeProfileUi` 模型仍在。

## 4. live 能力保留证据

新增两条源码级反向钉（剥注释后匹配，避免被说明性注释绊倒）：

- `:app` 的 `AgentResidueDomainRemovedGuardTest`：`noRemovedResidueSymbolRemainsInAppProductionCode`
  扫 `:app` 生产活代码零残留；`liveCapabilitiesSurviveTheRemoval` 逐项断言
  `employeeProfileLedger` + `AgentEmployeeProfileUi` 仍在、`EmployeeProfile.byAgentIdentity` +
  `sameAgent` 仍在、`ATTACH_TEAM_ACTION_PREFIX = "attach-team:"` 仍在、
  `hostDirectoryPort` / `accessChannelPort` 两个扩展缝仍在、`employeeProfiles` / `groups`
  设置字段仍在且 `selfIterationPolicy` 不再写回。
- `:composeApp` 的 `com.kapp.tenon.guards.AgentResidueUpperLayerGuardTest`：
  钉住 composeApp `AgentCards` 对 `ATTACH_TEAM_ACTION_PREFIX` 的 live 消费点，以及
  `deadSelfIterationStringKeysAreGoneFromBothLocales`（中英键集逐键对齐且非空，空集会恒真故显式拒绝）。

**为什么拆成两条**：第一次把 `composeApp/...` 路径字面量写进 `:app` 测试时，既有
`GuardsLiveInTheUpperLayerTest` 正确判红——`:app` 测试不许反向读 UI 侧源码。按该守卫的要求
把跨层那两半搬到上层 `:composeApp` jvmTest，而不是用拼字符串绕开守卫。修正后
`:app:jvmTest` 与 `:composeApp:jvmTest` 均 `BUILD SUCCESSFUL`，两条新守卫各 2 用例 0 失败。
既有 `TeamFolderRemovedDomainGuardTest` / `GuardsLiveInTheUpperLayerTest` 未改、未放宽，仍绿。

## 5. 反向读数（真红真恢复）

对「死符号被注回生产代码」做两次注入，守卫均按预期变红，恢复后转绿（不是靠编译失败偶然发现）：

| 注入 | 被注回的死符号 | 注入位置 | 守卫读数 | 恢复后 |
|---|---|---|---|---|
| 1 | `hubAgents` | `EmployeeProfileProjection.kt` 末尾加字符串字面量 `private val reversePinProbe: String = "hubAgents"` | `noRemovedResidueSymbolRemainsInAppProductionCode` **FAILED**，`AssertionError at ...:60`，3 tests / 1 failed | 3 tests / 0 failed，`BUILD SUCCESSFUL` |
| 2 | `selfIterationPolicy` | `RelaySettings.kt` 末尾同法注入 | `noRemovedResidueSymbolRemainsInAppProductionCode` 与 `liveCapabilitiesSurviveTheRemoval` **双双 FAILED**，3 tests / 2 failed | 3 tests / 0 failed，`BUILD SUCCESSFUL` |
| 3（守卫拆分后复验） | `hubAgents` | 同 1，针对最终版 `:app` 守卫 | `noRemovedResidueSymbolRemainsInAppProductionCode` **FAILED**，2 tests / 1 failed | 2 tests / 0 failed，`BUILD SUCCESSFUL` |

恢复用 `cp` 从注入前备份还原，`git diff --stat` 为空后才重跑；注入物未入库。

## 6. 验证

**门禁全集（34 条 Gradle 门禁，`--continue`）**：`BUILD SUCCESSFUL`（78 tasks，44 executed），
含 `designLocaleParityGate`、`staleCommentRefGate`、`constructionTraceGate`、`cjkLiteralGate`、
`domainComposeFreeGate`、`commonJvmApiGate`、各契约 gate 与全部 SelfTest。
`orchestratorCutoverGate` 按既有语义 SKIP（守卫对象已消失，打印「这不是通过，需用户签字」），
不是本批引入也不是本批改指向。

**Python 工具**：`tools/unused-imports.py --check` OK；`tools/check-design-palette.py --css-vars`
OK（原型与桌面 Web UI 均无死引用/深色漏覆盖）。

**中英 strings 键集**：删后 `values/strings.xml` 与 `values-en/strings.xml` 各 1809 键，
逐键集合相等；`self_iteration_` 两文件均 0。

**测试（八模块清单，`--continue --max-workers=1`）**：

| 模块 | 结果 | 判读 |
|---|---|---|
| `:core:jvmTest` | 1101 用例，10 failed / 34 skipped | 既有基线：`NoClassDefFoundError → NativeLibrary.java:325`，luciola dylib 缺失，依赖真引擎用例 SKIP/失败；非本批引入 |
| `:app:jvmTest` | 全量首轮 1 failed；修正守卫拆分后 `:app:jvmTest` + `:composeApp:jvmTest` 联合 `BUILD SUCCESSFUL`（实际执行） | 首轮失败有两段：① 自己新守卫误读 UI 源码（已按架构拆到上层，见 §4）；② 既有基线 `OfflinePatchBundleTest` 30s 超时 |
| `:composeApp:jvmTest` | 807 用例，1 failed → 修正后全绿 | 同上①，与死代码删除无关 |
| `:agentNode:test` | 723 用例，1 failed / 1 skipped | 既有基线 `AgyAuthProbeTest` |
| `:desktopApp:test` | 200 用例，1 failed | 既有基线 `LuciolaNativeDirResolutionTest` |
| `:cli:test` / `:agent-contract:test` / `:composeApp:testAndroidHostTest` | 通过 | — |

最终复验 `:app:jvmTest :composeApp:jvmTest --continue --max-workers=1` 为 `BUILD SUCCESSFUL`，
两条新守卫各 2 用例 0 失败；反向钉（§5）在最终版本上重跑仍真红真恢复。
未修、未重刷任何基线，未改断言或观测预算。

## 7. 诚实边界

- **跨批 KDoc 残留（本次不越界）**：`composeApp/ui/desktop/DesktopShell.kt:175` 仍以反引号提及
  `AgentHubDetailUi`；`agentNode` 的 `ControlPlane.kt:251`、`ReadOnlyToolPolicy.kt:17/41`、
  `ReadOnlyToolPolicyTest.kt:14` 仍提及 `CognitiveFlow`。全是裸文本 KDoc、非编译依赖，
  分属 composeApp / agentNode 其它批，本批未改，留待各批自行订正。
- **文件名沿用**：`DispatchBlockedCode.kt` 现只含 `ATTACH_TEAM_ACTION_PREFIX`，文件名未改，
  避免多一次无必要的路径变动；读代码时以内容为准。
- **审计条数与实际条数**：审计写「19 条 self_iteration_* 死文案」，实点为中英各 21 条，
  取全集删除，未保留漏网键。
- **基线红（如实标注，未修未重刷）**：`:core` luciola dylib 缺失导致依赖真引擎用例 SKIP；
  `:agentNode` `AgyAuthProbeTest`；`:desktopApp` `LuciolaNativeDirResolutionTest`；
  `:app` `OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte`
  的 30s P2P 等待超时——本仓既有证据（如 `fix-architecture-a.md`）记载「干净 HEAD 单跑也红」，
  与本次删除无因果关系。
- **环境抖动**：机器 load ~7 时曾出现 `OfflinePatchBundleTest` 连续超时、一次 Gradle
  `EOFException`、以及 5 条真网络/异步用例同时红；负载回落后原样重跑 `:app:jvmTest`
  全 1142 用例 `BUILD SUCCESSFUL`（实际执行，非 UP-TO-DATE）。未改任何断言、观测预算或基线。
- 未改 core / composeApp 业务代码 / agentNode / 原型 / README；未合并 main，未 rebase。
