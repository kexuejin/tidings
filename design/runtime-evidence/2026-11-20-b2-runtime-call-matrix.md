# B2 · 运行时 Kotlin 调用矩阵（JFR 实测 daemon 常驻路径）· 2026-11-20

> 分支 `refactor/b2-runtime-matrix`，基于主线 `4f6986d3`（含全量迁移）。task-27 rev2。
> 依据：B0 迁移地图 §0 的判定（静态分类不足以决定退场）。本轮**只读观测**，
> 不改 core/app/agentNode 任何生产代码；工具只新增在 `tools/runtime-matrix*`。

## 0. 结论（方向盘读数）

- **JVM 退场仍不可行**，数据不支持"迁完 object 方法就能退场"。JFR 实测显示 daemon 常驻期
  真正被热访问的 Kotlin code path 是 **class 级 async/IO**：控制面分发/回包、平台网络枚举、
  发现协程、状态流 tick——正是 B0 说的"不在 287 分母里"的那部分。
- ROI 最高的不是"最好迁的纯函数"，而是 **控制面 respond/handle/路由处理**
  （分配栈帧频次 58/13/10/5）与 **平台网络枚举 + 周期 poll**（12/10/9/3）。
- 190M footprint 的构成：**活堆很小**（old gen used 11.9M、Metaspace used 26.8M），
  主体是 JVM 运行时自身（vmmap resident：MALLOC_SMALL 75.8M、VM_ALLOCATE 67.6M、
  `__DATA_CONST` 20.7M）。这说明**只把 Kotlin 对象搬走不会自动降 footprint**——
  必须让 JVM 进程整体退场，而那需要先消灭所有常驻 Kotlin 路径。
- 坏消息如实说：JFR 里 `ExecutionSample` 只有 **5** 个，`ObjectAllocationSample` 709 个；
  频次是**采样帧数**不是调用次数，热路径排序是近似；`NativeMethodSample` 2815 个里
  没有 `com.kapp.tenon` 帧（都在 JDK/native 侧）。这是采样口径限制，不是"零调用"。

## 1. 采集方法（可复核）

脚本：`tools/runtime-matrix-collect.sh`；解析：`tools/runtime-matrix-parse.py`；
解析产物在 `design/runtime-evidence/b2-capture/`（类直方图、heap-info、vmmap-summary、
scenario.txt、matrix.json、jfr-check/start.txt）。**原始 JFR 二进制不入库**：它含 JVM
环境变量/系统属性，可能带本机路径；只把解析后的读数与命令入库，原始数据留在本机取证目录。

- **为什么不用打包 app 起 JFR**：实测 `jcmd <Tenon.app pid> JFR.start` 报
  `Module jdk.jfr not found`——jlink 产物不含 JFR 模块。改为用**同一组生产 jar**和同一 JVM 参数
  在完整 JDK 21 上 headless 启动（`-cp /Applications/Tenon.app/Contents/app/*`、
  `com.kapp.tenon.desktop.MainKt --headless --background`，`-Xms96m -Xmx384m …`），
  `/healthz` 200、日志出现 `relay: headless mode; ui not started` 后开始采样。
  **这与打包 app 的 jlink 运行时不同**，footprint 数字（179.2M）不能与 S6/S11 的
  190–194M 直接相减。
- 产物指纹（jar 拼接）：`261c1e7ce1013467f89c8036f9b2917b1ac729ca83220e50197678b23909373c`（与 S6/S11 同）。
- 采集：`jcmd PID JFR.start name=b2 settings=profile duration=60s filename=b2.jfr`，
  60 秒窗口内由脚本循环请求 `/healthz`、`/`、`/v1/peers`、`/v1/inbox`、
  `/v1/agent/sessions`、`/v1/plugins`、`/v1/host/directories`、`/v1/transfers`、
  `POST /v1/send`、`POST /v1/agent/session`，共 **120 轮**，每 5 轮插 2s 空闲。
  `jcmd JFR.check` 确认录制完成，JFR summary：ExecutionSample 5 / ObjectAllocationSample 709 /
  NativeMethodSample 2815 / ThreadPark 905 / ResidentSetSize 59。
