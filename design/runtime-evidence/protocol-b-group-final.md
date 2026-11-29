# 协议 validator 全量对账：B 组剩余 3 条差异收尾（对拍实测）

## 结论

在 `ra-orch`（HEAD `f47b641a`）上收尾 B 组最后 3 条**「Rust 反向多拒合法帧」**差异：
D5 `msg-pk`、D14 `msg-topic`（双向）、D22 `agent-channel`（`tools`）。
只改 Rust 端口（`crates/protocol/src/lib.rs`）+ 对拍夹具/门禁/Kotlin 测试录制器；
**生产 Kotlin 与平台路径零改动**，不动 `decode_verdict` 出口、权威开关、已修 validator、bot 化产物与 orchestration。
复用 `stash@{0}` 里现成的 4 个常量（PK_KEYS / PK_GAMES / RPS_VALUES / CHANNEL_EXPECTED_KEYS），
按内容写进 `lib.rs`，stash 原样保留、未 pop。

## 1. 三条差异（真实代码证据）

| ID | Kotlin 权威 | Rust 修复前 | 方向 |
|---|---|---|---|
| D5 msg-pk | `CodecPk.kt` 的 `validatePk`：6 键白名单（kind/game/value/groupId/groupRev/resend，**无 text**）、`game∈{rps,dice}`、rps `value∈{rock,paper,scissors}`、dice `value∈1..6`（数字或可转数字的字符串）、`validateGroupRef` 成对；`CodecMsg.kt` 明确 `MsgKinds.PK -> return validatePk(o)` | `validate_msg` 的 `match kind` 只有 nudge/recall 分支，pk 掉进文本分支被要求非空 `text` | Rust 多拒：每条合法 pk 帧整帧拒 |
| D14 msg-topic | `CodecMsg.kt`：`(o["topic"] as? JsonPrimitive)?.content` + `isBlank()` + `!startsWith('#')` + `≤ AGENT_CHANNEL_TAG(32)` | `str_or_null`（只认字符串）+ `is_empty()` + `!starts_with('#')` | **双向**：空白串 Kotlin 拒/Rust 放行（坏帧漏）；数字/布尔 primitive Kotlin 收/Rust 拒（合法帧多拒） |
| D22 agent-channel | `CodecChannel.kt` 的 `CHANNEL_EXPECTED_KEYS` 15 键**含 tools**（`Payloads.kt` 真发），`validateChannel` 解码路径只查白名单、不查 tools 形状（形状 `require` 只在构造器） | `validate_channel` 白名单 14 键、无 tools | Rust 多拒：带工具限制的合法 channel 帧整帧拒 |

> `PROTOCOL-COVERAGE.md:83` 曾写 pk「不做」，但 `CodecPk` 全链路（构造器/校验/解码/`NodeOutbound` 发送）是活代码（废弃判定已证）。本轮以代码为准改 Rust 端口；该过时文档在**后续独立提交**中已修正为「收发都有」（与 `PROTOCOL-RATIONALE.md` 的 `pk-strict` 段落不再自相矛盾）。`share` 的「只有壳/本端从不发 share:list」是**有效产品裁决**（`RelaySettings.kt` 明示「宣告即假承诺」），未改——废弃判定里把 `CabinetComponent` 误读为「发 share 帧链路」是误判，已纠正。

## 2. 改了什么

### Rust 生产代码（`crates/protocol/src/lib.rs`）
- 新增 4 个常量：`PK_KEYS`（6 键，无 text）、`PK_GAMES`、`RPS_VALUES`、`CHANNEL_EXPECTED_KEYS`（15 键，含 tools）——逐字来自 stash 半成品，注释保留「别额外加严 tools 形状」的理由。
- `validate_msg` 的 `match kind` 补 `"pk" => return validate_pk(o)`；新增 `validate_pk` 逐字段镜像 Kotlin：白名单 → game 域 → rps 字符串三值 / dice 数字或字符串数字 1..6 → `validate_group_ref`。**不要求 text**。
- topic 改走 `json_primitive_content`（字符串/数字/布尔取 content，null/数组/对象不是 primitive）+ `chars().is_whitespace()`（对齐 `isBlank`）+ `!starts_with('#')` + UTF-16 ≤ `LIMIT_AGENT_CHANNEL_TAG`；`str_or_null`/`is_empty` 退出 topic 路径。
- `validate_channel` 白名单换成 `CHANNEL_EXPECTED_KEYS`（15 键），不新增 tools 形状校验。
- 额外对齐（本轮实测发现）：Kotlin `wireJson` 的 `explicitNulls=false` 让 `parseToJsonElement` 把显式 `topic:null` 当缺失，权威侧收；Rust 同步 `filter(|v| !v.is_null())` 跳过，避免制造一类新的反向多拒。该帧作为 wire 合法向量 `topic-null` 钉住。

