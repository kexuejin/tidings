# agent→bot 全范围收敛 · 批 A：协议身份前缀硬切（2026-11-24）

> 工作树：`refactor/ra-orch`（HEAD `47ed16c2`，与 main 同步），未新建 worktree、未合并 main。
> 用户裁决：**协议身份硬切 `bot:`、无兼容层、接受真机老 `agent:` 消息按旧端处理**。
> 影响面来自 agent-153 的精确定位报告（只读产出）；本文只记本次改动、读数与边界。

## 1. 改动清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/Payloads.kt` | `AGENT_SENDER_PREFIX` `"agent:"` → `"bot:"`；KDoc 改为 bot 形态，并写明硬切/无兼容层/两端同版本。历史真机读数 `agent:DSH` / `agent:dsh` 保留（历史证据，不改写）。 |
| 2 | `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AgentSenderId.kt` | `MAX_AGENT_ID = Limits.ID - 6 - 36 - 1`（21）→ `- 4 - 36 - 1`（23）；KDoc `agent:`(6)/43/21 → `bot:`(4)/41/23；字节预算段 `agent:`+45=88 → `bot:`+45=86（仍 >64，结论不变）；形态表与两段式说明同步为硬切口径。 |
| 3 | `agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginManifest.kt` | 预算注释写死的「（21）`agent:` + …」→「（23）`bot:` + …」。校验逻辑本身引用常量，自动生效。 |
| 4 | `agentNode/src/test/kotlin/com/kapp/tenon/agent/plugins/PluginRegistrationTest.kt` | 超预算反例 `"a".repeat(22)` → `repeat(24)`（预算变 23 后，22 不再超限）；拒绝理由断言 `contains("21")` → `contains("23")`（**报告未枚举、但必改**，否则改完 206 后 214 必红）。 |
| 5 | `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/GroupMeta.kt` | `isVirtualAgent` / `hostNodeOf` 里硬拼的 `"agent:${host}:${agentId}"` → `"bot:…"`（虚拟 agent 成员 id 比对）。 |
| 6 | `app/src/commonMain/kotlin/com/kapp/tenon/domain/SenderIdentity.kt` | 成员面板去重键 `"agent:$name"` → `"bot:$name"`；宿主枚举身份键 `"agent:$host:$k"` → `"bot:$host:$k"`；相邻 KDoc 形态示例同步。**这两处是内部 UI key、不进帧**；去重键取 `agentKind` 优先，与消息解析出的 id 形状无关，改后成员面板未出现同一 agent 两行。 |
| 7 | 测试夹具 | `AgentSenderIdTest` / `AgentSenderIdShapeTest` / `DeclaredAgentLookupTest` / `RepresentativeSeatTest` / `VirtualAgentGroupTest` / `SenderIdentityTest` / `ChatSenderAttributionTest` / `AgentTriggerRuleTest` / `RealDataNameVerifyTest` / `HostArbitrationConcurrencyTest` / `QuestSyncMultiDeviceTest` / `AgentInboxEnricherTest` / `PluginHostTest` / `GroupMentionWithRealDataTest` / `SelfHostedAgentMentionTest` / `GroupSenderAttributionTest` / `MarkdownMessageTest` 中作为**发送者身份**的 `agent:` 字面量统一为 `bot:`；四条「老形态仍认」的测试反转为「旧前缀不认」。作为 conversation key 或 agent-channel `fromAgent` 的 `agent:` 字面量未动。 |

随常量自动生效、已核对无遗漏的消费点：`AgentSenderId.of()/parse()`、
`SenderIdentity.isAgentSenderId()/agentKindOfSenderId()/resolveSenderIdentity()`、
`RelayController.isAgentAuthored()`、`MarkdownMessage.isAgentSenderId()` —— 全部引用
`AGENT_SENDER_PREFIX` 或 `AgentSenderId.parse()`，改常量即生效，未另写兼容分支。

## 2. 长度预算推导：21 → 23（整帧拒收点）

`senderId` 走 `isStr(o["senderId"], Limits.ID)`，`Limits.ID = 64` 校验 **UTF-8 字节**。
完整形态 = `前缀 + hostNodeId(UUID 36) + ":" + agentId`：

