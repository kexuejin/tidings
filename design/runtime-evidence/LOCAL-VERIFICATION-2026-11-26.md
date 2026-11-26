# 本地验证（2026-11-26）

> 用户"先本地验证"——在上真机之前，先在本地把构建、门禁、核心链路跑通。基线 main @ 6f121447（346 提交，工作树干净）。
> 只读验证，未改任何代码。本文是后续真机验证的对照基线。

## 1. 设备与产物前置（已核实，未装机）
- Android 真机：`adb devices` → `<android-device-serial> device`；已装 `com.kapp.tenon` / `com.kapp.tenon.debug` / `app.firefly.relay.debug`（未核实是否为当前源码版本，真机验证时需重装并 grep 新符号）
- iOS 模拟器：iPhone 17 Pro、JSMAP-iPad、wan-shot 均 Booted
- 无现成 APK 产物（`find */build/outputs/apk` 空）——真机验证需先 `assembleDebug`

## 2. 本地全量门禁
- 命令：AGENTS §1 全部 35 项 `--continue --no-daemon`
- 结果：**BUILD SUCCESSFUL in 2m19s**（含 orchestratorCutoverGate 诚实 SKIP「需人签字」，非通过）

## 3. 本地八测试任务（--max-workers=1）
- 结果：BUILD FAILED，但**全部失败均为已登记基线**，非本轮回归：
  - `OfflinePatchBundleTest`（app，真 UDP 30s 等待上限，偶发/单跑绿）
  - `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（agentNode，本机 `/Users/someone/.local/bin/agy` 装了且 PATH 含它，探针探到已登录→AUTHENTICATED，测试假设无 agy→断言 UNKNOWN 红；探针行为正确，测试环境依赖）
  - `LuciolaNativeDirResolutionTest`（desktopApp，量具自身历史红）
  - core 10 条 luciola 原生库缺失（UnsatisfiedLinkError，需设 `TENON_LUCIOLA_NATIVE` 或指定 -PluciolaNativeDir）
- 其余模块全绿。

## 4. 本地核心链路（针对性重跑，全部 BUILD SUCCESSFUL）
| 链路 | 命令 | 读数 |
|---|---|---|
| bot 桥真链路（ping-bot → 控制面 → BotMessageBridge → 消息库） | `:desktopApp:test --tests '*BotImProductionSeamTest*' --rerun-tasks` | BUILD SUCCESSFUL in 59s |
| 自动化 runScheduleNow（含桥拒收对拍、运行态不推进） | `:desktopApp:test --tests '*BotImProductionSeamTest*' --tests '*Automation*'` | BUILD SUCCESSFUL in 15s |
| 协议帧编解码/白名单/golden | `:core:jvmTest --tests '*Codec*Test*' --tests '*GOLDEN*'` | BUILD SUCCESSFUL in 6s |
| port-invoke 契约 | `:agentNode:test --tests '*PortInvoke*' --tests '*PluginPort*'` | BUILD SUCCESSFUL in 7s |

## 5. 判定
- **本地验证通过**：门禁全绿、核心链路真跑绿、失败项全部为已登记基线（非回归）。
- 这是**进程级/JVM 级**证据，不是真机证据——协议帧 `bot:` 在真机可达、bot 插件真机回消息、跨设备可见性、老 `agent:` 数据真机显示，仍需上真机验证（goal 件1）。
- 未跑真机、未装机、未改代码。
