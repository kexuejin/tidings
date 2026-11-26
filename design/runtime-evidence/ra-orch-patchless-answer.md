# ra-orch 批次2单元：PatchlessAnswer.verdictOf 迁 Rust（enum→Int）的真实读数与边界

> worktree `refactor/ra-orch`。批次2第 1 个单元。结论：**diff 209/209 + gate 13/13；JVM 真调 15 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../PatchlessAnswer.kt` 的 `object PatchlessAnswer.verdictOf(status, saidSomething, patchlessRoundsSoFar, canNudge): Verdict` |
| 降维 | `enum class Verdict { Nudge, Answered }` **声明序** Nudge=0 / Answered=1。Kotlin 侧只在 `RelayRustBridge.verdictAsInt` 一处映射，Rust port 直接返回 0/1 |
| 最小副本 | `/private/tmp/ra-patchless-answer/`：`PatchlessAnswerCopy.kt`（verdictOf 提顶层 + Int 返回）+ `PatchlessAnswerProduction.kt`（生产 object 原文供 gate 计源行） |
| 未迁 | 同文件的 `dedupeRepeatedSpeech` 已在既有批次迁移过，本次不重复；`object` 其余部分无纯判据 |

## 真实读数

```
analyze  → readiness=99, status=ready, exports=1, bridgeable=1
bridge   → crate patchless-answer，export verdictOf(String, Boolean, Int, Boolean) → Int
record   → 209 cases（0 threw），含 PatchlessAnswerTest 的 15 条输入 + 工具生成边界
build    → libpatchless_answer.dylib
diff     → 209/209 cases match
gate     → 13/13 全 pass（size 20/30=0.7x，落位加 C ABI 后 48/30=1.6x）
```

- 落位 `crates/patchless-answer/`，workspace 化 + `staticlib` + members；新位置重跑 gate 仍 13/13。
- JVM：`tenon-jni` 导出 `RelayNative_patchlessAnswerVerdictOf`（四标量直传），`RelayRustBridge`
  加转发 + 回退（`verdictAsInt` 单点映射）；`PatchlessAnswerRustBridgeTest` 15 条取自
  `PatchlessAnswerTest`，`nativeCalls=15 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`src/c_abi.rs` 的 `patchless_answer_verdict_of_c`（0/1/-1 哨兵），`.def` package
  `com.kapp.tenon.rust.patchlessanswer`，rustCrates 9→10；两 target 编译成功：
  模拟器 `.a` = 19,945,784 字节（sha256 `f0fdf0f5156950b37f41a9c92ca69a82f32d05786bc24fc53d6c2d472ad47e14`），
  设备 `.a` = 19,978,024 字节（sha256 `55393a575face32389f94b4d83df6fa734e1eaafd7fb59e42a9e2fa4b9f07e0b`）；
  `iosSimulatorArm64Test` 累计 **26 条**（新增 2 条）全绿，C 符号在 `test.kexe` 可见。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

> 记录口径修正：`record` 默认只生成边界用例；本单元的 curated 输入已通过
> `rust-anything record <crate> --inputs <crate>/inputs.jsonl` 真正并入 cases.jsonl，
> 上面的数字是并入后的读数（重录后 diff/gate 仍全绿）。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`DesktopWorkerOrchestrator` 里 `PatchlessAnswer.verdictOf` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。
3. **enum 映射只有一处**：Kotlin 的 `verdictAsInt` 与 Rust 常量都按声明序 Nudge=0 / Answered=1；
   若日后往中间插入新枚举值，两处都必须同步 —— 这是 enum→Int 降维的固有约束，已用 15 条对拍钉住当前取值域。
4. **`canNudge` / `patchlessRoundsSoFar` 用 i32 跨界**：JNI 的 `jint` 与 C 的 `int32_t` 对应 Kotlin `Int`，
   Rust port 参数是 `i64`（bridge 的 int 类型），JNI glue 做 `i64::from` 放宽，无溢出风险。
5. 只覆盖录到的 209 条行为；没有对 `status` 的任意字符串做穷举（判据只有一个字面量相等，工具生成的边界已覆盖）。
