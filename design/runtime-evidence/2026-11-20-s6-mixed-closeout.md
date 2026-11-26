# S6 · 混合收口：迁移覆盖率台账 + 混合常驻内存实测 · 2026-11-20

> **归档注（3c-2 完整剥离第四批）**：本文记录的 native 迁移口径 / 覆盖率与 fallback 率量具
> 已在 3c-2 完整剥离中整体退役（native 库与 bridge 均已从 HEAD 移除）。本文作为
> **历史读数**保留，叙述的事实不改写；当前口径见 `rust-strip-step3b-remaining-crates.md` §8。

> 分支 `refactor/s6-closeout`，基于主线 `edb28368`（含 S0–S5）。
> 判据来源：task-19 rev6 的裁决（**不硬 lift**——各阶段 fallback 1.0→0.0 只是纯函数单元的
> 量具，不是全后端）。本轮只做只读观测 + 新增量具，不碰 core/、agentNode/ 与已有 crates 模块。

## 0. 结论（先把边界说死）

- **全后端 fallback 率：unmeasured（没验到）**。S1–S5 的 1.0→0.0 是各自**纯函数单元**的量具，
  本台账不把它冒充成全后端数字。
- 迁移覆盖率台账入库：`tools/migration-coverage-ledger.json`（sha256
  `2e7179281c57ad83740a8d15a725a188e41f3ba404d33b0e0c6e8269d8c59d95`）+
  审计器 `tools/migration-coverage-audit.py` + Rust 量具 `crates/migration-coverage/`。
  读数：**6 模块 / 9 个 native 单元 / 4199 条录制用例 / 15 条暂留 Kotlin code path（逐条带原因）**。
- 全后端 replay：workspace `cargo test` **54 passed / 0 failed**；native 覆盖部分 diff=0；
  未覆盖部分**明确标 fallback Kotlin**，未拿未覆盖输入硬切 native。
- 混合常驻内存实测（两进程分别采样）：Rust front-door daemon **RSS 2.9M / footprint 1.5M**；
  Kotlin 后端（本机已安装 Tenon.app，后台常驻）**RSS 276.5–276.6M / footprint 193.4–194.2M**，
  `/healthz` 实测 200。两进程合计水位 **RSS ≈ 279.5M / footprint ≈ 195.5M**。
- **绝不宣称已达 4MB**：纯 Rust daemon 4MB 是 FINAL-PLAN 的参照，本轮 Rust 进程本身约 1.5–2.9M，
  但 Kotlin 后端仍在常驻（194M footprint），净收益尚未兑现。门禁 16 项全绿，
  `platformBoundaryGate` 确认没把 orchestration 塞进核心。

## 1. 迁移覆盖率台账（数字来自各阶段证据，不是估算）

| 模块 | native 单元（录制用例） | 暂留 Kotlin 的主要 code path | 原因（摘要） |
|---|---|---|---|
| agent-contract | source-create 871 / driver-keys 883 / driver-cooldown 885 | CliArgv.render、其余 object 方法 | 嵌套 `List<List<String>>` 触发 record ClassCastException；287 个 object 方法不可直接过桥 |
| protocol | agent-ack-domain 459 / golden-vectors 46（31 条重编码逐字节一致） | JsonElement 签名函数、golden 未覆盖消息族、object 方法 | S-P：JsonElement 过不了桥；只录了 46 条线上向量 |
| session | clamp-family 627 | NodeRuntime 2467 行、NodeOutbound 其余路径 | async / suspend / generics 过不了桥，只迁 top-level 纯函数 |
| persist | field-escaping 428 | SQLDelight MessageStore/FTS 真实库、其它 FileStore | Rust 只在内存库复现不变量；真库迁移与真机 21GB 场景没验到 |
| control-plane | 路由表 + flavor 守卫（源码对拍，无 record cases） | 业务逻辑、webhook 前缀路由、/healthz 动态值 | Rust axum 是 100% fallback 反代 + shadow 观测，不裁决 |
| plugins | 运行时（20 项 cargo 测试，非 record cases） | Tauri iframe/CSP、stub seam、AgentProvider 进程启动 | 无 Tauri 宿主；其它 seam 只有权限门（stub:true）；进程启动需单独威胁模型 |

录制用例合计 871+883+885+459+46+627+428 = **4199**，与入库 fixture 的 JSON 值数逐项相等
（审计器按 JSON 值计数，不按物理行：`cooldown.jsonl` 含 8 行由自定义输入换行产生的片段，
物理行 893、JSON 值 885——这是录制格式瑕疵，不在本轮写作用域修复）。

## 2. 全后端 replay 的诚实口径

- `cargo test`（workspace）：**54 passed / 0 failed**，覆盖 9 个 native 单元的全部录制用例与
  各阶段反向验证。
- **native 覆盖部分 diff=0**（各 crate 的 replay 测试逐条对拍）。
- **未覆盖部分明确 fallback Kotlin**：台账 15 条 path 全部带原因；控制面是 100% fallback 反代；
  protocol 非 golden 族、session async 巨物、persist 真库、plugins stub seam 都**没有**被计为 native。
- `tools/migration-coverage-audit.py --check`：OK，未发现"全后端 lift / fallback=0 / 删 fallback /
  删 kill switch / 未覆盖输入强制 native"的声明。
- **量具自检（反向）**：临时把台账 `full_backend_lift_claimed` 改成 true →
  audit `--check` 报 `honesty.full_backend_lift_claimed must be false`，Rust 量具
  `honesty_boundaries_are_encoded_not_assumed` **FAILED**；恢复后两者复绿。

