# protocol 随机差分证据（未录制输入：Kotlin 生产 Codec vs Rust oracle）

## 目的

固定 golden（`protocolParityGate` 的 707 条）只覆盖**录制过的输入**。打开协议裁决权威开关
（默认 false → 灰度）之前的安全顾虑是：**未录制输入会不会让两端给出不同 verdict**。本证据记录
把随机差分从 crypto 扩展到 protocol 子系统的真跑读数。

零生产 Kotlin/Rust 改动：只新增录制测试（`core/src/jvmTest`）、工具（`tools/protocol-random-diff.py`）、
门禁（`tools/protocol-random-diff-gate.gradle.kts`）、固定 seed 数据与本证据；没有动 Codec、
没有动 `decode_verdict`、没有动权威开关、没有动既有协议门禁的数字断言。

## 真跑读数（seed / N / 差异）

- **seed = `20261122`，N = `500`**（manifest 单一源：`crates/protocol/cases/protocol-random-manifest.json`，
  记录 seed / count / case_format / 分布；`--check` / `--self-test` / `--rerecord` 一律从它读，不硬编码第二份）。
- 输入：`crates/protocol/cases/protocol-random-inputs.jsonl`（500 条，固定 seed 可逐字节复现）。
- Kotlin 权威：`ProtocolRandomDiffOracleTest` 真调生产 `Codec.decode` / `Codec.decodeTcp`，
  裁决开关默认关闭 → verdict 是纯 Kotlin 结论；导出到 `protocol-random-golden.jsonl`（500 条）。
- Rust oracle：独立生成的 Cargo 工程调用仓库 crate 的 `decode_verdict(text, limit)`，重放同一批。
  cargo `--target-dir` 指向系统临时盘（`/tmp`），不在 `crates/protocol` 下建 target（该卷仅剩个位数 GiB）。
- **逐条比对：500/500 verdict 一致，差异 0 项。**（`python3 tools/protocol-random-diff.py --check` 实跑读数）

Kotlin verdict 分布（真实落盘统计，非预期值）：

| verdict | 条数 | verdict | 条数 |
|---|---|---|---|
| `ok:known` | 220 | `reject:bad-json` | 17 |
| `reject:bad-payload:msg` | 76 | `reject:not-object` | 12 |
| `reject:bad-payload:agent-event` | 29 | `reject:version` | 10 |
| `ok:unknown` | 29 | `reject:bad-payload:agent-approval` | 6 |
| `reject:oversize` | 29 | `reject:bad-ts` | 6 |
| `reject:bad-payload:agent-channel` | 28 | `reject:bad-payload:agent-session` | 5 |
| `reject:bad-payload:agent-ack` | 20 | `reject:no-payload` | 4 |
| `reject:bad-from` | 3 | `reject:bad-id` / `reject:bad-payload:agent-queue` | 2 + 2 |
| `reject:bad-payload:stream-chunk` / `reject:bad-payload:agent-run` | 1 + 1 | | |

## 覆盖的输入形态（27 种 shape / 24 种 type）

每条 case 形如 `{"id","kind":"decode","json":"<信封JSON>","limit":800|4096,"category":"random","path","shape","type","mut"}`。
覆盖：

- **msg 各 kind**：`text`（空 / ASCII / 200–420 字节长文本 / Unicode / 组合字符 / RTL / 全角 / emoji /
  `0x00/0x01/0x1f` 边界字节 / 短文本），`group-text`（含 `senderId` / `agentSessionId+agentCursor`），
  `pk`（rps / dice，合法与域外 game/value，pk 帧多带 `text`），以及 kind 域外值。
- **白名单外键**：`group-text` 加 `evilKey` / `x-custom` / `futureField` → 整帧 `reject:bad-payload:msg`。
- **域外值**：`topic`（`#` 前缀 / 空 / 全空白 / 32 字界 / 合法值）、`agent-ack.kind`（在 8 个合法值
  与 `bogus-kind`/大写/空/`APPROVED` 等域外值间随机）、`agent-channel.op`、`agent-run.state`、
  `agent-queue.op`。
- **agent-\***：`agent-ack`（含多键 / `at:"x"`）、`agent-event`（type/body 形变）、`agent-channel`
  （tools/域外 op/外键）、`agent-queue` / `agent-run` / `agent-approval` / `agent-cancel` / `agent-session`。
