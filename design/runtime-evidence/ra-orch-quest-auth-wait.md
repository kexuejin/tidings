# ra-orch 批次3单元：QuestAuthWaitDetector.isAuthWaitLine 迁 Rust 的真实读数与边界

> worktree `refactor/ra-orch`。批次3第 2 个单元。结论：**diff 226/226 + gate 13/13；JVM 真调 11 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../QuestAuthWaitDetector.kt` 的 `object.isAuthWaitLine(line: String): Boolean` |
| 降维 | 无 enum/自定义类型：String → Boolean。只迁检测判据；同 object 的 `decorateError` 依赖 `DriverAuthRemediationUi` 枚举与领域词表，未迁 |
| 最小副本 | `/private/tmp/ra-quest-auth-wait/`：`QuestAuthWaitDetectorCopy.kt` 提顶层 + 四条 PATTERNS 逐字复制 |
| 判据 | `line.lowercase()` 后对四条短语做 `contains`；大小写不敏感来自 lowercasing，不是逐词 equalIgnoreCase |

## 真实读数

```
analyze  → readiness=100, status=ready, exports=1, bridgeable=1
bridge   → crate quest-auth-wait，export isAuthWaitLine(String) → Boolean
record   → 226 cases（0 threw）= 工具生成边界 + --inputs 的 15 条 curated
           （QuestAuthWaitDetectorTest 四条真机输出 + 大小写 + 不误报的普通输出）
build    → libquest_auth_wait.dylib
diff     → 226/226 cases match
gate     → 13/13 全 pass（size 11/11=1.0x，落位加 C ABI 后仍 1.0x 量级）
```

- 落位 `crates/quest-auth-wait/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- JVM：`RelayNative_questAuthWaitIsAuthWaitLine` 直调 port；bridge 转发 + 回退生产检测；
  `QuestAuthWaitRustBridgeTest` 11 条输入取自 `QuestAuthWaitDetectorTest`，
  `nativeCalls=11 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`quest_auth_wait_is_auth_wait_line_c`（1=命中 / 0=不命中 / -1=invalid），
  `.def` package `com.kapp.tenon.rust.questauthwait`，rustCrates 14→15；两 target 编译成功：
  模拟器 `.a` = 19,939,240 字节（sha256 `60ac5e3b37c8432aa0b866bef53ad162c027989384c9fe99bb41357815cf9fa4`），
  设备 `.a` = 19,970,192 字节（sha256 `51fc7512d2feff7403b04021a066b7f913ad330f4ffa837c81f845a923cd73ee`）；
  `iosSimulatorArm64Test` 累计 **36 条**（新增 2 条）全绿。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`DesktopExtension` 里 `QuestAuthWaitDetector.isAuthWaitLine` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。
3. **只迁检测，不迁改写**：`decorateError` 的补救指引拼装（含 `DriverAuthRemediationUi` 的 Run/Set 动词）
   有 enum→String 降维与领域词表依赖，不在本单元「纯判据」范围；没有为凑数硬迁。
4. **`lowercase()` 用 Rust `to_lowercase()`**：226 条语料（含工具生成的 Unicode 边界）全匹配；
   理论上的 full/simple case mapping 差异仍属「只覆盖录到的行为」的固有边界。
5. 词表是「短而准」的四条真机输出，任何扩表都必须同步 Kotlin 与 Rust 两处 —— 本次原样复制，没有另立词表。
