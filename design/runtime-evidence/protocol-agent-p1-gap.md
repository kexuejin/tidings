# Rust protocol 端口 agent P1 validator 缺口（对拍实测）

## 结论

补齐了 Rust `tenon-protocol` 缺失的 4 个 AGENT validator（`agent-queue` / `agent-run` /
`agent-approval` / `agent-cancel`），并把这 4 类的合法帧与逐字段负例接进
`protocolParityGate` 做 Kotlin 权威 vs Rust 逐条对拍。未新增桥面，未动其余已迁
validator、未动 `decode_verdict(text, limit)` 出口签名、未动权威切换开关。

## 1. 缺口描述（真实读数，非估计）

- `crates/protocol/cases/golden.jsonl`：46 条；按帧 `type` 实测计数，`agent-queue` /
  `agent-run` / `agent-approval` / `agent-cancel` **各 0 条**。
- `crates/protocol/cases/ack.jsonl`：459 条；其中只有 `isKnownAckKind` / `validateAgentAck`
  两个函数级录制，碰不到这 4 类的 payload 校验。
- `crates/protocol/cases/boundary.jsonl`：15 条，针对 `msg` 的边界，不涉及这 4 类。
- 因此改动前对拍基线是 **549/549**（46 golden + 29 golden-reencode + 459 ack + 15 boundary）
  全绿，但 Rust `validate_payload` 里这 4 类落进 `_ => true`（任何对象都收）——
  门禁在跑，恰好没喂到会暴露差异的输入。属于 AGENTS §3 第 7 种「键对、值不在白名单」
  的同源家族：若 Rust 成为唯一权威，非法帧会在接收侧被静默放行（或毒性数据入队）。

## 2. 改了什么

- `crates/protocol/src/lib.rs`：新增 4 个私有 validator，逐字段对齐 Kotlin
  `CodecAgent.validateAgentQueue/Run/Approval/Cancel`：
  - `agent-queue`：必填 `taskId`（非空、≤64 UTF-16）+ `op ∈ AGENT_QUEUE_OPS`；
    可选 `sessionId`（允许空、≤64）、`prompt`（允许空、≤4096）、`queuedAt`（整数）；
    严格白名单 `taskId/sessionId/op/prompt/queuedAt`。
  - `agent-run`：必填 `sessionId`/`runId`（≤64）+ `state ∈ AGENT_RUN_STATES`；
    可选 `at`（整数）、`note`（允许空、≤200）；严格白名单。
  - `agent-approval`：必填 `approvalId`/`sessionId`（≤64）+ `expiresAt ≥ 0`；
    可选 `tool`/`summary`/`choices`/`riskLevel ∈ AGENT_RISK_LEVELS`/`diff`；
    严格白名单（`riskLevel`/`diff` 两个扩展键此前 Kotlin 白名单已含）。
  - `agent-cancel`：必填 `sessionId`（非空）；可选 `runId`（非空、≤64）、
    `reason`（允许空、≤200）；严格白名单。
- 新增取值域常量 `AGENT_QUEUE_OPS = {enqueue, dequeue}`、
  `AGENT_RUN_STATES = {running, succeeded, failed, cancelled}`，复用已有
  `AGENT_RISK_LEVELS = {L1, L2, L3}`；新增 `LIMIT_AGENT_TASK_ID/RUN_ID/APPROVAL_ID/
  CHOICES/DIFF`；全部复用 `str_or_null` / `str_allow_empty_or_null` / `int_of` /
  `string_of` / `has_only_keys` 私有 helper。
- `validate_payload` 增加 4 个 match arm；这 4 类不再走 `_ => true`。出口函数与桥面未动。

## 3. 新向量与 4 类对拍

- 新增 `crates/protocol/cases/agent-p1.jsonl`：**43 条**（8 条合法 + 35 条负例），
  覆盖 4 类；负例按分支列输入表：域外 `op`/`state`/`riskLevel`、缺必填字段、
  多一个白名单外键、必填空串、65 字符越界、`expiresAt` 负数、字符串冒充整数、
  类型错（number/bool 当 string）。
- 8 条合法帧逐字节来自生产 Kotlin Codec：`ProtocolParityOracleTest.
  agentP1LegalFramesComeFromProductionCodec` 用 `Codec.agentQueuePayload` /
  `agentRunPayload` / `agentApprovalPayload` / `agentCancelPayload` + `makeEnvelope`
  + `Codec.encode` 真跑导出，断言与夹具 `json` 逐字节相等并真的 `ok:known`。
  原式对应 `AgentFramesTest.agentP1FramesRoundTripAndValidate` 的四条构造。
