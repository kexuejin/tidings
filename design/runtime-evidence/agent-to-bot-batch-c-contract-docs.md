# agent→bot 全范围收敛 · 批 C：协议事实文档措辞同步（2026-11-24）

> 工作树：`refactor/ra-orch`（起点 HEAD `5833c23b`，与 main 同步），未新建 worktree、未合并 main。
> 上游：批 A `5833c23b`（身份前缀 `agent:` → `bot:`、MAX_AGENT_ID 21 → 23）与批 B `5833c23b`
> （会话键前缀）已落。影响面来自 agent-153 的精确定位报告（只读产出）与批 A/B 证据
> `design/runtime-evidence/agent-to-bot-batch-a-identity.md`、
> `design/runtime-evidence/agent-to-bot-batch-b-convid.md`。
> **本批只改「描述当前协议事实的文档措辞」**：不改字段名、不改字段取值、不改代码行为、
> 不改历史证据、不回退批 A/B 已切的前缀。

## 1. 改动清单

| # | 文件:行 | 原措辞 | 新措辞 | 分类 |
|---|---|---|---|---|
| 1 | `agent-contract/entity-spec.json:220` | `真人=nodeId，agent=agent:<kind>` | `真人=nodeId，bot=bot:<kind>` | 指定项 1：**只改 `note` 字符串**；字段 `senderId`、`type`、`nullable` 与 `aliases`（rust/ts/kotlin）一个字节未动 |
| 2 | `PROTOCOL-EXTENSION.md:266` 取值行 | `agent = agent:<hostNodeId>:<agentId>` … `≤ 21 字符` … `老形态 agent:<kind> 只存在于历史消息里，读侧兼容分支已删` | `bot = bot:<hostNodeId>:<agentId>` … `≤ 23 字符` … `老形态 agent:<kind> 只存在于旧端/历史消息里，硬切后读侧连 agent: 前缀都不认，无兼容层` | 指定项 2：前缀值改 `bot:`、长度同步批 A 的 23、老形态描述同步硬切口径；**类名 `AgentSenderId` 保留**（批 E 范围） |
| 3 | `SECURITY.md:230` | `把 agentId 拼成 agent: 前缀` | `把 agentId 拼成 bot: 前缀` | 指定项 3：类 `AgentSenderId` 引用保留（批 E） |
| 4 | `PROTOCOL-EXTENSION.md:259` JSON 示例 | `"senderId":"agent:6f9a2b7c8d01…:dsh"` | `"senderId":"bot:6f9a2b7c8d01…:dsh"` | 同类措辞：同一节「做法」里的当前完整形态示例。不改则与同文件 `:266` 新表自相矛盾（AGENTS §6 明令避免） |
| 5 | `SECURITY.md:233` | `agentId 必须过 slug 字符集与 21 字符长度预算` | `… 23 字符长度预算` | 同类措辞：与指定项 2 的 `≤21 → ≤23` 是同一 `MAX_AGENT_ID` 事实 |
| 6 | `examples/plugins/echo-team-plugin/README.md:82` | `HTTP 400 … over the 21 char budget` | `… over the 23 char budget` | 同类措辞：同一事实。宿主 `PluginManifest.validateAgentId()` 的错误文案动态拼 `AgentSenderId.MAX_AGENT_ID`（`PluginManifest.kt:395-398`），运行时已输出 23 |
| 7 | `ACCEPTANCE.md:390` | `agent 答的才是 agent:<小写 kind>` | `… bot:<小写 kind>` | 同类措辞：当前发送者归属判据的期望值；AGENTS §6 明确 `ACCEPTANCE.md` 属「改了协议事实要同步」的地方 |

合计 7 行措辞（3 处指定 + 4 处同类），`git diff --stat`：5 files / 7 insertions / 7 deletions。

## 2. 为什么字段与取值不跟着改（判定依据）

1. **`agentIntent` / `agentState` 是 wire key**。`entity-spec.json:255` 的 `agentIntent`（含
   rust/ts 的 `agent_intent` 别名）与 `:273` 的 `agentState`（含 `domain: messageAgentState`、
   kotlin 别名 `agentState`）是在帧上传输的键与取值域，agent-153 报告明确判定不改；改了会
   触发严格字段白名单的**整帧拒收**（AGENTS §2.2），并破坏 Rust `ui-data` / TS 看板 /
   Kotlin 三栈投影 parity。本批连字段名、别名、domain、结构都没有触碰。
