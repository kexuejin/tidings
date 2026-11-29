# A 组 validator 显式 fail-closed 拒绝档 / 逐字段镜像档（真跑读数）

## 结论

在 `ra-orch`（基线 `c97c9c79`，前几轮 `d24ddd1a` → `9789d4b5` → `2a73d86b`，本轮增量在其上）
继续把 `validate_payload` 的 `_ => true` 兜底收敛：**43 个 `KNOWN_TYPES` 全部有显式 arm**，
无 `_ => true`，兜底 `_ => false`。本轮按"不为省事一律拒绝该拒绝的"，逐条读 Kotlin 源码后
把 `recovery-data` / `share` / `screen` 三类从显式拒绝档改为**逐字段镜像**：

- **显式拒绝档从 6 类缩到 3 类**：`group` / `agent-invoke` / `agent-invoke-result`
  （`decode_verdict` 给 `reject:bad-payload:<type>`；每个 arm 保留 `TODO(fail-closed)`
  功能缺口注释，绝不包装成"已支持"）。
- **逐字段镜像档累计 8 类**：`quest-dispatch` / `avatar` / `scan-ranges` / `quest-notice` /
  `recovery-req`（前几轮）+ **`recovery-data` / `share` / `screen`（本轮）**。
- `exit` / `file-ctl` / `peers` / `update` 逐项列出显式镜像 Kotlin 的 `isRecord`。
- 未知类型仍由 `decode_verdict` 的 `KNOWN_TYPES` 检查原样放行 `ok:unknown`
  （协议向前兼容，不是缺陷）。

未改桥面 / `decode_verdict` 出口 / 权威开关 / 前几轮已修的 validator（P1 四类、附件限界、
top-3）。未放宽任何既有断言，未重刷基线，未删用例，生产源码无新增硬编码中文。

**显式拒绝 = 真实功能缺口，不是"已支持"。** 剩余 3 类在 Rust 侧连合法帧也拒，若把 Rust
切成唯一权威，它们会整齐消失（AGENTS §3 的"手机端怎么没收到"）。补齐逐字段镜像之前不得
切换权威。观测夹具 58 帧里仍有 **3 条 `*-legit` 分歧**（正好是这 3 类的合法帧），如实保留。
本轮新镜像的 3 类合法帧分歧已清零。

## 1. 分档与理由（诚实口径）

| 档 | 类型 | 依据 |
|---|---|---|
| **显式拒绝档（3）** | `group` / `agent-invoke` / `agent-invoke-result` | golden decode 覆盖全为 0；Kotlin validator 是群元数据真相源 `CodecGroup.kt` 310 行 / 72 判据 / 三层嵌套 virtualAgents/teamMembers/allowedWorkspaces + 成员关系，以及 invoke 的 15 键白名单 + op 双态互斥、结果帧 ok⟺done + 6 态 + card 双形态。零覆盖下镜像本身会产生未验证的分歧，显式拒绝好过 `_ => true` 静默放行坏帧。 |
| **逐字段镜像档（8）** | `quest-dispatch` / `avatar` / `scan-ranges` / `quest-notice` / `recovery-req` / **`recovery-data` / `share` / `screen`** | 判据短、纯字段检查、可逐字核对，故选镜像而非拒绝。细目见下。 |
| **显式 isRecord 镜像档（4）** | `exit` / `file-ctl` / `peers` / `update` | Kotlin `validatePayload` 的 `else -> true` 就是 `isRecord`。这是逐项列出的显式镜像，不是兜底；`exit` 的 golden 正例也钉在这里。 |
| **未知类型** | 不在 `KNOWN_TYPES` | 行为不变：`decode_verdict` 对未知类型返回 `ok:unknown`（协议向前兼容，不是缺陷）。 |

### 为什么本轮 3 类选镜像而非拒绝（逐条读源码后的诚实取舍）

