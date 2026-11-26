# S0 · Rust workspace + axum front door + JNI glue 机制验证

> 2026-11-20。分支 `refactor/s0-frontdoor`（基于 `refactor/im-agent-decouple`）。
> 证据去处：本文件（文字入库、截图不入库）。
> 设计依据：`docs/plans/FINAL-PLAN.md` §4/§1、`2026-11-20-whole-app-analysis.md`、
> `2026-11-20-rust-anything-core-migration.md`、`2026-11-20-stage-gates.md`。

## 0. 结论（先说边界）

- **Rust workspace**：`crates/` 三个 crate（core-api / front-door / jni），`cargo test` **8/8 绿**。
- **真反代已验（2/6）**：两个 HTTP 控制面入口经 axum 前门 100% fallback 到真实 Kotlin JVM，
  响应体**逐字节一致**、自定义响应头保留；`rust_total=0`。
- **登记已验、拦截未验（4/6）**：transport listen / 3 个 CLI 入口在路由表登记并返回
  `fallback-kotlin`，但**没有**在 socket/argv 层拦截 —— 对应 Kotlin 入口不在写作用域内。
  **这不是"通过"，是"没验到"**，属 S1+。
- **JNI glue 已验**：真实 Kotlin JVM 加载真实 Rust cdylib，同步函数、6 入口裁决、
  跨线程回调桥、suspend 续体全部实测通过。
- **反向验证**：三条判据分别注入旧/坏行为，全部按要求变红，随后恢复并复绿。
- **全量八模块测试未全绿**：`:core:jvmTest` 10 条因缺 luciola native 库 `UnsatisfiedLinkError`，
  `:agentNode:test` 1 条因本机 PATH 上有 `agy`；两者均**与 S0 无关**，详见 §5。

## 1. 环境（量具版本，可复现）

| 项 | 实测值 |
|---|---|
| rustc / cargo | `1.100.0 (0ef1bc386 2026-11-09)` / `1.100.0 (3acc79c0c 2026-11-05)` |
| kotlinc | `2.4.21 (JRE 21.0.8)` |
| JDK | `openjdk 21.0.8` |
| axum / reqwest / jni | `0.8.9` / `0.12.28` / `0.21.1`（Cargo.lock 固定，公共仓可解析） |
| luciola | `0.11.0-local.3` 已在 mavenLocal；Kotlin 编译用 `LUCIOLA_LOCAL=1` |
| 端口 | e2e 用 Python 分配的临时端口（避免固定端口撞车），非写死 |

## 2. 六入口处理状态（评审者一眼看清边界）

| # | 入口 id | whole-app 来源 | 形态 | S0 处理 | 验证状态 |
|---|---|---|---|---|---|
| 1 | `control-plane-http` | `ControlPlane.kt` HttpServer start/handle | http-proxy | 真反向代理 → Kotlin JVM | ✅ **已验**：与直连逐字节一致 + 头保留 + fallback 计数 |
| 2 | `control-plane-meta-http` | `ControlPlaneMetaRoutes.kt`（help/healthz/pairing-qr/peers） | http-proxy | 真反向代理 → Kotlin JVM | ✅ **已验**：同上 |
| 3 | `transport-listen` | core 传输 listen（UDP/TCP） | declared-only | 登记 + 返回 fallback 决策 | ⚠️ **拦截未验到**（写作用域外，S1+） |
| 4 | `cli-driver-doctor` | `DriverDoctorMain` | declared-only | 登记 + 返回 fallback 决策 | ⚠️ **拦截未验到**（写作用域外，S1+） |
| 5 | `cli-main` | `cli/Main` | declared-only | 登记 + 返回 fallback 决策 | ⚠️ **拦截未验到**（写作用域外，S1+） |
| 6 | `desktop-app-main` | `desktopApp/Main` | declared-only | 登记 + 返回 fallback 决策 | ⚠️ **拦截未验到**（写作用域外，S1+） |

**读数口径**：`6/6` 指的是"前门对 6 个入口都答 `fallback-kotlin`"，这是**决策读数**；
真正做了请求转发并验到响应等价的只有 **2/6**。两者不能混为一谈。

前门 health 实测快照（临时端口，节选）：

```json
{
  "service": "tenon-front-door", "phase": "S0",
  "fallback_total": 8, "rust_total": 0,
  "entries": [
    {"id":"control-plane-http","kind":"http-proxy","decision":"fallback-kotlin"},
    {"id":"control-plane-meta-http","kind":"http-proxy","decision":"fallback-kotlin"},
    {"id":"transport-listen","kind":"declared-only","decision":"fallback-kotlin"},
    {"id":"cli-driver-doctor","kind":"declared-only","decision":"fallback-kotlin"},
    {"id":"cli-main","kind":"declared-only","decision":"fallback-kotlin"},
    {"id":"desktop-app-main","kind":"declared-only","decision":"fallback-kotlin"}
  ]
}
```