| 前缀 | 前缀字节 | + UUID | + 冒号 | 固定开销 | 留给 agentId |
|---|---|---|---|---|---|
| `agent:`（旧） | 6 | 36 | 1 | 43 | **21** |
| `bot:`（新） | 4 | 36 | 1 | 41 | **23** |

- 23 个 ASCII 字符 + 41 = **64**，恰好等于上限，不越界。
- 多字节名仍会撑爆：21 个中文 = 45 字节，`bot:` + 36 + `:` + 45 = **86 > 64** ⇒
  `isStr` 为假 ⇒ **整帧拒收**，发送侧拿不到任何错误（"对方没收到"）。结论与旧预算一致：
  `AgentSenderId.of()` 主动 `take(MAX_AGENT_ID)` 截断，注册侧 `validateAgentId` 在入驻时拒绝，
  让"不产出注定被拒的帧"成为不变量。
- **未动** `Limits.AGENT_ID = 64`（`Limits.kt:285`）——那是载荷字段 `agentId` 的预算，
  与 senderId 前缀无关；Rust `crates/protocol` 的 `LIMIT_AGENT_ID = 64` 同步保持。

## 3. 验证读数

### 正向（改完后）

- `:core:jvmTest`、`:app:jvmTest`、`:composeApp:jvmTest`、`:composeApp:testAndroidHostTest`、
  `:cli:test`、`:agent-contract:test` 全绿。XML 计数：app **1320 / 0 failed**、
  composeApp **1216 / 0 failed**、cli **7 / 0 failed**、agent-contract **30 / 0 failed**。
- `:agentNode:test` **845 / 1 failed**；`:desktopApp:test` **194 / 1 failed**。
  这两条分别在**未改动的 main 工作树**上单跑同样红（见 §5 诚实边界），与本次无关。
- 全量门禁（AGENTS §1 清单 36 项）`BUILD SUCCESSFUL`；`commonJvmApiGate` 绿
  —— commonMain 未引入 JVM 专有 API。
- `python3 tools/unused-imports.py --check` 与 `python3 tools/check-design-palette.py --css-vars` 均 OK。
- 新 `bot:` 身份可被识别：`isAgentSenderId("bot:dsh")` / `("bot:DSH")` 真，
  `AgentSenderId.parse("bot:<host>:dsh")` → `(host, "dsh")`、`parse("bot:dsh")` → `(null,"dsh")`。
- 预算边界：`MAX_AGENT_ID == 23`；23 字符完整保留、24 字符在 `of()` 被截到 23，
  在注册侧 `validateAgentId` 返回 400 且拒绝理由给出 `23`。

### 反向验证（把旧行为放回去，测试必须红）

| 注入 | 读数 | 结论 |
|---|---|---|
| `AGENT_SENDER_PREFIX` 改回 `"agent:"` | `AgentSenderIdTest` + `AgentSenderIdShapeTest`：13 tests / **8 FAILED**（含 `theIdentityCarriesTheHostDevice`、`bothBotShapesAreParseable`、`theOldAgentPrefixIsNotParsed`、`theAgentIdBudgetIsTwentyThree` 等） | 测的确实是新前缀，不是假绿 |
| `MAX_AGENT_ID` 改回 `- 6 …`（21） | `AgentSenderIdTest.theAgentIdBudgetIsTwentyThree` **红**（`/AgentSenderIdTest.kt:76`）；`PluginRegistrationTest.agentIdSlugLongerThanBudgetIsRejected` **红**（`/PluginRegistrationTest.kt:214`，拒绝理由不再是 23） | 预算数字被真正钉住，不是跟着常量漂 |
| 两处全部恢复 | 上述目标用例 13/13 + 25/25 绿 | 恢复干净 |

## 4. 旧数据表现（无兼容层）

用户已裁决接受：真机老 `agent:` 前缀消息**按旧端处理**，本批**不写兼容层**。

- `isAgentSenderId("agent:<host>:dsh")` = **false**；`AgentSenderId.parse("agent:…")` = **null**；
  `resolveSenderIdentity("agent:<host>:dsh")` 不再产出 agent 身份（退化为普通 id 兜底行，
  `isAgent=false`）；`RelayController.isAgentAuthored()` 与 `MarkdownMessage.isAgentSenderId()` 同理。
