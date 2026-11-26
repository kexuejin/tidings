# 独立重验证据 · 域 C（Rust 核心）+ 域 D（协议硬伤 P0）· 2026-11-21

> 验收人：`verifier-core`（独立验收者，非实现者）。方法：每条判据自己重新取证、真执行
> `cargo test` / `gradle jvmTest` / 门禁 / 反向注入；不引用任何"某 agent 说绿了"。
> 判定三元：PASS / FAIL / 未验到（环境性）。反向验证一律在**隔离的临时 git worktree**
> （`/tmp/reverify-core-inject`，已验完删除）里改坏源文件后跑真实测试，主工作树未被改动。

## 0. 范围与基线

- 工作树：`/Volumes/Work/source/teahouse-mobile/.agents/worktrees/refactor/im-agent-decouple`
- 开始时 HEAD `2bd1e7af`（fix(p0) 四件协议硬伤）；写报告时分支 HEAD `2bd1e7af`（U5 界面基准对齐）。
  `git diff --stat 2bd1e7af..HEAD` 仅改 `desktop-native/ui/src/{i18n,main}.ts` 与一份 U5 证据 md，
  **未触及任何域 C/D 文件**，故本报告全部读数对当前 HEAD 仍成立。
- 反向注入方法（统一）：`git worktree add --detach /tmp/reverify-core-inject HEAD` → 改生产源码 →
  跑目标测试/门禁 → 确认变红 → `git checkout -- <file>` → 确认 worktree 干净。每条注入前用
  Python `assert` 确认目标串存在，避免"注入没生效却误判为门没挡住"。

## 1. 结论表

| # | 判据 | 判定 | 真实读数（摘要） |
|---|---|---|---|
| C1 | 全 workspace cargo test | **PASS** | 89 passed / 0 failed，exit 0 |
| C2 | golden vectors | **PASS** | 46 向量全解码一致；31 条可解码向量重编码逐字节相同；459 ACK 用例回放 |
| C3 | rust-anything 闭环 | **PASS** | cases.jsonl 真实落盘；ledger 声明数与实测一致（4781）；抽样 2 单元回放通过 |
| C4a | FTS 孤儿子反向（Kotlin，实际 sqlite_master） | **PASS** | 自带"先造孤儿再修"负对照；10.sqm 注入 WHEN  clause → 测试 L236 变红 |
| C4b | FTS 源码守卫（Rust 读 .sq） | **FAIL（工具假绿，非不变量破坏）** | 注释满足 `contains`；删掉真 trigger 的 WHEN clause 守卫仍绿 |
| C4c | 白名单漏值红 | **PASS** | 删 Kotlin `allow_session` → `ack_kind_domain_matches_kotlin_single_source` 变红 |
| C4d | caps 16 上限（三判据） | **PASS** | 桌面广播加回 agc1 → `desktopBroadcastIsExactlyTheSixteenItemTier` 变红 |
| C4e | 帧预算 UDP800/TCP4096/card24KiB | **PASS** | 改 Kotlin `TEXT_UDP_LIMIT` 800→900 → `frame_budgets_match_kotlin_single_source` 变红 |
| C5 | 数据层单一源 | **PASS** | ui-data 5/5：看板/右栏均读 task_cards，`board[0]==side[0]`，rev 同步 2 |
| C6 | 插件运行时 | **PASS** | plugins 26/26 + e2e 3/3：32MB/deadline/Seam 权限门/.ffp 签名反向全绿 |
| D1 | topic 白名单 | **PASS（含 1 处门强度缺口）** | 门禁 + 量具自检绿；CodecTest 29 测试（4 条 topic）全绿；3 类注入中 2 类变红，`去#` 单处删除不变红 |
| D2 | 派活判据（无 intent 的 @） | **PASS** | `"@gpu-runner 早上好别干活"` 零执行；删 intent 门 → 测试 L123 变红 |
| D3 | 免打扰四档 | **PASS** | NotificationPolicyTest 18/18；删会话静音门 → 2 条变红 |
| D4 | takeover 权限门 | **PASS** | 无权限/空 decidedBy fail-closed；改 fail-open → 测试 L21 变红 |
| ENV | 全量 core:jvmTest 原生相关用例 | **未验到（环境性）** | 1105 测试：10 FAIL（`UnsatisfiedLinkError: libluciola_uniffi`）+ 34 SKIP；本机 cargo-target 无该 dylib |