`fallback_total=8` = 2 次代理请求 + 6 次逐入口决策查询；health 自身只读不计数（已在代码与测试中钉住）。

## 3. 五道闸自检

### 闸 1 · 量具自检（判据能区分对错）

| 量具 | 反向用例 | 结果 |
|---|---|---|
| `bytes_identical`（逐字节对拍） | 输入差一个字节必须判"不同" | ✅ `byte_gauge_detects_single_byte_difference`、`gauge_detects_a_single_mutated_response_byte` 绿 |
| fallback/rust 计数器 | wire 一个入口到 rust，计数必须是 `(1,1)` 而非 `(2,0)` | ✅ `counter_distinguishes_fallback_from_rust` 绿 |
| 6 入口登记 | 故意少一个/多一个 id 必须红 | ✅ `six_entries_registered_and_all_fallback_in_s0` 比对描述符表与 id 表 |

§3 的三条反向验证（见下）本身就是"判据不是永远绿"的最强证据。

### 闸 2 · 输入完备（缺输入 ≠ 通过）

齐备：6 入口 id（来自 whole-app 分析）、真实 Kotlin JVM 后端（kotlinc 编译）、
真实 Rust cdylib、真实 HTTP 请求（curl 走真 socket）。

**缺的、如实标注"没验到"**：

1. 4 个非 HTTP 入口的真实拦截 —— 对应 Kotlin 入口不在写作用域，未改、未验。
2. 真实 `ControlPlane` 业务等价性 —— 后端是传输替身（只回可判定 JSON、无 token 鉴权、无台账），
   真实控制面接线是 S4；本阶段只验"请求原样转发、响应原样带回"的机制。
3. iOS UniFFI 绑定 —— S0 只做 JNI，未验。
4. 全量八模块测试中的 11 条环境性失败（§5）—— 前置缺失，不算通过也不算 S0 回归。

### 闸 3 · 过程审计（可定位版本）

执行顺序与产物（每步都有回显）：

1. `cargo test`（workspace 全绿，8 项）。
2. `cargo build -p tenon-jni -p tenon-front-door --release`。
3. `kotlinc ... -include-runtime -J-Xmx2g -d jni-glue/build/tenon-jni-smoke.jar`。
4. `bash jni-glue/e2e.sh`：Python 分配临时端口 → 起 Kotlin 进程（含 JNI smoke + HttpServer 替身）
   → 轮询 `[BACKEND] ready` → 起 Rust 前门 → 轮询 `[FRONT-DOOR] ready`
   → curl 直连与经前门各一遍 → `cmp` 逐字节比对 → 逐入口决策断言 → health 断言 → 收尾 kill。
   `e2e.sh` 只用仓库相对路径 + `cargo metadata` 返回的 target dir，**不写死个人绝对路径**。
5. `LUCIOLA_LOCAL=1 ./gradlew :agentNode:compileKotlin :agentNode:test --offline`。
6. 门禁六项 + `tools/unused-imports.py --check`。

### 闸 4 · 输出判据（task-13 exit criteria 逐条）

**判据 1 — cargo workspace 建起来、cargo test 绿：**

```
tenon-core-api   4 passed; 0 failed
tenon-front-door 3 passed; 0 failed   (fallback_e2e: 真 socket)
tenon-jni        1 passed; 0 failed
合计 8 passed / 0 failed
```

**判据 2 — 前门接管 + 100% fallback + 答对：**

```
[JNI] decide(6 entries)=fallback-kotlin PASS
[PASS] response bytes identical for /healthz (Kotlin direct == via front door)
[PASS] X-Kotlin-Backend header preserved for /healthz
[PASS] response bytes identical for / (Kotlin direct == via front door)
[PASS] X-Kotlin-Backend header preserved for /
[PASS] entry {6 个 id} decided fallback-kotlin
[PASS] entry {6 个 id} registered
[PASS] front door rust_total == 0
[E2E] ALL CHECKS PASSED
```

**判据 3 — Kotlin 进程内调通 Rust + suspend 回调桥：**

```
[JNI] smokeAdd(2,3)=5 PASS
[JNI] decide(6 entries)=fallback-kotlin PASS
[JNI] callback=rust:pong:ping thread=Thread-0 caller=main PASS
[JNI] suspendCoroutine resumed with rust:pong:ping-suspend PASS
[SMOKE] ALL JNI CHECKS PASSED
```

`thread=Thread-0` ≠ `caller=main` 证明回调**真的跨线程**；若只是同步返回，这条断言会红。
`suspendCoroutine` 被 Rust 回调续上，证明 suspend 没被 JNI 边界切断。

