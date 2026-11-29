# ARCH-D：架构文档如实更新 — 2026-11-21

> 任务：task-57（revision 2），架构收口⑥。工作树 `refactor/arch-d-docs`，基线 `24c1e1cc`。
> **只改文档与判据说明，未改任何生产代码**：`ARCHITECTURE.md`、`README.md`、
> `tools/platform-boundary-whitelist.json`（仅 `note` 字段）、本证据。
> 依据：独立架构 review `independent-architecture-review.md` 的 A4 / A6 与文档不符专区 D1–D7；
> 用户裁决「Tauri 扶正唯一桌面、旧 desktopApp 退役、编排层冻结另评」；`ARCH-CLOSEOUT-PLAN.md`。

## 0. 结论

架构文档已从「只描述 Kotlin/Compose 栈」更新为「描述实际双栈收口形态」：桌面 Tauri 唯一、
Rust 核心 crates、Web UI(Lit)、移动端 KMP/Compose 不动、Kotlin orchestration 冻结归插件层；
三控制面关系与「命令层单一写入口」作为**收口目标**写明，不宣称未完成项已完成。
README 改为产品口径；能力边界判据说明改为如实的黑名单口径并写明 TaskCard 归属。

## 1. 改动逐项

| 文件 | 改动 | 核对 |
|---|---|---|
| `ARCHITECTURE.md` | §1 原则重写（桌面单一形态 / 移动端不变 / 基础与大脑分离 / 命令层单一写入口 / 看板即投影 / TaskCard 归属）；§2 拓扑图与 §2.1 模块职责改为 Tauri+Rust+Web+移动+冻结编排；§3 增规则 6–9；§4 增 crates/ 与 desktop-native/ 源集树；§7.1 改为三控制面表 + 唯一写入口；§7.4 加「冻结编排」状态说明；§8 增 §8.1.1 桌面视图库（`ui.db`）与两库差异；§10 增 cargo/npm/Tauri 验证命令并修正 Gradle 任务清单 | 新栈词频：Rust 21 / Tauri 17 / `crates/` 13 / ui-data 11 / Lit 11（原全为 0） |
| `README.md` | 改为产品口径：桌面 Tauri、常驻约 64 MB（不宣称 4 MB）、插件化差异化、bot 一等公民、看板即投影、数据本地；模块结构反映新栈与退役/冻结状态；桌面构建命令改为 npm + cargo；质量门禁保留三处同源清单原文 | 无日期、无过程叙述、无内部函数名（见 §3 检查）；门禁清单集合未变 |
| `tools/platform-boundary-whitelist.json` | 仅改 `note`：明确 gate 实为 `deniedMarkers` 黑名单匹配，`baseCapabilities` 只打印、不参与机器判定；写明 TaskCard 状态/推送/聚合字段属插件层工单数据，`ui-data` 只提供存储与投影，简化状态转移是待收口偏差 | JSON 校验通过；`ruling`/`baseCapabilities`/`scanRoots`/`deniedMarkers` 未动 |

## 2. 文档不符专区 D1–D7 逐条处置（基线 24c1e1cc 现场复核）

| # | 原问题 | 本次处置 | 状态 |
|---|---|---|---|
| D1 | `ARCHITECTURE.md` 只讲 Kotlin/Compose，`§7.1` 称 agentNode 由 desktopApp 同进程承载 | 重写 §1/§2/§4/§7.1/§8/§10；明确桌面 Tauri 同进程起 Rust axum，agentNode 为冻结 JVM 装配面 | **已修** |
| D2 | whitelist note 称 `baseCapabilities` 为「白名单」，实现只打印、判定靠 `deniedMarkers` 黑名单 | `note` 改为如实口径；`platform-boundary-gate.py` 实现未改（CR-H4 生命周期假绿已在 `24c1e1cc` 修复，本轮不重复） | **已修（措辞）** |
| D3 | `AGENTS.md:291` 数据目录契约写 `~/Library/Application Support/榫卯 Tenon`，Tauri 实际用 `std::env::temp_dir()`（`desktop-native/src/main.rs:213,296`） | 架构文档 §8.1.1 只如实写「按 flavor 隔离的 ui.db」，不宣称落在平台数据目录；`AGENTS.md` 契约表未改（超出我的写作用域，且目录决策需产品/代码侧裁定）。**如实标注未修**，已报 lead | **如实标注未修** |
| D4 | 看板投影源不同：Kotlin 消息表单卡槽 vs Rust 独立 `task_cards` 表 | §8.1.1 明写「两者当前不是同一张物理表，跨端一致性依赖实体规格对拍守卫，而非数据库复制」 | **如实标注** |
| D5 | `crates/control-plane/src/native.rs:3` 注释「25 条基础路由」，实际 28 | 本工作树复核：`ROUTES` 共 52 method+path，过滤 `/agent/` 后基础 28（与 N1 证据一致）。注释属代码，超出「只改文档」范围，未改；已报 lead 转代码 owner | **如实标注未修** |
| D6 | `cmd_plugin_set_enabled` 注释称「真改插件宿主状态」，实际 `/v1/plugin/toggle` 返回 ok 桩 | 基线 `24c1e1cc`（task-51 CR-H5）已修：toggle 真调 `plugin_host.enable/disable`，未加载 404、失败 500；install/task/action 返回 501 不假装成功。文档按修后状态写 | **已由代码修复** |
| D7 | 选型文档称移动端经 UniFFI 调 Rust core，`jni-glue/` 实际只有 `e2e.sh` + `.gitignore` | 架构文档 §2.1 写移动端保持 KMP/Compose + Kotlin 内核，不宣称 UniFFI 桥；`jni` crate 标为机制验证/shadow（非产品路径）。选型文档属未入库工作材料且已被「移动端不动」裁决取代 | **如实标注** |

