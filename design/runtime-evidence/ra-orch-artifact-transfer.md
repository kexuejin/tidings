# ra-orch 批次3单元：ArtifactTransfer.validateArtifactRelativePath 迁 Rust（sealed→String?）的真实读数与边界

> worktree `refactor/ra-orch`。批次3第 1 个单元。结论：**diff 245/245 + gate 13/13；JVM 真调 15 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../ArtifactTransfer.kt` 的 `object.validateArtifactRelativePath(relativePath: String): AuthorizationResult` |
| 降维 | sealed `AuthorizationResult { Allowed, Denied(reason) }` → `String?`：**null=Allowed / 非 null=Denied 的原因串**（原因串本身是行为的一部分，逐字保留） |
| 最小副本 | `/private/tmp/ra-artifact-transfer/`：`ArtifactTransferCopy.kt` 提顶层 + String? 返回；生产 reference 文件因引用了副本里的 private 常量导致 kotlinc 解析失败，已删除（gate 源行 27，budget 131，port+C ABI 97 行过关） |
| 判定顺序 | blank → 超长(UTF-16 长度) → 绝对路径 → `:` → 空段 → `..` → 控制字符；拒绝原因串带原路径，逐字一致 |
| 未迁 | 同 object 的 `authorizePull` 依赖 `GroupMeta` / `ConvId`（跨模块结构），不在本次纯字符串判据范围 |

## 真实读数

```
analyze  → readiness=90, status=caution, exports=2, bridgeable=1
           （多出的 bridgeable=0 项是 gate 计源行的生产 reference 函数，record 前删除；
           目标函数 bridgeable=1）
bridge   → crate artifact-transfer，export validateArtifactRelativePath(String) → String?
record   → 245 cases（0 threw）= 工具生成边界 + --inputs 并入的 34 条 curated
           （ArtifactTransferSecurityTest 的全部 12 条路径 + 超长 512/513 + 控制字符 + NBSP/U+3000 + `..` 变体）
build    → libartifact_transfer.dylib
diff     → 245/245 cases match
gate     → 13/13 全 pass（size 59/27=2.2x，落位加 C ABI 后 97/27=3.6x）
```

- 落位 `crates/artifact-transfer/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- **记录口径的真实教训**：`rust-anything record` 默认**不读** `inputs.jsonl`，必须显式 `--inputs`。
  第一次只录了工具生成的 211 条，JVM 对拍立刻抓到 `"x"*513` 的拒绝原因串差异
  （Rust 多了一个空格：`(> 512)` vs 生产 `(>512)`）—— 说明 curated 边界确实测到了东西。
  修正 port 后用 `--inputs` 重录 245 条，diff 245/245 + gate 13/13。
- JVM：`RelayNative_artifactTransferValidate` 直调 `port::validate_artifact_relative_path`；
  `RelayRustBridge` 回退把 sealed 结果映射为 String?（Allowed→null / Denied→reason）。
  `ArtifactTransferRustBridgeTest` 15 条输入取自 `ArtifactTransferSecurityTest`，
  `nativeCalls=15 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`artifact_transfer_validate_c`（null=Allowed / 非 null=原因串 out-buffer）+ `artifact_transfer_free`，
  `.def` package `com.kapp.tenon.rust.artifacttransfer`，rustCrates 13→14；两 target 编译成功；
  `iosSimulatorArm64Test` 累计 **34 条**（新增 2 条）全绿，C 符号在 `test.kexe` 可见。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`authorizePull` 仍调 Kotlin 的 `validateArtifactRelativePath`；接生产调用点留待
   「最后统一接入」；native 缺失时回退保持原行为。
3. **sealed→String? 丢了类型但没丢原因**：消费方若原先靠 `is Denied` 分支判断，迁移后要看 `!= null`；
   本步只验证判据本身，没有改任何消费方（承接第 2 条）。
4. **Kotlin `String.length` 是 UTF-16 code units**，Rust 侧用 `encode_utf16().count()` 对齐；
   512 边界用 511/512/513 三条 curated 输入钉住。
5. **只迁路径校验，不迁授权门**：`authorizePull` 的成员/会话判定依赖跨模块结构，是更大的单元；
   没有为了「全迁」而硬造降维方案。