**FAIL 项共 1 条（C4b，工具假绿）；另有 1 处门强度缺口（D1）。二者均为测试/门禁工具层问题，
底层不变量与功能实现本身正确且被更强的测试覆盖（详见 §3、§4）。**

## 2. 逐条证据（真实读数 + 命令）

### C1 全 workspace cargo test — PASS
```
命令：cargo test --manifest-path crates/Cargo.toml 2>&1 | tee /tmp/c1-cargo-test.log
结果：EXIT_CODE=0
汇总（awk 累加所有 "test result:" 行）：PASSED=89  FAILED=0
grep -cE "FAILED|panicked|error\[" → 0
```
逐 crate 通过数：migration-coverage 4、tenon-contract-rs 3、control-plane 3+1+1+3+1、
core-api 4、drivers 6+3、front-door 3、jni 1、persist 5、platform-io 3、plugins 26+3、
protocol 7、session 5、transport 2、ui-data 5；14 个 doc-test 目标均 0 测试。无 ignored/filtered 异常。

### C2 golden vectors — PASS
```
wc -l crates/protocol/cases/golden.jsonl → 46
python3 逐行解析：46 条唯一 name；其中 decodes=true 31 条、false 15 条
cargo test -p tenon-protocol 实测 7 条全绿：
  all_46_golden_vectors_are_loaded .................... ok   (assert len==46)
  every_golden_vector_decodes_as_expected ............. ok   (46/46 结论一致)
  decoded_golden_vectors_reencode_byte_identical ..... ok   (31/31，assert_eq!(reencode(json), json))
  ack_recorded_cases_replay ........................... ok   (459/459)
```
- 逐字节证据：测试体 `assert_eq!(reencode(json), json)`（protocol/src/lib.rs:634），`reencode()`
  固定信封键序并保留 payload 原键序（lib.rs:566-580），是真正的字节相等断言，不是结构比较。
- 来源可复现：`crates/protocol/extract-golden.py` 从 Kotlin 单一源
  `GoldenVectorsData.kt` 提取，脚本自带 `len(rows)==46 && 46 unique` 硬校验；golden 数据未手改。
- 口径说明（已在测试与 S2 证据中记录）：2 条 `*-old-node` 向量的期望 verdict 被覆盖为
  `reject:bad-payload:<type>`（因本端现已拒收这些形状），不是照抄数据文件的老节点结论。
- 其他 record 回放同步实测通过：persist fields 428 / tag 225 / wire 357、contract
  keys 883 / cooldown 885 / source 871、transport chunk、session clamp。

### C3 rust-anything 闭环 — PASS
```
cases.jsonl 真实落盘（find + JSON 反序列化计数）：
  protocol/ack 459, protocol/golden 46, contract/source 871, contract/keys 883,
  contract/cooldown 885, persist/fields 428, persist/tag 225, persist/wire 357,
  session/clamp, transport/chunk
migration-coverage ledger（tools/migration-coverage-ledger.json）声明上述 fixture 与 case 数；
cargo test -p migration-coverage 4 条全绿：
  ledger_totals_match_recorded_fixtures .... ok  （逐 fixture 实测数 == 声明数，总计 4781）
  every_stage_evidence_file_is_in_repo ..... ok  （5 份 S1-S5 阶段证据文件均在库）
  honesty_boundaries_are_encoded_not_assumed / kotlin_paths_have_reasons ... ok
```
- 抽样 2 单元核对：
  1. `agent-ack-domain`（459 条，`crates/protocol/cases/ack.jsonl`）——由
     `ack_recorded_cases_replay`（459/459）真实回放，PASS。
  2. `golden-vectors`（46 条，`crates/protocol/cases/golden.jsonl`）——由 C2 三条 golden 测试回放，PASS。
