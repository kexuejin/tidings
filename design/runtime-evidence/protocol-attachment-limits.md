# Rust protocol 端口 agent-event 附件限界漂移（对拍实测）

## 结论

修掉 Rust `tenon-protocol` 对 `agent-event.attachment` 的四处限界漂移，判据严格对齐
Kotlin `CodecAgent.validateAgentEventAttachment`；新增 **Kotlin/Rust LIMIT 单一源守卫**，
把「两边各写一份常量、行为对拍仍全绿」这类漂移变成构建期必红。未改桥面、未改
`decode_verdict(text, limit)` 签名、未动权威切换/开关、未动其余 validator。

## 1. 四处漂移（真实读数）

Kotlin 唯一真源 `Limits.kt` / `CodecAgent.kt`，Rust 改动前 `lib.rs`：

| 字段 | Kotlin（正确） | Rust 改动前 | 后果 |
|---|---|---|---|
| `attachmentId` | `AGENT_ATTACHMENT_ID = 128` | 错用 `LIMIT_ID = 64` | 65–128 字符的合法附件 id 被 Rust 整帧拒收 |
| `mediaType` | `AGENT_MEDIA_TYPE = 64` | 错用 `LIMIT_AGENT_ARTIFACT_MIME = 128` | 65–128 字符被 Rust 放行，Kotlin 拒 |
| `name` | `AGENT_ATTACHMENT_NAME = 128` | 错用 `LIMIT_AGENT_ARTIFACT_NAME = 200` | 129–200 字符被 Rust 放行，Kotlin 拒 |
| `bytes` | `AGENT_ATTACHMENT_BYTES_MAX = 512L*1024*1024` | 只校验 `n >= 0`，**无上限** | 超过 512 MiB 的坏载荷被 Rust 放行 |
| `width`/`height` | `AGENT_ATTACHMENT_DIMENSION_MAX = 32768` | 硬编码 `32768` | 数值暂同，但非单一源，改一边必漂移 |

根因：`agent-artifact` 帧的 `LIMIT_AGENT_ARTIFACT_ID/NAME/MIME`（64/200/128）与附件的
界语义不同却被复用；且 Kotlin/Rust 常量之间没有对拍。改动前 **600/600 行为对拍全绿**
（46 golden + 29 重编码 + 459 ack + 15 边界 + 43 agent-p1 + 8 重编码），因为录制集里
没有任何一条附件限界向量 —— 量具在跑，恰好没喂到会暴露差异的输入。

## 2. 改了什么

- `crates/protocol/src/lib.rs`：新增五个**专用**常量
  `LIMIT_AGENT_ATTACHMENT_ID=128` / `LIMIT_AGENT_MEDIA_TYPE=64` /
  `LIMIT_AGENT_ATTACHMENT_NAME=128` / `LIMIT_AGENT_ATTACHMENT_DIMENSION_MAX=32768` /
  `LIMIT_AGENT_ATTACHMENT_BYTES_MAX=512*1024*1024`；`validate_agent_event` 的 attachment
  块逐个改用它们，`bytes` 加上 `n <= LIMIT_AGENT_ATTACHMENT_BYTES_MAX`。
  `LIMIT_AGENT_ARTIFACT_*` 一字未动（那是 `agent-artifact` 帧的另一套界，改动它会让那一类
  漂移，违反 fail-closed）。新增 2 个 Rust 单测：常量单一源 + fail-closed。
- `tools/protocol-limits-parity.py`（新）：从 `Limits.kt` 与 `lib.rs` 抽取上述五对常量，
  逐项对拍数值；还要求 Rust attachment 块真引用每个常量、`bytes` 带上限比较、不残留旧
  常量/硬编码 `32768`。`--check` / `--self-test` 两模式，8 条坏注入全部判红。
- `tools/protocol-parity-gate.py`：行为对拍集新增 8 条附件向量，主门复用同一个
  `guard_issues()` 判定常量漂移；`--self-test` 新增 9 条注入（3 条 fake-oracle 结论/
  重编码翻转、4 条 LIMIT 常量注入、2 条向量集注入）。
- `tools/protocol-parity-gate.gradle.kts`：注册 `:protocolLimitsParityGate` 与
  `:protocolLimitsParityGateSelfTest`；门禁清单同步 AGENTS.md / README / CI 三处。
- `core/src/jvmTest/.../ProtocolParityOracleTest.kt`：附件帧记录进权威 TSV，并新增
  逐字节导出断言。

### 关于 bytes 边界的一处口径纠正

Kotlin 判越界是 `bytes > AGENT_ATTACHMENT_BYTES_MAX`（**含等号合法**），所以真实合法上界是
`512 MiB` 本身，超限负例是 `512 MiB + 1 = 536870913`。任务简述里「合法 512MiB−1 / 超限
512MiB」与生产代码差 1；本轮以「严格对齐 `validateAgentEventAttachment`」为准，合法帧取
`bytes = 536870912`，负例取 `536870913`，两侧结论一致。若取反会把合法边界帧错判成拒收。

