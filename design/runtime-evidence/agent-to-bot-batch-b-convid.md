# agent→bot 全范围收敛 · 批 B：会话键前缀硬切（2026-11-24）

> 工作树：`refactor/ra-orch`（起点 HEAD `e9610a8b`，与 main 同步），未新建 worktree、未合并 main。
> 用户裁决：**会话键 `ConvId.AGENT_PREFIX` 一起改成 `bot:`，接受历史会话键失效**。
> 影响面来自 agent-153 的精确定位报告（只读产出）与批 A 证据
> `design/runtime-evidence/agent-to-bot-batch-a-identity.md §4`（明确把会话键前缀留给批 B）。
> 本文只记本次改动、读数与边界。本批改的是**会话 id 前缀**（`agent:<nodeId>/<agentId>`），
> 不是批 A 已切的 senderId 身份帧前缀 `AGENT_SENDER_PREFIX`；两者互不相干。

## 1. 改动清单

| # | 文件 | 核实形态 | 改动 |
|---|---|---|---|
| 1 | `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/ConvId.kt:23` | 常量定义 | `AGENT_PREFIX` `"agent:"` → `"bot:"`；新增 KDoc 写明**硬切、无兼容层、历史 `agent:` 键按旧端处理、两端同版本**。`:40` `externalAgent()` 与 `:50` `isExternalAgent()` 都引用该常量，**随常量自动生效**；`:39` KDoc 形态示例同步为 `bot:<nodeId>/<agentId>`。 |
| 2 | `app/.../domain/ConversationProjections.kt:123` | `startsWith` 委托 | 已经是 `ConvId.isExternalAgent(key)`，**随常量生效，无需改码**（会话列表过滤仍认得新键）。 |
| 3 | `app/.../domain/RelayControllerMessagesComponent.kt:859-860` | `startsWith` 委托 | 已经是 `ConvId.isExternalAgent(convId)`，**随常量生效，无需改码**（外部单聊管控守卫跟着切到新键）。 |
| 4 | `app/.../domain/RelayControllerAgentInvokeComponent.kt:910` | 硬编码 `startsWith("agent:")` | → `!ConvId.isExternalAgent(it)`：派单失败提示行补发时，外部 Agent 会话键不得被误当 peerId。 |
| 5 | `app/.../domain/RelayControllerAgentInvokeComponent.kt:1068` | 硬编码 `startsWith("agent:")` | → `!ConvId.isExternalAgent(it)`：1:1 agent 发言的 peer 解析同样排除外部会话键。 |
| 6 | `app/.../domain/RelayControllerAgentCardActions.kt:353` | 硬编码 `startsWith("agent:")` | → `!ConvId.isExternalAgent(it)`：卡片 1:1 回发时排除外部会话键。 |
| 7 | `core/src/commonTest/.../ConvIdAssistantGuardTest.kt` | 测试夹具 | 会话键断言 `agent:node-12345678/coder` → `bot:node-12345678/coder`；新增 `agentSessionKeyPrefixIsHardCutAndLegacyKeysAreInvalid`，钉住 `AGENT_PREFIX=="bot:"`、历史 `agent:` 键 `isExternalAgent==false`、构造侧只产 `bot:`。 |
| 8 | `app/src/jvmTest/.../ExternalAgentChatGuardTest.kt` | 测试夹具 | 两个外部单聊夹具 → `bot:remote-node-{2,3}/coder`；新增 `legacyAgentSessionKeyIsHandledAsOldEndNotAsExternalAgent`，钉住老键不再触发 `ExternalChatDisabled`（按旧端处理）。新增用例特意装了 `onAgentPrompt` 并带 `@coder`，否则 route≠Local、守卫根本走不到，断言会恒真（见 §4 反向验证里的假绿教训）。 |

上述 3 处硬编码 `startsWith("agent:")` 改成 `ConvId.isExternalAgent` 而不是改成
`startsWith("bot:")` 常量字面量：让「什么是外部 Agent 会话键」只有一个判据来源，
避免下一轮换前缀时再次漏掉消费点。`ConvId` 在这两个文件里已被 import。