2. **`senderId` 字段本身同样不动**。批 A/B 已把身份前缀切到 `bot:`，但 `entity-spec.json`
   里 `senderId` 的字段名与三栈别名（`sender_id` / `sender_id` / `senderId`）是 wire 契约，
   只有那句 `note` 是「描述当前协议事实的措辞」，属于本批授权面。`git diff` 对该文件只命中
   note 一行，已在验证节逐字核对。
3. **门禁确实只比字段集与取值域，不比 note**。`tools/entity-spec-parity-gate.py:91-104` 读
   `fields` 与每个字段的 `aliases`；`:128-129` 再用 `fields.items()` 逐栈对拍，全文没有读取
   `note`。`entitySpecSelfTest` 的 7 条注入分别是「真源少值 / 值重复 / Rust 退 4 值 / TS 去
   approval / Kotlin 少一态 / Rust 字段改名」，全部针对字段与取值域，反证 note 文本变化不会
   影响门禁判定（读数见 §4）。这是「措辞改动本应不影响门禁」的确认，不是「为了让门禁绿
   而改量具」——本批未改任何门禁脚本。
4. **类名与路由属于其他批次**：`AgentSenderId` 类名（批 E）、`/v1/agent/*` 路由（批 D）在
   措辞引用里被有意保留，本批未动。

## 3. 有意不改的「历史事实」措辞（如实标注）

以下位置仍含 `agent:`，但它们描述的是**历史现象或旧端形态**，不是当前协议，按
「若某处措辞其实描述的是历史事实而非当前协议，如实标注不改」与 AGENTS §6「不改写历史记录」
**不改**：

| 位置 | 为何是历史事实 |
|---|---|
| `PROTOCOL-EXTENSION.md:252` | §6.10 背景里「手机端把 agent 的话显示成『桌面端发的』，桌面端显示 `agent:DSH`」——两个用户可见缺陷之一的历史真机现象，不是当前发送者取值 |
| `PROTOCOL-EXTENSION.md:266` 老形态 `agent:<kind>` | 这就是硬切前的旧端形态本身；保留 `agent:` 字面量才是准确描述，只把后半句同步为「硬切后读侧连 `agent:` 前缀都不认，无兼容层」 |
| `ACCEPTANCE.md:391,408,424,433,503,508,564` | 真机反例、`agent-reply-*` 落库读数、D9 宿主库复验、大小写阀门旧缺陷——都是历史记录/旧账 |
| `AGENTS.md:197,199` | §2.4 用旧拼法 `"agent:" + kind` 说明「同一 agent 显示成两个人」的缺陷；是规则条目且不在本批授权面 |
| `design/runtime-evidence/` 全部（含批 A/B 证据） | 历史证据，硬约束明令不改 |
| `docs/` 下版本化设计 spec、`design/legacy-cleanup-audit-2026-11-01.md`、`design/spec/` | 带版本/日期的设计记录与断言撤销台账，不是当前协议口径 |
| 生产源码 KDoc 中的 `agent:` 注释 | 批 A 证据 §5.3 已记档的注释口径漂移；属 `.kt` 文件，本批硬约束禁止改动 |

## 4. 验证读数

### 门禁（协议事实措辞不变量）

| 检查 | 结果 |
|---|---|
| `python3 tools/entity-spec-parity-gate.py --check --root .` | `OK — 三栈实体字段/取值域与 entity-spec.json 逐项一致`，exit 0 |
| `python3 tools/entity-spec-parity-gate.py --self-test --root .` | 7 条注入逐条报红，末行「量具自检全过」，exit 0 |
| `./gradlew :entitySpecParityGate :entitySpecSelfTest --continue` | `BUILD SUCCESSFUL`（2 actionable tasks: 2 executed） |
| AGENTS §1 全量门禁清单（36 项，`--continue`） | `BUILD SUCCESSFUL`，78 actionable tasks（43 executed / 35 up-to-date），耗时 1m17s。`orchestratorCutoverGate` 按设计输出 `SKIP: 编排源码不存在（守卫对象已消失），这不是通过`——不是绿，本批未改其指向/退役状态 |
| `python3 tools/unused-imports.py --check` | OK：没有未使用的 import |
| `python3 tools/check-design-palette.py --css-vars` | OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过 |

### 全仓 git grep（措辞与 wire key）

- 指定项 1：`entity-spec.json:220` 现为 `真人=nodeId，bot=bot:<kind>`；该文件的 `git diff`
  只命中 note 一行，`agentIntent`（`:255`）与 `agentState`（`:273`）的字段名、别名、domain、
  结构零变化。
