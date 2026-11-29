# agent→bot 全范围收敛 · 批 E：内部命名收尾（2026-11-24）

> 工作树：`refactor/ra-orch`（起点 HEAD `e9610a8b`，与 main 同步），未新建 worktree、未合并 main。
> 上游批 A–D 已落：`bot:` 身份前缀／`bot:` 会话键／协议文档措辞／22 条 `/v1/bot/*` 路由；本批**一项都没回退**。
> 本批只做**内部 Kotlin 类型名与文件名改名**，不改任何协议字符串、帧行为、路由路径、
> entity-spec 字段、Rust crates 或生产 decider。影响面来自 agent-153 精确定位报告（只读产出，未入库）
> 与本次全仓逐文件复核。一件事一 commit：9 类改名 `f669c8aa`；身份源改名 + 本文（第二条）。

## 1. 改动清单

### 1.1 九个 Agent* 类 → Bot*（commit `f669c8aa`，87 个改动文件／git stat 记 88 路径，含 15 个 git mv）

| # | 旧类 | 新类 | 物理文件（git mv） |
|---|---|---|---|
| 1 | `AgentSessionRegistry` | `BotSessionRegistry` | `agentNode/.../AgentSessionRegistry.kt` → `BotSessionRegistry.kt` |
| 2 | `AgentWorkspaceRegistry` | `BotWorkspaceRegistry` | `.../AgentWorkspaceRegistry.kt` → `BotWorkspaceRegistry.kt` |
| 3 | `AgentGrantStore` | `BotGrantStore` | `.../AgentGrants.kt` → `BotGrants.kt`（文件名随类改） |
| 4 | `AgentExecPolicyStore` | `BotExecPolicyStore` | `.../AgentExecPolicyStore.kt` → `BotExecPolicyStore.kt` |
| 5 | `AgentToolApprovalStore` | `BotToolApprovalStore` | `.../AgentToolApprovalStore.kt` → `BotToolApprovalStore.kt` |
| 6 | `AgentSessionPageStore` | `BotSessionPageStore` | `.../AgentInbound.kt` → `BotInbound.kt`（同文件两类） |
| 7 | `AgentInboxEnricher` | `BotInboxEnricher` | `.../AgentInboxEnricher.kt` → `BotInboxEnricher.kt`（interface） |
| 8 | `AgentInboxHint` | `BotInboxHint` | 同上（同文件 data class） |
| 9 | `AgentProfiles` | `BotProfiles` | `.../drivers/AgentProfiles.kt` → `BotProfiles.kt` |

同步的派生标识符（不改会留下半个旧名）：`resolveAgentInboxHint → resolveBotInboxHint`、
`AgentSessionRegistryEvictionProbe → BotSessionRegistryEvictionProbe`、`AgentSessionRegistryProbeTest →
BotSessionRegistryProbeTest`、`AgentExecPolicyStoreTest / AgentGrantStoreTest / AgentInboxEnricherTest /
AgentToolApprovalStoreTest / AgentProfilesResolveKeyTest` 同名改 Bot*；另有 7 个测试文件 git mv。
两处源码守卫读的**文件路径字符串**（`CliDriverCoverageGuardTest`、`DriverKeySingleSourceGuardTest` 的
`.../drivers/AgentProfiles.kt`）一并改，否则守卫读空文件变假绿。全部 import／构造／类型标注／KDoc 同步。

### 1.2 身份源 AgentSenderId → BotSenderId（第二条 commit，44 文件）

- `core/.../protocol/AgentSenderId.kt` → `BotSenderId.kt`；两个测试夹具
  `AgentSenderIdTest.kt` → `BotSenderIdTest.kt`、`AgentSenderIdShapeTest.kt` → `BotSenderIdShapeTest.kt`。
- 生产文件 6 个：`BotGrants`、`BotInboxEnricher`、`ControlPlanePluginGateway`、`drivers/ExternalPluginDriver`、
  `plugins/PluginManifest`、`bot-im/BotMessageBridge`；其余在 `app`（10 个 commonMain）、`core`、`composeApp`、
  `androidApp/screenshotTest` 与测试夹具中同步引用/KDoc（逐文件见本批 commit diff）。