## 3. 新向量与对拍读数

`crates/protocol/cases/agent-attachment-limits.jsonl`：**8 条**（2 条边界合法 + 6 条逐字段
超限负例），全部由**生产 Kotlin Codec 真跑导出**：`Codec.agentEventPayload` +
`makeEnvelope` + `Codec.encode`，`AgentEventAttachment` 生产 data class 构造；
`ProtocolParityOracleTest.agentAttachmentLimitFramesComeFromProductionCodec` 断言夹具 `json`
与生产导出**逐字节相等**、且 Kotlin 解码结论等于夹具 `expect`。最大帧 619 B，走 UDP 800
预算，不触发 `reject:oversize`。

实测（`python3 tools/protocol-parity-gate.py --check`）：

```
[INPUT] golden=46 ack=459 boundary=15 agent-p1=43 agent-attachment-limits=8
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 610 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 610 条 Kotlin / 610 条 Rust，差异 0 项
[PASS] (exit=0)
```

610 = 原 600 + 8 条附件向量 + 2 条合法帧重编码；**46 golden / 459 ack / 600 既有数字不回退**。
边界合法帧两侧逐字节一致（含重编码）；六个超限负例两侧均返回
`reject:bad-payload:agent-event`。

- `cargo test --lib`（增量）：**13 passed / 0 failed**（原 11 + 本轮 2）。
- `python3 tools/protocol-limits-parity.py --check`：5 对常量全相等，PASS；`--self-test`：8 条
  注入全 `RED-OK`。
- `python3 tools/protocol-parity-gate.py --self-test`：**26 条注入全 `RED-OK`，0 漏判**
  （原 17 + 本轮 9）。
- `./gradlew :protocolLimitsParityGate :protocolLimitsParityGateSelfTest :protocolParityGate
  :protocolParityGateSelfTest`：BUILD SUCCESSFUL（4/4）。
- AGENTS §1 门禁全集（82 个 actionable task，含上述两门）：**BUILD SUCCESSFUL**。
- `tools/unused-imports.py --check` 与 `tools/check-design-palette.py --css-vars`：均 OK。

## 4. 反向验证（真注入、真变红、恢复真绿）

| 注入 | 观测 | 结果 |
|---|---|---|
| Rust `LIMIT_AGENT_ATTACHMENT_ID` 128→64 | `protocol-limits-parity --check`：`attachmentId 长度 漂移：Kotlin=128 / Rust=64`，exit=1 | 变红 ✅ |
| Kotlin `AGENT_MEDIA_TYPE` 64→128 | `mediaType 长度 漂移：Kotlin=128 / Rust=64`，exit=1 | 变红 ✅ |
| 逐份恢复两个文件（`cmp` 字节相等） | 5 对全相等，PASS exit=0 | 变绿 ✅ |

量具自检里另有 6 条同类注入（Rust name 回退 200、dimension 32767、bytes 256MiB、
attachmentId 回退 `LIMIT_ID`、bytes 去上限、注释注入不参与判定）逐条判红；主对拍门自检里
对应 4 条 LIMIT 注入也全判红。

## 5. 诚实边界

- **只修了附件限界。** Rust `validate_payload` 里 `agent-invoke`、`agent-invoke-result`、
  `avatar`、`file-ctl`、`group`、`peers`、`quest-dispatch`、`quest-notice`、`recovery-data`、
  `recovery-req`、`scan-ranges`、`screen`、`share`、`update` 仍落 `_ => true`（与 Kotlin
  `isRecord(payload)` 同口径），其它已存在的端口差异本轮未动。
- **Kotlin 生产代码零改动**（只改 jvmTest 记录器）；权威开关默认仍由 Kotlin 裁决，未切。
- **真机未验**：本轮只做工作树内的生产 Codec 真跑 + 门禁对拍 + Rust 单测，未装机、未跑
  Android/桌面链路。
- `:core:jvmTest` 全量 1183 条中 **10 条失败**，集中在 `DeviceTrustPolicyStoreTest` /
  `SecretlessPairingAdmissionTest`，根因是 `NativeLibrary.java:325` 的
  `ExceptionInInitializerError` → `NoClassDefFoundError`（本机 native 库初始化问题）；
  这两类测试文件本轮未改，与本修复无关；`ProtocolParityOracleTest` 单独跑绿。

## 6. 复现命令（仓库根）

```bash
python3 tools/protocol-limits-parity.py --check
python3 tools/protocol-limits-parity.py --self-test
python3 tools/protocol-parity-gate.py --check
python3 tools/protocol-parity-gate.py --self-test
CARGO_TARGET_DIR=build/cargo-target cargo test --offline \
  --manifest-path crates/protocol/Cargo.toml --lib
./gradlew :protocolLimitsParityGate :protocolLimitsParityGateSelfTest \
  :protocolParityGate :protocolParityGateSelfTest
./gradlew :core:jvmTest --tests com.kapp.tenon.core.protocol.ProtocolParityOracleTest --rerun
```
