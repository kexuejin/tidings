# N1 · 控制面真裁决（按能力边界裁剪）· 2026-11-20

> 分支 `refactor/n1-control-decide`，基于含 N0 的主线 `4f6986d3`。task-29 rev2。
> 依据 `DESKTOP-NATIVE-PLAN.md v2`、能力边界裁决、B2 调用矩阵、S4 控制面 parity。
> 证据口径：文字入库、截图不入库；采集的 Kotlin 读数已脱敏（去掉 nodeId/IP/正文/时间戳）。

## 0. 结论

- **28 条基础路由由 Rust 真裁决**，Kotlin 后端指向死端口（无进程）时仍逐条应答：
  **0 个 502**，状态码与真实 Kotlin daemon 录制一致（28/28）。
- **`/healthz` 动态值由 Rust 侧状态真出**：`nodeId`、`peers`/`online`、`pending`、
  `pendingGrants`、`uptimeMs`（单调时钟）、端口均来自 Rust，不再读 Kotlin。
- **边界保持**：24 条 `/v1/agent/*`（lead 口径的 21 个唯一路径）**未迁进核心**，
  仍 proxy Kotlin；后端不在时该路由 502，这是"没迁"的诚实读数，不是缺陷隐藏。
  `platformBoundaryGate` 绿。
- **footprint 实测**：纯 Rust 控制面进程 **physical footprint 1,648K / RSS 3,664K**；
  Kotlin 后端（B2/S6 同口径）约 190M。**但 JVM 仍不能退场**：agent 路由、传输、
  桌面 UI 仍依赖 Kotlin（agent 路由在纯 Rust 进程里 502 就是证据）。
- cargo workspace **74 passed / 0 failed**；门禁 24 项全绿。
  `TENON_LUCIOLA_NATIVE` 指向 N0 已验 checksum 的公开源码 dylib（85 checked / 0 mismatch），
  不用未校验二进制。

## 1. 路由范围与口径对账（不谎称全 43 迁完）

| 口径 | 数量 | 处理 |
|---|---|---|
| Rust 路由表 method+path 总数 | **52** | 来自 S4 与 Kotlin `ControlPlane.kt` 逐项对拍 |
| 基础路由（N1 真裁决） | **28 method+path / 26 唯一路径** | Rust handler 真出，不再 proxy |
| `/v1/agent/*` 编排路由 | **24 method+path / 21 唯一路径** | 归插件层，N1 不迁、不删 Kotlin；manifest 与门禁守着 |
| webhook 前缀路由 | 1（不在表中） | S5 明确留 Kotlin |

lead 消息里的"21 条 agent / 25 条基础"按**唯一路径**计数（21 / 26，基础差 1 为
`/healthz` 的 GET 与 OPTIONS 合并口径）；本证据用**method+path**计数（24 / 28），两者口径不同、
差异已逐项列出，没有把 52 条说成"全迁"。

## 2. 真裁决判据（断 Kotlin 后端）

- 测试：控制面 state 的 backend 指向 `http://127.0.0.1:1`（死端口），起 axum 临时端口，
  逐条请求 28 条基础路由（method/path/body 与 Kotlin 录制一致）。
  断言 `status != 502` 且状态码等于 Kotlin 录制值；结果为 **28/28 通过**。
- 独立进程验证：`cargo build --release -p tenon-control-plane` 后直接起二进制
  （本机 8788/18788 起服前确认为空闲），无任何 Kotlin 进程：
  ```
  [N1-CONTROL] release bound 8788 (native base routes, no Kotlin)
  GET /healthz             -> 200 {"ok":true,"nodeId":"tenon-native-node",...,"httpPort":8788,...}
  GET /v1/peers            -> 200 {"peers":[]}
  GET /v1/plugins          -> 200 {"plugins":[],"total":0}
  GET /v1/host/directories -> 200 {"directories":[],"groupPointers":{},"whitelist":[]}
  POST /v1/agent/session   -> 502   （未迁，归插件层）
  ```
- Kotlin 录制（脱敏后）与 Rust 实现的状态码对拍见
  `design/runtime-evidence/n1-record/kotlin-base-routes.txt`（28 行，只保留 method/path/status/键名）。

## 3. 状态来源与实现要点

- `RuntimeState`（`crates/control-plane/src/native.rs`）：nodeId / 端口来自配置；peers、
  messages、pending、directories 由 Rust 侧结构维护；uptime 用 `Instant`。
- 消息发送路径用已验证的 `tenon-protocol::reencode` 做帧合法性收敛，写入 Rust 侧本地消息队列；
  `/v1/inbox` 从同一队列按 `since` 分页读出。
- 插件路由复用 S5 的 `tenon_plugins::PluginHost`（已验证 manifest/Seam/signature 的运行时），
  不引入 agent 编排逻辑。
- flavor 双轨（S4 的 `check_flavor_binding` / `check_request_flavor`）在真裁决路径之前执行，
  异轨请求头仍 403；S4 的 flavor_e2e 已改为适配"基础路由 native / agent 路由 proxy"。

## 4. 190M footprint 拆解与"退场"判断

| 形态 | physical footprint | RSS | 说明 |
|---|---|---|---|
| 纯 Rust 控制面（N1 二进制，无 Kotlin） | 1,648K | 3,664K | 可独立起服并应答 28 条基础路由 |
| Kotlin 后端（既有 B2/S6 读数） | ≈190M | ≈277M | 当前桌面进程 |
| 差值不构成"已省" | — | — | Rust 控制面尚未被桌面壳启动（N4），Kotlin 进程仍在 |

**JVM 仍不可退场**，数据依据：纯 Rust 进程里 `/v1/agent/session` 返回 502；
B2 的 JFR 热帧还包括传输、发现协程与 UI 状态；N2（传输真实现）与 N4（桌面壳）未完成。
N1 的收益是**把 28 条基础路由从"必须 Kotlin"里摘出来**，为后续切断 JVM 依赖铺路，
不是"Kotlin 已退场/已拿到 4MB"。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 28 条逐条状态码对拍 + 0×502 判据；口径差异（唯一路径 vs method+path）列清 | ✅ |
| 闸2 输入完备 | Kotlin 实测采集脱敏入库；native dylib 用 N0 已验 checksum 版；缺库时门禁 SKIP 说"不是通过" | ✅ |
| 闸3 过程审计 | 录制命令、路由分类、纯 Rust 进程读数、checksum 输出记于本文 | ✅ |
| 闸4 输出判据 | §1–§4：28 条真裁决 / healthz 动态值 / 边界保持 / footprint | ✅ |
| 闸5 反向验证 | agent 路由在后端不在时 502（证明未迁、未藏）；首版 not_found 返回 200 被 parity 判据抓出并改 404 | ✅ |

门禁 24 项全绿（含 platformBoundaryGate），cargo 74/0。

## 6. 诚实边界（没验到 ≠ 通过）

- 没有把 24 条 agent 编排路由迁进 Rust，也没有删 Kotlin 对应实现；它们归插件层。
- 传输层仍是 N2 范围：消息发送写入 Rust 本地队列，不等于真实网络送达。
- 纯 Rust 控制面没有被桌面壳/N4 装配启动；footprint 的两个数是分别测的进程，
  不能相减当作已节省的内存。
- Kotlin 录制只覆盖 `{}` 请求体的状态码与键形状，动态值（nodeId/时间戳/对端列表）未做
  逐字节对拍；真实多端流量下的行为仍属未知。
- 全量八模块测试里的既有环境性失败（core 缺 native / LinkK1 超时 / agentNode 本机有 agy）
  非 N1 引入，也不冒充通过。