- 没有任何临时埋点、没有改生产逻辑；jcmd/JFR 都是外部只读观测。

## 2. 运行时调用矩阵（top Kotlin 帧，来自 709 个分配采样 + 5 个执行采样的栈）

| 采样帧数 | Kotlin 符号 | 归属 | B 类对应 / 判断 |
|---|---|---|---|
| 58 | `com.kapp.tenon.agent.ControlPlane.respond` | agentNode 控制面 | 控制面业务（B 类）——热路径 |
| 13 | `ControlPlane.handle` | 控制面 | 同上 |
| 13 | `ControlPlane.readJsonObject` | 控制面 | 同上 |
| 10 | `ControlPlaneAgentRoutesKt.agentSession` | 控制面 agent 路由 | 同上 |
| 5 | `ControlPlaneMessageRoutesKt.send` | 控制面消息路由 | 同上 |
| 12 | `DesktopPlatformKt.localCandidateAddresses` | 桌面平台契约（IO） | 平台网络枚举——常驻/周期 |
| 10 | `DesktopPlatformKt.localIpv4Addresses` | 同上 | 同上 |
| 9 | `DesktopPlatformKt.localIpv6CandidateAddresses` + `advertisedAddresses` | 同上 | 同上 |
| 9 | `DesktopNetworkMonitor.rawSnapshot` + 3 `pollLoop` | 桌面网络监控周期任务 | 常驻 tick |
| 8/6/4/2/2 | `IpAddressUtils.parseIpv6Bytes/getIpv6Scope/isIpv6/isIpv4/isProxyTunAddress` | core protocol 工具 | 有 Rust 对应但未切调用点 |
| 3 | `orchestration.DesktopExtension.syncTriggersTick` | 产品层插件编排 | 属插件/S10，不属于后端核心；platformBoundaryGate 绿 |
| 1 每条 | `domain.RelayController.startMdns` / `ScreenHistoryComponent…emit` / `NetworkUi.copy` | 领域层/启动与周期状态流 | 被访问但多数是一次性启动或低频 UI 状态 |

补充：`ObjectAllocationSample` 的 `objectClass` 热点是 `domain.model.NetworkUi`（9.3 MB）与
`RelayControllerScreenHistoryComponent…$2.emit`（8.3 MB）——**分配大头在领域/UI 状态，
不是控制面协议帧**；这进一步说明"搬协议对象"不会显著改变常驻 footprint。

## 3. 190M footprint 构成拆解（有数据支撑）

| 组成 | 实测 | 判断 |
|---|---|---|
| Java 活堆 | young used 30K、old used 11,978K（committed 65,536K） | **真必须留但很小**；不是 190M 的主因 |
| Metaspace | used 26,835K / committed 27,328K | 类和元数据；JVM 进程存在即需 |
| vmmap MALLOC_SMALL resident | 75.8M | JVM/Compose/native 运行时的分配区，非 Kotlin 对象可解释 |
| vmmap VM_ALLOCATE resident | 67.6M | 线程栈、JIT/code cache、JNA/native 映射等 |
| vmmap `__DATA_CONST` / `__DATA` resident | 20.7M / 10.2M | 共享库与 JVM 数据段 |
| 进程 physical footprint（本次 full-JDK headless） | 179.2M | 与 S6/S11 打包 app 190–194M 同量级，但运行时不同不可直接比 |

拆解结论：
- **真必须留 Kotlin（有状态/协程/IO 且热访问）**：控制面 handler、平台网络枚举与 monitor tick、
  发现协程。它们在 60s 窗口内反复出现。
- **其实可退但没迁（已有 Rust 对应/冷路径）**：`IpAddressUtils` 等协议工具（Rust protocol 已有），
  Codec 校验族（S2 已有 Rust 端口）——但调用点仍在 Kotlin，属于"迁了没接"。
- **一次性启动代码**：`RelayController.startMdns`（1 帧）、`NetworkUi` 大分配（启动/状态流），
  被访问但不构成常驻原因，不应计入"退场分母"。
- **JVM 运行时开销本身**（MALLOC_SMALL + VM_ALLOCATE ≈ 143M resident）：即使 Kotlin 代码全部
  迁走，只要 JVM 进程还在，这部分就不会消失——**4MB 的前提是 JVM 完全退出**。