## 3. 混合常驻内存实测

### 量具与条件

- 量具 A：`tools/migration-coverage-measure.sh`（sha256
  `84c556c36df98436c45fc5a7164f285296d49b85e6d740b2bedb4f52a443ac16`），**只读**附着 pid，
  RSS=`ps -o rss=`、footprint=`vmmap -summary`；不启动/不终止被测进程。
- 量具 B（Kotlin 侧参照）：仓内既有 `tools/measure-desktop-footprint.sh`（未改）。
- 采样：每进程 3 点、间隔 2–3s；起服前 `lsof` 确认 8788/18788 均空闲；两进程测完即 kill。
- Rust 进程：`tenon-front-door` release 二进制，绑定随机空闲端口（避免与 Kotlin 控制面端口冲突）。
- Kotlin 进程：`/Applications/Tenon.app/Contents/MacOS/Tenon --background`，
  `Contents/app` 下全部 jar 拼接 sha256 =
  `261c1e7ce1013467f89c8036f9b2917b1ac729ca83220e50197678b23909373c`。

### 读数

| 进程 | RSS | macOS physical footprint | 状态 |
|---|---|---|---|
| Rust front-door daemon | 2.9M / 2.9M / 2.9M | 1488K（三点一致） | 起服日志 `[FRONT-DOOR] ready` |
| Kotlin 后端（Tenon.app --background） | 276.6M / 276.5M / 276.6M | 193.4M / 194.1M / 194.2M | `/healthz` 200，nodeId/udpPort 17878/httpPort 8788 正常 |

合计（两进程，分别是独立地址空间）：**RSS ≈ 279.5M，footprint ≈ 195.5M**。

### 与两个参照的诚实对比

| 参照 | 数值 | 与本次读数的关系 |
|---|---|---|
| 纯 Rust daemon（FINAL-PLAN §0/§7） | 4MB | **本次 Rust 进程本身约 1.5–2.9M，但 Kotlin 后端仍常驻 194M footprint；当前混合水位 ≈ 195.5M，远不是 4MB。** 4MB 只在 Kotlin 完全退场后兑现 |
| 调优 KMP（design/runtime-evidence/2026-10-23-desktop-footprint-after.txt §2） | 373.4M footprint | 那批读数在 `--force-gc`/固定 JVM 参数/当时产物指纹 `cb02bc…` 下取得；本次已安装产物指纹 `261c1e…`、未 force-gc、条件不同，**不能把 194M 与 373.4M 的差当成 Rust 迁移收益** |

结论：当前是**混合水位**，内存净收益尚未兑现；任何"已达 4MB"的说法都与本读数矛盾。

## 4. 距离真正 lift 还差什么

1. **JsonElement 签名函数**：`makeEnvelope(JsonElement)` 等仍留 Kotlin，需换成自定义 wire 类型才能过桥。
2. **287 个 object 方法**：逐单元提取为 top-level 纯函数并各自 record→port→diff，不能整目录硬迁。
3. **session/persist 有状态层**：NodeRuntime 的协程/泛型、SQLDelight 真库与 FTS 触发器需要完整替换
   并在真机验证（docsize≡entity、老库迁移、VACUUM）；当前只有纯函数与内存库复现。
4. **控制面业务裁决**：axum 目前是 100% fallback 反代 + shadow；要让 Rust 裁决必须先让
   shadow 台账在真实流量上长期 diff=0，并覆盖全部 /v1/* 与插件路由。
5. **插件 stub seam**：net.fetch / ai.complete / storage 等只有权限门，需接真实 IO；
   Tauri 宿主（iframe/CSP/withGlobalTauri）尚未装配。
6. **webhook 前缀路由**与 orchestration 归插件的边界仍需 S5+ 后续处理；
   platformBoundaryGate 守着"大脑不进核心"。
7. **luciola 版本对齐**：Rust 侧直链公开 0.11.0，JVM 侧是 0.11.0-local.3；跨端同进程共存、
   版本对齐与真链路均未验到，需在发布物层面统一后再谈传输层 lift。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 审计器按 JSON 值计数修正了物理行虚高；反向注入假 lift 声明必红 | ✅ |
| 闸2 输入完备 | 起服前查端口；产物指纹与量具 sha256 入库；缺 native/不同条件的参照都标"不能比" | ✅ |
| 闸3 过程审计 | 台账 sha256、两进程读数、参照指纹差异、反向验证记于本文 | ✅ |
| 闸4 输出判据 | §1–§4：9 单元 / 4199 用例 / 54 cargo 测试 / 混合读数 / lift 清单 | ✅ |
| 闸5 反向验证 | 假 lift 声明 → audit + Rust 量具双红；恢复复绿 | ✅ |

门禁 16 项全绿（含 platformBoundaryGate 与 platformBoundaryGateSelfTest），
`tools/unused-imports.py --check` OK。

## 6. 诚实边界（没验到 ≠ 通过）

- **全后端 fallback 率未测量**；台账里的 0.0 只属于已覆盖的纯函数单元，不是全后端。
- 混合 footprint 是**两个独立进程分别采样后相加**，不是单进程 RSS；RSS 含共享页，
  只适合同机横向比。
- 本机安装的 Tenon.app 产物指纹与 2026-10-23 证据不同且来源未核实；本次读数只对这份产物成立。
- 本机缺 luciola native 库导致的环境性测试失败照旧如实标注；**没有**拿未校验 dylib 补内存读数。
- 没有执行 rust-anything app lift，没有删任何 Kotlin fallback / kill switch。