| 类型 | Kotlin 判据（源文件逐行读过） | Rust 镜像落点 | 为什么风险可控 |
|---|---|---|---|
| `recovery-data` | `CodecRecovery.validateRecoveryData` 15 行：帧级精确三键 `{batch,more,messages}`；`batch` 用 `intField` = JsonPrimitive 非字符串 + `toIntOrNull()`（**i32**）且 ≥0；`more` 为 JsonPrimitive 非字符串且 content ∈ {true,false}（实为 JSON boolean）；`messages` 数组 ≤128，元素只做形状校验（对象 + 非空非 Kotlin 空白字符串 `id`），**不越层验消息实体完整 schema**。 | `validate_recovery_data` + `int_of_i32` + `kotlin_is_blank` | 无状态机、无深层嵌套（只一层数组）。两个易错口径已逐条钉死：①通用 `int_of` 是 i64，Kotlin 是 i32，故加 `int_of_i32` 挡住 2^31..2^63 的 number（观测帧 `fc-rd-batch-i32-overflow` 两侧同拒）；②`id` 的 `isNullOrBlank` 用 Kotlin 空白口径，复用上轮实测的 `kotlin_is_blank`（`fc-rd-blank-id` NBSP 两侧同拒）。Rust 单测从 `CodecRecovery.kt` 读三键集与 128 上限逐项对拍。 |
| `share` | `CodecShare.validateShare` 25 行：op/reqId 必填，四 op 各自字段；`intOf` 是 **Long**（`longOrNull`）；`isStr` 非空 + UTF-16 ≤ ID；`deny.reason` 只查 `isNotEmpty()`（**不是** `isNotBlank`，空格串合法）；`get.paths` 只查非空数组；完全不查额外键。关键细节：`ShareOps` 定义了 5 个值（含 `put`），但 `when (op)` **没有 put 分支** ⇒ `else -> false`。 | `validate_share` + `SHARE_OPS` / `SHARE_PERMS` | 无嵌套、无字节预算。三个口径被单一源守卫 + 观测帧钉死：①`SHARE_OPS` 只读 Kotlin `validateShare` 的 `when` 分支所引用的 op（不是 `ShareOps` 全集），并显式断言 `put` 不在其中（`fc-share-put-op` 两侧同拒）；②`deny.reason=" "` 两侧同收（`fc-share-blank-reason-legit`），防止误改成 `isNotBlank`；③`offset` 用 i64 对齐 Kotlin Long，字符串形态两侧同拒（`fc-share-offset-string`）。Rust 单测从 `CodecShare.kt` / `SharePayload.kt` 读 op/perm 取值域逐项对拍。 |
| `screen` | `CodecScreen.validateScreen` 25 行：op/sessionId 必填，sessionId 严格 UUIDv4（`Ids.UUID_V4` 正则）；四 op 精确键集（2/3/3/3，多一键整帧拒）；accept.token 是 32 位小写 hex（`Ids.HEX32`）；reject/end 的 reason 各走自己的封闭域，互不串用。 | `validate_screen` + `is_uuid_v4` / `is_screen_token` / `exact_keys` + `SCREEN_*` 常量 | 纯字段检查。UUIDv4 正则 60 字节、逐 nibble 镜像（小写 hex、连字符位置、version=4、variant∈{8,9,a,b}），`fc-screen-version-3` / `fc-screen-variant-0` / `fc-screen-token-uppercase` 两侧同拒；reason 两组从 `ScreenPayload.kt` 逐项对拍且断言不串用（`fc-screen-reason-cross` 两侧同拒）；精确键集由 `exact_keys`（键数相等 + 无外键）镜像（`fc-screen-extra-key` 两侧同拒）。 |

> 前几轮已镜像四类的理由见旧版证据（本节保留结论：`quest-dispatch` 精确两键 + 两串按
> `textLimit`；`avatar` op 三值 + hex64 + data≤64512；`scan-ranges` 1..10 段 + CIDR 归一化；
> `quest-notice` 6 必填 + 5 可选 + QuestStatus 枚举 + 五长度界，含 Kotlin 空白口径 NBSP 算空白 /
> NEL 不算的实测钉子）。

