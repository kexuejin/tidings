# 阶段 B 第一步：CognitiveFlow.classify 迁 Rust 并接入宿主 —— 真实读数与边界

> 验证目标（设计 `CORE-REDUCER-DESIGN` §6 阶段 B）：证明「reducer 能调用已迁 Rust 的判据函数」
> 这条组合路径可行。本步只做分诊判据本身及「crate 可被调用」的验证，**不改 ticket-reducer 的决策逻辑**。
> 设计文档在 `docs/plans/`（工作材料、被 `.gitignore` 排除，未入库），本文只入库读数。

## 基线与范围

- 工作树：`refactor/ra-orch`；开工 HEAD `4ab5a6e0`（含阶段 A 三分支 reducer spike 与其证据）。
- 任务书称「基于主线 `033f2b13`」；实测 `git merge-base --is-ancestor 033f2b13 HEAD` 为否，
  共同祖先是 `626e1650`，`033f2b13` 在兄弟分支上（与本仓阶段 A 证据记录的同型偏差）。
  本文按真实 HEAD 记录，不冒称基线。
- 提交：crate 落位 `22b3a91f`；JNI + 宿主对拍 `74984a92`；iOS C ABI `ec9088c9`。
- 阶段 A 证据 §1 明说它只做 abort / steer / new 三分支，CognitiveFlow 讨论分诊（分支 5）
  **不在其中**。本步验证了 crate 可被 JNI / cinterop 真调；把它并入 `decide_json` 是后续步骤。

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `CognitiveFlow.kt` 的 `object CognitiveFlow.classify(text: String): Intent` |
| 最小副本 | `/private/tmp/ra-cognitive-flow/`：提顶层 `fun classifyJson(text: String): Int`，只放 `classify` 用到的词表（`HARD_DISPATCH` / `SOFT_DISPATCH` / `INQUIRY`）与 `containsAny` |
| enum→Int 约定 | `enum class Intent { Discuss, Deliver }` 的**声明序**：`Discuss=0` / `Deliver=1`。Kotlin 侧只在 `RelayRustBridge.intentAsInt` 一处映射；Rust port 直接返回 0/1 |
| 词表来源 | 生产 `CognitiveFlow.kt` 的 `\uXXXX` 逐字解码成 UTF-8 常量；Rust 侧没有另造词表 |
| 未迁部分 | `readOnlyPrompt` / `allowsTool` / `MAX_AGENT_TURNS` 未迁；仓库中**没有** `classifyWithTrace`（全树 grep 无命中），无「若有」可迁 |
| 空白谓词 | Rust 复刻 Java `Character.isWhitespace`（排除 NBSP/U+00A0、U+2007、U+202F、U+0085），与阶段 A reducer port 同口径；`lowercase()` 用 Rust `to_lowercase()` 对齐 Kotlin 的 locale 无关小写 |

## 真实读数

### 1. rust-anything 完整闭环（最小副本，commit `22b3a91f`）

```
analyze  → readiness=98, status=ready, exports=1, bridgeable=1, start_here=src/main/kotlin/com/kapp/tenon/domain/
bridge   → crate cognitive-flow（Ffi/JNI），exports classifyJson
record   → 124 cases（0 threw）：53 条人工 curated（逐字取自 CognitiveFlowTest 的
           classify 输入 + lowercase/硬软优先/词尾空格/unicode 空白等边界）+ 工具生成边界
build    → libcognitive_flow.dylib
diff     → 124/124 cases match
gate     → 13 项全 pass：fmt / clippy / cargo test / unsafe / lockfile / ported /
           size / errors / panics / build / api / behavior
```

落位 `crates/cognitive-flow/`（`version.workspace=true` / `edition.workspace=true`，挂进
`crates/Cargo.toml` members；排除 `target/` 与 `.rust-anything/`）后重跑：
`diff 124/124` + `gate 13/13 全 pass`。加入 C ABI 后再复跑仍 `124/124` + `13/13`
（`size` 从 1.6x 变 1.9x）。Cargo.lock 只多一条 workspace 成员记录。

### 2. JVM 宿主对拍（commit `74984a92`）

- `tenon-jni` 导出
  `Java_com_kapp_tenon_orchestration_RelayNative_cognitiveFlowClassify`，直调
  `cognitive_flow::port::classify_json`，不经 JSON 数组编组；
  `nm -gU libtenon_jni.dylib` 可见该符号（同库还带工具自带的
  `Java_rustanything_CognitiveFlowNative_call` / `..._n_1classifyJson`）。
- `RelayRustBridge.cognitiveFlowClassify` 沿用「native 优先 + 静默回退」；native 不可用
  时回退生产 `CognitiveFlow.classify`，结论不变。
- `CognitiveFlowRustBridgeTest` 的 25 条输入逐字取自 `CognitiveFlowTest` 的 classify 断言，
  期望值也取自其 deliver/discuss 判定（13 条 Deliver / 12 条 Discuss）：

```
tests="2" skipped="0" failures="0" errors="0"
[COGNITIVE-NATIVE] stats={nativeCalls=25, nativeErrors=0, fallbackCalls=0} cases=25
```

