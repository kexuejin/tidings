# S11 · Kotlin 后端退场攻坚：A 类迁移 + B 类评估 + C 类重归类 + 内存复测 · 2026-11-20

> 分支 `refactor/s11-final-migration`，基于含 S0–S6 的主线 `edb28368`。
> 依据 task-25 rev3、S6 台账 `tools/migration-coverage-ledger.json` 与
> `design/runtime-evidence/2026-11-20-s6-mixed-closeout.md`。证据口径：文字入库、截图不入库。

## 0. 结论（先说内存目标是否达成）

- **没有达成 Kotlin 后端退场，也没有观察到有意义的 footprint 下降。**
  S11 复测：Rust daemon RSS 2.9M / footprint 1.5M（与 S6 一致）；Kotlin 后端 RSS
  277.4–278.1M / footprint 190.2–190.5M（S6 是 276.5–276.6M / 193.4–194.2M，
  同产物指纹 `261c1e…`）。差异落在采样方差内，**不冒充迁移收益**。
- 卡点不是"15 条全没迁"，而是 **B 类 7 条**（async 巨物 / object 方法 / 真库 / 控制面业务）
  仍由 Kotlin 权威承载；A 类本次再迁 2 个单元，C 类 4 条本就不该算后端分母。
- 台账更新：**native 单元 9 → 11，录制用例 4199 → 4781**；暂留 Kotlin path 仍 15 条，
  但重分类为 **A=4 / B=7 / C=4**，C 类剔除后**真卡住后端的 path = 11**（原口径 15）。
- A 类两单元 rust-anything diff **225/225**、**357/357**，gate 各 **13/13**；
  workspace cargo test 全绿；门禁 16 项全绿（含 platformBoundaryGate）。

## 1. A 类主攻（可迁，逐条 diff N/N + gate）

| path | 处理 | 结果 |
|---|---|---|
| `PeerTagRouter.resolve`（persist） | 函数参数 `(nodeId)->Boolean` 过不了桥 → 改成并行 `online: List<Boolean>` 自定义 wire 类型；bridge→record→port.rs→diff→gate | **225/225**，gate 13/13；产品 `crates/persist` replay 通过 |
| `RecoveryBundle` 定长大端头（persist） | Kotlin `String` 输入 Generator 触发 `unexpected end of hex escape`（删掉自定义输入仍复现，证明是工具侧 String 输入 bug）→ 输入改为 `List<Int>` byte wire、输出保留 hex String | **357/357**，gate 13/13；产品 replay 通过 |
| CliArgv.render（agent-contract） | 嵌套 `List<List<String>>` 泛型擦除；扁平 token 串 wire 可绕，但 `crates/tenon-contract-rs` 不在 S11 写作用域 → 本轮未迁 | A 类剩余，列台账 |
| JsonElement 签名函数（protocol） | 自定义 wire 类型手法已在上面的 wire 单元验证可行，但 `makeEnvelope` 等尚未逐条 record | A 类剩余 |
| golden 未覆盖消息族 | 可补 record 对拍，本轮未做 | A 类剩余 |
| 其它 FileStore 小块 | 需逐块 IO 录制，本轮未做 | A 类剩余 |

**结论**：A 类 4 条里迁了 2 条（都在本仓写作用域内的 persist 模块），另外 2 条受写作用域/
工时限制未迁，原因逐条写在台账，没有"硬凑全迁"。

## 2. B 类评估（async 巨物，给工作量依据，不硬迁）

| B 类 path | 规模/性质 | 拆法与工作量估算 | 结论 |
|---|---|---|---|
| NodeRuntime | 2467 行、协程/suspend/泛型 | 先抽纯判定（超时/去重/状态转移）为 top-level fun 再 record；估计 15–25 人日，且运行时（socket/协程调度）无法过桥 | **拆部分**，整体必须留 Kotlin |
| NodeOutbound | 1513 行；clamp 族 627 例已迁 | 余下多为 async 发送/退避路径；估计 8–12 人日 | **部分迁**，主体留 Kotlin |
| object 方法（Codec/Driver/…） | S-P 统计 287 个 | 逐个提取 top-level + record，约 30–60 人日 | 本轮不动，留 Kotlin |
| SQLDelight MessageStore / FTS 真库 | 真库迁移 + FTS 不变量（21 GB 事故） | rusqlite 完整替换 + 真机验证，估计 10–15 人日且高风险 | 只保留内存库复现，真库留 Kotlin |
| 控制面业务逻辑（会话/台账/对端通信） | axum 目前 100% fallback 反代 | 需 Kotlin 状态全量镜像 + 长期 shadow diff=0 后切裁决，估计 20+ 人日 | 留 Kotlin |
| /healthz 动态值 | 依赖 NodeRuntime | 随 B 类 NodeRuntime | 留 Kotlin |
| DriverModelFlags / 其余 object 方法 | agent-contract 侧 object | 同 287 个方法项 | 留 Kotlin |

