# truncateTableText → Rust：有状态层 core 纯函数迁移（第一单元）

## 结论

`TransferManager.truncateTableText` 是判据 2/3 方向（core 逻辑 Kotlin→Rust）迁的第一个单元。
rust-anything 闭环在最小干净副本仓里跑通：analyze ready → 录制 235 条 → 对拍 235/235 → gate 全绿；
随后把同一份 Rust 逻辑落成生产 crate `truncate-table-text`，经 JNI → `CryptoRustBridge`
→ `TransferTableTextSupport.decide` 接入原生产调用点，缺 native 或 verdict 分歧一律 fail-closed 回 Kotlin。

只迁这一个单元；`resolveAfterAcceptGrace`（suspend）与 `nextTransferSpeed`（带 data class）
本轮不动。

## 1. analyze（最小干净副本仓）

工具环境：`rustc 1.100.0`（要求 ≥1.97）、`kotlinc 2.4.21`、`rust-anything 2.1.0`、
`JAVA_OPTS=-Xmx6g -Xms512m`、`CARGO_TARGET_DIR` 指向系统临时盘（源码盘仅 2.2Gi 空闲）。
副本仓在 `/private/tmp/truncate-table-text-probe/`（用 `/private/tmp` 而非 `/tmp`），
只放 `TruncateTableText.kt` + 最小 Gradle 标记，常量改成字面值并标注来源。

```
SUMMARY: packages 1 / source_files 1 / loc 21 / units 1 / ready 1 / parse_errors 0
UNIT: core/src/main/kotlin/com/kapp/tenon/core/transport/  readiness 92  status ready
      bridge jni  exports 1  bridgeable 1  notes "Leaf: imports no other unit."
```

两个必须记录的形状限制（都实测过）：

1. 生产函数返回 `Pair<String?, Boolean?>`，工具的 Kotlin 方言**没有 tuple**
   （源码报 `uses 'Pair', no tuple in the dialect`），改成自定义 data class 也不行
   （`uses the class 'TruncateResult'`）。解法：副本仓保留生产函数原样，另加一个
   **无损载体** `truncateTableTextWire(text: String?): List<String?>` → `[text, truncated?.toString()]`；
   两个字段的 null/非 null 状态都保留。
2. 把函数标成 `internal` 时 analyze 的 `exports=0`，bridge 直接拒绝。副本仓里改为 public
   才能录制；生产仓仍保持 `internal`。

## 2. record（原 Kotlin 真跑）

```
rust-anything record rust/truncate-table-text-rs --count 200
  -> Recorded 211 cases (0 threw)
```

自动生成用例的**截断分支覆盖为 0**（最长输入 37 字节，limit 是 4096）。
因此按 skill 要求补 `--inputs` 自定义边界 24 条：null/空/纯 ASCII/limit-1/恰好 limit/
limit+1/超长 ASCII；2 字节（é）、3 字节（中）、4 字节（emoji）各自的起始字节/续字节边界；
CJK+ASCII 混合、组合字符、长多字节序列。

```
rust-anything record rust/truncate-table-text-rs --count 200 \
  --inputs rust/truncate-table-text-rs/inputs-boundary.jsonl
  -> Recorded 235 cases (0 threw)   -- 211 生成 + 24 自定义
  -> truncated 分支 15 条
```

录制器对 lone surrogate 的 JSON 写法（`\ud800` 报 "unexpected end of hex escape"，
`{"$utf16":[...]}` 被静默丢弃）不支持，这 3 条没有期望值，**不冒充覆盖**。

## 3. port → build → diff

Rust 生产形状函数：

```rust
pub fn truncate_table_text(text: Option<&str>) -> (Option<String>, Option<bool>)
```

逐字节对齐 Kotlin：`encodeToByteArray()` ↔ `str::as_bytes()`；
`bytes[end] and 0xC0 == 0x80` 回退到 UTF-8 起始字节 ↔ `bytes[end] & 0xC0 == 0x80`；
`decodeToString(0, end)` 的非法序列替换 ↔ `String::from_utf8_lossy`。
超长保证 `bytes[limit]` 在界内；`end` 是 decode 的**排他**上界。

```
rust-anything build /private/tmp/.../rust/truncate-table-text-rs  -> Built ...dylib
rust-anything diff  /private/tmp/.../rust/truncate-table-text-rs  -> 235/235 cases match
```

（第一次用相对 crate 路径报 `manifest path ... does not exist`，改用绝对路径即过——
正是 skill 的 `/tmp` 路径解析坑。）

## 4. gate

```
rust-anything gate <probe crate> --json  -> "passed": true
```

工具实际发出 **12 个 check，全部 pass**（任务文字说 13 项，但其列举的名字也是 12 个；
如实按工具读数记录，不虚构第 13 项）：

fmt formatted · clippy no warnings · cargo test passed · unsafe 6 uses all annotated ·
lockfile matches · ported no unimplemented/todo · size 58 lines Rust / 15 lines Kotlin (3.9x) ·
error cases none · panics none · build dylib · api exports truncateTableTextWire ·
behavior **235/235 recorded cases match**。