### 全仓生产源码硬编码审计

对全仓（排除 `build/`、测试源集、`design/runtime-evidence/`、`docs/`）扫 `agent:` 字面量：

- **会话键前缀**：只有 `ConvId.kt:23` 常量与上述 3 处 `startsWith("agent:")`，已全部处理；
  没有任何生产代码直接拼 `agent:<nodeId>/<agentId>` 会话键（构造统一走 `ConvId.externalAgent`）。
- **未动，且有意不动**：其余 `agent:` 全是 **senderId 身份形态**的 KDoc/注释或历史读数
  （`Payloads.kt`、`AgentSenderId.kt`、`MessageStore.kt`、`CodecMsg.kt`、`SenderIdentity.kt:540`、
  `bot-im/BotMessageBridge.kt:153` 等）——那是批 A 已记档的注释口径漂移，不是会话键；
  `agent-contract/entity-spec.json` 的说明、`desktop-native/ui/src/screens.ts` 的展示串同理。
- **未动**：Rust `crates/protocol` 里的 `fromAgent/toAgent:"agent:a|b"` 是上游对齐的协议测试夹具，
  与 Kotlin 会话键无关；`design/runtime-evidence/` 既有文档是历史证据，按纪律不改写。

## 2. 历史会话键失效表现（无兼容层）

用户已裁决接受，本批**不写兼容层**：

- `ConvId.AGENT_PREFIX == "bot:"`；`ConvId.externalAgent(n, a)` 只产 `bot:n/a`；
  `ConvId.isExternalAgent("agent:n/a") == false`、`isExternalAgent("agent:dsh") == false`。
- 外部单聊管控守卫：`bot:` 键仍按开关拦截/放行；历史 `agent:` 键不再被识别为外部 Agent
  会话，**不产生 `NoticeKind.ExternalChatDisabled`**，按普通 1:1/旧端路径处理
  （`ExternalAgentChatGuardTest.legacyAgentSessionKeyIsHandledAsOldEndNotAsExternalAgent` 钉住）。
- 三处 peer 解析：`bot:` 外部会话键仍被排除、不会被当 peerId 发直聊文本/卡片；
  历史 `agent:` 键不再被排除 —— 若老会话仍留在界面上并被操作，可能把它当 peerId 尝试回发。
  这正是「历史会话键失效」的诚实后果，不做兼容兜底。
- **协议后果**：两端必须同版本发布。旧端不认识新会话键时按旧端路径处理；「发送侧一切正常」
  不代表对方收到 —— 与本仓 senderId、topic 等硬切的既有纪律一致。

## 3. 验证读数

环境：显式 `TENON_LUCIOLA_NATIVE=$HOME/.cache/luciola-native/v0.11.0/macos`（工作树相对目录
解析不到原生库，按构建脚本①号入口指定，未写进任何构建脚本）。测试按 AGENTS §1 串行跑。

| 检查 | 结果 |
|---|---|
| `:core:jvmTest`（全量，`--max-workers=1`） | **绿** — 221 XML / **1130 tests / 0 skipped / 0 failures / 0 errors** |
| `:app:jvmTest`（全量，`--max-workers=1`） | **绿** — 196 XML / **1321 tests / 0 skipped / 0 failures / 0 errors**（批 A 为 1320，本批 +1 条新钉子） |
| ConvId 聚焦 | `:core:jvmTest --tests 'ConvId*'` **8 tests / 0 failures**（`ConvIdAssistantGuardTest` 4 + `ConvIdContractTest` 4） |
| 全量门禁（AGENTS §1 清单 36 项） | `BUILD SUCCESSFUL`（`--continue`）；含 `commonJvmApiGate` / `cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` / `domainComposeFreeGate` 全绿 |
| `python3 tools/unused-imports.py --check` | OK：没有未使用的 import |
| `python3 tools/check-design-palette.py --css-vars` | OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过 |

