# ra-orch 批次3单元：DiscoveryScanner.fingerprint 迁 Rust 的真实读数与边界

> worktree `refactor/ra-orch`。批次3第 3 个单元（本次迁移收官）。结论：**diff 273/273 + gate 13/13；JVM 真调 13 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../DiscoveryScanner.kt` 的 `object.fingerprint(kind: String, title: String): String` |
| 降维 | 无 enum/自定义类型：String×2 → String。只迁聚类指纹；`scan` 依赖 `DiscoverySuggestion` / `Set<String>` / `newId()`（跨模块结构 + 随机 id），未迁 |
| 最小副本 | `/private/tmp/ra-discovery-scanner/`：`DiscoveryScannerCopy.kt` 提顶层 + 同 object 的阈值常量（供 gate 计源行） |
| **两个不同的空白谓词** | `kind.trim()` 用 Kotlin `Char.isWhitespace` **JVM union**（含 NBSP/U+3000）；`title.replace(Regex("\\s+"),"")` 用 Java `Pattern` 默认 `\\s`（**ASCII 六字符**：空格/\t/\n/\u000B/\f/\r）。源码里是两个不同谓词，Rust 侧刻意写成两个函数，没有合并 |

## 真实读数

```
analyze  → readiness=100, status=ready, exports=1, bridgeable=1
bridge   → crate discovery-scanner，export fingerprint(String, String) → String
record   → 273 cases（0 threw）= 工具生成边界 + --inputs 的 15 条 curated；
           工具额外报告 "Regex traps (non-ASCII \w, \b and case folding) added for: fingerprint"
build    → libdiscovery_scanner.dylib
diff     → 273/273 cases match
gate     → 13/13 全 pass（probe 28/10=2.8x；落位加 C ABI 后 69/10=6.9x）
```

- 落位 `crates/discovery-scanner/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- JVM：`RelayNative_discoveryScannerFingerprint` 直调 port；bridge 转发 + 回退生产；
  `DiscoveryScannerRustBridgeTest` 13 条输入取自 `DiscoveryScannerTest` 并补空白/大小写边界，
  `nativeCalls=13 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`discovery_scanner_fingerprint_c`（两 C 字符串 + out-buffer + free），
  `.def` package `com.kapp.tenon.rust.discoveryscanner`，rustCrates 15→16；两 target 编译成功：
  模拟器 `.a` = 19,942,464 字节（sha256 `bc599c12be405b155ca87e493fa72b414ac07672c60e1342e07274cac2b42f0f`），
  设备 `.a` = 19,974,592 字节（sha256 `da2ca78c4f7b4d1c850d427305456206d4db4bc38e7a0d000462609c0d6b4529`）；
  `iosSimulatorArm64Test` 累计 **38 条**（新增 2 条）全绿。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`DiscoveryScanner.scan` / `SelfIterationPromoter` 里 `fingerprint` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。
3. **只迁指纹，不迁 scan**：`scan` 的聚类、已处理过滤、`newId()` 随机 id 与 `DiscoverySuggestion` 结构依赖
   让纯判据降维成本过高，本次没有硬迁 —— 符合裁决「依赖太重如实跳过」的精神（这里是选择性批次，选择只迁 fingerprint）。
4. **两个空白谓词碰不得**：若有人「顺手统一」成一个谓词，NBSP / U+3000 在 title 上的行为就会变 —— 
   iOS 测试 `nonAsciiWhitespaceSurvivesTheAsciiRegexClass` 与 273 条 diff 共同钉住这一点。
5. **`to_lowercase()` 是 full mapping**：工具加的 case-folding trap cases 全部匹配，但极端 Unicode 仍属
   「只覆盖录到的行为」的固有边界；cluster 身份在本仓是中文/ASCII 卡点标题，未触发差异。