- 诚实边界：ledger 明确 `full_backend_lift_claimed=false`、`full_backend_fallback_rate="unmeasured"`、
  `kotlin_fallback_removed=false`、`kill_switch_removed=false`；未冒充全后端退场。
- 未独立重跑项：rust-anything 工具自身的 "gate 13/13" 只在阶段证据
  `2026-11-20-s2-protocol-codec-rust.md` 中有记录（本机未装该工具）；但 case fixture 的
  真实存在、数量一致与 cargo 回放已独立确认。

### C4 关键不变量 — 4 PASS + 1 FAIL（工具）
- 全量测试背景：`./gradlew :app:jvmTest --tests ...`（见 D2/D3/D4 命令）中
  `CapsBroadcastTieringTest` 5/5、`SqlDelightMessageStoreFtsTest` 6/6 全绿。

C4a FTS 孤儿子反向 — PASS：
  `SqlDelightMessageStoreFtsTest` 自带强负对照——先用旧 app 的裸 `INSERT OR REPLACE`
  制造孤儿（`assertTrue(orphans > messages, "旧触发器必须真的堆出孤儿…")`），再从 10 版迁移修回
  `assertEquals(messages, docsize)`，并读 `sqlite_master` 校验真 trigger 含 WHEN clause。
  **注入验证**：在隔离 worktree 删除 `migrations/10.sqm` 第 17 行 `WHEN old.text IS NOT new.text`
  → `theMigrationReplacesTheOldTriggerAndRebuildsTheIndex` **FAILED**（SqlDelightMessageStoreFtsTest.kt:236），
  `6 tests completed, 1 failed`，BUILD FAILED；恢复后复绿。判据确实能区分对错。

C4b FTS 源码守卫假绿 — **FAIL（工具级）**：
  `crates/persist` 的 `kotlin_sql_source_keeps_all_three_fts_guards` 用裸
  `sql.contains("WHEN old.text IS NOT new.text")` 读 `RelayDatabase.sq`。
  该串在 .sq 中出现 2 次：第 47 行是**注释**、第 99 行是真 trigger。
  **注入验证**：只删第 99 行（真 trigger 的 WHEN clause）、保留第 47 行注释 →
  测试仍 `ok`（1 passed），守卫**未变红**。这是 AGENTS §4 所警告的"守卫被注释绊倒"的反面形态
  （注释把守卫喂成绿）。
  影响面：仅此 Rust 源码守卫；FTS 不变量本身由 C4a 的 Kotlin 测试（读真实 sqlite_master）
  强力覆盖，C4a 注入已证明其有效。建议修守卫为剥注释后再 contains，或读 live trigger 定义。

C4c 白名单漏值红 — PASS：
  **注入验证**：删 Kotlin `MessageTypes.kt` 的 `const val ALLOW_SESSION = "allow_session"` →
  `ack_kind_domain_matches_kotlin_single_source` **FAILED**：
  `left: [allow_session, ...]` vs `right: [...]`（无 allow_session），`0 passed; 1 failed`；恢复复绿。

C4d caps 16 上限（三判据）— PASS：
  `CapsBroadcastTieringTest` 5 条含 `desktopBroadcastIsExactlyTheSixteenItemTier`、
  `desktopBroadcastStaysWithinCapsBudgetRegardlessOfLuciola`、
  `desktopBroadcastTradesAttachmentCapForToolRulesCap`、`desktopLuciolaChannelsAreNeverBroadcast`。
  **注入验证**：把 `RelaySettings.kt:586` 的 `if (channelCapable) add(CAP_AGENT_CHANNEL)` 改为无条件 add
  （桌面 16→17）→ `desktopBroadcastIsExactlyTheSixteenItemTier` **FAILED**（L90），
  `5 tests completed, 2 failed`；恢复复绿。