## 4. 反向验证（把常量改回 `agent:`，相关测试必须红）

| 注入 | 读数 | 结论 |
|---|---|---|
| `ConvId.AGENT_PREFIX` 改回 `"agent:"` | `:core:jvmTest --tests 'ConvId*'`：**8 tests / 2 FAILED** —— `ConvIdAssistantGuardTest.agentSessionKeyPrefixIsHardCutAndLegacyKeysAreInvalid`（`ComparisonFailure`，`ConvIdAssistantGuardTest.kt:33` 的 `assertEquals("bot:", …)`）、`externalAgentConvIdFormattingAndRecognition`（`:24` 的 `assertEquals("bot:node-12345678/coder", …)`） | 前缀被真正钉住，不是假绿 |
| 同上 | `:app:jvmTest --tests 'ExternalAgentChatGuardTest'`：**4 tests / 2 FAILED** —— `externalAgentChatBlockedAndProducesExternalChatDisabledNoticeWhenSwitchIsOff`（`bot:` 夹具不再被识别）、`legacyAgentSessionKeyIsHandledAsOldEndNotAsExternalAgent`（老键被识别为外部会话并拦截） | 三处消费者随常量生效、老键失效表现都被测到 |
| **一次假绿的纠正** | 新 legacy 用例初版只断言「无 ExternalChatDisabled」，但既没 `@coder` 也没装 `onAgentPrompt` ⇒ route≠Local、守卫根本没走到 ⇒ 旧常量下仍 **PASS**（4 tests / 1 FAILED）。补上 `@coder` 与 `onAgentPrompt` 后旧常量下 **2 FAILED** | 按 AGENTS §4 纪律把「断言了不可达路径」的假绿修成真钉子，未放宽断言 |
| 恢复 `AGENT_PREFIX="bot:"` | 上述目标用例全绿；再跑全量 core **1130/0** + app **1321/0** `BUILD SUCCESSFUL` | 恢复干净 |

## 5. 诚实边界

1. **无兼容层、不造假绿**：历史 `agent:` 会话键的失效表现已用正向断言 + 反向注入钉住；
   没有把旧前缀加回任何解析路径，也没有为了让测试过而放宽断言。
2. **未动绝对清单**：批 A 的 `AGENT_SENDER_PREFIX="bot:"`、`Limits.AGENT_ID=64`、Rust
   `LIMIT_AGENT_ID`、`entity-spec.json` 的 `agentIntent`/`agentState`、`/v1/agent/*` 路由、
   `AgentSenderId` 类名、`design/runtime-evidence/` 历史证据，一个字节都没改；未合并 main。
3. **未做真机验证**：本批只做协议/单测/门禁层验证，未在真机上跑两端同版本升级与老键混跑；
   「旧端不认识新键」的整帧后果由协议纪律与反向测试推断，不是真机读数。
4. **遗留注释口径**：senderId 形态的 `agent:` KDoc（批 A 证据 §5.3 已记档）仍按原样保留，
   本批按「一件事一 commit」不做跨批注释清扫；它们不影响编解码与判据。
5. **两条基线红未复跑、未认领**：批 A 证据 §5.1 的 `AgyAuthProbeTest` 与
   `LuciolaNativeDirResolutionTest` 属本机环境/既有量具问题，本批未跑 agentNode/desktopApp
   测试、未刷基线、未放宽断言，也不声称这两条已转绿。
6. **apply 脚本与门禁 py**：本批未改 `tools/*-apply.sh` / `tools/*-gate.py` 中的任何一个；
   提交后自检它们仍在 HEAD（工作树无遗留改动），不是为了「过门禁」而改量具。

## 6. 提交口径

一件事一 commit，提交信息写明：**会话键硬切 bot:，历史会话键失效用户已接受**；
并写明「为什么」：与批 A 身份前缀对齐、老键按旧端处理、两端同版本、反向验证结果。