Rust 生产代码每个**剩余**拒绝 arm 上方都有 `TODO(fail-closed)` 注释，写明"未逐字段镜像、
显式拒绝胜过放行坏帧；若 Rust 成唯一权威需先补齐镜像"。本轮新镜像的三类 arm 改为注明
"已逐字段镜像"，并有守卫禁止它们被改成 `=> true` 放行任意载荷。

## 2. 同帧双侧真实读数（`crates/protocol/cases/protocol-failclosed-unsupported.jsonl`，58 条）

Kotlin 读数由 `ProtocolParityOracleTest.failclosedUnsupportedObservation` **真跑生产 Codec**
打印；Rust 读数由 `decode_verdict` 真跑同一批帧断言。两侧读数逐条写入夹具的 `kotlin` /
`rust` 字段，测试各自钉死不漂移。本轮从 37 条扩到 58 条：翻转 3 条 `*-legit` 的 rust 读数、
新增 21 条（本轮三类镜像的合法/边界/反直觉口径帧）。

### 2.1 本轮翻转的 3 条（合法帧分歧清零）

| 帧 id | type | Kotlin | Rust（旧→新） | 分歧 |
|---|---|---|---|---|
| `fc-recovery-data-legit` | recovery-data | ok:known | `reject:bad-payload:recovery-data` → **ok:known** | 否（本轮镜像） |
| `fc-share-legit` | share | ok:known | `reject:bad-payload:share` → **ok:known** | 否（本轮镜像） |
| `fc-screen-legit` | screen | ok:known | `reject:bad-payload:screen` → **ok:known** | 否（本轮镜像） |

### 2.2 本轮新增 21 条（全部两侧一致）

| 帧 id | type | Kotlin | Rust |
|---|---|---|---|
| `fc-rd-legit-messages`（元素额外键不查） | recovery-data | ok:known | ok:known |
| `fc-rd-blank-id`（id=NBSP） | recovery-data | reject:bad-payload:recovery-data | 同 |
| `fc-rd-batch-i32-overflow`（2^31） | recovery-data | reject:bad-payload:recovery-data | 同 |
| `fc-rd-more-string`（`more:"false"`） | recovery-data | reject:bad-payload:recovery-data | 同 |
| `fc-rd-extra-key`（帧级多一键） | recovery-data | reject:bad-payload:recovery-data | 同 |
| `fc-share-list-legit` | share | ok:known | ok:known |
| `fc-share-list-ok-legit` | share | ok:known | ok:known |
| `fc-share-get-legit` | share | ok:known | ok:known |
| `fc-share-blank-reason-legit`（reason=" "） | share | ok:known | ok:known |
| `fc-share-extra-key`（两侧都不查额外键） | share | ok:known | ok:known |
| `fc-share-put-op`（ShareOps.PUT 无 when 分支） | share | reject:bad-payload:share | 同 |
| `fc-share-bad-perm`（perm="admin"） | share | reject:bad-payload:share | 同 |
| `fc-share-offset-string` | share | reject:bad-payload:share | 同 |
| `fc-screen-accept-legit` | screen | ok:known | ok:known |
| `fc-screen-reject-legit` | screen | ok:known | ok:known |
| `fc-screen-end-legit` | screen | ok:known | ok:known |
| `fc-screen-version-3`（UUID version nibble=3） | screen | reject:bad-payload:screen | 同 |
| `fc-screen-variant-0`（variant nibble=0） | screen | reject:bad-payload:screen | 同 |
| `fc-screen-token-uppercase` | screen | reject:bad-payload:screen | 同 |
| `fc-screen-reason-cross`（reject 用了 end 的 reason） | screen | reject:bad-payload:screen | 同 |
| `fc-screen-extra-key`（精确键集多一键） | screen | reject:bad-payload:screen | 同 |