- **shell 形变**：`v` / `id` / `from` / `ts` 缺失或类型错误、缺 `payload`、`payload` 非对象 → 对应
  `reject:version` / `bad-id` / `bad-from` / `bad-ts` / `no-payload` / `not-object`。
- **未知类型**：`agent-future-xyz` / `msg-v2` / `custom` / `unknown-42` → `ok:unknown`。
- **畸形 JSON**：`{not json` / 空串 / `[]` / 字符串 / 截断 → `reject:bad-json` / `reject:not-object`。
- **超帧预算**：整帧 > 4096 字节（`path=udp, limit=800`）→ 两端都 `reject:oversize`。
- **TCP 通道**：`path=tcp, limit=4096`，`Codec.decodeTcp` vs `decode_verdict(text, 4096)`。

**刻意的边界约束**：UDP 普通帧保持 ≤ 800 字节（超帧单独走 > 4096 字节）。这避开了
`801..4096` 字节窗口——该窗口里 Kotlin `decode()` 的 4096 upfront 闸与 Rust 的 800 upfront 闸
判据本就不同（Kotlin 继续走到正文校验、Rust 直接 oversize），属于已知的行为分歧带，不是本次
随机差分的结论范围；把它作为真实缺陷单列后续处理，不在本证据里"碰运气撞到就算覆盖"。

## 反向验证（量具自检，真跑）

`python3 tools/protocol-random-diff.py --self-test`：

| 检查 | 结果 |
|---|---|
| 固定 seed 复现输入逐字节一致 | OK |
| 生成器覆盖关键输入形态（空/Unicode/边界字节/白名单外键/topic/pk/超帧/TCP 等） | OK |
| 换 seed 输入字节改变（`20261122` vs `20261123`） | OK |
| 未注入的随机差分应 PASS（exit 0） | OK |
| 反向注入：改一条 Kotlin 期望值 | FAIL（exit 1，符合预期） |
| 反向注入：少录一条 golden | FAIL（exit 1，符合预期） |
| 反向注入：改一条 Rust 重放输入（golden 的 `json` 字段） | FAIL（exit 1，符合预期） |

Kotlin 漂移检测：`--rerecord` 真跑 Kotlin 重录 500 条，与入库 golden 逐字节一致（exit 0）。

## fail-closed（缺工具链不是通过）

- `--check --oracle-bin <不存在路径>` → **SKIP（exit 2）**，打印
  `[SKIP] 没验到：Rust oracle 不可用 —— 这不是通过，尚未证明两侧一致`。
- 同一情形加 `--require-artifact` → **FAIL（exit 1）**，额外打印 `[FAIL] --require-artifact：缺工具链判红，不放行`。
- `--self-test` 缺 oracle → SKIP（exit 2）并打印「这不是通过」；加 `--require-artifact` → FAIL（exit 1）。
- CI 已传 `-PprotocolRandomDiff.requireArtifact=true`，把 SKIP 升为 FAIL。

## 既有门禁不回退

`./gradlew :protocolParityGate :protocolRandomDiffGate :protocolRandomDiffGateSelfTest`：
**BUILD SUCCESSFUL**；`protocolParityGate` 仍 **707/707 逐条一致、差异 0**（`[INPUT] golden=46 ack=459
boundary=15 agent-p1=43 agent-attachment-limits=8 validator-top3=43 b-group-final=36`），没有改它的任何
数字断言、基线或用例。

## 诚实边界

1. **随机差分不等于穷尽**。500 条固定 seed 输入是抽样，不是输入空间的全覆盖；它提高"未录制输入
   不分歧"的置信度，不构成证明。换 seed 会生成不同输入，可按需扩大 N。
2. **session / persist 子系统未扩**。它们没有独立 oracle bin（是 cargo test 读 cases 重放），
   泛化成本更高，本轮不做；留后续并如实标注，不冒充"双实现全子系统随机差分已覆盖"。
3. **真机未验**。这是构建期双实现对拍，不等于真机收发验证；真机判据仍以 `ACCEPTANCE.md` 为准。
4. **打开权威开关仍需双跑期**。本门是安全前提之一，不是开关本身；真正切换仍须保持一段时间的
   双跑观测（Kotlin verdict 与 Rust verdict 同时记录、差异入台账）后才能灰度采信 Rust 裁决。
5. **已知行为分歧带未覆盖**：上文的 `801..4096` 字节 UDP 窗口未纳入本轮随机输入，属另立的
   真实行为差异，不应被本门的"差异 0"掩盖。