C4e 帧预算 — PASS：
  **注入验证**：把 Kotlin `Limits.kt` 的 `TEXT_UDP_LIMIT` 800→900 →
  `frame_budgets_match_kotlin_single_source` **FAILED**：`left: 800 / right: 900`；恢复复绿。
  Rust 侧 `TEXT_UDP_LIMIT=800 / TEXT_TCP_LIMIT=4096 / CARD_BYTES=24*1024 / UDP_MAX_INBOUND=4096`
  与 Kotlin 单一源逐项断言一致（protocol/src/lib.rs:691-711）。

### C5 数据层单一源 — PASS
```
cargo test -p tenon-ui-data：5 passed / 0 failed
  board_and_side_panel_read_one_source ..... ok
  write_reopen_readback_is_identical ....... ok
  topic_is_second_grouping_dimension ....... ok
  agent_intent_reply_to_and_card_context_survive_restart ... ok
  card_without_source_message_is_rejected .. ok
```
源码核对（ui-data/src/lib.rs）：`task_cards()`（看板，L288）与
`task_cards_for_conversation()`（右栏，L300）均 `SELECT ... FROM task_cards`；`task_action()`
（L251）`card.rev += 1` 后两投影立即看到同一份；测试断言 `board[0] == side[0]`（L388）、
动作后两处 status 均 "done"、rev==2（L389-392）；重开库后 status/rev 保持（L370-373）。
单一源、rev 同步、无视图自存副本均成立。

### C6 插件运行时 — PASS
```
cargo test -p tenon-plugins：26 passed / 0 failed
cargo test -p tenon-plugins --test sample_plugin_e2e：3 passed / 0 failed
```
- QuickJS 32MB/deadline：`Limits::default()` 为 `memory_bytes: 32*1024*1024`、
  `call_timeout: 5s`（worker.rs:21-28）；`memory_bomb_is_capped`（注入无限 push 字符串 →
  `Memory | TimeBudget` 错误）与 `infinite_loop_is_interrupted_at_deadline`（`while(true){}` +
  50ms deadline → `TimeBudget` 错误）均绿，且断言按错误类型区分，非空泛。
- Seam 权限门：`seam_permission_gate_and_handler_injection`（缺 `files.read` 权限 →
  `PermissionDenied`）、`unauthorized_seam_call_is_refused`、`trust_actions_are_never_reachable_through_seam`
  均绿。
- .ffp 签名反向：`signature_roundtrip_and_tamper_detection`（签名后篡改 worker.js →
  `verify_files` 返回 err）、`tofu_pin_and_key_changed`（换签名者 → `KeyChanged` 且 allow=false）、
  `unreadable_pin_file_fails_closed`（坏 pin → `Unknown` 且 allow=false）、
  e2e `package_signature_and_tofu_are_enforced` 均绿。反向验证是测试内建且真实。

### D1 topic 白名单 — PASS（含门强度缺口）
```
python3 tools/topic-wire-gate.py --check --root . → OK（exit 0）
python3 tools/topic-wire-gate.py --self-test → 4/4 ok（良性 + 3 注入），exit 0
./gradlew :core:jvmTest --tests "...CodecTest" → BUILD SUCCESSFUL
XML：CodecTest[jvm] tests=29 fail=0 err=0 skip=0
  其中 topic 用例 4 条：groupTextWithTopicSurvivesInboundValidation、
  topicWithHashPrefixIsRejected、topicFrameRoundTripsOnBothEnds、blankAndOversizedTopicsAreRejected
```
- 生产实现核对：`CodecMsg.kt` 白名单含 `"topic"`（L53）；入站校验 `topic.isBlank() ||
  topic.startsWith("#")` + `length > AGENT_CHANNEL_TAG`（L155-156）；编码器 `takeIf`（L327）；
  `Codec.groupTextPayload(topic: String? = null)`（Codec.kt）。均真实存在。
- 独立 repo 级注入（把 3 个真实源文件复制到 /tmp 后改坏，指向 `--root`）：
  1. 删白名单 `"topic"` → 门禁 **FAIL**（exit 1，"整帧拒收"）✓
  2. 删两端对拍测试名 → 门禁 **FAIL**（exit 1）✓
  3. `去#校验`：删掉**全部** `startsWith("#")`（2 处）→ 门禁 **FAIL**（exit 1）✓