### 对拍向量与接线
- 新增 `crates/protocol/cases/protocol-b-group-final.jsonl`：**36 条 = 15 合法（10 条生产 Codec 构造器真跑导出 + 5 条 wire 合法帧）+ 21 条逐判据负例**。
  - pk 16：rps/dice 最小帧与满帧、rps 三值、dice 字符串数字；负例覆盖 game 域外、rps 值域外/数字类型、dice 0/7/非数字、groupId/groupRev 不成对、多 `text` 键。
  - topic 10：字符串/32 字边界导出，数字/布尔/null wire 合法；负例覆盖纯空格、纯 tab、空串、`#` 前缀、33 字。
  - channel 10：带 tools 的 assign/transfer 与无 tools 导出、未整形 tools 的 wire 合法帧；负例覆盖多 evil 键、assign 无租约、op 域外、指名与标签互斥、resources 越界、groupRev 负数。
- `ProtocolParityOracleTest` 新增 `bGroupLegalFramesComeFromProductionCodec`：10 条导出帧逐字节等于 `Codec.pkPayload` / `Codec.groupTextPayload` / `Codec.channelPayload` + `makeEnvelope` + `Codec.encode` 输出，且真的过线；录制循环把 36 条逐条写成 Kotlin 权威 TSV（`bg:` 前缀，含 10 条重编码）。5 条 wire 合法帧构造器产不出，只要求生产 Codec 解码收下，并在夹具用 `origin:"wire"` 如实标记。
- `tools/protocol-parity-gate.py` 接同一份夹具进 `protocolParityGate`，并把 4 个常量、两组取值域、两组键集、三个函数体引用（pk 分支/topic primitive 判据/channel 白名单）变成剥注释后的单一源判据；self-test 新增 13 条 B 组坏注入（6 行为翻转 + 7 源码/夹具注入）。

### 测试
- Rust `cargo test --lib` 27 → 28：新增 `b_group_fail_closed`（三条合法帧收、逐判据坏帧拒）；既有 `topic_whitelist_matches_kotlin_and_validates_wire_value` 保留原 3 条断言并补「纯空白拒 / 数字 topic 收」2 条，未删未放宽。

## 3. 真跑读数

录制输入对拍（`python3 tools/protocol-parity-gate.py --check`）：

```
# 修复前基线（本轮开场实跑）
[INPUT] golden=46 ack=459 boundary=15 agent-p1=43 agent-attachment-limits=8 validator-top3=43
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 661 条
[PARITY] 逐条比对 661 条 Kotlin / 661 条 Rust，差异 0 项
[PASS] (exit=0)

# 修复后
[INPUT] golden=46 ack=459 boundary=15 agent-p1=43 agent-attachment-limits=8 validator-top3=43 b-group-final=36
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 707 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 707 条 Kotlin / 707 条 Rust，差异 0 项
[PASS] (exit=0)
```

707 = 661 + 36 条 B 组 + 10 条生产导出重编码；46 / 459 / 600、610 的历史数字不回退。

- `python3 tools/protocol-parity-gate.py --self-test`：`[SELFTEST] 完成：0 条注入未被判红`（exit=0）；其中 B 组 13 条注入全部 `RED-OK`（pk 合法/重编码翻转、topic 空白负例/数字合法翻转、channel 带 tools 合法/重编码翻转、pk 去分支、topic 退回 is_empty、channel 去 tools、pk 取值域漏值、pk 键集多 text、channel 键集少 tools、少一条向量、合法帧丢生产导出标记）。
- `CARGO_TARGET_DIR=/tmp/bgroup-cargo-target cargo test --offline --manifest-path crates/protocol/Cargo.toml --lib`：`test result: ok. 28 passed; 0 failed`（基线 27，+1）。
- 门禁全集 41 项 Gradle gate + 2 项 Python 检查全绿（读数见 §3.1）。
- 增量编译：`CARGO_TARGET_DIR=/tmp/bgroup-cargo-target`（主盘），crate 下未新建 target；对拍 oracle 用仓库既有 `build/protocol-parity/target`。

### 3.1 门禁全集

```
CARGO_TARGET_DIR=/tmp/bgroup-cargo-target ./gradlew <AGENTS §1 全清单> --continue --console=plain
BUILD SUCCESSFUL in 1m 22s (GRADLE_EXIT=0, 41 项 gate 全过)
python3 tools/unused-imports.py --check              → OK：没有未使用的 import (exit=0)
python3 tools/check-design-palette.py --css-vars     → OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过 (exit=0)
```