- 对拍接线：`ProtocolParityOracleTest` 对每条夹具真调 `Codec.decode` 记权威 TSV，
  合法帧额外记 `Codec.encode(env)` 重编码；Rust oracle 调 `decode_verdict` / `reencode`。
  门禁把两者逐条比对；46/459 的计数断言未改。

实测读数（本轮，`python3 tools/protocol-parity-gate.py --check`）：

```
[INPUT] golden=46 ack=459 boundary=15 agent-p1=43
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 600 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 600 条 Kotlin / 600 条 Rust，差异 0 项
[PASS] (exit=0)
```

600 = 原 549 + 43 条 agent-p1 + 8 条 agent-p1 重编码；46 golden 与 459 ack 数字不回退。
逐类结果：4 类合法帧与重编码两侧逐字节一致；4 类负例两侧均返回
`reject:bad-payload:<type>`。

`cargo test --lib`：11 passed / 0 failed（含新增的取值域守卫与 fail-closed 回归钉子）。
`./gradlew :protocolParityGate :protocolParityGateSelfTest`：BUILD SUCCESSFUL。

## 4. 反向验证（真注入、真变红、恢复后真绿）

| 注入 | 观测 | 结果 |
|---|---|---|
| 把 Rust `"agent-queue" => validate_agent_queue(o)` 换成 `=> true` | 门禁 `FAIL exit=1`：`Rust validate_payload 缺 agent-queue 分派（可能退化成 \`_ => true\`）`；`agent_p1_validators_fail_closed` 断言左 `ok:known` / 右 `reject:bad-payload:agent-queue` | 变红 ✅ |
| 把 `AGENT_QUEUE_OPS` 删成 `["enqueue"]` | `agent_p1_domains_match_kotlin_single_source` 左 `["enqueue"]` / 右 `["dequeue","enqueue"]`；门禁 `agent-queue.op 取值域漂移：Kotlin 独有 ['dequeue']` | 变红 ✅ |
| 恢复两处 | 门禁 600/600 差异 0、`cargo test` 11/11 | 变绿 ✅ |

量具自检（`--self-test`）17 条注入全部 `RED-OK`，0 条漏判；其中 5 条针对本 spike：
`agent-p1-结论翻转`、`agent-p1-重编码翻转`（fake-oracle 行为注入）与
`agent-p1-少一条`、`agent-p1-Rust-domain漏值`、`agent-p1-Rust-arm退化`（夹具/源码注入）。

## 5. 诚实边界

- **只补了这 4 类。** Rust `validate_payload` 仍对 `agent-invoke`、
  `agent-invoke-result`、`avatar`、`file-ctl`、`group`、`peers`、`quest-dispatch`、
  `quest-notice`、`recovery-data`、`recovery-req`、`scan-ranges`、`screen`、`share`、
  `update` 落 `_ => true`（`exit` 与 Kotlin 的 `isRecord(payload)` 同口径，属预期）；
  这些是已存在的端口差异，本 spike 未动。
- **附件限界漂移未动**：Kotlin `AGENT_ATTACHMENT_ID=128` / `AGENT_MEDIA_TYPE=64` /
  `AGENT_ATTACHMENT_NAME=128` / `AGENT_ATTACHMENT_BYTES_MAX=512MiB`，Rust 对应
  `LIMIT_AGENT_ARTIFACT_ID=64` / `LIMIT_AGENT_ARTIFACT_MIME=128` /
  `LIMIT_AGENT_ARTIFACT_NAME=200`，且 `bytes` 只查非负、不查上限。这是另一处真实行为差，
  不在本次范围。
- 对拍结论只覆盖**已录制输入**；未录制的取值组合、其它已知类型的宽松兜底不在结论内。
- **真机未验**：本轮只做工作树内的生产 Codec 真跑 + 门禁对拍 + Rust 单测，未装机、
  未跑 Android/桌面真机链路，也未改变权威开关（默认仍由 Kotlin 裁决）。

## 6. 复现命令（仓库根）

```bash
python3 tools/protocol-parity-gate.py --check
python3 tools/protocol-parity-gate.py --self-test
CARGO_TARGET_DIR=build/cargo-target cargo test --offline \
  --manifest-path crates/protocol/Cargo.toml --lib
./gradlew :core:jvmTest --tests com.kapp.tenon.core.protocol.ProtocolParityOracleTest --rerun
./gradlew :protocolParityGate :protocolParityGateSelfTest
```