- **缺口（门强度）**：`CodecMsg.kt` 有 2 处 live `startsWith("#")`——L155（入站校验，P0 关键）
  与 L327（编码 takeIf）。门禁判定是 `'startsWith("#")' not in body`（只要文件里还剩一处就绿）。
  **只删 L155 入站校验、保留 L327** → 门禁 **仍绿**（exit 0），即删掉真正守入站的 `#` 校验
  检测不到。自检通过只因其合成串只有 1 处 occurrence。实现本身正确，缺口在门断言强度；
  建议门禁分别锚定 validateMsg 与编码器两处。

### D2 派活判据 — PASS
```
./gradlew :app:jvmTest --tests AgentTriggerRuleTest --tests AgentPromptRouteTest \
  --tests TeamPromptRoutingTest --tests NoWakeDiagnosticProbeTest ... → BUILD SUCCESSFUL
XML：AgentTriggerRuleTest 7、AgentPromptRouteTest 8、TeamPromptRoutingTest 16、
NoWakeDiagnosticProbeTest 5，合计 36 测试 0 fail 0 skip
```
- 关键用例 `mentionWithoutAgentIntentNeverWakesTheExecutor` 直接发
  `"@gpu-runner 早上好别干活"`（无 intent）→ `assert(dispatched.isEmpty())`，绿。
- **注入验证**：删 `RelayController.kt:3417` 的 `if (!hasAgentIntent) return false` →
  `mentionWithoutAgentIntentNeverWakesTheExecutor` **FAILED**（L123，
  "无 agentIntent 的 @ 居然叫醒了执行器"），`5 tests completed, 1 failed`；恢复复绿。
- `hasAgentIntent` 为必填无默认值（L3409），三个生产调用点传真实事实（1:1 传 false 保留 invoke 通路）。

### D3 免打扰四档 — PASS
```
NotificationPolicyTest[jvm] tests=18 fail=0 err=0 skip=0
```
四档反向用例齐全：`mutedConversationSuppressesCardPush`、`aMutedConversationNeverNotifies`、
`quietHoursSilenceEvenTheMessagesThatWouldOtherwiseRing`/`quietHoursSuppressCardPush`、
`agentSwitchSuppressesCardPush`/`agentNotificationsOffSilencesOnlyAgentSessions`、
`terminalOnlyGateBlocksProgressTicks`、`botMessageNeverWakesBot`。
`shouldPushCard` 完整委托 `shouldNotify` 四档，另加 `terminalOnly`（复用
`AgentRunStates.TERMINAL`）与 bot 防环（NotificationPolicy.kt:91-110）。
- **注入验证**：把 `NotificationPolicy.kt:55` 的会话静音门改为 `if (false) return false` →
  `aMutedConversationNeverNotifies` 等 **2 条 FAILED**（L63），`18 tests completed, 2 failed`；恢复复绿。

### D4 takeover 权限门 — PASS
```
TakeoverActionAuthorizationTest[jvm] tests=3 fail=0 err=0 skip=0
  takeoverIsInTheSingleActionDomain / takeoverRequiresApprovalAndDecidedBy / retryDoesNotRequireApproval
```
`mayDecide`（CardActionAuthorization.kt:18-22）对未知动作、无审批权、空/缺 decidedBy 一律 false。
- **注入验证**：把 `return canApprove && !decidedBy.isNullOrBlank()` 改为 `return true` →
  `takeoverRequiresApprovalAndDecidedBy` **FAILED**（L21），`3 tests completed, 1 failed`；恢复复绿。

## 3. FAIL 项与门强度缺口（诚实上报）

