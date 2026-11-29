# Rust protocol validator 全量对账 top-3 差异修复（对拍实测）

## 结论

在 `ra-orch`（HEAD `c97c9c79`）上修复全量对账里最高风险且相对独立的 3 条差异：
D1 profile 全量校验、D2 agent-ack 残缺、D12 stream-chunk 字节界。Rust 逐字段对齐
Kotlin 生产 Codec；为三类各建合法帧（生产 Codec 真跑导出）与逐判据负例，接进
`protocolParityGate`；单一源守卫覆盖新增常量/取值域/键集，反向注入逐条报红。

未改桥面、`decode_verdict(text, limit)` 出口、权威开关、其余 validator；未放宽
任何既有断言，未重刷基线，未删用例。`46 golden / 459 ack / 600、610` 的历史读数保持原样。

## 1. 缺口与方向（真实读数，非估计）

| ID | 文件证据 | Kotlin | Rust（修复前） | 方向 |
|---|---|---|---|---|
| D1 | `CodecProfile.kt:37-96` vs `lib.rs:245-251` | 17 项逐字段校验 | 只查 profile 对象 + nodeId≤64 + nick≤32（+probeId） | Kotlin 严 / Rust 松（坏档案放行，entry/alive/profile 三帧共用） |
| D2 | `CodecAgent.kt:222-232` vs `lib.rs:117-123,610-613` | ackOf/kind + `at` 整数 + `decidedBy≤NICK` + `hasOnlyKeys{ackOf,kind,at,decidedBy}` | 只有两参函数级校验，调用点无 payload 对象 | Kotlin 严 / Rust 松（多一个 evil 键、`at:"x"`、201 字 decidedBy 全放行） |
| D12 | `CodecStream.kt:50-51` vs `lib.rs:419-420` | UTF-8/UTF-16 同界 `STREAM_CHUNK_BODY=32 KiB` | UTF-8 界误用 `CARD_BYTES=24 KiB` | **反向**：Rust 多拒，25–32 KiB 合法日志帧整齐消失 |

前两轮修完 agent P1 与附件限界后基线是 **610/610**：golden 46 + ack 459 + boundary 15 +
agent-p1 43(8 重编码) + 附件 8(2 重编码)。三类在行为对拍里恰好没踩到差异：
profile 只有合法样本、agent-ack 只有 2 参函数级、stream-chunk 只有 20 KiB 短文本。

## 2. 改了什么

### Rust 生产代码（`crates/protocol/src/lib.rs`）
- **profile**：`validate_profile_payload` 从 3 项扩到 17 项逐字段镜像——nodeId/nick/company/
  dept/team/avatar 域 `[-1,209]`/avatarHash hex64（显式 null 也算存在）/profileRev≥0/host/
  platform∈`{win,mac,linux}`/tcpPort 1..65535/ver/tlsPin≤128/caps≤16 且每项≤16/
  luciolaPort·screenPort 1..65535/addresses≤16 且每项合法 IP/probeId≤64。复用既有
  `str_or_null` / `str_allow_empty_or_null` / `int_of` / `as_arr` / `is_sha256_hex` helper。
- **agent-ack**：保留两参 `validate_agent_ack(ack_of, kind)`（ack.jsonl 459 条函数级录制仍是
  函数级入口，签名不变）；新增整帧 `validate_agent_ack_payload(o)` 补 `at` 整数、
  `decidedBy≤NICK` 与 `has_only_keys(o, AGENT_ACK_EXPECTED_KEYS)`，`validate_payload` 的
  arm 改调它。这是本轮唯一新增的内部函数（不是改 `decode_verdict` 出口）。
- **stream-chunk**：新增 `LIMIT_STREAM_CHUNK_BODY=32*1024`，UTF-16 与 UTF-8 两道界都改用它；
  `CARD_BYTES` 不再出现在该函数。
- 新增常量均带 Kotlin 单一源守卫（见 §4）；既有 11 个测试零改动，`cargo test --lib`
  从基线 13 个增至 16 个（+3）。

### 单一源守卫（`tools/protocol-parity-gate.py` 的 `source_parity_issues`）
- 13 项 LIMIT 数值逐项对拍（新增 profile 10 项 + 复用 FROM/NICK + 新增 STREAM_CHUNK_BODY）。
- avatar 上下界、`PROFILE_PLATFORMS`、`AGENT_ACK_EXPECTED_KEYS` 与 Kotlin 顶层声明逐项对拍。
- 函数体引用钉死：`validate_profile_payload` 必须真引用全部新常量与 17 项判据（含
  `tcpPort` 范围行、`caps.len() > LIMIT_CAPS` 硬约束行）；`validate_stream_chunk` 必须
  用 `LIMIT_STREAM_CHUNK_BODY` 且不得出现 `CARD_BYTES`；`validate_agent_ack_payload`
  必须调用 `has_only_keys(o, AGENT_ACK_EXPECTED_KEYS)`；分派 arm 必须指向完整 validator。

## 3. 新向量与对拍接线

- 新增 `crates/protocol/cases/protocol-validator-top3.jsonl`：**43 条**（8 合法 + 35 负例）。
  - profile 27（2 合法 + 1 alive+probeId 合法 + 24 逐判据负例）；每个判据都有 ±1 邻域：
    nick 32/33、公司/部门/组 32/33、avatar -1/210、avatarHash 63/显式 null、tcpPort 0/65536、
    tlsPin 空/129、caps 16/17 项与单项 16/17、luciolaPort/screenPort 越界、addresses 17 项与
    46 字符、platform 域外值等。
  - agent-ack 7（2 合法 + 5 负例：多 evil 键 / at 字符串 / decidedBy 33 / ackOf 空 / kind 域外）。
  - stream-chunk 7（3 合法：短文本、25 KiB、32 KiB；4 负例：32 KiB+1、空文本、seq=0、多键）。
