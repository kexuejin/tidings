# N3 · 平台网络 IO + 周期 tick（luciola NetworkDetector）· 2026-11-20

> 分支 `refactor/n3-platform-io`，基于含 N2 的主线 `4f6986d3`。task-31 rev2。
> 依据 B2 调用矩阵热点（DesktopPlatformKt 地址枚举 12/10/9 帧、NetworkMonitor.pollLoop 3 帧）、
> `DESKTOP-NATIVE-PLAN.md v2` N3。证据口径：文字入库、截图不入库；真实地址只留 sha256-12 指纹。

## 0. 结论

- **地址枚举对拍一致**：Rust 侧与 Kotlin `DesktopPlatformKt` 在当前机器上逐项一致
  （IPv4 1 个、IPv6 8 个、候选总数 9、子网广播 3 个；集合指纹相同）。
  真实地址不入库，采集方式见 §2。
- **没有手写网卡枚举**：接口列表与广播字段都来自上游 `luciola-net` 的
  `NetworkDetector::get_interfaces()` / `local_candidate_addresses()`；本仓只套用 teahouse
  自己的虚拟网卡名判据（utun/feth/tailscale/tun）与"含虚拟口广播"的业务口径。
- **周期 tick**：tokio `NetworkMonitor` 跑在纯 Rust 控制面进程内，注入快照的确定性强判据 +
  真进程 13s 无伪告警。
- **N1 衔接**：`/healthz`、`/v1/peers`、`/v1/host/directories` 在 Kotlin 后端不存在时仍 200；
  `/healthz` 键形状与 Kotlin 版一致，没有新增字段。
- footprint：N1+N2+N3 纯 Rust 控制面 **1,808K footprint / 3,472K RSS**；
  **JVM 仍不能退场**——agent 编排路由（归插件）、桌面 UI/AWT 壳（N4）仍需 Kotlin。
- cargo **81 passed / 0 failed**；门禁 24 项全绿（checksum 85 checked / 0 mismatch）。

## 1. 采集与对拍方法（可复核）

- Kotlin 读数：`jshell --class-path "/Applications/Tenon.app/Contents/app/*"` 直接调
  `com.kapp.tenon.desktop.DesktopPlatformKt.localIpv4Addresses(false)` /
  `localIpv6CandidateAddresses(false)` / `localCandidateAddresses(false)` /
  `subnetBroadcastAddresses()`，打印四个列表。
- 脱敏：原始地址只在本机读数，入库的是 `sha256(address)[..12]` 指纹与数量，
  夹具 `crates/platform-io/cases/kotlin-parity.json`。
- Rust 读数：`NetworkDetector::local_candidate_addresses()` + 上游接口列表的业务过滤；
  测试 `detector_matches_kotlin_capture_on_this_machine` 逐项比对数量与指纹集合。

## 2. 三个口径差的处理（不硬凑）

| 差异 | 现象 | 处理 |
|---|---|---|
| 虚拟网卡 | luciola 候选含 10.233/172.26/100.66 三段（docker/Tailscale），Kotlin 只有 192.168.2.* | 用上游 `get_interfaces()` 的接口名 + teahouse `isVirtualInterfaceName` 判据排除对应地址；不自己枚举 |
| 子网广播 | luciola 默认只返物理口 1 个，Kotlin 含虚拟口 3 个（ZeroTier feth 也要被发现） | 用上游接口自带的 broadcast 字段按 Kotlin 口径筛选；排除 broadcast==自身 IP 的点对点口与 198.18.0.0/15 TUN 基准段 |
| 顺序 | 上游两次枚举的顺序本身不稳定（同机两次采样比对出现不同顺序） | **判据改为集合一致 + IPv4 段在前/IPv6 段在后**；不宣称段内顺序逐项相等——那是"没验到"，且已用反向用例钉住 |

反向验证：`real_detector_returns_stable_snapshot_shape` 先按整向量比较时当场红了
（`["172.26.255.255", …]` vs `["192.168.2.255", …]`），改成集合比较后绿；
`monitor_detects_change_from_injected_snapshots` 还加了"只换顺序不算网络变化"的反向用例。

## 3. 周期 monitor

- `NetworkMonitor::evaluate(before, after)` 是纯函数（注入快照，不靠真实切网）；
  `run()` 用 tokio interval 周期采样，变化时经 broadcast 通道发事件。
- 真进程验证：纯 Rust 控制面起服 13s，日志只有 `[N1-CONTROL] … bound 8788`，**无伪网络变更事件**。
  修复前曾因顺序比较报过一次 `Changed { before: 9, after: 9 }`（数量相同却报变化），
  按集合比较后消失；这个现场已写进 `n3-footprint.txt`。
- "加/删虚拟网卡或切网"的真机网络变更**没验到**（只读预研条件不允许改系统网络），
  量具用注入快照做了确定性验证，不做假声称。

## 4. N1 控制面衔接与边界说明

- `RuntimeState` 持有 `NetworkSnapshot`（构造时由 platform-io 真采）；`/healthz` 的
  `peers/online/httpPort/udpPort` 仍来自 Rust 控制面状态，键形状与 Kotlin 一致。
- `/v1/host/*` 保持 N1 的 Rust 真裁决（200，无 Kotlin proxy）。需要如实说明：
  宿主目录/白名单是**宿主状态**，不是网络 IO；platform-io 没有自然的字段可以喂给它。
  本轮没有为了"用上 platform-io"而伪造 host 数据——`/v1/host/*` 的目录数据仍为空表，
  待 N4 桌面壳接真实 HostDirectoryStore。这是口径澄清，不是完成声明。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 集合判据的假红被抓出并修正；注入快照的周期变化判据 + 仅换顺序反向用例 | ✅ |
| 闸2 输入完备 | Kotlin 采集命令/指纹夹具/真实地址不入库；真机切网"没验到"如实标注 | ✅ |
| 闸3 过程审计 | 三处口径差、假红读数、monitor 伪告警成因记于本文与 footprint 文件 | ✅ |
| 闸4 输出判据 | §1–§4：地址集合一致 / tick 可判 / 断 Kotlin 仍应答 | ✅ |
| 闸5 反向验证 | 向量比较假红、仅顺序变化不算变更、坏 pin（N2）等判据未回退 | ✅ |

门禁 24 项全绿（platformBoundaryGate 绿、checksum 85 checked / 0 mismatch）；cargo 81/0。

## 6. 诚实边界（没验到 ≠ 通过）

- 没有手写网卡枚举，也没有迁 desktopApp 的 AWT 托盘/文件对话（N4）；Kotlin host 实现未删（移动端还要用）。
- 真机切网/加删虚拟网卡的 monitor 响应**没验到**，只做了注入快照的确定性验证。
- 段内地址顺序不稳定，所以只保证"集合一致 + IPv4 在前"，不宣称逐项排序一致。
- JVM 仍因 agent 编排路由与桌面 UI 必需；1,808K 是纯 Rust 进程的读数，
  不能与 Kotlin ~190M 相减当"已省"。
- 本机既有环境性测试失败照旧标注，未拿未校验 dylib 补绿。
