# task-59 · 双实现行为对拍门禁（协议裁决承重墙）

> 分支 `refactor/ra-orch`，工作树基线 `2a96a838`。
> 依据：`docs/plans/SELF-ITERATION-DRIVER.md` §2 六陷阱编码、`PHASE1-TARGET1-EXECUTION.md` §2、
> AGENTS §2.7-3（缺输入=没验到）、§3 第 1/2/7 种静默丢失、S2 证据
> `2026-11-20-s2-protocol-codec-rust.md`。证据口径：文字入库、截图不入库。

## 0. 结论

门禁立住了，且**量具本身经反向验证会红**：录制输入上 Kotlin 权威与 Rust 实现
**549 条逐条一致**（46 golden 解码 + 29 条重编码 + 459 ack + 15 手工边界）；
12 条坏注入逐条报红；native 缺席时退出码 2 = SKIP 并打印「这不是通过」，
`--require-artifact` 把同一情形升为 FAIL。没有改任何协议实现、golden 向量或帧预算，
**对生产没有兼容性后果**（本条只加门禁与测试夹具）。

## 1. 门禁怎么量（不是文本对文本，是两边真跑）

| 侧 | 执行物 | 输入 | 输出 |
|---|---|---|---|
| Kotlin 权威 | `core/src/jvmTest/.../ProtocolParityOracleTest.kt`，真调生产 `Codec.decode` / `Codec.decodeTcp` / `Codec.encode` / `AgentAckKinds` | 三份夹具 | `build/protocol-parity/kotlin.tsv`，549 行 |
| Rust 实现 | 由 `tools/protocol-parity-gate.py` 在 `build/protocol-parity/oracle/` 生成最小 crate，依赖仓库内 `crates/protocol`，`cargo build --offline --release` 编译 | 同一份夹具 | `build/protocol-parity/rust.tsv` |
| 判定 | Python 逐 id 比对两侧 TSV；另做剥注释后的取值域/白名单/帧预算静态对拍与输入集完备性对账 | — | PASS=0 / FAIL=1 / SKIP=2 |

输入集来源（没有编造输入）：

- **46 golden**：`crates/protocol/cases/golden.jsonl`，门禁在运行时把它与
  `extract-golden.py` 同一正则从 Kotlin `GoldenVectorsData.kt` 重新提取的结果逐字段对账，
  夹具被手改即红；两条 `*-old-node` 按本端当前行为 `reject:bad-payload:<type>` 对齐（未改向量）。
- **459 ack**：`crates/protocol/cases/ack.jsonl`（S2 rust-anything 录制，含
  `allow_session` / `revoke_session` 两个真机踩过的值）。门禁要求 Kotlin `AgentAckKinds.VALUES`
  每个在用值都在录制里出现且判 true，漏一个即红——防第 7 种静默丢失。
- **15 边界**：新增 `crates/protocol/cases/boundary.jsonl`，五类各覆盖：
  - 极值（4）：ts=0 / i64 上界 / i64 溢出 / id 65 字符；
  - Unicode（3）：CJK+emoji / 组合字符 / 代理对转义；
  - 超帧预算（3）：UDP >4096（两侧 `reject:oversize`）、TCP 群文本 20KiB（两侧 `ok:known`）、
    卡片 >24KiB（两侧 `reject:bad-payload:msg`）；
  - 白名单外键（2）：`group-text` 多一个 `evil_key` / 键对值坏的 `topic:"#bad"`；
  - 域外值（3）：域外 kind / `allow_session` / 空 kind 的 `validateAgentAck`。

边界夹具的 `expect` 不是猜的：先由 Kotlin oracle 真跑生产 Codec 写出 TSV，
再把实测结论回填夹具，随后 oracle 反向回验夹具（不相等即测试红）。
边界行带 `limit` 字段，用于把 Rust `decode_verdict` 的预算参数对齐到 Kotlin 该用例走的闸
（UDP 硬闸 4096 / UDP 文本 800 / TCP 群文本 32KiB），避免拿错的预算制造假差异。

## 2. 真实读数（本机，命令原文）

```
$ python3 tools/protocol-parity-gate.py --check
[INPUT] golden=46 ack=459 boundary=15
[SOURCE] 剥注释后的取值域/白名单/帧预算对拍：0 项问题
[NATIVE] Rust oracle 从仓库 crate 构建成功
[KOTLIN] Kotlin 权威结论 549 条
[RUST] Rust 实现结论读取成功
[PARITY] 逐条比对 549 条 Kotlin / 549 条 Rust，差异 0 项
[PASS] 录制输入上 Kotlin 权威与 Rust 实现逐条一致；未录制输入不在此结论内
[protocol-parity-gate] PASS (exit=0)

$ ./gradlew :protocolParityGate :protocolParityGateSelfTest --console=plain --max-workers=1
BUILD SUCCESSFUL in 21s
```

```
$ python3 tools/protocol-parity-gate.py --self-test
[SELFTEST] 权威基线 549 条
[SELFTEST] 完成：0 条注入未被判红
[protocol-parity-gate] SELFTEST_EXIT=0
```