- 8 条合法帧逐字节来自生产 Codec：`ProtocolParityOracleTest.
  top3LegalFramesComeFromProductionCodec` 用 `Codec.profilePayload` / `Codec.agentAckPayload` /
  `Codec.streamChunkPayload` + `makeEnvelope` + `Codec.encode` 真跑导出，断言与夹具 `json`
  逐字节相等并真的过线（大帧走 `decodeTcp`）。
- 25/32 KiB 合法帧的 Rust 侧 `limit=65536` 过信封闸后到达 payload validator；Kotlin 侧
  `decodeTcp` 不受 UDP 4096 字节硬闸影响，两侧的判据都是 `STREAM_CHUNK_BODY` 本身。

实测读数（本轮，`python3 tools/protocol-parity-gate.py --check`）：

```
[INPUT] golden=46 ack=459 boundary=15 agent-p1=43 agent-attachment-limits=8 validator-top3=43
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 661 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 661 条 Kotlin / 661 条 Rust，差异 0 项
[PASS] (exit=0)
```

661 = 原 610 + 43 条 validator-top3 + 8 条重编码；46/459 数字不回退。
逐类结果：8 条合法帧及重编码两侧逐字节一致；35 条负例两侧均返回
`reject:bad-payload:<type>`；25 KiB 与 32 KiB 合法帧 Rust 不再拒。

`cargo test --lib`（`CARGO_TARGET_DIR=build/cargo-target`，增量）：**16 passed / 0 failed**
（基线 13，新增 3 条 profile/取值域/fail-closed 守卫）。
`./gradlew :protocolParityGate :protocolParityGateSelfTest :protocolLimitsParityGate
:protocolLimitsParityGateSelfTest :cjkLiteralGate :constructionTraceGate :staleCommentRefGate
--continue`：**BUILD SUCCESSFUL**。

## 4. 反向验证（真注入 → 真变红 → 恢复真绿）

对生产源码做三类注入，各跑一次门禁与 Rust fail-closed 单测：

| 注入 | 门禁 | 行为单测 | 恢复 |
|---|---|---|---|
| `PROFILE_PLATFORMS.contains(&s)` → `Some(_)`（profile 去掉 platform 校验） | FAIL exit=1：`validate_profile_payload 未使用 PROFILE_PLATFORMS` | `validator_top3_fail_closed` FAIL exit=101 | PASS 661/661、单测绿 |
| `has_only_keys(o, AGENT_ACK_EXPECTED_KEYS)` → `true`（agent-ack 去掉键集检查） | FAIL exit=1：`validate_agent_ack_payload 未使用 has_only_keys(...)` | FAIL exit=101 | PASS 661/661、单测绿 |
| `text.len() <= LIMIT_STREAM_CHUNK_BODY` → `<= CARD_BYTES`（退回 24 KiB） | FAIL exit=1：`validate_stream_chunk 仍在用 CARD_BYTES` | FAIL exit=101（32 KiB 合法边界被拒） | PASS 661/661、单测绿 |

单一源守卫反向注入（`python3 tools/protocol-parity-gate.py --self-test`）逐条报红：
Rust streamBody 32→24 KiB、Kotlin tlsPin 128→129、Rust platform 漏 linux、Rust agent-ack
键集多 evil、三类各少一条向量、三类行为结论翻转；另含既有的 golden/ack/boundary/P1/
附件全部注入。**自检 30+ 条注入 0 条漏判，完成：0 条注入未被判红**（exit=0）。
`frame_budgets_match_kotlin_single_source` 已把 `STREAM_CHUNK_BODY` 纳入钉住，改 Rust 或
Kotlin 任一侧常量即红。

## 5. 诚实边界

1. **只修了 3 条。** 全量对账剩余 **14 条未动**：A 组 11 条 Rust 无 match arm 落
   `_ => true`（agent-invoke / agent-invoke-result / recovery-req / recovery-data / group /
   share / scan-ranges / screen / quest-dispatch / quest-notice / avatar）以及 B 组的
   msg-pk、msg-topic、agent-channel `tools`（D4/D14/D13）。其中 `group`、`agent-invoke(-result)`
   判据最复杂且 golden 覆盖为 0，留作后续 spike。
2. **本结论只覆盖已录制输入**（661 条）；未录制的取值组合、其它已知类型的宽松兜底不在结论内。
3. **真机未验**：本轮只做工作树内 Kotlin 生产 Codec 真跑 + 门禁对拍 + Rust 单测，未装机、
   未跑 Android/桌面链路；权威开关默认仍由 Kotlin 裁决（未切换）。
4. `decode_verdict` 信封级 oversize 口径与 Kotlin `decode` 的字节上限差异（审计报告 §4-5）
   未在本轮范围。

## 6. 复现命令（仓库根）

```bash
python3 tools/protocol-parity-gate.py --check
python3 tools/protocol-parity-gate.py --self-test
CARGO_TARGET_DIR=build/cargo-target cargo test --offline \
  --manifest-path crates/protocol/Cargo.toml --lib
./gradlew :core:jvmTest --tests com.kapp.tenon.core.protocol.ProtocolParityOracleTest --rerun
./gradlew :protocolParityGate :protocolParityGateSelfTest :protocolLimitsParityGate \
  :protocolLimitsParityGateSelfTest --continue
```
