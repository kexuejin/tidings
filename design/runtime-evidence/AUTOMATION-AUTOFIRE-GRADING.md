# 自动化自动触发（autoFire）灰度口径（2026-11-26）

> 用户"验证并处理"四件悬置事项的件4。纯文档，不改代码。基线 main @ 0100063a。
> 结论：**当前生产默认关，不擅自打开**；本文是可判定的灰度口径与回滚方式。

## 1. 当前事实（已核实）
- `UserScheduleRunner.autoFireEnabled` 默认 `false`（`UserScheduleRunner.kt:27`）；生产装配 `DesktopMinimalHosting.kt:82` 只造 runner、从不打开开关，UI 的"立即运行一次"（`runScheduleNow`）是唯一派单口。
- `composeApp/.../AutomationUiGuardTest.kt:76-80` 已有源码守卫钉住"宿主不许写 `autoFireEnabled = true`"，反向验证过（注入即红）。
- 失败退避（`41649ca2`）、单飞（`befc530d`）、时区（`1c3ef1f8`）等 P1 已修，但都只在手动运行路径上被真跑覆盖；autoFire 常驻扫描路径**从未真机验证**。
- 真机验证（`ANDROID-REALDEVICE-2026-11-26.md`）只覆盖了启动/落库/老 agent 显示；"立即运行一次"因手机端只读、控制面仅桌面可用，真机**取不到**，只有 JVM 级证据。

## 2. 为何默认关（fail-closed 判定）
autoFire 打开意味着宿主按 cron 自动派单给 bot——每次派单都有真实副作用（CLI 调用成本、bot 执行、IM 消息落库）。在下列前置条件未满足前打开，等于把"没验到"当"可用"：
1. bot 派单→桥→IM 落链的**真机**证据（当前只有 JVM 级 happy path + 桥拒收对拍）。
2. 常驻扫描在长跑宿主下的稳定性（失败退避每 cron 窗口一次、单飞防重复、时区正确）——当前只有进程级单测，无常驻真机观察。
3. 明确的授权口径：哪些任务允许自动跑、谁可建/改/删、失败如何告知用户。

## 3. 灰度开启口径（满足前置后，按顺序）
1. **范围**：先只对自己建的、目标为已注册且在线 bot 的任务开放；不覆盖跨设备/工作区写操作。
2. **显式开关**：在宿主配置里加独立的 `automation.autoFire=true`（默认 false 不变），且只在 Release flavor（`AppFlavor.isRelease`）读取；Debug 永远关，避免开发调试污染正式数据（§2.9 同款隔离）。
3. **每窗口一次**：沿用已修的 `nextRunAt` 失败退避（每 cron 窗口最多派一次），不开"每拍重试"。
4. **可观测**：每次派单写出带结果（`Ran`/`FireFailed`/`TargetMissing`）的运行态，UI 显示真实结果——桥拒收不冒充成功（批1 已修）必须在自动路径同样成立。

## 4. 回滚
- 关掉 `automation.autoFire`（或回退到默认 false）即停；已排队任务不自动补跑。
- 运行态 `lastRunAt/nextRunAt/missedRuns` 由 store 原子写（`UserScheduleStore`）管理，关停后不动；重新开启不会重复派同一窗口。
- 回滚不需要改 schema、不需要 DB 迁移（tasks 存 JSON、flavor 隔离目录）。

## 5. 诚实边界
- 本文只定义口径，**没有打开 autoFire**、没有新增开关代码、没有真机证据——当前状态仍是"默认关、UI 立即运行一次唯一派单口"。
- 真机取不到的场景（手机端只读、控制面仅桌面）如实记录，未用 JVM 级证据冒充真机绿。
- 未来真正打开前，必须补 §2 的三项前置证据，并更新本文件的"当前事实"段。