`./gradlew :core:jvmTest --max-workers=1`：**1106 tests completed, 10 failed, 34 skipped**。
10 条失败逐条核对全是本机缺少 luciola native 的环境性失败
（`DeviceTrustPolicyStoreTest` 4 条、`SecretlessPairingAdmissionTest` 6 条，
`UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` /
`NoClassDefFoundError: Could not initialize class uniffi.luciola_uniffi.UniffiLib`），
与 S2 证据记录的「既有 10 条缺 luciola native」数量与成因一致，不是本任务引入；
新增的 `ProtocolParityOracleTest` 真跑且绿。**不冒充全绿**。

回归检查另跑：`:cjkLiteralGate :constructionTraceGate :staleCommentRefGate :topicWireGate
:topicWireGateSelfTest :envDependentTestGate --continue` BUILD SUCCESSFUL；
`python3 tools/unused-imports.py --check` OK。

## 3. 反向验证（量具会红，逐条读数）

`--self-test` 的每条注入都用同一份判定逻辑，且打印命中项：

| 注入 | 期望 | 实测 |
|---|---|---|
| golden 结论翻转 `msg-text` → `reject:injected-divergence` | 红 | `exit=1`，报 `对拍不一致 msg-text: kotlin='ok:known' rust='reject:injected-divergence'` |
| ack 翻转 `ack:0` → `not-a-boolean` | 红 | `exit=1` |
| 边界-超帧预算 `bd-frame-udp-over-4096` → `ok:known` | 红 | `exit=1` |
| 边界-白名单外键 `bd-whitelist-extra-key` → `ok:known` | 红 | `exit=1` |
| golden 46→45 | 红 | `exit=1`（输入集完备） |
| ack 删掉 `allow_session` 录制 | 红 | `exit=1`（取值域漏在用值） |
| Rust `AGENT_ACK_KINDS` 删 `allow_session` | 红 | `exit=1`（源码对拍） |
| Rust `GROUP_TEXT_KEYS` 加 `evil_key` | 红 | `exit=1`（源码对拍） |
| Rust `CARD_BYTES` 24KiB→23KiB | 红 | `exit=1`（帧预算对拍） |
| 注释里塞满假常量/假白名单 | **不红** | 零问题（剥注释只看活代码，没被自己的注释绊倒） |
| 显式 oracle 路径不存在 | **SKIP** 不是 PASS | `exit=2`，打印「这不是通过」 |
| 同上 + `--require-artifact` | 红 | `exit=1` |

前四条是端到端注入：用假 oracle 只读 Kotlin 权威 TSV 并把指定 id 改坏，
真走完 `--check` 全流程后判红——证明对拍真在逐条比，不是数文件、
不是永远为真。Rust 生命周期 `'a` 不当字符字面量的剥注释规则一并钉住（H4 的旧坑）。

## 4. 三处同源与门禁注册

新增 Gradle 任务 `:protocolParityGate` / `:protocolParityGateSelfTest`，由根
`build.gradle.kts` apply；门禁清单同步三处：AGENTS.md §1+§2.1、README「质量门禁与验证」、
`.github/workflows/ci.yml`（未加第四处副本）。CI 已装 stable Rust toolchain，
因此 CI 侧追加 `-PprotocolParity.requireArtifact=true`：那里若拿不到 Rust oracle
不是 SKIP 放行，而是 fail-closed 判红。

## 5. 诚实边界（没验到 ≠ 通过）

1. **只覆盖录制输入**。结论是「549 条录制输入上两侧逐条一致」，不是「Rust 与 Kotlin
   完全等价」。未录制的消息族（share / screen / quest-sync / recovery / stream 等）、
   未录制的字段组合与边界，一律**未验到**；切生产裁决前须按 task-60 的差异台账继续观察。
2. **native 缺席是 SKIP**。cargo 不在 PATH、离线构建失败、显式 oracle 路径不存在时，
   门禁退出 2 并打印「这不是通过」；默认不拦（§2.7-3），CI 用显式参数把它变红。
   oracle 从仓库 crate 生成在 `build/`（被 .gitignore 排除），不读 `/tmp` 会话状态，
   不依赖个人绝对路径，也不用未校验的 dylib 补绿。
3. **Kotlin 权威侧依赖 JVM 测试执行**：`:core:jvmTest` 跑不起来时门禁判红并打印原因，
   不会拿旧 TSV 冒充本轮结论（每次先删 TSV 并核对 mtime）。
4. **边界的 `limit` 是参数对齐，不是新协议事实**。未改任何编解码实现/白名单/帧预算；
   协议字节语义零变化，因此不存在老端不兼容问题（本任务没有协议改动可发布）。
5. **源码对拍是补充，不是替代**：只守取值域/白名单/帧预算这几处「一处改、多处要跟」的
   事实；行为一致性由两侧真跑的 TSV 判定。任一侧单独改动若改变了未录制行为，
   本门禁测不到——这正是 §5.1 的边界。
