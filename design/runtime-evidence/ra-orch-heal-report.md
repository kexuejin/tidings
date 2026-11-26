# ra-orch 批次2单元：HealReport.bannerOf 迁 Rust 的真实读数与边界

> worktree `refactor/ra-orch`。批次2第 3 个单元。结论：**diff 201/201 + gate 13/13；JVM 真调 9 条；iOS 模拟器 2 条；cargo test 100/0。**

## 迁移形状

| 项 | 口径 |
|---|---|
| 源 | `orchestration/.../HealReport.kt` 的 `object.bannerOf(rounds: List<String>, maxRounds: Int): String?` |
| 降维 | **无需降维**：bridge 原生支持 `List<String>` → `Vec<String>`（`List<String> 可试`成功），返回 `String?` → `Option<String>` |
| 最小副本 | `/private/tmp/ra-heal-report/`：`HealReportCopy.kt`（提顶层）+ 生产 object 原文（改名避免冲突，供 gate 计源行） |
| 保序语义 | `LinkedHashMap<String,Int>` + `putIfAbsent` 用 `Vec<(String, usize)>` 线性查重复刻：插入序保留、首次轮次胜出；em dash ` — ` 与 `round N: ` / `; ` 拼装逐字一致 |
| 空白谓词 | `trim()` 用 Kotlin `Char.isWhitespace` JVM 口径（与前面几个 port 同款） |

## 真实读数

```
analyze  → readiness=91, status=ready, exports=1, bridgeable=1
bridge   → crate heal-report，export bannerOf(List<String>, Int) → String?
record   → 201 cases（0 threw）：16 条 curated（HealReportTest 全部输入 + 空白/重复/内嵌换行/emoji 边界）
           + 工具生成边界
build    → libheal_report.dylib
diff     → 201/201 cases match
gate     → 13/13 全 pass（size 41/24=1.7x，落位加 C ABI 后 85/24=3.5x）
```

- 落位 `crates/heal-report/`，workspace 化 + `staticlib` + members；新位置 gate 13/13。
- JVM：`RelayNative_healReportBannerOf` 直调 `port::banner_of`。**遇到并修掉一个真实接线坑**：
  Kotlin `external fun` 若声明 `List<String>`，JNI 收到的是 `java.util.List` 对象而不是 `jobjectArray`，
  `get_array_length` 得 0 ⇒ 横幅恒为 null。改成 external 签名 `Array<String>`，公开转发函数里
  `rounds.toTypedArray()`，JNI glue 用 `GetObjectArrayElement` + `JString::from` 逐项取。
  `HealReportRustBridgeTest` 9 条输入取自 `HealReportTest`，修后 `nativeCalls=9 / nativeErrors=0 / fallbackCalls=0`。
- iOS：`heal_report_banner_of_c` 的 `List<String>` 用 **JSON 数组字符串**跨 C 边界（避免内嵌 `\n` 歧义），
  Rust 侧 `serde_json::from_str::<Vec<String>>` 还原；返回 out-buffer + `heal_report_free`。
  `.def` package `com.kapp.tenon.rust.healreport`，rustCrates 11→12；两 target 编译成功：
  模拟器 `.a` = 19,935,080 字节（sha256 `2461d62d8ef364010fdd9c777d3e17f0728deed410d871806ddcad320ec0bf5c`），
  设备 `.a` = 19,967,240 字节（sha256 `02bd19a71657584cb363053b638d53c9588be1d7f3596584ec29e56eaab2c853`）；
  `iosSimulatorArm64Test` 累计 **30 条**（新增 2 条）全绿，两个 C 符号在 `test.kexe` 可见。
- 门禁：`cargo test --workspace` 100/0；`orchestration:test` 全量绿；7 项门禁 BUILD SUCCESSFUL；`unused-imports` OK。

> 记录口径修正：`record` 默认只生成边界用例；本单元的 curated 输入已通过
> `rust-anything record <crate> --inputs <crate>/inputs.jsonl` 真正并入 cases.jsonl，
> 上面的数字是并入后的读数（重录后 diff/gate 仍全绿）。

## 诚实边界

1. **iOS 只验模拟器**，设备 `.a` 只编译未真机执行。
2. **未改生产调用点**：`DesktopWorkerOrchestrator` 里 `HealReport.bannerOf` 仍指向 Kotlin，
   接生产调用点留待「最后统一接入」；native 缺失时回退保持原行为。
3. **`List<String>` 的两种跨界编码不同**：JVM 走 `Array<String>`（JNI 真数组），iOS 走 JSON 数组字符串
   （C 没有 List）。两条路径都由同一份 `port::banner_of` 做判定，只在前置编组不同；对拍输入含内嵌换行
   （`a\nb`），验证了 JSON 路径不丢内容。
4. **手写保序去重**：`Vec<(String, usize)>` 线性查重在轮数很多时是 O(n²)，但生产 `maxHealRounds=3`，
   录制语料最大 10 轮；超过此规模的性能未测（语义正确，不是性能替代）。
5. `lowercase` 不涉及本函数；空白谓词只影响 `trim()`，已用 NBSP / U+3000 curated 边界钉住。
