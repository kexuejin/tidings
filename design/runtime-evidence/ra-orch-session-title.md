# rust-anything 迁移 orchestration 第 1 单元：sessionTitleFor（2026-11-21）

> 按 rust-anything-kmp-migration skill 的正规流程迁移 Kotlin → Rust。这是 orchestration 模块
> 迁 Rust 的第一个 leaf 单元。用户明确："kotlin 转 rust、用 rust everything 做"——
> 之前跑偏的"进程外引擎+Kotlin桥"架构已全部 revert（见主线 revert 提交），回到本流程。

## 1. 单元选择

- 源：`orchestration/.../ChatCopyFormatter.kt` 的 `sessionTitleFor(prompt: String): String?`
- 选它原因：纯 top-level 函数、返回基本类型（String?）、无 Kotlin 自定义类型（rust-anything bridge 要求导出签名只用基本类型——WorkspaceDenial 因返回 enum、DispatchDriverKey 因参数复杂都被 bridge 拒绝）
- 副本：只把该函数抽到 `/private/tmp/ra-workspace-denial/src/.../SessionTitle.kt`，改 public（bridge 要求）——**只改 visibility，行为不变**

## 2. rust-anything 流程真实读数

```
analyze . --lang kotlin → units 1 / ready 1 / parse_errors 0 / readiness 98 / exports 1
bridge <root> <unit>    → 生成 crate 骨架（src/port.rs + JNI 绑定 + cases 支持）
record <crate>          → Recorded 223 cases (0 threw)；自动加 Regex traps
                          (non-ASCII \w, \b, case folding) added for sessionTitleFor
写 src/port.rs          → 逐行翻译 Kotlin：首个非空行 trim → 剥行首 @token → ifBlank 回落 → take(80)
build <crate>           → Built libsession_title.dylib
diff <crate>            → 223/223 cases match
gate <crate>            → 13/13 pass（fmt/clippy/cargo test/unsafe/lockfile/ported/size/
                          errors/panics/build/api/behavior 全 pass）
```

产物已搬到 `crates/session-title/`（排除 target/.rust-anything 临时），加入 workspace。
在 workspace 环境重跑 diff（223/223）+ build + gate（13/13）仍全绿（edition 从 2024 改成 workspace 的 2021 后）。

## 3. gate 修过的两个失败（诚实记录）

- 首次 gate FAIL fmt → `cargo fmt` 修
- 首次 gate FAIL cargo test（doctest）→ port.rs 注释里的 ```kotlin 代码块被 Rust 当 doctest 跑，
  改成普通缩进而非代码围栏——**不是放宽判据，是修注释形状**
- 搬到 workspace 后 fmt 又 FAIL → cargo fmt 修（workspace 继承 edition 后格式检查差异）

## 4. 单一源与调用侧（诚实边界）

- **Kotlin 原函数仍保留**：本单元是 rust-anything 迁移的"可判定证据"落地，调用侧切到 Rust（JNI）在后续单元批量做——
  现在 crate 是独立的 rlib/cdylib + JNI 绑定，但没有 host 调用它
- **cases.jsonl 是行为真源**：223 条录制用例（含工具自动加的 Regex traps）随 crate 入库，
  任何人可重跑 diff 验证"Rust == Kotlin"
- **副本仓只改 visibility**：SessionTitle.kt 副本把函数改 public 仅为 bridge 识别，行为与生产源码逐字一致
- License：源码 GPL-3.0-only，crate 继承 workspace license

## 5. 可复制形态（用户交付纪律）

这套流程是共享机制，不是一次性：
- 每个纯函数 leaf 单元：analyze → bridge → record → port.rs → diff → gate（13 项）
- 单元产物固定结构：crates/<name>/{src/port.rs, cases.jsonl, rust-anything.json, java/ 绑定}
- 下一单元直接复用同一流程——orchestration 剩余 top-level 纯函数（DispatchDriverKey 等）按此批迁
- 工具限制（2.1.0）：bridge 要求导出签名只用基本类型（enum/自定义类不行），object/suspend 不可迁——
  skill 已有记录，选单元时先按此过滤