1. **C4b — FTS Rust 源码守卫假绿（FAIL，工具级）**
   - 判据：`kotlin_sql_source_keeps_all_three_fts_guards` 应能挡住"AFTER UPDATE 触发器丢 WHEN clause"。
   - 读数：删 `RelayDatabase.sq:99` 真 trigger 的 WHEN、保留 L47 注释 → 测试仍 `ok`，未变红。
   - 影响：仅守卫本身；FTS 不变量由 C4a Kotlin 测试（读真实 sqlite_master）覆盖且注入证明有效。
   - 建议：剥注释后再 `contains`，或改为校验 live trigger / 同时校验 10.sqm。

2. **D1 — topicWireGate 的 `#` 校验断言强度不足（门缺口，实现无缺陷）**
   - 判据：`去#校验` 应红。全删 2 处 occurrence 确实红；但只删 P0 关键的入站校验（L155）、
     留编码 takeIf（L327）时仍绿——因为门禁只查"文件里是否出现过 `startsWith("#")"`。
   - 影响：实现正确；门无法检测"只摘掉入站 # 校验"这一类回归。
   - 建议：门禁分别锚定 validateMsg 与编码器两处的存在性。

## 4. 未验到（环境性，不算 FAIL 也不算通过）

- **全量 core:jvmTest**：`./gradlew :core:jvmTest --max-workers=1` → BUILD FAILED，
  XML 汇总 `tests=1105 fail=10 err=0 skip=34`。
  - 10 FAIL 全部是 `DeviceTrustPolicyStoreTest`(4) + `SecretlessPairingAdmissionTest`(6)，
    根因均为 `java.lang.UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'`
    / `NoClassDefFoundError: Could not initialize class uniffi.luciola_uniffi.UniffiLib`。
  - 34 SKIP 全部是带明确 message 的 `AssumptionViolatedException`（"跳过 luciola 真引擎用例：
    未解析到原生库目录。设置 TENON_LUCIOLA_NATIVE=..."）。
  - 本机 `/Volumes/Work/RustBuild/cargo-target/{debug,release}` 均无 `libluciola_uniffi.dylib`，
    无法设置 `TENON_LUCIOLA_NATIVE` 升级为实跑。按用户口径标注"未验到（环境性）"。
  - 影响边界：D1 所依赖的 `CodecTest` 是纯协议测试（不碰原生引擎），已单独实跑 29/29 全绿，
    **不受影响**。
- `createDistributable` / 真机原生链路（域 E）不属本 verifier 范围，未执行。

## 5. 命令索引（可复现）

```bash
# C1
cargo test --manifest-path crates/Cargo.toml
# C2/C3/C4c/C4e（Rust 判据）
cargo test --manifest-path crates/Cargo.toml -p tenon-protocol
cargo test --manifest-path crates/Cargo.toml -p migration-coverage
cargo test --manifest-path crates/Cargo.toml -p tenon-persist
cargo test --manifest-path crates/Cargo.toml -p tenon-ui-data
cargo test --manifest-path crates/Cargo.toml -p tenon-plugins
# D2/D3/D4/C4a/C4d（gradle，读 XML 取真实计数）
./gradlew :app:jvmTest --tests "com.kapp.tenon.domain.AgentTriggerRuleTest" \
  --tests "com.kapp.tenon.domain.AgentPromptRouteTest" \
  --tests "com.kapp.tenon.domain.TeamPromptRoutingTest" \
  --tests "com.kapp.tenon.domain.NotificationPolicyTest" \
  --tests "com.kapp.tenon.domain.TakeoverActionAuthorizationTest" \
  --tests "com.kapp.tenon.domain.CapsBroadcastTieringTest" \
  --tests "com.kapp.tenon.domain.SqlDelightMessageStoreFtsTest" \
  --tests "com.kapp.tenon.domain.NoWakeDiagnosticProbeTest" --max-workers=1 --continue
# D1
python3 tools/topic-wire-gate.py --check --root .
python3 tools/topic-wire-gate.py --self-test
./gradlew :core:jvmTest --tests "com.kapp.tenon.core.protocol.CodecTest" --max-workers=1
# 反向注入：在 git worktree add --detach 的隔离副本里改源文件后重跑上述单条测试，
# 确认变红再 git checkout -- 恢复；主工作树全程未改生产代码。
```
