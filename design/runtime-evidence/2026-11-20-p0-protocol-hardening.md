# P0 协议硬伤修复（task-45）证据

> 分支 `refactor/p0-protocol`（基于主线 `2bd1e7af`）。四项走查硬伤：topic 白名单、
> @派活判据、免打扰承接、takeover 取值域+权限门。口径：**反向用例变红才算判据有效**，
> 未验到不写成通过。

---

## 1. topic 进 GROUP_TEXT_KEYS（P0-1）

- `CodecMsg.GROUP_TEXT_KEYS` 新增 `"topic"`；`GroupTextMsgPayload` 新增 `topic: String?`；
  `Codec.groupTextPayload` / `CodecMsg.groupTextPayload` 新增同名参数。
- 校验：**值不带 `#`**（# 是 UI 前缀，不进线上字节）、非空白、长度 ≤ `Limits.AGENT_CHANNEL_TAG`
  （复用 agent-channel tag 上限，不另立枚举/常量）。
- 两端对拍测试（都走 `decodeTcp`，不是只看 JSON 有键）：
  - `groupTextWithTopicSurvivesInboundValidation` —— 带 topic 的帧过入站校验；
  - `topicWithHashPrefixIsRejected` / `blankAndOversizedTopicsAreRejected` —— 坏值整帧拒；
  - `topicFrameRoundTripsOnBothEnds` —— 同一线上字节发送端/接收端各解码一次，取值一致。
- `topicWireGate` + `topicWireGateSelfTest`（`tools/topic-wire-gate.py`）：
  删除白名单 topic、去掉 `#` 校验、缺对拍测试三种注入**全部报红**，恢复报绿。

**协议兼容性后果（必须写清）**：这是协议字段白名单改动。旧端 `hasOnlyKeys` 不认识 `topic`，
收到带该键的帧会判 extra-field **整帧拒收** ⇒ **两端必须同版本发布**，不许单端上线、
不许灰度。旧帧（无 topic）仍按原样收，不受影响。

## 2. @派活判据 = agentIntent（P0-2）

- `RelayController.shouldTriggerAgent` / `agentPromptRoute` 新增必填 `hasAgentIntent: Boolean`
  （**没有默认值**，漏传编译不过）。群聊分支：无 intent 直接返回 false，**不叫醒执行器**；
  1:1 直达派单仍走既有显式 invoke 通路，不受此门槛。
- 三个生产调用点分别传入真实事实：入站群消息读 `payload["agentIntent"] is JsonObject`，
  本机群发路径读 `agentIntent != null`；1:1 路径显式传 `false` 并注明理由。
- 反向用例 `mentionWithoutAgentIntentNeverWakesTheExecutor`：`@gpu-runner 早上好别干活`
  无 intent ⇒ 执行器零调用（**这条过去是红事故**）。
- 为让既有用例仍测它们本来要测的事（显式点名路由），3 处 jvmTest 夹具补上 `agentIntent`
  与 `withIntent = true` 开关；这是测试夹具按新语义对齐，**没有放宽任何断言**。
- 群成员=可达性非授权在 `AgentPromptAdmission` 已有判据，本次未改、未绕过。

## 3. 免打扰四档承接（P0-3）

- 新增 `shouldPushCard` / `CardPushMode`（`NotificationPolicy.kt`）：**完整委托 `shouldNotify`**
  （会话静音优先 / 静默时段 22–08 / Agent 单独开关 / 仅@提醒四档，一处不重算），
  只加两条卡专属门槛：`pushOn = TERMINAL_ONLY`（默认，终态集合复用
  `AgentRunStates.TERMINAL`）挡 progress tick；`targetIsAgent && fromAgent` 挡 bot 唤醒 bot 防环。
- 接到两处实际推送点：审批请求（显式 `pushOn = ALL`，它是要人处置的动作）、
  run 失败（默认 terminalOnly）。
- 反向用例 5 条：静音会话仍推 = 红、静默时段仍推 = 红、非终态卡仍推 = 红、
  bot 唤醒 bot = 红、Agent 开关关闭仍推 = 红。

## 4. takeover 取值域 + 权限门（P0-4）

- `InvokeBoardActions.TAKEOVER = "invoke-takeover"` 并进 `ALL`（取值域单一来源）；
  新增 `CardActionAuthorization.mayDecide(actionId, canApprove, decidedBy)`：
  未知动作、无审批权、缺 decidedBy 一律 false（fail-closed）。
- 审批权复用既有 `canApproveAgentWork`（→ `canApproveAgentRequest` 单一源），
  经 `RelayUiState.mayTakeOverAgentWork` 暴露给卡动作处理器；无权限时**只读返回**、
  不改卡状态，避免"我点了转人工、看板变了、宿主台账还 pending"的分裂。
- 反向用例：无权限 / 空 decidedBy / 未知 action 全部报红；retry/fallback 不受新门槛。

---

## 5. 五道闸自检

| 闸 | 落实 | 结果 |
|---|---|---|
| 闸1 量具自检 | `topicWireGateSelfTest` 三种注入全红；四个纯函数测试各有反向断言 | ✅ |
| 闸2 输入完备 | 白名单/校验/判据读不到即 error，不静默放行 | ✅ |
| 闸3 过程审计 | 本证据 + 提交信息写协议兼容性后果 + `hasAgentIntent` 必填防漏 | ✅ |
| 闸4 输出判据 | `app:jvmTest` 全绿；`core` 的 CodecTest topic 用例全绿；22 条门禁全绿 | ✅（core 全量见下） |
| 闸5 反向验证 | 删白名单/去校验/缺对拍/无 intent@/静音仍推/无权限 takeover 均红 | ✅ |

## 6. 验证与诚实边界

- `./gradlew :app:jvmTest` **绿**（1299+ tests）；`./gradlew :core:jvmTest --tests CodecTest` **绿**。
- `./gradlew`（22 条门禁，含新 `:topicWireGate` / `:topicWireGateSelfTest`）**BUILD SUCCESSFUL**；
  三处门禁清单集合相等，23 条。
- **`core:jvmTest` 全量 10 条失败**（`DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`）：
  `UnsatisfiedLinkError: libluciola_uniffi.dylib` —— 本机未 stage 原生库（AGENTS §1 前置条件），
  与本改动无关。**未验到 ≠ 通过**，没有跳过、没有拿 dylib 补绿。
- 协议文档同步（`PROTOCOL-EXTENSION.md` 的 topic 键说明等）不在本任务写作用域，
  列为后续协议文档任务；本证据把"两端必须同版本发布"写清，避免单端上线。
- 1:1 派活语义未改（仍走 invoke 通路）；bot 通知独立 kind / topic 活跃数等 UI 项属 U1/U4，不在本任务。
