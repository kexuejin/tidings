# S3 · core/session + persist 迁 Rust（FTS 不变量 + shadow）· 2026-11-20

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/s3-session`，基于含 S0/S8/S-base/S1/S2 的主线 `edb28368`。
> 依据：`FINAL-PLAN §4 S3`、AGENTS §2.3 数据库不变量 / §3 静默丢失清单 /
> §2.7 可复现性、task-16 rev2、lead 的 luciola 版本边界裁决（2026-11-20）。
> 证据口径：文字入库、截图不入库；没验到 ≠ 通过。

## 0. 结论

- 两个 rust-anything 闭环全绿：session clamp 族 **627/627**、persist 字段转义 **428/428**，
  每单元 `gate` **13/13 pass**；1055 条录制用例随 crate 入库重放。
- **FTS 不变量复现并通过**：`MessageFts_docsize` 行数 ≡ `MessageEntity` 行数，跨 insert、
  INSERT OR REPLACE、无关列更新、正文更新都保持 `(2,2)`；反向验证去掉显式 `'delete'`
  补偿后立刻变成 `(2,3)` —— 正是 21 GB 事故的孤儿形状。
- 会话状态词表/转移判定与 Kotlin 单一源逐项对拍；漏一个终态值必红。
- **luciola Rust crate 直链成功**：crates.io 公开 `0.11.0`，零 FFI 调用窄 API
  （`stun::build_binding_request`）实测通过；**仅在 dev-dependencies**，源码守卫反向验证
  "接进生产依赖必须红"。
- shadow 已接 jvmMain 生产路径（`clampGroupText` / `clampDirectText`）：native 配置后
  **424 次 native 调用、差异 0**；注入假 shadow 后台账记 1 条并报出具体差异，生产结果不变。
- fallback 率 **before 1.0（424 次全 fallback）→ after 0.0（424 次 native，0 错误）**。
- 三端编译验证：`compileKotlinIosArm64`、`compileKotlinIosSimulatorArm64`、
  `compileAndroidMain` 全绿，iOS/Android 编译链未断。

## 1. rust-anything 单元

按 skill 在 `/private/tmp/s3-session-probe` 建最小干净副本仓，把 Kotlin 纯函数提取为 top-level
后跑 bridge → record（含域内 inputs）→ port.rs → build → diff → gate：

| 单元 | 来源 | diff | gate |
|---|---|---|---|
| clamp | `NodeOutbound.kt` 的 `clampUtf8` / `clampGroupText` / `clampDirectText` | 627/627 | 13/13 |
| fields | `FileStores.kt` 的 `escapeField` / `unescapeField` | 428/428 | 13/13 |

**这次对拍抓到一个真实边界**：Kotlin `clampUtf8` 的 `limit - 3` 是 Int32 运算，
`Int.MIN_VALUE - 3` 会回绕成一个很大的正数；我最初用 i64 实现，diff 立刻红了
（生成器恰好给了 `-2147483648`）。改用 `wrapping_sub` 后 627/627 全绿。
这类缺陷在"看起来只是个截断函数"里最容易被漏掉。

## 2. FTS 不变量（21 GB 事故的判据）

`crates/persist` 用 rusqlite `bundled` 在**内存库**复现 `RelayDatabase.sq` 的三道守卫：
AFTER INSERT、AFTER DELETE（`MessageFts` 的 `'delete'` 命令）、
AFTER UPDATE OF text **WHEN old.text IS NOT new.text**；写入路径复现
`insertMessageDropStaleIndex`（先用旧正文显式删索引，再 `INSERT OR REPLACE`）。

```
insert m1,m2            -> (entity=2, docsize=2)
INSERT OR REPLACE m1    -> (2,2)
UPDATE delivery (非正文) -> (2,2)   // WHEN 子句保证不重建索引
UPDATE text (正文变化)   -> (2,2)
MATCH 'again'           -> 命中 "hello again"（索引内容正确，不只是行数对）
```

**反向验证**：把显式 `'delete'` 补偿从写入路径去掉 → `fts_invariant_holds...` **FAILED**，
读数 `left: (2, 3) / right: (2, 2)` —— 一条孤儿，正是真机 941 条消息 / 455 万索引的缩小版。
恢复后复绿。

`kotlin_sql_source_keeps_all_three_fts_guards` 直接读 app/ 下的 Kotlin SQL 源码守卫三处形状；
本轮**没有修改 .sq/.sqm**（不在写作用域）。

## 3. 会话状态机对拍

`AgentRunStates` 是 Kotlin 单一源（RUNNING + TERMINAL={succeeded, failed, cancelled}）。
Rust 侧 `can_transition(from,to)` 从这份词表派生：只有 running 能进终态、终态不再变化、
无自环、未知状态不转移。守卫直接读 `AgentStateWords.kt` 比对词表逐项相等。

**反向验证**：把 Rust 的终态集合里的 `failed` 改成 `typo` → 域守卫 **FAILED**，恢复后绿。
（这就是第 7 种静默丢失的形状：键对、值不在域里。）

## 4. luciola Rust 直链（严格边界）

按 lead 裁决 A + 硬边界执行：

- `crates/session` 的 **[dev-dependencies]** 依赖 crates.io 公开 `luciola = "0.11.0"`；
  只用公开版确实存在的窄纯 API `stun::build_binding_request`（20 字节 Binding Request，
  断言消息类型 0x0001、magic cookie、transaction id 回显）。**零 FFI 直链可编译可调用**。
- **[dependencies] 生产依赖表为空**；`luciola_direct_link_is_dev_only` 读 Cargo.toml 断言。
  **反向验证**：把它挪进 `[dependencies]` → 该判据 **FAILED**，恢复后绿。
- 不打包任何 dylib，不进 jlink/APK/IPA，不承载任何生产流量、不在生产装配路径上。

诚实边界（lead 裁决要求写明）：Rust 直链的是**公开 0.11.0**，与 JVM 侧
`0.11.0-local.3` **不是同一构建**；跨端同进程共存、版本对齐、真链路均**没验到**；
native 库 checksum 门禁不适用（非发布物）。**绝不**拿 crates.io 0.11.0 替换/补 JVM 的
local.3 native 库，也不拿它让 core:jvmTest 的环境性失败变绿。

## 5. JNI wire 与 shadow

- Rust 导出在 `crates/tenon-jni/src/session.rs`（clampGroupText / clampDirectText / clampUtf8 / canTransition）。
- Kotlin 侧 `SessionNative` + `SessionRustBridge` 在 core/session（jvmSharedMain），thin 转发 +
  静默回退（`System.load` 与 native 调用都捕获 `Throwable`）。
- 生产入口 `NodeOutbound.clampGroupText` / `clampDirectText` 各加一行观测；Kotlin 结果永远原样返回。
- 安装点 expect/actual：jvmMain 装真桥，androidMain/iosMain 保持 Kotlin 原实现（S9 再接）。

```
[SESSION-SHADOW-STATS] {groupDiffs=0, directDiffs=0, nativeCalls=424, fallbackCalls=0}
[SESSION-SHADOW-REVERSE] session shadow diffs=1 nativeCalls=1 fallbackCalls=0
[SESSION-FALLBACK-BEFORE] rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=424}
[SESSION-FALLBACK-AFTER]  rate=0.0 stats={nativeCalls=424, nativeErrors=0, fallbackCalls=0}
```

坏路径注入（`loadFrom("/nonexistent/...")`）返回 false、不抛，424 条录制输入结论全对，
fallbackCalls>0。接线期发现并修掉一个 loader 缺陷：先前成功加载后坏路径没有把
`available` 清零，导致后续仍走 native（与 S2 同类初始化陷阱）。

## 6. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 627/627 + 428/428 diff；FTS/状态/luciola 三条源码守卫各有反向用例 | ✅ |
| 闸2 输入完备 | 录制用例入库；缺库/缺属性时 after 率与 shadow 都标"没验到"；luciola 版本边界如实标注 | ✅ |
| 闸3 过程审计 | 单元闭环读数、Int32 回绕与 loader 缺陷成因、三端编译、反向验证均记于本文 | ✅ |
| 闸4 输出判据 | §1–§5 | ✅ |
| 闸5 反向验证 | 三道源码守卫 + FTS 孤儿读数 `(2,3)` + shadow 注入分歧 + 坏路径静默降级 | ✅ |

门禁全绿：cjkLiteral / constructionTrace / staleCommentRef / domainComposeFree /
commonJvmApi / envDependentTest / driverSpecDrift / driverSpecSelfTest /
pluginManifestDriverRef / pluginManifestSelfTest / receivePersistence /
wcagContrast / inputCompleteness / stageGateSelfTest / platformBoundary /
platformBoundaryGateSelfTest；`tools/unused-imports.py --check` OK。

## 7. 诚实边界（没验到 ≠ 通过）

1. **只迁了 2 个纯函数单元**。NodeRuntime（2467 行）、NodeOutbound（1513 行）是 async 巨物，
   协程/suspend/generics 过不了桥，按 `--keep` 暂留 Kotlin；没有硬凑"session 全迁"。
2. **FTS 不变量只在内存库复现**，没有做真实 SQLDelight 库迁移、没有跑真机 21 GB 场景；
   .sq/.sqm 未改（写作用域外），源码守卫只钉形状不钉运行时版本。
3. **luciola 直链版本/跨端共存/真链路没验到**（见 §4）；公开 0.11.0 与 JVM local.3 非同版。
4. **shadow 只观测不裁决**；android/ios 未装 shadow（待 S9），未测移动端 native 缺失时的行为。
5. 全量八模块测试读数：`:core:jvmTest` **1101 完成 / 12 failed / 34 skipped**
   （既有 10 条缺 luciola native 库 + 2 条 LinkK1 真回环建链测试超时，其中一条本轮轮换命中）；
   `:agentNode:test` **780 完成 / 1 failed**（本机有 `agy`）。这些是既有环境/时序敏感失败，
   S3 只加观测调用（Kotlin 返回原结果）、不碰 NodeRuntime/Link/传输路径，非 S3 引入，
   也不冒充通过。