### 2.3 剩余 3 条分歧（诚实标注，未包装）

| 帧 id | type | Kotlin | Rust | 分歧 |
|---|---|---|---|---|
| `fc-group-legit` | group | ok:known | reject:bad-payload:group | **是** |
| `fc-invoke-legit` | agent-invoke | ok:known | reject:bad-payload:agent-invoke | **是** |
| `fc-invoke-result-legit` | agent-invoke-result | ok:known | reject:bad-payload:agent-invoke-result | **是** |

58 帧里 **3 条分歧**，全部是剩余 3 个显式拒绝档的 `*-legit` 帧（"Kotlin 收、Rust 拒"）。
这是"Rust 尚未镜像"的诚实读数，不是两侧一致，也不是"Rust 多拒合法帧的修复"。累计清零 7 条
合法帧分歧（前几轮 quest-dispatch / avatar / scan-ranges / quest-notice 共 4 条 + 本轮 3 条）。
55 帧两侧结论一致，其中 31 条负例（含 `*-bad` 与反直觉口径帧）两侧一致拒收，证明"已知类型坏帧照收"
这条风险在 Rust 侧已消除。权威开关仍由 Kotlin 裁决，分歧只记为台账。

## 3. 反向验证（真注入 → 真变红 → 恢复真绿）

对生产源码做真注入，每次跑 `cargo test` 与 `protocol-parity-gate --check`，随后逐字节恢复
（`cmp` 校验一致）。前几轮 4 条已记旧版证据；本轮 5 条为新增实测：

| 注入 | cargo test | 门禁 | 恢复 |
|---|---|---|---|
| **本轮** `"recovery-data" => validate_recovery_data(o)` → `=> true`（新镜像档回放行） | FAIL exit=101，3 条红（`failclosed_observation_fixture_matches_rust` / `every_known_type_has_explicit_validate_payload_arm` / `recovery_data_share_screen_accept_legit_and_reject_bad`） | FAIL exit=1：`镜像档 recovery-data 缺 validate_recovery_data arm` + `被改成放行任意载荷`（SOURCE 2 项） | `cmp` 一致、25 passed、661/661 |
| **本轮** `"group" => false` → `"group" => true`（显式拒绝改回放行） | FAIL exit=101，3 条红（含 `failclosed_unsupported_types_reject_every_object`） | FAIL exit=1：`显式拒绝档 group 不再是 => false` | `cmp` 一致、25 passed、661/661 |
| **本轮** 删除 `"screen" => validate_screen(o),` 整行（删已知类型 arm） | FAIL exit=101，3 条红（行为 + 源码守卫） | FAIL exit=1：`validate_payload 缺显式 arm ... ['screen']` + `镜像档 screen 缺 validate_screen arm` | `cmp` 一致、25 passed、661/661 |
| **本轮** `SHARE_OPS` 由 4 值加 `"put"`（与 Kotlin when 分支漂移） | FAIL exit=101，1 条红（`recovery_data_share_screen_match_kotlin_single_source`：`share op 必须与 Kotlin when 分支逐项相等`） | **PASS**（诚实读数：门禁尚未对拍本轮新增常量，这道防线由 Rust 单一源对拍单测承担） | `cmp` 一致、25 passed、661/661 |
| **本轮** `SCREEN_REJECT_REASONS` 加 `"user"`（与 Kotlin 漂移 + reason 串用） | FAIL exit=101，3 条红（单一源 + 观测夹具 + 行为钉子） | **PASS**（同上，门禁不读本轮新增的 screen reason 域） | `cmp` 一致、25 passed、661/661 |

量具自检（`python3 tools/protocol-parity-gate.py --self-test`）的 fail-closed 注入从 7 条扩到
**10 条**：删已知类型 arm / 拒绝改放行 / 兜底退回放行 / 七类镜像 arm 各自改成 `=> true`，
逐条 `RED-OK`；全集 **0 条注入未被判红**。

