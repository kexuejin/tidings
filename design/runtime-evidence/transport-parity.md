# IM 传输编解码 Kotlin↔Rust 对拍证据（u64_as_i64 修复后）

> 本文件是**对拍证明**的实测记录，不是"可以切权威"的许可。
> 本轮只做一件事：把原高危分歧 `u64_as_i64` 从"两端都收但数值差 2^64"变成
> **两端都拒收**。合法帧（数值字段最高位为 0）行为不变；不改 encode、不接 bridge、
> 不切权威实现，不动权威开关 / 其它四个子系统对拍 / bot 化产物 / orchestration。

## 1. 目的与范围

- **权威实现（Kotlin 生产）**：`FileChunkFrame.encode/decode`、`FileChunkAck.encode/decode`、
  `com.kapp.tenon.core.crypto.sha256Hex`（与 Rust `sha2::Sha256` 同口径，均无 `sha256:` 前缀）。
  golden 由 `:core:jvmTest` 的 `TransportParityOracleTest` **真跑导出**，不手写期望。
- **迁移实现（Rust）**：`crates/transport` 的纯函数 + bin `transport-parity-oracle`，
  只读 golden 的 `args` 重放、输出 `id\t<JSON verdict>`，不产期望值（不同源）。
- **固定 golden**：36 条；**随机差分**：固定 seed 20261122 的 500 条未录制输入。
- case 契约与 seed/N/case 格式**单一源**在
  `crates/transport/cases/transport-parity-manifest.json`。原 `known_divergences.u64_as_i64`
  字段已删除，换成 `reject_contract.high_bit_u64` 正向判据：高位帧两端都必须 `null`。
  case 行里也不再有 `known_divergence` 标记；目标集由 `tools/transport-parity.py`
  的 `is_high_bit_case()` 按帧结构识别（compare 与 self-test 共用同一个谓词）。

## 2. 真实读数（修复前 → 修复后）

| 项 | 修复前 | 修复后 |
|---|---|---|
| seed / N（随机）、固定条数 | `20261122` / 500、36 | 不变 |
| 固定对拍 | 36/36 对齐，**2 条已知分歧**（两侧都收，差 2^64） | **36/36 对齐，差异 0**；2 条高位帧两端都拒 |
| 随机差分 | 500/500 对齐，**6 条已知分歧** | **500/500 对齐，差异 0**；6 条高位帧两端都拒 |
| Kotlin 高位帧 verdict | `["hi-bit","-1","0102"]` / `["hi-bit","-1"]` | `null` |
| Rust 高位帧 verdict | `["hi-bit","18446744073709551615","0102"]` / `["hi-bit","-1"+2^64]` | `null` |
| 固定 verdict 分布 | ok 10 / err 8 / decode 数组 4 / null 11 / sha 3 | ok 10 / err 8 / decode 数组 2 / null 13 / sha 3 |
| 随机 verdict 分布 | ok 197 / err 116 / decode 数组 33 / null 92 / sha 62 | ok 197 / err 116 / decode 数组 27 / null 98 / sha 62 |
| 输入可复现 | 同 seed 逐字节一致；换 seed 字节必变 | 不变（self-test 仍逐条 OK） |
| 门禁级结论 | `transportParityGate` / `transportRandomDiffGate` 绿，但"钉住分歧" | 两门均绿且打印 `固定 golden 差异 0` / `随机差分未解释差异 0`，断言改为"高位帧两端拒收" |

入库夹具 SHA-256（修复后）：

```
e3eff38925b772b6083623d57577109ad984f229f4bc33f7eb29b24931afa6ed  transport-fixed-golden.jsonl
b8eb5e91962368fd003c5eba9723461ee4d58898b615cea26345cf6567bf2144  transport-fixed-inputs.jsonl
5ecc0fc8d6625f57fab6690b1a19b59072119906986b4952021a78a5d319a900  transport-random-golden.jsonl
cf203000ffa97d9b217f2003735f7381d4df51c3a4364688b00775b85635fafc  transport-random-inputs.jsonl
```

输入文件变化只是去掉 8 个 `known_divergence` 标记字段（用例条数/id/args/shape 全不变）；
golden 的变化逐条见 §4。

## 3. 根因与修复（两端 fail-closed）

`decodeChunk.offset` / `decodeAck.ackedUpTo` 两端读 8 字节的方式原本不同：Kotlin 用有符号
`Long`（`(v shl 8) or byte`），Rust 用 `u64`（`(v << 8) | byte`）。对端伪造的"最高位为 1"
数值帧两侧都收，但数值差恰好 `2^64`；Rust 侧会把巨大 upTo 当"已全收"，可能跳过重传。