- `isAgentSenderId → isBotSenderId`（两个声明：`app/.../SenderIdentity.kt` 与
  `composeApp/.../MarkdownMessage.kt`，加全部调用点与测试），语义仍是「这个 senderId 是不是 bot 身份」。
- **只改名字，逻辑一字不动**：`AGENT_SENDER_PREFIX = "bot:"`（`Payloads.kt:177`）、
  `MAX_AGENT_ID = Limits.ID - 4 - 36 - 1`（=23，`BotSenderId.kt:39`）、`Limits.AGENT_ID = 64`、
  `of()` 的小写/slug/`take(MAX_AGENT_ID)` 截断、`parse()` 的两段式解析与旧前缀不认，全部原样。
- `tools/platform-boundary-whitelist.json:45` 的 `where` 描述里 `AgentSenderId → BotSenderId`
  （该字段只打印不参与判定，但改名后文字陈旧）；`bot-im/build.gradle.kts` 两处注释同步。

## 2. 行为未变证明（纯改名，不是重写）

1. **反向映射逐字节对拍**：对两条 commit 各自的**全部**改动文件做反向名字映射后与 HEAD 原文比较——
   9 类改名 87/87、身份源改名 44/44 **逐字节相同、0 例外**。即改动字符集严格是标识符/KDoc 文本，
   没有任何算术、分支、字符串常量、注解或语句变化。
2. **序列化/反射风险已查、无需改**：这些类型均非 `@Serializable`，也没有 class discriminator 进 wire；
   全仓没有依赖旧类名的 `Class.forName` / `::class.simpleName` 查找（命中的 `simpleName` 都是异常日志兜底，
   与本批 10 个名字无关）。`BotInboxHint` 是进程内诊断 hint、`BotProfiles` 是配置表，都不进协议帧。
3. **协议字符串零变化**：两条 diff 中所有含 `bot:` / `agent:` / `/v1/bot/*` 的改动行，两侧字面量完全相同，
   变的是旁边的类名（例：`[AgentSenderId.MAX_AGENT_ID]（23）：bot: + …` → `[BotSenderId.MAX_AGENT_ID]（23）：bot: + …`）。
   entity-spec 字段名、`AgentAckKinds` 取值域、Rust crates、生产 decider 未进 diff。
4. **身份行为测试仍钉住**：`BotSenderIdTest` / `BotSenderIdShapeTest` / `SenderIdentityTest` /
   `MarkdownMessageTest` / `PluginRegistrationTest` 中既有断言原样运行并通过（23 字符预算、24 字符拒绝、
   `bot:dsh` 与 `bot:<host>:dsh` 两段式可解析、旧 `agent:` 前缀不认）。

## 3. 验证读数

### 3.1 编译

- 9 类改名后单独验证：`agent-contract / agentNode / core / app / composeApp / bot-im / desktopApp`
  主源与测试源全部 `BUILD SUCCESSFUL`（两条命令，均带 `--continue`）。
- 全量测试运行同时完成全部模块编译，无编译错误。

### 3.2 全量测试（`--max-workers=1`）

命令：AGENTS §1 八模块测试全集；环境 `TENON_LUCIOLA_NATIVE=<cargo-target/release>`
（工作树相对目录解析不到原生库，按构建脚本①号入口显式指定具体目录，未写入任何构建脚本）。

| 模块 | 测试数 | 失败 | 说明 |
|---|---:|---:|---|
| `:core:jvmTest` | 1130 | 0 | 绿 |
| `:app:jvmTest` | 1321 | 1 | `OfflinePatchBundleTest` 超时，**基线红**（见下） |
| `:cli:test` | 7 | 0 | 绿 |
| `:agent-contract:test` | 30 | 0 | 绿 |
| `:composeApp:jvmTest` | 804 | 0 | 绿 |
| `:composeApp:testAndroidHostTest` | 412 | 0 | 绿 |
| `:agentNode:test` | 845 | 1（另 1 skipped） | `AgyAuthProbeTest`，**基线红** |
| `:desktopApp:test` | 194 | 1 | `LuciolaNativeDirResolutionTest`，**基线红** |

**无新增失败。** 三条红的诚实边界：