回退用例另断言 `fallbackCalls=25` / `nativeCalls=0`。`nativeCalls` 只在 native lambda
正常返回后自增，`nativeErrors=0` 且 `fallbackCalls=0` ⇒ 25 条都真过了 JNI。
门禁 `cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` /
`commonJvmApiGate` / `envDependentTestGate` 全绿；`tools/unused-imports.py --check` OK。

### 3. iOS 模拟器真调（commit `ec9088c9`）

- `cognitive-flow` 加 `staticlib` + `src/c_abi.rs` + `src/cinterop/cognitive_flow.h`；
  C ABI 直接调同一个 `port::classify_json`，返回 0/1，null / 非法 UTF-8 / panic 返回 `-1`
  哨兵（不在合法取值域内）；`catch_unwind` 挡 panic 跨越 C 边界。
- `:rust-interop` 的 `rustCrates` 单一真源从 6 扩到 7，`.def` 用独立 package
  `com.kapp.tenon.rust.cognitiveflow`；7 个 `.a` 全部注册为 link 任务输入。
- `cargo build -p cognitive-flow --release --target aarch64-apple-ios-sim` 与
  `--target aarch64-apple-ios` 均成功（EXIT=0）。模拟器
  `libcognitive_flow.a` = 19,951,976 字节，
  sha256 `ccd4a6dcd16b4716b2e2e4115245bb4edb73fdcb2899742d319adf41529f4f0e`；
  两 target 的 `nm -gU` 都可见 `_cognitive_flow_classify_c`。
- 链接后的 `test.kexe` 也可见 `_cognitive_flow_classify_c`：
  `iosSimulatorArm64Test` tests=20 / skipped=0 / failures=0 / errors=0
  （新增 `CognitiveFlowIosCinteropTest` 3 条，旧 17 条无回归）。
  3 条覆盖：硬指令（含中文/英文/阶段语法/问句不覆盖）、问句与闲聊判聊、
  unicode 空白 + ASCII 大写 + `fix ` 词尾空格边界。
- 门禁复跑全绿，`unused-imports` OK。Apple `nm` 对 Rust 1.100 的 LLVM bitcode
  属性有若干 `Unknown attribute kind` 告警，但目标符号可见、链接与测试均成功。

## 诚实边界（未验到 / 有意不做）

1. **只迁 `classify`，不迁同 object 的其他成员**：`readOnlyPrompt` / `allowsTool` /
   `MAX_AGENT_TURNS` 仍在 Kotlin。仓库里没有 `classifyWithTrace`，不存在「只迁 classify
   而漏迁 trace 版」的问题。
2. **分支 5 没有并入 reducer**。`ticket-reducer` 的 `decide_json` 仍是阶段 A 的三分支
   （abort / steer / new），本次没有改它的任何决策字节；本步证明的是「crate 已可被宿主真调」，
   不是「reducer 已经调用它」。生产 `DesktopWorkerOrchestrator` 的两个分诊调用点
   也仍走 Kotlin `CognitiveFlow.classify`（未切换）。
3. **词表存在两份**：生产 Kotlin 常量与 Rust port 常量。行为一致性目前靠 124 条录制
   用例的对拍守住；将来若生产词表增改而对拍输入集没覆盖到，没有独立门禁能自动发现。
4. **enum→Int 映射是手工约定**：Kotlin `intentAsInt` 与 Rust 返回 0/1 各写一份，
   没有独立量具检查声明序；25 条 JVM 对拍是当前唯一守卫。
5. **录制覆盖不是模糊测试**：124 条（curated + 工具生成）覆盖了词表三档优先序、
   大小写、unicode 空白、空串；rust-anything 只能发现「录到的行为」里的偏差。
   Kotlin `lowercase()` 与 Rust `to_lowercase()` 在录到的输入上一致，未证明所有 Unicode
   大小写语境都一致（本词表不含受 context-sensitive 映射影响的字符）。
6. **native 执行环境**：JVM 只在 macOS arm64 `libtenon_jni.dylib` 上验过（Android `.so`
   未构建/未跑）；iOS 只在 `iosSimulatorArm64Test` 上跑过，设备 target 只编译未执行，
   `:iosApp` 生产调用点未接这个符号。
7. **JNI 用例需要显式路径**：未传 `tenon.rust.lib` / `TENON_RUST_LIB` 时，native 用例
   如实打印「没验到」并返回，不冒充通过；回退用例仍会跑 Kotlin 原实现。
8. **C ABI 的错误哨兵 `-1` 只在 C 侧契约里**：cinterop 测试只覆盖合法输入，没有构造
   null / 非法 UTF-8 的反向用例（Kotlin/Native 传 String 时不会产出这两种输入）。

## 结论

阶段 B 第一步的组合路径成立：CognitiveFlow 的分诊判据经 rust-anything 提顶层 + enum→Int
降维后能过 124/124 + gate 13/13；JVM 侧 25 条现有测试输入真调 JNI 与 Kotlin 逐条一致；
iOS 侧 3 条 cinterop 真调到同一个 Rust port。设计 §7 之前未决的「reducer 能否调用已迁
Rust 判据」由本步的 JNI/cinterop 真调读数回答：**判据 crate 可被调用**；把它接进
`decide_json` 的分支 5 与该分支的 effect 执行仍属后续步骤。