其中与本批直接相关的读数：
`:protocolParityGate` → `protocolParityGate: 录制输入上双实现逐条一致`；
`:protocolParityGateSelfTest` → `[SELFTEST] 完成：0 条注入未被判红`；
`:topicWireGate` / `:topicWireGateSelfTest` → `topicWireGate 量具自检全过（两处 live 校验分别锚定）`；
`:protocolLimitsParityGate` → `[PASS] 5 项 LIMIT 逐项相等`；
`:cryptoParityGate` 62/62、`:qrParityGate` 61/61、`:validationParityGate` 73/73、`:cryptoRandomDiffGate` 600+200/600+200 均 PASS。

环境插曲（如实记录）：第一次全集运行时 Gradle 继承到空的 `CARGO_TARGET_DIR`，crypto/qr/validation/random-diff 八个 gate 报
`the target directory is set to an empty string in the CARGO_TARGET_DIR environment variable`，与本批改动无关；
显式传 `CARGO_TARGET_DIR=/tmp/bgroup-cargo-target` 重跑后 41 项全绿。

## 4. 反向验证（真注入 → 真变红 → 恢复真绿）

对生产 `lib.rs` 做三次注入，每次同时跑行为对拍门禁与 Rust 单测；脚本带 `trap` 恢复，恢复后比对 SHA-256 并复跑：

| 注入 | 门禁 | 行为单测 | 恢复 |
|---|---|---|---|
| 删掉 `"pk" => return validate_pk(o),`（pk 落回文本分支） | FAIL exit=1：`Rust validate_msg 未使用 "pk" => return validate_pk(o)` | FAIL exit=101：`tests::b_group_fail_closed` 在 `lib.rs:1617` 断言合法 pk 帧变红（27 passed / 1 failed） | SHA-256 一致；gate exit=0、cargo 28 passed |
| `json_primitive_content(topic)` → `str_or_null(...)` 且 `is_whitespace` 判据 → `is_empty()` | FAIL exit=1：`validate_msg 未使用 json_primitive_content(topic)` / `未使用 is_whitespace` | FAIL exit=101：`b_group_fail_closed`（`lib.rs:1639`）+ `topic_whitelist_matches_kotlin_and_validates_wire_value`（`lib.rs:1496`）两条红（26 passed / 2 failed） | 同上 |
| `has_only_keys(o, CHANNEL_EXPECTED_KEYS)` → 14 键字面量（丢 tools） | FAIL exit=1：`Rust validate_channel 未使用 has_only_keys(o, CHANNEL_EXPECTED_KEYS)` | FAIL exit=101：`b_group_fail_closed` 在 `lib.rs:1655` 断言带 tools 帧变红（27 passed / 1 failed） | 同上 |

恢复后 SHA-256 `d51d8684285cccc54ad51a02bf9b35431ed760acf9be5a469be1c872aaa45793` 与注入前逐字一致，
复跑 gate `[PASS]`、cargo `28 passed; 0 failed`；`TOTAL_FAILURES=0`。

## 5. 诚实边界

1. **只修了这 3 条。** `group` 仍是唯一显式拒绝档（golden 覆盖 0、Kotlin 侧 310 行/72 判据），本轮未动；其余已镜像类型的未录制组合不在结论内。
2. **L2 恢复存疑未动**；权威开关默认仍由 Kotlin 裁决，未切换，未改 `decode_verdict` 出口或任何桥面。
3. **真机未验**：本轮只做工作树内 Kotlin 生产 Codec 真跑 + 门禁对拍 + Rust 单测，未装机、未跑 Android/桌面链路。
4. `PROTOCOL-COVERAGE.md:83` 的 pk「不做」是过时文档，与活代码矛盾；本批以代码为准且只改 Rust 端口。该文档在后续独立提交中已修正为「收发都有」，消除了与 `PROTOCOL-RATIONALE.md` `pk-strict` 段落的自相矛盾。`share` 文档未改（有效产品裁决，见 §1 说明）。
5. 结论只覆盖录制的 707 条输入；5 条 wire 合法帧（数字/布尔/null topic、字符串 dice value、未整形 tools）的合法性来自 Kotlin 权威**解码**语义（构造器产不出），不是构造器导出，已在夹具 `origin:"wire"` 标记。
6. 未放宽任何既有断言、未重刷基线、未删用例；生产代码未新增硬编码中文（新增中文只在注释与测试）。

## 6. 复现命令（仓库根）

```bash
python3 tools/protocol-parity-gate.py --check
python3 tools/protocol-parity-gate.py --self-test
CARGO_TARGET_DIR=/tmp/bgroup-cargo-target cargo test --offline \
  --manifest-path crates/protocol/Cargo.toml --lib
./gradlew :core:jvmTest --tests com.kapp.tenon.core.protocol.ProtocolParityOracleTest --rerun
./gradlew :protocolParityGate :protocolParityGateSelfTest :protocolLimitsParityGate \
  :protocolLimitsParityGateSelfTest :topicWireGate :topicWireGateSelfTest --continue
```