- 指定项 2/3：`PROTOCOL-EXTENSION.md:259,266` 与 `SECURITY.md:230` 的当前协议取值均为 `bot:`；
  同类项 `SECURITY.md:233`、`echo-team-plugin/README.md:82` 的长度预算均为 23。
- 剩余 `agent:` 命中全部落在 §3 的历史事实清单里，无一是漏改的当前协议措辞。

### 测试（既有测试不回退）

环境：显式 `TENON_LUCIOLA_NATIVE=$HOME/.cache/luciola-native/v0.11.0/macos`（工作树相对目录
解析不到原生库，按构建脚本的 ① 号入口指定，未写进任何构建脚本）。按 AGENTS §1 八模块测试，
`--continue --max-workers=1`：

| 模块 | XML | tests | failures | errors | skipped |
|---|---|---|---|---|---|
| `:core:jvmTest` | 221 | 1130 | 0 | 0 | 0 |
| `:app:jvmTest` | 196 | 1321 | 0 | 0 | 0 |
| `:cli:test` | 3 | 7 | 0 | 0 | 0 |
| `:agent-contract:test` | 7 | 30 | 0 | 0 | 0 |
| `:composeApp:jvmTest` | 150 | 804 | 0 | 0 | 0 |
| `:composeApp:testAndroidHostTest` | 54 | 412 | 0 | 0 | 0 |
| `:agentNode:test` | 103 | 845 | 1 | 0 | 1 |
| `:desktopApp:test` | 40 | 194 | 1 | 0 | 0 |
| **合计** | 774 | **4743** | **2** | **0** | **1** |

`BUILD FAILED`（3m48s）只因下列两条**批 A 证据 §5.1 已记档的本机/既有量具基线红**，与本批
纯文档措辞改动无关，无新增失败：

- `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（agentNode 845/1）：
  本机装了 `agy`，期望 UNKNOWN 实测 AUTHENTICATED；
- `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（desktopApp 194/1）：
  `desktopApp/build.gradle.kts` 片段变异读数。

二者在**未改动的 main 工作树**上单跑同样红（批 A 已核）。本批未刷基线、未放宽断言，
也不声称这两条已转绿。其余六个模块全绿，读数与批 A/B 证据逐项一致。

## 5. 诚实边界

1. **只改文档措辞**：5 个文件全是 `.md` 与 `.json`（且 json 只改 note 字符串）；没有 `.kt` /
   `.py` / `.rs` / `.ts` 改动，没有字段名/取值/代码行为改动，没有回退批 A/B 的 `bot:`，
   没有动 `/v1/agent/*` 路由、`AgentSenderId` 类名，`design/runtime-evidence/` 下既有历史证据
   一个字节未改（只新增本批证据文件），没有合并 main。
2. **未做真机验证**：本批只做文档口径与门禁/单测层验证；「旧端不认识 `bot:`」的整帧后果
   由批 A/B 已钉住的协议纪律与反向测试继承，不是本批的真机读数。
3. **历史措辞的保留是有意的**：§3 列出的 `agent:` 字面量不是漏改；尤其
   `PROTOCOL-EXTENSION.md:266` 的「老形态 `agent:<kind>`」保留旧前缀才准确——硬切后它是
   旧端形态，而 `bot:<kind>` 是可被 `AgentSenderId.parse` 识别的两段形态，写成后者反而是
   事实错误。
4. **未改量具**：本批没改 `tools/*-gate.py`、`tools/*-apply.sh` 或任何门禁脚本；提交后自检
   它们仍在 HEAD（工作树无遗留改动），不是为了「过门禁」而放宽量具。
5. **门禁 SKIP 不是绿**：`orchestratorCutoverGate` 的 SKIP 按 AGENTS §2.1 原样保留并如实
   报告，本批未认领、未改指向。
6. **两条基线红未认领**：§4 的 `AgyAuthProbeTest` 与 `LuciolaNativeDirResolutionTest` 是批 A
   已核的本机环境/既有量具问题，本批未刷基线、未放宽断言，也不声称已转绿；本批改动只落在
   文档措辞，没有任何代码路径能让这两条变绿或变红。

## 6. 提交口径

一件事一 commit：提交信息写明**同步协议事实文档措辞（senderId 前缀 bot:、长度预算 23）**，
并写明「为什么字段不改」——`agentIntent`/`agentState` 是 wire key，改了整帧拒收且破坏三栈
parity；历史事实措辞按纪律保留；门禁只比字段集/取值域不比 note。