**B 类结论**：在不破坏"发送侧不产出注定被拒的帧"与 FTS 不变量的前提下，
7 条都不是几小时能拆完的；把它们全迁才可能让 Kotlin 退场，当前工时与风险不允许，
因此**不能宣称内存目标达成**。

## 3. C 类重归类（不属于后端退场分母）

台账 4 条 C 类已从"待迁 path"剔除：
- `Tauri iframe UI / CSP / withGlobalTauri` → 桌面壳装配（S7），不是 Kotlin 后端常驻理由；
- `net.fetch / ai.complete / storage` 等 stub seam → S10 插件能力线；
- `AgentProvider` 进程启动 → S10 插件线；
- `/v1/webhook/*` 前缀路由 → S5 明确留 Kotlin 的路由形态，非后端核心口径。

审计器新增判据：C 类标 `backend_blocker=true` 即红。反向验证：临时把 webhook 那条改成 blocker →
`control-plane/webhook 前缀路由 …: C class must not be a backend blocker` **FAIL**，恢复后绿。

## 4. 台账与全后端 replay

- `tools/migration-coverage-ledger.json` sha256 由 S6 的 `2e7179…` 更新为本轮重算值（审计器每次打印）。
- 审计读数：6 模块 / **11 native 单元** / **4781 录制用例** / 15 Kotlin path（A=4 B=7 C=4）/
  **真卡住后端 11**；`full_backend_lift_claimed=false`，`full_backend_fallback_rate=unmeasured`。
- 反向验证（继承 S6）：把 `full_backend_lift_claimed` 改 true → audit `--check` 与 Rust 量具双红。
- workspace `cargo test`：全部绿（含新增 tag/wire replay）；native 覆盖部分 diff=0；
  B 类未覆盖部分明确 fallback Kotlin。

## 5. 混合内存复测（首要目标读数）

量具同一把（`tools/migration-coverage-measure.sh` sha256
`84c556c36df98436c45fc5a7164f285296d49b85e6d740b2bedb4f52a443ac16`），只读附着、3 点采样。

| 进程 | S6 读数（RSS / footprint） | S11 读数（RSS / footprint） | 结论 |
|---|---|---|---|
| Rust front-door daemon | 2.9M / 1.5M | 2.9M / 1.5M | 不变 |
| Kotlin 后端（Tenon.app --background，指纹同为 `261c1e…`） | 276.5–276.6M / 193.4–194.2M | 277.4–278.1M / 190.2–190.5M | 无有意义下降，方差内 |
| 两进程合计 | ≈279.5M / ≈195.5M | ≈280M / ≈192M | 仍未兑现 4MB |

**没有拿未校验 dylib 补读数**；`/healthz` 两次都 200。因为新迁的 A 类 Rust 单元**没有接进生产
JVM 调用点**（本轮写作用域内只做产品端口 + replay，未改 agentNode 消费侧），Kotlin 进程的内存
不会因这两个单元下降——这与读数一致，也是"退不了场"的直接原因之一。

## 6. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 审计新增 A/B/C 分类判据 + 反向红；String 输入工具 bug 用 byte wire 绕过并证明 | ✅ |
| 闸2 输入完备 | 产物指纹/量具 sha256/采样条件入库；内存无下降如实标注 | ✅ |
| 闸3 过程审计 | A 类两单元 diff/gate、B 类工作量、C 类理由、台账迁移前后读数记于本文 | ✅ |
| 闸4 输出判据 | §1–§5 | ✅ |
| 闸5 反向验证 | 假 lift 声明红、C 类 blocker 红、工具 String bug 复现后换 wire | ✅ |

门禁 16 项全绿（含 platformBoundaryGate 与 platformBoundaryGateSelfTest），
golden vectors / 帧预算 / 取值域反向验证未回退。

## 7. 诚实边界（没验到 ≠ 通过）

1. **Kotlin 后端没有退场，内存目标未达成**；当前仍 ≈192M footprint 混合水位，不是 4MB。
2. A 类只迁了 2/4 条，且没有接生产调用点（shadow 未接）——不能算"后端 path 下降"的真实收益。
3. B 类 7 条只给评估，没有完成迁移；整体退场需要 NodeRuntime/真库/控制面业务全部替换。
4. C 类重归类只是口径修正，不是代码迁移；它们本来就不该计入后端分母。
5. 全量八模块测试中的既有环境性失败（core 缺 luciola native / LinkK1 真链路超时 /
   agentNode 本机有 agy）非 S11 引入，也不冒充通过。
