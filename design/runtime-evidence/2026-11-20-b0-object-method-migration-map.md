# B0 预研：object 方法可迁移性地图（只读，零生产代码改动）

> 分支 `refactor/b1-spike`，基于主线 `00757822`（含 S0–S6/S10/S11）。task-26 rev2。
> 依据：S11 证据的 B 类工作量评估、S-P 的 287 object 方法结论、memory 首要目标裁决。
> **本轮只读**：脚本与产物只写在 design/runtime-evidence/，没有改任何生产代码。

## 0. 关键结论（先回答"JVM 能否退场"）

**数据不支持"整体退场可行"的结论。** 按自动枚举，object 方法里 X 类占比很低
（canonical 口径 **0.4%**，全范围 **6.6%**），表面上"大部分能迁"；但：
1. 这份枚举**只覆盖 object 内的方法**，而真正卡住 JVM 常驻的 B 类是 **class 级 async/IO**
   （NodeRuntime 2467 行、NodeOutbound 1513 行）、**SQLDelight 真库/FTS**、**控制面业务**
   与 `/healthz` 动态值——它们不在 287 的统计分母里。
2. X 类虽少但位于热路径（suspend 传输、文件删除、UI 文本桥的 suspend 实现），
   只迁 P/S 不会让这些 X 类消失，JVM 仍要常驻。
3. 本轮是静态只读分析，**没有运行时热路径 trace**——无法证明"迁完 P/S 后 Kotlin 确实不再被访问"。
   这是"没验到"，不是"验到可行"。

**因此：object 方法迁移是必要但远不充分的一步；不能据此宣称 4MB 可达。**
真实工作量区间见 §4（object 方法本身约 30–60 人日，加上 class 级阻塞约 60+ 人日）。

## 1. 自动枚举与口径对账（脚本可复核）

脚本：`design/runtime-evidence/b0-enumerate-object-methods.py`；
逐符号清单：`design/runtime-evidence/b0-object-methods.json`（609 条，含文件:行号/对象/符号/分类/证据）。

扫描范围为 `core/src/commonMain`、`core/src/jvmSharedMain`、`core/src/jvmMain`、
`app/src/commonMain`、`agent-contract/src/main`。脚本屏蔽注释与字符串后匹配
`object ... {` / `companion object {`，只取对象体一层的 `fun`，并记录 P/S/X 判据证据。

| 口径 | 数量 | P | S | X | 说明 |
|---|---|---|---|---|---|
| 全范围（5 个根，含 companion/private/internal/新增桥对象） | **609** | 456 | 113 | 40 | 当前代码库的完整枚举 |
| canonical（S-P 287 的可复核近似）：`core/src/commonMain`、非 companion、非 private/internal | **285** | 232 | 52 | 1 | 与 S-P 的 287 差 2，属工具版本/注释解析口径差（见下） |

差异口径说明（不是估算）：S-P 的 287 来自早期 whole-app 分析的 object 方法统计；
本脚本在本工作树按上述过滤得到 285，差 2 个单位，可能来自期间新增/删除的两个 public 方法或
注解行解析差异——**没有把差异藏起来**。609 − 285 = 324 的构成为：app/ 117 + agent-contract/ 40
+ core 其它源集 47 + companion 79 + private/internal 50 + 新增 JNI/shadow 桥对象约 60（有重叠，
按脚本逐条可核算）。

分类判据（写在脚本里、可复核）：
- **X**：签名含 `suspend`/`Flow`/协程，或函数体出现文件/网络/时钟/随机/并发原语/可变状态写入。
- **S**：函数体引用本 object 的 `const val`/`val` 成员（取值域、常量表），可把状态作参数传入。
- **P**：其余纯变换（字符串/集合/数值/JSON）。

## 2. 三类数量、代表符号、策略与工作量

| 类 | canonical 数量 | 代表符号（文件:行号见 JSON） | 迁移策略 | 估算工作量 |
|---|---|---|---|---|
| P | 232 | `ArtifactVerification.verify`、`PeerTagRouter.resolve`、`RecoveryBundle.exportIdentity`、`IpAddressUtils.isLanAddressLiteral` | 抽 top-level fun → rust-anything record/diff/gate；注意 `Codec.kt` 的 62 个多是单行委托门面，真实逻辑在 `CodecWire`/`CodecAgent` | 每 10 个约 1–1.5 人日（含 fixture 与回放），232 个约 **24–35 人日** |
| S | 52 | `AgentDuties.normalize`、`AgentSenderId.of`、`CodecGroup.validateGroup`、`CodecMsg.recallPayload` | 把 object 的 `ALL`/`VALUES`/`PREFIX` 等作为入参传入，改成参数化纯函数；取值域仍以 Kotlin 单一源为准并加源码守卫 | 每 10 个约 1.5–2 人日，52 个约 **8–10 人日** |
| X | 1（canonical）/ 40（全范围） | `TransferPartSweeper.discardPartFile`（文件删除）、`TransferManager` companion 的 `receiveMessage`/`openScreen`（suspend）、`QuestNoticeDelivery.deliverWithRetry` | 不能拆成纯函数；保留 Kotlin 或改写为 Rust 侧 tokio/文件 IO 并做专门威胁模型 | 全范围 40 个约 **20–30 人日**，且改完仍需真机验证 |