补充说明：架构 review 中 A9 引用的三处 Rust 语义漂移（inbox `seq` vs `at` 游标、4096 硬上限、`GROUP_TEXT_KEYS` 缺 `topic`）已在基线 `24c1e1cc` 修复——现场复核：inbox 用 `m.at > since`、`decode_verdict` 用 `text_limit`、Rust 白名单已含 `"topic"`。本轮文档据修后状态写，不重复列为现存问题。

## 3. 约束核对

1. **README 产品口径**：无日期、无过程叙述（grep `20xx-xx`/`已交付`/`未落地`/`本轮`/`task-`/`P0` → 0 行）；内存表述为产品级「约 64 MB」（原始读数 63.6M footprint 见 `design/runtime-evidence/2026-11-20-n4a-tauri-shell-jvm-exit.md`，按 AGENTS §6 不在 README 写真机读数）。
2. **只文档 + note**：`git diff --stat` 仅三份文档 + 本证据；未改 `.rs`/`.kt`/`.ts`/`.py`/`.yml` 与判据数据字段。
3. **门禁清单三处同源**：首轮（ARCH-B 落地前）用 `GateListSyncGuardTest` 同口径抽取（`:cjkLiteralGate` 锚点），AGENTS / README / ci.yml 三份门禁任务集合均为 23 条且相等；测试任务清单原文未动。与 s8-builder 确认：ARCH-C 只加非 `:` 开头 shell 命令（cargo/npm/tauri），不新增 `:xxxGate`。ARCH-B 落地后的同步见 §5。
4. **JSON 有效**：`python3 -c "json.load(...)"` 通过；`note` 之外字段逐字未变。

## 4. 未验到 / 边界

- 未重跑门禁与 cargo/npm 构建：本轮只改 Markdown 与 JSON 说明，不改可执行代码；文档一致性用逐条 grep 与集合比对核对。
- D3（数据目录）与 D5（路由数注释）是代码侧问题，本轮按「如实标注」处理并报 lead，不擅自改代码或改 AGENTS 契约表。
- ARCH-A/B/C 仍在进行：命令层单一写入口的**完整不变量守卫**、CI/release 新栈接入，均按「目标/收口方向」写，未宣称已完成；三栈实体规格 parity 已由 ARCH-B 落地并纳入清单（§5），待其余落地后再对一次文档与门禁清单。

## 5. 追加同步：ARCH-B 新门禁纳入三处清单

ARCH-B（reviewer-code，commit `3fcb91ad`）落地两把新 Gradle 门禁并明确无其它 `:xxxGate`：

- `:entitySpecParityGate`：`agent-contract/entity-spec.json` 与 Rust `ui-data` / 桌面 Web UI(TS) / Kotlin 三栈投影逐项对拍。
- `:entitySpecSelfTest`：量具反向自检（spec 少值/重复、Rust 退 4 值、TS 去 `approval`、Kotlin 少一态、Rust 字段改名，7/7 报红）。

**本轮同步**（只文档，未改代码）：
- `AGENTS.md` §1 门禁命令清单加入两条；§2.1 门禁表补两行说明；并把 `platformBoundaryGate` 行的「白名单」措辞改成与 §3/whitelist note 一致的如实黑名单口径。
- `README.md`「质量门禁」清单同步加入两条。
- `.github/workflows/ci.yml` 归 s8-builder（ARCH-C）写作用域，我已把确切任务名发他；他已在 `refactor/arch-c-ci` 的 `236b791a` 把两条加在 `:topicWireGateSelfTest` 之后（YAML 解析通过）。因两处改动在不同 worktree、各自基于 `24c1e1cc`，各自本地快照都不齐（本树 AGENTS/README 25 / ci 23；ARCH-C 树 AGENTS/README 23 / ci 25），**不能以任一单树快照判同步**。

**跨 worktree 只读复核**（用 `GateListSyncGuardTest` 同口径抽取，AGENTS/README 取自 `arch-d-docs`，ci.yml 取自 `arch-c-ci`，未改任何文件）：

| 来源 | 门禁数 | 含两条 entitySpec |
|---|---|---|
| `AGENTS.md` @ arch-d-docs | 25 | 是 |
| `README.md` @ arch-d-docs | 25 | 是 |
| `ci.yml` @ arch-c-ci（`236b791a`） | 25 | 是 |

模拟合并后三处集合**相等**（25/25/25）。这是跨树证据，不等于「合并后的最终树上真跑过门禁」——s8-builder 明确其 worktree 未含 ARCH-B 的工具文件与任务注册，两条门**未本地真跑**，只验了 YAML 形状；全量门禁与 `cargo test` / `npm build` 的最终校验须在 lead 合并后做。
- `tsc --noEmit` 为非 `:` 命令，按约定不进三处 Gradle 清单；ARCH-B 已把错误从 9 修到 0，s8-builder 可将其作为 CI 硬门。

> 最终校验：lead 合并后，在最终树上重跑 `GateListSyncGuardTest`（预期 25/25/25）与全量门禁；本证据如实区分「跨树集合相等」与「已真跑」。
- 选型文档（`docs/plans/`，不入库）不在本工作树，其 UniFFI 描述按已知事实与裁决标注，未逐字改写。