修复（**只动 decode，不动 encode**）：

- Kotlin `FileChunkFrame.decode`：`if (offset < 0) return null`；
  `FileChunkAck.decode`：`if (upTo < 0) return null`。调用方
  `FileChannelRouter` 是 `decode(bytes)?.let{...}`，`null` 即跳过，与畸形帧同处理。
- Rust `decode_chunk` / `decode_ack`：`if offset/up_to > i64::MAX as u64 { return Ok(None) }`；
  oracle 把 `Ok(None)` 编成 `null`，与 Kotlin 同口径。
- encode 契约不变（Kotlin `require(>=0)` / Rust 负值 `Err`），合法帧最高位永远为 0。
- 兼容性后果：历史上若真存在高位 offset/upTo 帧，两端现在都会拒收；但这类帧**不可能由
  合法 encode 产生**（`chunk.jsonl` 的 666 条历史重放用例中高位 decode 行数为 0），
  只可能是损坏/恶意帧。修复后两端行为一致，不再有"一端收、一端收成另一个数"的窗口。

## 4. 核心安全判据：合法帧 golden 逐条不变，只有高位帧变化

把修复前的入库 golden 逐行留档（`/tmp` 临时对照，不入库），与 Kotlin 真跑重录后的
golden 逐条比对：**除下列 8 行的 `expected` 外，所有行的 id / fn / args / shape /
category / expected 完全一致**。8 行全部是修复前被标记的高位帧，全部从"两侧都收的数值"
变成 `null`；没有任何合法帧（最高位 0）的 verdict 变化。

| case | 修复前 Kotlin expected | 修复后 |
|---|---|---|
| `tf-0023` decodeChunk | `["hi-bit","-1","0102"]` | `null` |
| `tf-0024` decodeAck | `["hi-bit","-1"]` | `null` |
| `tp-0039` decodeAck | `["مرحبا","-2"]` | `null` |
| `tp-0172` decodeChunk | `["éá","-1","e5"]` | `null` |
| `tp-0271` decodeAck | `["İstanbul","-1"]` | `null` |
| `tp-0284` decodeChunk | `["مرحبا","-9223372036854775808","7eeaab"]` | `null` |
| `tp-0391` decodeAck | `["مرحبا","-1"]` | `null` |
| `tp-0487` decodeAck | `["ＡＢＣ１２３","-1"]` | `null` |

固定集 2/36、随机集 6/500 变化；合法帧 golden **零变化**，证明收紧没有误伤。

## 5. 双跑验证（改前都收 / 改后都拒）

1. **改前基线**（旧 golden + 修复前 oracle）：
   `python3 tools/transport-parity.py --check --suite both` → 两门均 PASS，但打印
   `[已知分歧] u64_as_i64 = 2 / 6 条`；例 `tf-0023` Kotlin `-1` vs Rust
   `18446744073709551615`（差 2^64），`tp-0284` `-9223372036854775808` vs
   `9223372036854775808`。这是"两端都收但值差 2^64"的原始形态。
2. **单向回归探针**（新 golden + 修复前 oracle，`--oracle-bin` 指向旧二进制）：
   两门立刻 **FAIL**：固定 `2/36`、随机 `6/500`，报错
   `高位帧必须两端都拒收: Kotlin=None Rust=['hi-bit','18446744073709551615','0102']`。
   说明新判据不是"跳过"，Rust 一侧仍在接受高位帧就会被抓住。
3. **改后对拍**（Kotlin 重录 golden + 重新构建的 oracle）：
   `python3 tools/transport-parity.py --check --suite both` →
   `36/36`、`500/500` 对齐，**未解释差异 0**，高位帧 2/6 条已断言两端拒收。
4. **门禁级复核**：`./gradlew :transportParityGate :transportRandomDiffGate --continue`
   → `transportParityGate: 固定 golden 差异 0`、
   `transportRandomDiffGate: 随机差分未解释差异 0`。

## 6. 反向验证（把拒收回成接受必须报红；恢复为绿）

`python3 tools/transport-parity.py --self-test` 实测 **20 项全部 OK**（修复前 19 项）：

| 注入 | 期望 | 实测 |
|---|---|---|
| **高位帧拒收回成接受（随机集 / 固定集各一条）** | FAIL | exit=1（两条都红） |
| 改一条 Kotlin 期望值（固定 / 随机） | FAIL | exit=1 |
| 少录一条 golden（固定） | FAIL | exit=1 |
| 改 oracle 重放输入 args（固定 / 随机） | FAIL | exit=1 |
| 常量守卫：manifest tid/payload 漂移、Rust MAX_TID / Kotlin MAX_PAYLOAD 漂移、取消活代码引用 | FAIL | exit=1 |
| 常量守卫：注释注入不参与判定 | 仍一致 | OK（剥注释只看活代码） |
| 固定 seed 复现 / 换 seed 字节改变 / 32 形态齐全 / 高位帧实例非空的集都有 | OK | OK |
| 未注入的 clean 固定/随机 | PASS | exit=0（恢复后为绿） |
| 缺 oracle | SKIP（不是 PASS） | exit=2 |