## 4. 源码守卫（两层 + 行为钉子 + 单一源）

- **Rust 单测** `every_known_type_has_explicit_validate_payload_arm`：读自身源码，定位
  `validate_payload` 的 `match ty` 分支（剥 `//` 注释只看活代码），断言 `KNOWN_TYPES`
  每个类型都有显式 arm、3 个拒绝档固定为 `=> false`、七个镜像档是真正的 validator arm
  且不是 `=> true`、无 `_ => true`、兜底为 `_ => false`。反向注入必红（见 §3）。
- **门禁源码守卫** `tools/protocol-parity-gate.py::source_parity_issues`：同一不变量在
  `protocolParityGate` 里再钉一遍（共用剥注释 / 括号配对 / 常量取值解析），反向注入必红。
  镜像档清单与 SelfTest 注入清单本轮同步扩到 7 类。
- **行为钉子**：`failclosed_unsupported_types_reject_every_object`（3 拒绝档对任意对象载荷都
  返回 `reject:bad-payload:<type>`）；`mirrored_types_accept_legit_and_reject_bad`（前四类）、
  `scan_ranges_and_quest_notice_accept_legit_and_reject_bad`（上轮两类）、
  `recovery_data_share_screen_accept_legit_and_reject_bad`（本轮三类的合法帧收 / 负例拒 / 128 边界 /
  i32 溢出 / 空格 reason / UUID nibble / reason 不串用）。
- **单一源对拍**：`mirrored_types_match_kotlin_single_source`（quest-dispatch / avatar）与
  `scan_ranges_and_quest_notice_match_kotlin_single_source`（键集 / QuestStatus 9 值 / 长度界 /
  CIDR 8..30 / Kotlin 空白口径）为前几轮守卫；本轮新增
  `recovery_data_share_screen_match_kotlin_single_source`，读 `CodecRecovery.kt`（三键 + 128）、
  `CodecShare.kt`（when 分支 op + perm）、`SharePayload.kt`（ShareOps 全集，含 put）、
  `ScreenPayload.kt`（四 op + 两组 reason）逐项对拍，并断言 `put` 不在 share when 分支、
  screen 两组 reason 不串用。

## 5. 门禁与测试读数（本轮）

```
cargo test --lib（增量，target 指向主盘 /private/tmp/ra-orch-fc-cargo-target，避开 Kapp 卷 322Mi 余量）：
  25 passed / 0 failed（基线 16 → 19 → 21 → 23 → 本轮 +2）
python3 tools/protocol-parity-gate.py --check：
  [INPUT] golden=46 ack=459 boundary=15 agent-p1=43 agent-attachment-limits=8 validator-top3=43
  [SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
  [KOTLIN] Kotlin 权威结论 661 条
  [PARITY] 逐条比对 661 条 Kotlin / 661 条 Rust，差异 0 项
  [PASS] (exit=0)
python3 tools/protocol-parity-gate.py --self-test：完成：0 条注入未被判红（exit=0，fail-closed 注入 10 条）
./gradlew :core:jvmTest --tests '...ProtocolParityOracleTest.failclosedUnsupportedObservation' --rerun：BUILD SUCCESSFUL（58 条逐行真跑）
./gradlew <AGENTS §1 门禁全集 39 项> --continue：BUILD SUCCESSFUL（82 actionable tasks）
python3 tools/unused-imports.py --check：OK
python3 tools/check-design-palette.py --css-vars：OK
```

661 = 前轮 610 + validator-top3 43 + 8 重编码，本轮**不增不减**；46/459 历史数字不回退。
观测夹具**没有接进行为对拍门禁**：仍有 3 条 `*-legit` 行是刻意记录的分歧，接进去会要求
两侧结论相等、反而把诚实读数变成假失败；它由 Rust 单测与 Kotlin 观测测试各自钉死。

## 6. 诚实边界