## 4. ROI 迁移优先级（按"迁了能否让 JVM 退出常驻路径"排序）

1. **控制面生产裁决切换**（`ControlPlane.handle/respond` + 各 /v1/* 路由，采样帧 58+13+13+10+5）。
   目前 axum 是 100% fallback 反代；把 shadow 切成 Rust 裁决后，HTTP 路径不再进 Kotlin。
   前置：golden 对拍与取值域守卫已就绪，风险最低、收益最大。
2. **平台网络枚举与周期 monitor**（`DesktopPlatformKt.*` + `DesktopNetworkMonitor.*`，帧 12+10+9+3）。
   这是常驻 tick，迁移后能去掉周期性 Kotlin 唤醒；需要 Rust 侧网卡/地址枚举。
3. **发现协程**（`SweepOnlyDiscoveryEngine` 等，ExecutionSample 中出现）与 luciola 传输层：
   必须解决公开 0.11.0 与 JVM local.3 的版本对齐/共存（S3 边界），否则 JVM 仍为传输常驻。
4. **`IpAddressUtils`/Codec 校验族**（帧 8+6+4+2+2）：Rust 已有实现，只需切调用点；
   单独做不会降 footprint，但它是 1/2/3 的前置依赖。
5. **领域/UI 状态与 orchestration tick**：属插件/桌面壳（C 类），从后端退场分母剔除，
   不计入"必须迁"。

## 5. 明确结论：JVM 退场可行路径 / 仍不可行原因

**当前不可行。** 数据依据：
- 常驻期热访问路径覆盖控制面、平台网络 IO、周期 monitor、发现协程四类，
  全部是 class 级 async/IO；B0 枚举的 P/S object 方法不是这些路径的主体。
- 现有 Rust 单元虽然 diff 全绿，但**没有接成生产裁决**（控制面仍 fallback 反代、协议校验未被
  热路径调用），因此 JFR 里 Kotlin 帧照旧出现。
- JVM 运行时开销 ≈143M resident 与 Kotlin 代码量无关；只有 JVM 进程整体退出才会消失。

**可行路径的条件（必须先完成，缺一不可）**：① 控制面 Rust 裁决切换并 shadow 差异长期为 0；
② 平台网络 IO / 周期 tick 有 Rust 替代；③ 发现与传输层 luciola Rust 直链版本对齐并承载真实流量；
④ 用第二次 JFR 复测确认 `com.kapp.tenon` 帧在常驻窗口内归零。在此之前不能宣称退场或 4MB。

## 6. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | JFR 为 JDK 自带外部观测；jlink 不可用改用同 jars full-JDK 起服并如实标注口径差 | ✅ |
| 闸2 输入完备 | 采集命令/时长/场景/指纹入库；ExecutionSample 仅 5 个、频次是采样帧不是调用次数，明确标注 | ✅ |
| 闸3 过程审计 | scenario.log、jfr-check、class-histogram、heap-info、vmmap-summary、matrix.json 全入库 | ✅ |
| 闸4 输出判据 | §1–§5：矩阵/footprint 拆解/ROI/可行性结论 | ✅ |
| 闸5 反向验证 | 静态 B0 判定"X 少≠可退场"被 JFR 数据印证（热帧全在 class 级）；不硬凑结论 | ✅ |

## 7. 诚实边界（没验到 ≠ 通过）

- 采集用的是完整 JDK headless 启动的同一组生产 jar，不是打包 jlink app（后者无 JFR）；
  179.2M 与 S6/S11 的 190–194M 不能直接比较。
- 60s 窗口、120 轮 HTTP 场景不代表全部真实用户行为；未覆盖的路由/真机对端活动仍是未知。
- JFR 采样稀疏：频次是采样帧数、不是精确调用次数；`NativeMethodSample` 无 Kotlin 帧不代表没有 Kotlin 调用。
- 本机缺 luciola native 库导致的环境性失败照旧标注；没有拿未校验 dylib 补任何读数。
- 这一轮没有改生产代码、没有临时埋点；所有结论都来自外部观测与已入库制品。