注入脚本把高位帧的 `expected` 从 `null` 改成合法数组（即"把拒收回成接受"），
`compare()` 的正向断言立刻判红；不注入时恢复为绿。另有 §5-2 的"旧 oracle 仍接受"
实现级红测，与 golden 级注入互相独立。

按 AGENTS §4 还做了**源码级反向验证**（临时撤掉拒收语句 → 新单测必红 → 恢复 → 绿）：

| 撤掉的语句 | 红测 | 恢复后 |
|---|---|---|
| Kotlin `FileChunkFrame.decode` 的 `if (offset < 0) return null` | `highBitChunkFramesAreRejected` FAILED（4 tests / 1 failed） | BUILD SUCCESSFUL |
| Kotlin `FileChunkAck.decode` 的 `if (upTo < 0) return null` | `highBitAckFramesAreRejected` FAILED（4 tests / 1 failed） | BUILD SUCCESSFUL |
| Rust `decode_chunk` / `decode_ack` 两处高位 guard | 两条 `high_bit_rejection_tests` FAILED（3 tests / 2 failed） | 5 passed / 0 failed |

## 7. 不回退验证

- `cargo test --offline --manifest-path crates/transport/Cargo.toml -p tenon-transport`
  （`CARGO_TARGET_DIR` 指向系统临时盘，不在 crate 下建 target）：
  **5 passed / 0 failed**，其中 3 条是新增高位帧拒收单测，
  `chunk_replay_tests::recorded_chunk_cases_replay`（666 条历史 golden）未变。
- `:core:jvmTest --tests '*HighBitFrameRejectionTest' --rerun`：BUILD SUCCESSFUL
  （4 条：高位 chunk/ack 拒收、边界合法帧仍收、encode 负值仍拒）。
- `:core:jvmTest` 全量：1194 tests / 10 failed / 34 skipped。10 条失败全部是
  `DeviceTrustPolicyStoreTest`(4) 与 `SecretlessPairingAdmissionTest`(6) 的
  `UnsatisfiedLinkError` / `NoClassDefFoundError`，根因是本工作树未设
  `TENON_LUCIOLA_NATIVE`（缺 `libluciola_uniffi.dylib`），属既有环境前置，
  与本轮 decode 改动无关；修复前的证据文件已记录前 4 条同类失败。
- AGENTS §1 门禁全集（含四把新传输门）`:cjkLiteralGate ... :transportRandomDiffGateSelfTest
  --continue`：**BUILD SUCCESSFUL in 2m27s**；
  `tools/unused-imports.py --check`、`tools/check-design-palette.py --css-vars`：OK。
- 三处同源仍在：AGENTS.md §1 / README.md「质量门禁与验证」/ `.github/workflows/ci.yml`
  均列出 `:transportParityGate` / `:transportParityGateSelfTest` /
  `:transportRandomDiffGate` / `:transportRandomDiffGateSelfTest`；本轮只改 AGENTS §2.1
  的门禁描述（清单本身未动）。

## 8. 诚实边界

- **随机差分 ≠ 穷尽证明**：500 条固定 seed 输入对齐只能说"这批输入上两端一致"。
- **高位帧拒收 ≠ 切权威**：桌面 Rust decode 目前仍只被 oracle 使用，生产未接 bridge；
  本轮没有把 Rust 切为生产裁决，也没有动其它四个子系统对拍或 orchestration。
- **未做真机验证**：本轮是离线编解码 + 门禁对拍，未在手机/桌面跑真实文件传输。
- **覆盖不全处如实标注**（不硬凑）：Rust `key_to_hex` / `key_from_hex` 在 Kotlin 生产无
  对应函数；`isChunkFrame` / `isAck` 是 Kotlin 侧轻量分流判据、Rust 无导出；
  decode 的 lossy UTF-8 transferId 只在合法 UTF-8 区间对拍（生产 encode 输入是 String）。
- **本轮改变的是生产代码**：Kotlin 文件传输的 decode 现在会拒收非法高位帧；
  这是纯收紧（合法帧不变），但两端必须同版本发布——只有一端升级不影响合法帧互通，
  对高位帧则两端都拒，不会出现"一端收、一端收成另一个数"。