1. **显式拒绝不是支持**。剩余 3 类在 Rust 侧连合法帧也拒；Rust 成唯一权威前必须逐字段
   补齐镜像，并把观测夹具里剩余的 3 条 `*-legit` 分歧清零。本轮把 recovery-data / share /
   screen 的合法帧分歧清零，但那只是把"坏帧照收"换成"诚实拒收 + 记账"后向前走的一小步。
2. **8 类镜像不等于完整覆盖**。新镜像的三类只在新观测帧（21 条）+ Rust 行为钉子 + Kotlin
   单一源对拍下验证；它们**未接进 661 条行为对拍门禁**，完整判据空间（如 recovery-data 的
   128 条全区间与 id 空白全集合、share 各 op 的 Long 极值、screen 的 UUID/token 全组合与
   reason 域全遍历）仍未被穷举。不能因为镜像了就宣称 Rust 与 Kotlin 在这几类上完全等价。
3. **两个已知残留语义未在穷举内**：share 的 `intOf` 是 Kotlin `longOrNull`，Rust 是 serde_json
   的 `as_i64()`；极端数值形态（如 `-0`、`1e3`、超出 i64 的 number）两侧 content/解析口径可能
   不同，观测帧只覆盖整数与字符串形态。recovery-data 的 `intField` 是 i32，本轮已加范围守卫
   并录制 2^31 越界帧，但未穷举全部边界。
4. **门禁覆盖边界（本轮实测）**：`protocolParityGate` 的源码守卫钉的是 `validate_payload` 的
   arm 覆盖、`_ => true` 兜底与既有 top-3/P1 常量；本轮新增的 `SHARE_OPS` / `SCREEN_*` reason
   域**只由 Rust 单一源对拍单测钉死，门禁仍为绿**（§3 最后两条注入的实测读数）。要把它收进
   门禁需在 `tools/protocol-parity-gate.py` 里加载 `CodecShare.kt` / `SharePayload.kt` /
   `ScreenPayload.kt` 并加对拍与自测注入，不在本轮范围。
5. **仍未镜像的还有 A 组 3 类 + B 组**：A 组剩余 3 类见 §1；B 组 `msg` 的 pk 分支（D4）、
   agent-channel 的 `tools` 键（D13）、msg topic 空白串/数字值（D14）不在本轮范围。
6. **本结论只覆盖 58 帧观测 + 661 条录制输入**。未录制的取值组合、A 组剩余 3 类的完整判据
   空间不在结论内；`group` 的 72 判据没有任何一侧的完整向量对拍。
7. **真机未验**：只做工作树内 Kotlin 生产 Codec 真跑 + 门禁对拍 + Rust 单测；未装机、
   未跑 Android/桌面链路；权威开关默认仍由 Kotlin 裁决（未切换）。
8. `decode_verdict` 信封级 oversize 口径与 Kotlin `decode` 的字节上限差异（审计报告 §4-5）
   不在本轮范围。
9. **磁盘边界**：Kapp 卷在本轮期间仅余 ~32–350Mi，Rust 增量编译改用主盘
   `/private/tmp/ra-orch-fc-cargo-target`（未删除任何仓内或他人临时产物）；disk-full 期间一次
   失败的 Kapp target 写入发生在注入验证之前，改用主盘后 cargo test 全绿。

## 7. 复现命令（仓库根）

```bash
CARGO_TARGET_DIR=/private/tmp/ra-orch-fc-cargo-target cargo test --offline \
  --manifest-path crates/protocol/Cargo.toml --lib
python3 tools/protocol-parity-gate.py --check
python3 tools/protocol-parity-gate.py --self-test
./gradlew :core:jvmTest --tests 'com.kapp.tenon.core.protocol.ProtocolParityOracleTest.failclosedUnsupportedObservation' \
  --rerun --console=plain --max-workers=1
./gradlew <AGENTS §1 门禁全集> --continue
```