## 5. 接入生产（判据 2/3 的关键）

| 层 | 改动 |
|---|---|
| Rust 纯函数 | 新 crate `crates/truncate-table-text`（零业务依赖，`forbid(unsafe_code)`），同一份逻辑 + 常量 `TABLE_TEXT_LIMIT_BYTES=4096`（标注来源 `FileTransfer.TABLE_TEXT_LIMIT_BYTES`） |
| JNI | `crates/tenon-jni/src/crypto.rs` 新增 `Java_com_kapp_tenon_core_crypto_CryptoNative_truncateTableText`，入参 `(present, UTF-8 bytes)`，出参 wire `N | 0<text> | 1<text>` |
| Kotlin bridge | `CryptoRustBridge.nativeOnlyTruncateTableText(text)`，沿用 `nativeOnly*` 模式：缺库/异常返回 null，绝不在此回退 |
| 跨平台接缝 | commonMain `expect fun installPlatformTransferTableTextVerdict()`；jvmSharedMain 装 JNI verdict，iosMain 装 null hook（本轮 iOS 只走 Kotlin） |
| 生产调用点 | `TransferManager.kt` 报价处改为 `TransferTableTextSupport.decide(tableText, ::truncateTableText)`；Kotlin 原实现完整保留作 fallback 与对拍基准 |
| fail-closed | 双跑：Kotlin 与 Rust 都算；缺 native / JNI 异常 / wire 非法 / verdict 不一致 → 返回 Kotlin 值并记计数；只有逐字节一致才返回 Rust verdict |

这不是「单方面切权威」：Rust 结果只在与 Kotlin 一致时被采信，分歧当场回退并计数；
与仓内 `SessionShadowSupport.decideUtf8` 同形状。

## 6. 对拍门禁与反向验证

- `tools/transport-table-text-parity.py --check`：
  **PASS 235/235 条 Kotlin 录制 golden 与 Rust oracle 逐条一致**；
  常量单一源对拍 Kotlin `TEXT_TCP_LIMIT` / `FileTransfer` 别名 / Rust / manifest **四处**，
  并守生产函数仍含 `0xC0` 回退、仍经 `TransferTableTextSupport.decide` 接 bridge。
- `--self-test`：正向 1 绿 + **7 条反向注入逐条判红**（翻转截断标记 / 改期望正文 / 少录一条 /
  manifest 常量漂移 / Rust 常量漂移 / Kotlin 常量漂移 / 生产函数绕过 bridge），
  缺 oracle 判 **SKIP 而不是 PASS**。
- Gradle 任务 `:transportTableTextParityGate` / `:transportTableTextParityGateSelfTest` 均 BUILD
  SUCCESSFUL；已同步登记到 AGENTS.md §1/§2.1、README、CI 三处（三处同源）。
- 缺 native = SKIP 不是通过：门禁默认 SKIP 并打印「这不是通过」，
  CI 传 `-PtransportTableTextParity.requireArtifact=true` 升 FAIL。
- `tools/verify-tenon-jni-native.py --lib libtenon_jni.dylib`：**12/12 符号命中 PASS**，
  含新增的 `Java_com_kapp_tenon_core_crypto_CryptoNative_truncateTableText`。
- JVM 接线测试 `TransferTableTextBridgeTest`：
  - 配 `tenon.rust.lib` 真跑 JNI：**235/235 一致**，nativeErrors=0；
  - 强制缺 native：235/235 Kotlin 兜底一致，fallbackCalls>0、divergences=0；
  - 反向注入错误 verdict：当场回 Kotlin，divergences=1（钉住 fail-closed 不是假绿）。
- 既有 transport 测试 `TransferOfferTableTextTest` 全绿；
  全量 `:core:jvmTest`（`--max-workers=1`，配 `TENON_LUCIOLA_NATIVE`）BUILD SUCCESSFUL。
  未配 luciola 原生库时另有 10 条 `UnsatisfiedLinkError`，配库后归零——环境依赖，非本次回归。
- 静态门禁 `:cjkLiteralGate :constructionTraceGate :staleCommentRefGate :commonJvmApiGate
  :envDependentTestGate :platformBoundaryGate` 与 `tools/unused-imports.py --check` 全绿。

## 7. 诚实边界

- 工具只覆盖**录到的输入 + 24 条自定义边界**；没有穷尽，也没有真机流量双跑。
- 逐字节语义只对合法 UTF-8 字符串成立：录制器丢弃 lone surrogate，Rust `&str` 本身也不能表示孤立代理项。
- 生产路径是**双跑 + 一致才采信**，不是把 Kotlin 实现删掉的单方面切换；切权威仍需 shadow 快照/真机双跑/人工决策。
- iOS 本轮不接 Rust verdict（native hook 为 null），始终走 Kotlin 原实现。
- `resolveAfterAcceptGrace`（suspend，工具明确不支持）与 `nextTransferSpeed`（带 data class）
  本轮未迁 —— 一个单元过门再开下一个。
- gate 实测为 12 项全 pass（工具版本 2.1.0 的实际 check 数），不写「13/13」冒充。
