# ra-orch 批次2单元：AutoMergeRiskClassifier.classify 迁 Rust（enum→Bool）的真实读数与边界

> worktree `refactor/ra-orch`。批次2第 2 个单元。结论：**diff 256/256 + gate 13/13；JVM 真调 12 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../AutoMergeRiskClassifier.kt` 的 `object.classify(patchText: String?): Verdict` |
| 降维 | `enum class Verdict { LOW, HIGH }` → `Boolean`：**true=LOW（可自动合流）/ false=HIGH（fail-closed 交机主）**。Kotlin 桥侧单点比较 `== Verdict.LOW`，Rust port 直接返回 bool |
| 最小副本 | `/private/tmp/ra-auto-merge-risk/`：`AutoMergeRiskClassifierCopy.kt`（提顶层 + Bool 返回）+ 生产 object 原文（改名避免冲突，供 gate 计源行） |
| 解析逐字复刻 | `^diff --git a/(.+) b/(.+)$` 用 `strip_prefix + rfind(" b/")` 复刻 group2（贪婪 group1⇒取最后一个分隔符）；`lineSequence()` 拆 \n / \r\n / \r 且不产尾随空行；`trim`/`lowercase`/`replace('\\','/')` 按 Kotlin 口径 |

## 真实读数

```
analyze  → readiness=94, status=ready, exports=1, bridgeable=1
bridge   → crate auto-merge-risk，export classify(String?) → Boolean
record   → 256 cases（0 threw）：45 条 curated（SelfIterationTest 的全部输入 +
           14 个高危 marker + 15 个低危 marker + \r/\r\n + 贪婪路径 + 边界）+ 工具生成边界
build    → libauto_merge_risk.dylib
diff     → 256/256 cases match
gate     → 13/13 全 pass（size 140/87=1.6x，落位加 C ABI 后 158/87=1.8x）
```

- 落位 `crates/auto-merge-risk/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- JVM：`RelayNative_autoMergeRiskClassify` 直调 `port::classify`；`RelayRustBridge` 转发 +
  回退（回退比较 `== Verdict.LOW`）；`AutoMergeRiskRustBridgeTest` 12 条输入取自
  `SelfIterationTest`，`nativeCalls=12 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`auto_merge_risk_classify_c`（1=LOW / 0=HIGH / -1=invalid；null 指针按 Kotlin null 判 HIGH），
  `.def` package `com.kapp.tenon.rust.automergerisk`，rustCrates 10→11；两 target 编译成功：
  模拟器 `.a` = 19,903,448 字节（sha256 `06a8693e8880720ca5f6c9938e160830d5899719c4f1c0bae4c18dfb508f8db8`），
  设备 `.a` = 19,935,576 字节（sha256 `fafed2561932e773a372c85198dd2a0a835033e02b0594fe4712be0b235f57fe`）；
  `iosSimulatorArm64Test` 累计 **28 条**（新增 2 条）全绿，C 符号在 `test.kexe` 可见。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

> 记录口径修正：`record` 默认只生成边界用例；本单元的 curated 输入已通过
> `rust-anything record <crate> --inputs <crate>/inputs.jsonl` 真正并入 cases.jsonl，
> 上面的数字是并入后的读数（重录后 diff/gate 仍全绿）。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`AutoMergeGate` 里 `AutoMergeRiskClassifier.classify` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。
3. **enum→Bool 语义固定为 true=LOW**：这是「低危可自动合流」的肯定式映射；若消费方改写成
   `Verdict.HIGH` 语义，Kotlin 桥侧与 Rust port 都要改 —— 已用 12 条对拍钉住当前口径。
4. **diff 解析是手写复刻而非正则库**：贪婪 group1 用 `rfind(" b/")`、行拆分手写以匹配 Kotlin
   `lineSequence()`；256 条语料（含 \r/\r\n、带空格路径、两个 ` b/` 的贪婪例）全部匹配，
   但极端畸形 diff（如路径含 ` b/` 字面量且分组语义与 rfind 不符）理论上仍是边界 —— 属于
   「只覆盖录到的行为」的固有边界，diff 能捕获的是已录的 256 条。
5. **`lowercase()` 用 Rust `to_lowercase()`**：与 Kotlin `simple mapping` 在特殊 Unicode 上可能不同，
   录制语料未触发；marker 匹配只对 ASCII 路径词敏感，不受此影响。
