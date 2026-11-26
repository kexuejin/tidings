# ra-orch 批次2单元：WorkspaceDenial.workspaceDenialOf 迁 Rust（internal→public + enum→Int）的真实读数与边界

> worktree `refactor/ra-orch`。批次2第 4 个单元（批次2 收官）。结论：**diff 221/221 + gate 13/13；JVM 真调 8 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../WorkspaceDenial.kt`：`internal enum class WorkspaceDenial { NONE, NO_DIRECTORY, DIR_NOT_ALLOWED }` + 顶层 `internal fun workspaceDenialOf(path: String?, allowed: Boolean?)` |
| 降维 | 副本仓里枚举/函数改 public（源码已顶层，无需提顶层）；enum 声明序 NONE=0 / NO_DIRECTORY=1 / DIR_NOT_ALLOWED=2。Kotlin 侧单点 `denialAsInt`，Rust 直接返回 0/1/2 |
| 最小副本 | `/private/tmp/ra-workspace-denial-port/`：`WorkspaceDenialCopy.kt` 单文件（生产 reference 文件因 enum 改名导致 kotlinc 解析错，直接删掉；gate 源行 6、budget 68，port 13 + C ABI 36 = 36 行仍 6.0x 过关） |
| 边界 | 两个 nullable 标量 `String?` / `Boolean?`；`allowed == false` 才拒绝，`null`（老装置未装配白名单）不加严 |

## 真实读数

```
analyze  → readiness=94, status=caution, exports=2, bridgeable=1
           （第 2 个 export 是生产 reference 函数，用了 enum 类型不可桥接，工具明确
            "`workspaceDenialOfProduction` stays in Kotlin"；目标函数 bridgeable=1）
bridge   → crate workspace-denial，export workspaceDenialOf(String?, Boolean?) → Int
record   → 221 cases（0 threw）：10 条 curated（WorkspaceDenialTest 4 条 + null 组合 + 空串）
build    → libworkspace_denial.dylib
diff     → 221/221 cases match
gate     → 13/13 全 pass（size 13/6=2.2x，落位加 C ABI 后 36/6=6.0x）
```

- 落位 `crates/workspace-denial/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- JVM：遇到并修掉两个真实接线坑：
  1. Kotlin `Boolean?` 跨界是**装箱的 `java.lang.Boolean`** 而不是 primitive `jboolean`；
     JNI glue 收 `JObject`，null → `None`，非 null 调 `booleanValue()` 取真值。
  2. `RelayRustBridge` 内的回退调用 `workspaceDenialOf(...)` 会递归解析到成员方法（返回 Int），
     必须写全限定 `com.kapp.tenon.orchestration.workspaceDenialOf(...)` 才是顶层原实现。
  `WorkspaceDenialRustBridgeTest` 8 条输入取自 `WorkspaceDenialTest`，修后
  `nativeCalls=8 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`workspace_denial_of_c`（null path → NO_DIRECTORY；allowed -1=null/0=false/1=true；
  返回 0/1/2，-1=invalid），`.def` package `com.kapp.tenon.rust.workspacedenial`，
  rustCrates 12→13；两 target 编译成功：模拟器 `.a` = 19,878,784 字节
  （sha256 `3a305d82888b0442d2fa709b0086913fdaa90693493fd5dcce70b1d359d82995`），
  设备 `.a` = 19,911,040 字节
  （sha256 `33c126bb7d7769b32b1c42c1bbf04fe563e8aef6d82eb3231fcaa5ae7dc44392`）；
  `iosSimulatorArm64Test` 累计 **32 条**（新增 2 条）全绿。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

> 记录口径修正：`record` 默认只生成边界用例；本单元的 curated 输入已通过
> `rust-anything record <crate> --inputs <crate>/inputs.jsonl` 真正并入 cases.jsonl，
> 上面的数字是并入后的读数（重录后 diff/gate 仍全绿）。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`DesktopWorkerOrchestrator` 里 `workspaceDenialOf` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。生产源码的 `internal` 也没改 ——
   「改 public」只发生在最小副本仓（满足 bridge 可见性要求），不触碰生产可见性。
3. **enum→Int 声明序单点映射**：Kotlin `denialAsInt` 与 Rust 常量都按 NONE=0 / NO_DIRECTORY=1 /
   DIR_NOT_ALLOWED=2；插入新枚举值必须同步两处，8 条对拍钉住当前取值域。
4. **analyze 是 caution 而非 ready**：多出来的 bridgeable=0 项是那个只为 gate 计源行而存在的生产 reference
   函数，已在 record 前删除；留下来的 `workspaceDenialOf` 是 ready/bridgeable=1，221 条 diff 全过。
5. `allowed=null` 语义是「老装置未装配白名单，按路径本身判」——Rust 与 Kotlin 都返回 NONE
   （路径存在时），已用 `("/tmp/repo", null)` 与 `("", null)` 两条对拍钉住。