- `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：期望本机没装 `agy`，
  实测装了（UNKNOWN → AUTHENTICATED）。批 A 证据 §5 已在**未改动的 main 工作树**上单跑复现。
- `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`：`desktopApp/build.gradle.kts`
  片段变异读数，批 A 证据 §5 同样在 main 上复现。
- `OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte[jvm]`：30s 观测预算
  「等 B 收到 patch.diff 并传完」超时。**本次在完全未改动的 main（`e9610a8b`）上跑同一条 `:app:jvmTest`
  复现：同样 1321/1、同一测试、同一超时**（本机另有其它 agent 的 Gradle/Kotlin daemon 竞争）；
  在本工作树单跑该测试类（`:app:jvmTest --tests …`）**独立全绿**。符合 AGENTS §2.7-6「观测预算不是断言、
  全量串行时握手变慢」的形态，与改名无关。未刷基线、未放宽断言、未改观测预算。

### 3.3 门禁全集

- AGENTS §1 的 36 项 Gradle 门禁（含 `commonJvmApiGate`、`cjkLiteralGate`、`constructionTraceGate`、
  `staleCommentRefGate`、`platformBoundaryGate` / `platformBoundaryGateSelfTest`、
  `entitySpecParityGate` / `entitySpecSelfTest`、`topicWireGate`、`botContractGate` 等）
  `BUILD SUCCESSFUL`。`commonJvmApiGate` 绿 ⇒ commonMain 未引入 JVM 专有 API。
- `orchestratorCutoverGate` 按其设计输出 `SKIP: 守卫对象不存在——这不是通过`，非通过、未退役、未改指向；
  其 SelfTest 全过。
- `python3 tools/unused-imports.py --check` OK；`python3 tools/check-design-palette.py --css-vars` OK。

## 4. 残留扫描

- `git grep -E '\b(AgentSessionRegistry|AgentWorkspaceRegistry|AgentGrantStore|AgentExecPolicyStore|
  AgentToolApprovalStore|AgentSessionPageStore|AgentInboxEnricher|AgentInboxHint|AgentProfiles|
  resolveAgentInboxHint)\b' -- '*.kt' '*.kts'` → **0**（`agentNode/src/main` 亦为 0）。
- `git grep -E '\bAgentSenderId\b|\bisAgentSenderId\b' -- '*.kt' '*.kts'` → **0**。
- 仍存在的 `Agent*` 是语义正确的协议/decider 名（`AgentAckKinds`、`AgentChannelPayload`、
  `canApproveAgentRequest`、`deliverAgentFrame` 等）与普通英文词，按任务约束**不改名**。
- `design/runtime-evidence/` 既有文档与 `b0-object-methods.json` 仍写旧名——历史证据按令冻结不回写；
  本文出现旧名仅为改名映射说明。非 Kotlin 源的设计/协议文档、`*.sqm` 注释、`scripts/sdlc-compare.py`
  描述性字符串同样未动（任务只授权 Kotlin 源码注释 + whitelist JSON）。

## 5. 诚实边界

1. **纯内部改名**：无真机验证；「一个 bot 两个名字」回归由既有单测 + 常量逐字节未变证明，不是真机读数。
2. **预存悬空 KDoc**：`MarkdownMessage.kt` / `BotMessageBridge.kt` / `Payloads.kt` 仍提到
   `agentSenderIdFor`（B1 删除的 orchestration 函数，早已不存在）。它不是类名、也不是「是否 bot 身份」
   的判定函数，本批按「拿不准保守处理」保留原样，仅把同一句里的 `AgentSenderId` 改成 `BotSenderId`。
3. **B1 大脑残留簇**（DelegationPlan / ReviewPipeline / StageChain / StepDecider）有意保留，未动一字；
   `ChannelOrchestrator` / `InboxInjectionTrace` 的接线裁决也不在本次范围。
4. 两条 commit 均可独立编译：第一条只改 9 类及其引用；第二条只改身份源及其引用；交叉文件里
   第一类改完仍以 `AgentSenderId` 编译通过，第二条再切 `BotSenderId`。
5. 推送前四条自检与「apply 脚本 / 门禁 py 在 HEAD」自检在提交后执行；本批未改任何
   `tools/*-apply.sh` 或 `tools/*-gate.py`。