**判据 4 — 证据落位：** 本文件（`design/runtime-evidence/`，文字入库）。

### 闸 5 · 反向验证（旧/坏行为放回去，判据必须红）

| # | 注入的坏行为 | 判据变红 | 恢复后 |
|---|---|---|---|
| A | 前门代理响应体追加一个字节 `X` | `http_entries_fallback_and_match_kotlin_byte_for_byte` **FAILED**：`front door must not change a single response byte`（exit 101） | ✅ 复绿 |
| B | `FrontDoorTable::new()` 把 `cli-main` wire 成 `HandledRust` | `six_entries_registered_and_all_fallback_in_s0` **FAILED**（exit 101） | ✅ 复绿 |
| C | `smoke_add` 改成 `a+b+1` | 真实 Kotlin 进程启动即 `IllegalStateException: smokeAdd(2,3)=6, expected 5`，后端未 ready，e2e exit 1 | ✅ 复绿 |

三条都先撤销注入、看红、再恢复；最终 `cargo test` 与 `e2e.sh` 重新全绿（见 §3 步骤 1/4）。

## 4. 门禁与源码纪律

| 检查 | 结果 |
|---|---|
| `:cjkLiteralGate` | 通过（当前 90 = 基线 90，持平，无新增硬编码中文） |
| `:constructionTraceGate` | 命中 0 条，OK |
| `:staleCommentRefGate` | broken 0 / ambiguous 0，OK |
| `:domainComposeFreeGate` | 212 个领域文件，0 处 Compose import |
| `:commonJvmApiGate` | 719 个 common 文件，0 处 JVM 专有 API |
| `:envDependentTestGate` | 838 个测试文件，A/B 类 0 |
| `tools/unused-imports.py --check` | OK |

写作用域核对：`crates/`（新建）、`jni-glue/`（新建）、
`agentNode/.../ControlPlane.kt`（+4 行：登记 1 处、观察 1 处）、
`agentNode/.../ControlPlaneFrontDoor.kt`（新建接缝）。**未碰 `core/protocol`（S2）**，
未碰其他 4 个入口的 Kotlin 代码，未碰其它 worktree。

`ControlPlane.kt` 的两行都是纯加性：默认没有 decider ⇒ `beforeDispatch` 恒返回
`fallback-kotlin` 且返回值被忽略；控制面监听、鉴权、路由、业务逻辑逐字未改。

## 5. 全量八模块测试的诚实读数（未全绿，非 S0 回归）

`LUCIOLA_LOCAL=1 ./gradlew <八模块> --continue --max-workers=1 --offline`：

| 模块 | 结果 | 说明 |
|---|---|---|
| `:core:jvmTest` | 1091 完成，**10 failed**, 34 skipped | `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 全部 `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` —— 本机/本 worktree **没有 native 库**，前置缺失 |
| `:agentNode:test` | 780 完成，**1 failed**, 1 skipped | `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`：本机 PATH 上有 `agy`，"没装时回落裸名必抛 IOException"的前提不成立 |
| `:app:jvmTest` / `:cli:test` / `:agent-contract:test` / `:orchestration:test` / `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` / `:desktopApp:test` | 通过 | — |

**反向证明这两类失败与 S0 无关**：

- 对 `agy` 那条，用 `git apply -R` 撤掉我在 `ControlPlane.kt` 的 4 行后单独重跑，
  **同样失败**；再 `git apply` 恢复。故非本改动引入。
- 对 `core` 那 10 条，失败栈全部停在 UniFFI 原生库加载，我的改动一行都没进 `core/`；
  直接从 XML 读到 `UnsatisfiedLinkError`，不是断言失败。

**没有拿别的 worktree 的 dylib 来"补绿"**：那份库版本未经校验，
拿它来跑会违反"native 库与 bindings 必须同版 + checksum 校验"的纪律；
宁可如实报"没验到"。

## 6. 已验 / 未验的分界（供评审引用）

- ✅ 已验：workspace 可构建、cargo test 绿、前门 http 反代逐字节等价、6 入口决策读数、
  JNI 同步函数 + 跨线程回调 + suspend 续体、三条反向验证、六项门禁。
- ⚠️ 没验到：4 个非 HTTP 入口的真实拦截（S1+）、真实 `ControlPlane` 业务等价（S4）、
  iOS UniFFI、缺 native 库导致的 10 条 core 用例、本机有 `agy` 导致的 1 条用例。
- 本阶段是**机制验证**：证明 front-door/lift 这台机器能转、JNI 双向可用、功能在已验路径上不丢；
  不宣称核心已迁移，也不宣称 4MB 收益已兑现（那在 S6 之后）。