- 上述行为已在 `AgentSenderIdTest.theOldAgentPrefixIsNotParsed`、
  `AgentSenderIdShapeTest.theOldAgentPrefixIsNotRecognized`、
  `SenderIdentityTest.anOldAgentPrefixSenderIsNotAnAgent`、
  `AgentTriggerRuleTest`（`assertFalse`）、
  `MarkdownMessageTest`（`assertFalse`）、
  `AgentInboxEnricherTest.theOldAgentPrefixIsNotAnAgent` 中逐条钉住。
- **协议后果**：硬切意味着旧端不认识 `bot:` 新键/新前缀时会按旧端路径处理；发送侧的一切
  正常不代表对方收到，**两端必须同版本发布**。这与 `senderId` 可选键的既有纪律一致。

### 全仓硬编码审计（生产源码）

- 已改：`Payloads.kt`、`GroupMeta.kt`（2 处）、`SenderIdentity.kt`（2 处）——就是报告列出的全部
  生产代码硬编码身份前缀。
- **未动（授权范围外，批 B）**：`ConvId.AGENT_PREFIX = "agent:"`（`ConvId.kt:23`）以及
  `RelayControllerAgentInvokeComponent.kt:910,1068`、`RelayControllerAgentCardActions.kt:353` 的
  `convKey/convId.startsWith("agent:")` ——这些是**会话键**前缀，不是发送者身份前缀，
  属于批 B；本批不硬改。
- **未动（批 C/D/E）**：`entity-spec.json` 字段名、`/v1/agent/*` 路由、`AgentSenderId` 类名。
- **未动（历史证据）**：`design/runtime-evidence/` 下所有既有文档、KDoc 中引用真机历史的
  `agent:DSH` / `agent:dsh` 读数、codec 透传夹具里的任意 `agent:` 字符串值（它们测的是
  "键原样保留"，与身份解释无关，仍有意义）。

## 5. 诚实边界

1. **两条基线红**：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
   （期望本机没装 `agy`，实测这台机器装了 ⇒ UNKNOWN 变 AUTHENTICATED）与
   `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
   （`desktopApp/build.gradle.kts` 的片段变异读数）——二者在**未改动的 main 工作树**上单跑同样红，
   是本机环境/既有量具问题，本批未改、未刷基线、未放宽断言。
2. **真机未验**：本批只做协议与单测/门禁层验证，未在真机上跑两端同版本升级与老端混跑；
   "旧端不认识新前缀"的整帧后果由协议纪律与反向测试推断，不是真机读数。
3. **KDoc 漂移（非本批授权面）**：除本报告点名的 KDoc（`Payloads.kt`、`AgentSenderId.kt`、
   `PluginManifest.kt`、`SenderIdentity.kt`、相关测试）外，生产源码仍有若干注释沿用
   `agent:<host>:<id>` 描述**当前**形态（如 `CodecMsg.kt`、`MessageStore.kt`、
   `RelayUiState.kt`、`MarkdownMessage.kt`、`DeclaredAgentLookup.kt`、`bot-im` 等）。
   它们是文档口径问题，不影响编解码与判据；本批按「一件事一 commit」未做全仓注释清扫，
   留给后续收敛批次统一处理。
4. **golden vectors 与 Rust 协议夹具未动**：`crates/protocol/cases/*.jsonl` 里的
   `senderId:"agent:dsh-main"` 是上游对齐的 golden/随机夹具；`GOLDEN_VECTORS` /
   `EXTENSION_VECTORS` / `OLD_NODE_EXTENSION_VERDICTS` 未手改。本批只改 Kotlin 侧身份常量与
   消费点，不动 Rust 侧编码/解码白名单。
5. **worktree 环境**：测试运行时显式传了 `TENON_LUCIOLA_NATIVE=<cargo-target/release>`
   （工作树的相对目录解析不到原生库，按构建脚本的 ① 号入口显式指定），未写入任何构建脚本。

## 6. 提交口径

一件事一 commit，提交信息写明：**协议硬切 bot:，旧端不认识新前缀整帧拒收，两端同版本**。
