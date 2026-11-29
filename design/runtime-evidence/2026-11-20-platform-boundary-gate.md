# S-base 能力边界守卫（platformBoundaryGate）证据

> task-23，分支 `refactor/base-boundary`（基于主线 `00757822`）。
> 设计依据：`FINAL-PLAN §1` 能力边界裁决 / `§5` 明确不做第一条 / `AGENTS §4` 源码级守卫纪律。
> 裁决原文：**我们只做基础能力，super-agent（ds-bot/grok-bot/lobehub 式）一律做插件，不进核心。**

---

## 1. 把裁决变成可判红的判据

新增 `tools/platform-boundary-gate.py` + `tools/platform-boundary-whitelist.json` +
`tools/platform-boundary-gate.gradle.kts`，注册 `:platformBoundaryGate` 与
`:platformBoundaryGateSelfTest`。判据单一来源是那份 whitelist JSON，不另写第二份。

**基础能力白名单（允许进 Rust 核心与基础能力层，逐条带理由）**：

| id | 能力 | 为什么它是底座 |
|---|---|---|
| `im-protocol` | IM 协议 | 编解码/白名单/帧预算/golden vectors，协议事实只有一份 |
| `transport` | 传输 | 发现/TCP/UDP/公网 TLS 双向 pin，是连接能力不含智能体语义 |
| `storage` | 存储 | SQLDelight/FTS 不变量/信封日志，消息可信落库 |
| `session-message-flow` | 会话消息流 | 会话状态机与消息输出通道，bot 收发的必要条件而非大脑 |
| `plugin-runtime` | 插件运行时 | manifest/sandbox/Seam/slot/事件总线；平台只提供接缝 |
| `driver-contract` | 驱动契约 | `driver-specs.json` 只回答「怎么跑 CLI」，不回答「派什么工单」 |
| `bot-identity` | bot 身份与消息通道 | `VirtualAgentMember`/`AgentSenderId`/`bot-rpc`/`bot-stream` 是最小承载面 |

**禁止越界标识**（命中即红）：包依赖 `com.kapp.tenon.orchestration` /
`com::kapp::tenon::orchestration`；中文概念 `工单编排` / `责任链` / `自愈循环` /
`台账治理` / `多棒审查` / `规划推理` / `super-agent`；30 个具体编排符号
（`TeamPlanCompiler` / `TicketVerification` / `StageChainGate` / `QuestRunner` /
`SelfIterationPromoter` / `AutoMergeReviewer` …，取自真实 `:orchestration` 模块）。

**扫描根**（生产源码，测试源码明确排除）：`crates/`(Rust) / `jni-glue/` / `agent-contract/src/` /
`core/src/` / `app/src/commonMain/` / `app/src/jvmSharedMain/`。本次扫描 **308 个文件**。
扫描根不存在、根目录 0 文件、判据 JSON 缺失或禁止集为空一律 error（空集不是通过）。

---

## 2. 判据必须能区分对错（这是本门最容易假绿的地方）

三处刻意的「不误拒」设计，否则守卫会因永远红而等于没有：

1. **剥注释与字符串，只看活代码**。`app/domain/TeamPromptRouting.kt` 的 KDoc 正当提到
   `com.kapp.tenon.orchestration.TeamExecutionResolver`；把它当活代码扫，本门从第一天起
   就永远红（AGENTS §4 的真实假绿形态「守卫被自己的注释绊倒」）。字符串里的中文文案同理。
   剥注释器支持 Rust 嵌套块注释、Kotlin 三引号串、Rust `r#"..."#` 原始串，并保留行号。
2. **测试源码排除在扫描之外**。`:orchestration` 的装配守卫测试引用编排类型是正当的，
   测试里出现这些符号不代表核心被污染。
3. **禁止词必须具体到概念，不用泛词**。实测扫描发现三个良性词若用宽泛正则必然误拒：
   - `会话编排`（FINAL-PLAN §2 明确属于 core/session 的基础能力）——只禁 `工单编排`；
   - `SchemaSelfHeal`（DB schema 自愈，是存储底座）——只禁 agent 的 `自愈循环`；
   - `channelOrchestrator`（bot 消息输出通道，属基础能力）——只禁具体编排符号与包依赖。
   这三条都进了 `--self-test` 的良性反例集。

---

## 3. 反向验证（五道闸的闸 1 / 闸 5）