**传递性检查**：脚本补采了调用引用（`b0-transitive-analysis.json`），P/S 中按符号直接调用 X
的数量为 **0**；这不等于"无耦合"——协程调用常经 scope/lambda 间接发生，静态符号匹配看不到，
属**没验到**。

## 3. 依赖图与并行批次

```
[object 方法 P/S]  ──(Codec/CodecWire/CodecAgent 校验)──┐
        │                                               │
        ├── [真实库 FTS / SQLDelight MessageStore] ──────┤
        │      (docsize≡entity, 触发器, 老库迁移)        │
        │                                               ├── [控制面业务：会话/台账/对端通信]
        └── [X: suspend 传输 / 文件 IO] ─────────────────┘          │
                                                                   ▼
                                                    [/healthz 动态值: nodeId/peers/pending/uptime]
```

- **必须先迁**：Codec/CodecWire/CodecAgent 的校验族（P/S，约 100 个）——FTS 与控制面业务都
  依赖"帧能正确解码"这一前提；且 golden vectors 已给出逐字节判据，风险最低。
- **可并行**：`IpAddress`/`ConvId`/`LinkFrames`/`AgentMemberName`/`AgentSenderId` 等纯字符串与
  取值域工具（不同文件之间无依赖），以及 FileTransfer/CodecGroup/CodecShare/CodecScreen 的形状校验。
- **最后迁 / 留 Kotlin**：X 类 suspend 传输与文件 IO、真实库 FTS、控制面业务、/healthz 动态值。

**并行批次建议**（按文件分组，canonical P/S 共 284 个分布于 56 个文件；下列为最大几组）：

| 批次 | 文件 | P/S 数量 | 可否并行 |
|---|---|---|---|
| B1 | `protocol/Codec.kt` | 62 | 与 B2 并行（门面委托，改动量小） |
| B2 | `protocol/CodecWire.kt` + `CodecAgent.kt` | 32 | 与 B1 并行；须先于 FTS/控制面 |
| B3 | `protocol/IpAddress.kt` + `ConvId.kt` + `FileTransfer.kt` | 33 | 完全并行 |
| B4 | `persist/RecoveryBundle.kt` + `protocol/CodecGroup/Profile/Screen/Share` | 33 | 完全并行 |
| B5 | 其余 51 个小文件（各 ≤5 个方法） | 124 | 按文件任意切分给多 agent |

## 4. 工作量区间与"能否退场"判断

- object 方法本身：P 24–35 + S 8–10 + X 20–30 = **52–75 人日**（含测试与 gate）。
- class 级阻塞（NodeRuntime/NodeOutbound 余下部分、真库 FTS、控制面业务）在 S11 评估为
  **53–72+ 人日**（15–25 + 8–12 + 10–15 + 20+）。
- **合计约 105–147 人日**，且这是"纯迁移"估算，不含真机验证与灰度 shadow 观察时间。

**判断**：在 X 类占比低的前提下仍**不能**推出 JVM 可退场——因为退场的充分条件是"所有仍被
热路径调用的 Kotlin code path 都消失"，而本枚举未覆盖 class 级 async/IO，也没有运行时
trace。要做出"可以 lift"的判定，必须先补一份**运行时 Kotlin 调用矩阵**（哪些对象/类在
daemon 常驻期间仍被访问），那是下一步预研；本轮数据只支撑"object 方法可分批迁"，
**不支撑"迁完就能退场/拿到 4MB"**。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 脚本屏蔽注释/字符串、给每方法带分类证据；口径差异逐项对账（609/285/287） | ✅ |
| 闸2 输入完备 | 5 个源根全扫；缺运行时 trace 明确标"没验到" | ✅ |
| 闸3 过程审计 | 脚本 sha256 `bd933fb2589e1c1c30b645a4688ce711df39b1d8fa5c718defd3b48cf7490def`；inventory `27003b9b0b07d405914a697b0e4ea82d192a7132f88f779a3866a423983da20b`；transitive `c000ff4185809576c18c59c06dd7e8a5779fd537606d7029abf6da7a3f5fe88b`；分类规则写在脚本头部 | ✅ |
| 闸4 输出判据 | §1–§4：数量/代表符号/策略/批次/依赖图/可行性判断 | ✅ |
| 闸5 反向验证 | 口径差异不藏、X 低占比不等于可行、传递性 0 不等于无耦合 | ✅ |

## 6. 诚实边界（没验到 ≠ 通过）

- 本轮**只读**：没有改任何生产代码，也没有跑运行时热路径 trace。
- 分类是静态启发式：X 可能漏掉经 helper 间接发生的 IO；S 的"状态作入参"仍需逐条记录真源。
- 609 与 S-P 287 的差 2 未逐条定位到具体符号（期期间代码变动/解析差异），如实标注。
- 不能据本报告宣称内存目标可达；只能作为后续分批迁移与并行拆批的依据。
