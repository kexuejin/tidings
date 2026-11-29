# S4 · agentNode 控制面迁 axum（flavor 双轨 fail-closed + shadow）· 2026-11-20

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 裁决 / 双跑 / 开关 / fallback 率接线已在
> 3c-2 第四批整体删除（`*RustBridge` / `*Native` / `*DecisionSwitch` / `*ShadowSupport` /
> `nativeShadowClearGate` / `native-shadow-dualrun.py` 等），生产入口改为纯 Kotlin 权威。
> 本文作为**历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/s4-controlplane`，基于含 S0/S8/S-base/S1/S2/S3 的主线 `00757822`。
> 依据：`FINAL-PLAN §4 S4`、AGENTS §2.9 flavor 双轨互斥、§2.7 可复现性、
> whole-app-analysis（2 个 server 入口）、task-17 rev2。证据口径：文字入库、截图不入库。

## 0. 结论

- axum 控制面在**真实端口 8788(release) / 18788(debug)** 同时起服成功（起服前 lsof 确认两端口空闲）；
  `/healthz`、`POST /v1/send` 经反代到 Kotlin 后端，响应**逐字节一致**；未登记路由 404。
- 非插件路由表 **43 条**与 Kotlin `ControlPlane.kt` 逐项相等（守卫）；plugin/webhook 路由
  **没有提前进 S4**（留 S5，platformBoundaryGate 绿）。
- flavor 双轨 fail-closed：Rust 只接受本轨端口，串台端口绑定与异轨请求头都拒；
  端口/mDNS/scheme/数据目录的 Rust 常量与 Kotlin `AppFlavor` 单一源对拍一致。
- shadow 接在生产 `ControlPlane.handle()`（agentNode JVM-only，不动 core 的 iOS/Android 编译）：
  native 配置后 `nativeCalls=10, diffs=0`；注入 Rust 侧错误判定后台账 `diffs=2` 并报出具体差异，
  判据变红；恢复后复绿。
- fallback 率 **before 1.0（8 次全 fallback）→ after 0.0（10 次 native，0 错误）**。
- 门禁 16 项全绿；`:agentNode:test` 783 条仅既有 `agy` 环境性失败一条。

## 1. axum 控制面与端点契约

`crates/control-plane/` 实现：flavor 派生端口、路由表契约、dispatch（先查路由表 → 查异轨请求头
→ 100% 反代 Kotlin 后端）。反代逻辑沿用 S0 front-door 的逐跳头过滤与字节透传口径，
所以 **S0 已接管的两个 HTTP 入口**（control-plane-http / control-plane-meta-http）在 S4
有了 Rust axum 侧的路由表实现；生产响应仍由 Kotlin 控制面给出（shadow 不裁决）。

```
[FLAVOR-E2E] release bound 8788 — contract byte-identical, cross-flavor refused
[FLAVOR-E2E] debug   bound 18788 — contract byte-identical, cross-flavor refused
```

判据（cargo test，4/4 绿）：flavor 常量与隔离对拍、串台端口/请求必拒、
非插件路由表与 Kotlin 逐项相等（43 条）、双端口真实起服 + 契约逐字节一致 + 异轨请求 403。

**路由边界**：Kotlin 共 50 条路由，其中 plugin/webhook 相关留 S5；Rust 表 43 条非插件路由，
守卫同时断言"Kotlin 确实还有 plugin 路由（S5 再迁）"与"Rust 表里没有 plugin/webhook"，
避免提前把插件宿主/驱动调用逻辑搬进核心。

## 2. flavor 双轨隔离（fail-closed）

Rust `Flavor` 单一源派生：release = 8788 / 17878 / 17879 / `_relay._udp` / `relay` / 无目录后缀；
debug = 18788 / 27878 / 27879 / `_relay-debug._udp` / `relay-debug` / `" Debug"`。
`check_flavor_binding` 只接受本轨端口（其它端口一律拒），`check_request_flavor` 对声明了
异轨 header 的请求返 403。源码守卫直接读 Kotlin `AppFlavor.kt` 比对全部常量。

**反向验证**：把端口换成另一轨（release→18788、debug→8788）→ `cross_flavor_binding_and_request_are_refused`
中的断言按设计拒绝；e2e 里带 `x-tenon-flavor` 异轨头 → 403。两轨同时绑定互不冲突。

## 3. JNI wire、shadow 与 fallback 率

- Rust 导出 `crates/tenon-jni/src/control_plane.rs`（flavorPort / checkBinding / knownRoute / checkRequestFlavor）。
- Kotlin 桥 `agentNode/.../ControlPlaneRustBridge.kt`：thin 转发 + 静默回退（`System.load`
  与 native 调用都捕获 `Throwable`）+ 差异台账 + fallback 计数。Kotlin 侧口径直接读
  `AppFlavor` 单一源，没有另抄端口表。
- 生产入口 `ControlPlane.handle()` 只加一行 `observeDispatch(boundPort, declaredFlavor)`：
  两边各自算 flavor 口径，不一致才记台账；分发结果完全不变。agentNode 是 JVM-only 库，
  没有 iOS/Android 目标，本次没有给 core 加新的 expect/actual，三端编译链不受影响。

```
[CP-FALLBACK-BEFORE] rate=1.0 stats={nativeCalls=0, nativeErrors=0, fallbackCalls=8, diffs=0}
[CP-FALLBACK-AFTER]  rate=0.0 stats={nativeCalls=10, nativeErrors=0, fallbackCalls=0, diffs=0}
[CP-SHADOW-REPORT]   control-plane shadow diffs=0 nativeCalls=10 fallbackCalls=0
```

**反向验证**：临时把 Rust 的 `checkRequestFlavor` 改成恒 false（与 Kotlin 分歧），重建 cdylib 后
同一测试变红：`expected:<0> but was:<2>`，台账报 `control-plane shadow diffs=2 nativeCalls=10`。
恢复后复绿。坏 native 路径注入返回 false、不抛，`fallbackCalls>0` 且所有判定与 Kotlin 一致。

## 4. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 43 条路由表与 Kotlin 逐项对拍；flavor 常量守卫；shadow 注入分歧必红 | ✅ |
| 闸2 输入完备 | 起服前 lsof 确认端口空闲；缺 native/缺属性时 after 率与 shadow 标"没验到"；版本/插件边界如实写 | ✅ |
| 闸3 过程审计 | 端口占用确认、双端口读数、路由条数、shadow 反向验证成因均记于本文 | ✅ |
| 闸4 输出判据 | §1–§3 | ✅ |
| 闸5 反向验证 | 串台端口/异轨请求必拒；shadow 注入分歧 `diffs=2`；坏路径静默降级 | ✅ |

门禁全绿：cjkLiteral / constructionTrace / staleCommentRef / domainComposeFree /
commonJvmApi / envDependentTest / driverSpecDrift / driverSpecSelfTest /
pluginManifestDriverRef / pluginManifestSelfTest / receivePersistence /
wcagContrast / inputCompleteness / stageGateSelfTest / platformBoundary /
platformBoundaryGateSelfTest。

## 5. 诚实边界（没验到 ≠ 通过）

1. **只迁了纯 HTTP 路由框架**。插件宿主/驱动调用相关路由（`/v1/plugin*`、`/v1/webhook/*`）
   仍在 Kotlin，等 S5；控制面业务逻辑（会话、台账、对端通信）仍由 Kotlin 权威给出，
   Rust 侧是 100% fallback 反代 + shadow 观测，**不是生产裁决**。
2. **没有接真实 NodeRuntime 的 /healthz 动态值**（nodeId / peers / pending / uptime）。
   e2e 用的是 Kotlin 后端替身，验的是路由与逐字节透传，不是真实业务状态。
3. **没有跑真机双轨共存**：端口隔离是真绑定验证，mDNS/scheme/数据目录只是常量对拍，
   真机上 Debug 与 Release 同机常驻与发现层隔离未验到。
4. shadow 只在 agentNode（JVM-only）生产路径；core 的 iOS/Android 编译链未改动。
5. 全量八模块测试读数：`:core:jvmTest` **1101 完成 / 10 failed / 34 skipped**
   （全部是缺 luciola native 库的 `UnsatisfiedLinkError`；LinkK1 真链路超时在其它轮次轮换命中）；
   `:agentNode:test` **783 完成 / 1 failed**（本机有 `agy`）。这些既有环境性失败非 S4 引入，
   也不冒充通过。