`:platformBoundaryGateSelfTest` 输出（全过）：

| 用例 | 结果 |
|---|---|
| 注入 Rust 包依赖 `use com::kapp::tenon::orchestration::TeamPlanCompiler;` | 红（命中 `TeamPlanCompiler`） |
| 注入 Kotlin `import com.kapp.tenon.orchestration.TicketVerification` | 红（命中包依赖） |
| 注入中文概念 `工单编排` | 红 |
| 移除注入 | 绿 |
| 注释里的 orchestration / 字符串里的概念 | 绿（不误拒） |
| 良性词 `会话编排` / `SchemaSelfHeal` / `channelOrchestrator` / `driver-specs.json` / `VirtualAgentMember` / `bot-rpc` / `bot-stream` / `Seam` / `manifest` | 全绿（不误拒） |
| 文件级：临时 crate 注入 → 红；删掉那行 → 绿 | 红→绿（证明扫描根遍历与剥注释接上了） |

**额外做了真实工作树里的注入验证**（不只在临时目录）：
往 `crates/tenon-core-api/src/lib.rs` 临时追加一行
`use com::kapp::tenon::orchestration::TeamPlanCompiler;`，跑 `:platformBoundaryGate`：

```
FAIL crates/tenon-core-api/src/lib.rs:236 越界标识 'com::kapp::tenon::orchestration' —— super-agent 能力不进基础层
FAIL — platformBoundaryGate 命中 1 处 orchestration 越界      (exit=1)
```

恢复该文件（git 状态干净）后重跑：

```
OK — 基础能力层无 orchestration 越界（super-agent 一律做插件）   (exit=0)
```

---

## 4. 门禁清单三处同源

`AGENTS.md §1` / `README.md 质量门禁与验证` / `.github/workflows/ci.yml` 的 gradle 命令
集合相等，**21 条门禁**（本任务新增 2 条）。用与 `GateListSyncGuardTest` 相同的抽取规则
独立复算，三处差集为空；该 Kotlin 守卫测试单跑绿。

---

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | `:platformBoundaryGateSelfTest` 17 条用例，注入变红/移除变绿/良性不误拒全过 | ✅ |
| 闸2 输入完备 | 判据 JSON 必需、扫描根必须存在且非 0 文件、禁止集不可为空 | ✅ |
| 闸3 过程审计 | 本证据 + `platform-boundary-whitelist.json` 逐条理由 + 提交信息写为什么 | ✅ |
| 闸4 输出判据 | 20 条门禁（除 jlink）BUILD SUCCESSFUL；2 条新门单跑绿 | ✅ |
| 闸5 反向验证 | 真实工作树注入→红、恢复→绿，文件 git 状态干净 | ✅ |

---

## 6. 复现命令与结果

```bash
python3 tools/platform-boundary-gate.py --check --root .
#   扫描 308 个生产源码文件 … OK — 基础能力层无 orchestration 越界
python3 tools/platform-boundary-gate.py --self-test
#   platformBoundaryGate 量具自检全过（17 条）
LUCIOLA_LOCAL=1 ./gradlew :platformBoundaryGate :platformBoundaryGateSelfTest --continue
#   BUILD SUCCESSFUL
LUCIOLA_LOCAL=1 ./gradlew :agentNode:test --tests "com.kapp.tenon.agent.GateListSyncGuardTest"
#   BUILD SUCCESSFUL
```

---

## 7. 诚实边界

- 判据是**源码级符号/概念扫描**：能挡住「import 编排包 / 写编排类名 / 写编排概念词」，
  挡不住一段自己手写、换了名字的编排逻辑（任何文本守卫都有这个边界）。判据只覆盖它
  列出的 3 类禁止标识；超出范围的仍是未知，不说「完全禁止」。
- 白名单里的 7 类能力是**允许项而不是强制项**：本门不检查「核心是否实现了这些能力」，
  只检查「核心有没有混进不属于它的大脑」。
- 扫描根按当前仓库布局写死在 whitelist JSON；后续若新增 Rust crate 目录或把 `agentNode`
  控制面迁入核心，必须同步 `scanRoots`，否则新目录静默不扫（AGENTS §2.7-4 的同型风险）。
- `:jlinkModulesGate` 因本机缺 luciola native dylib 在打包阶段红，与本改动无关；本次门禁
  全集验证不含它。
