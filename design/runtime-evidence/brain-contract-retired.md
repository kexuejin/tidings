# brain 契约簇整簇退役（自洽孤儿，非防御资产）

> **性质声明**：本批**实际删除了文件**（契约 2 份、门禁工具 2 份、spike 测试 1 份、example 插件 1 组），
> 不是只读复核。**没有**合并 main；**没有**动 bot 身份 / wire key / 判据层 Rust / 生产 decider /
> 其它门禁；**没有**重刷任何基线、放宽任何断言。**历史证据 `design/runtime-evidence/` 按 §6 不改写**。
>
> **基准**：工作树 `refactor/ra-orch`，动手前 `git status --short` 为空，`git rev-parse HEAD` 与
> `main` 实测同点。本证据不写短 SHA —— 本仓做过脱敏历史重写，短 SHA 会失效（§7.4-4）。
>
> **授权口径**：用户在「四件悬置事项」中授权「处理」；lead 裁决选**整簇退役**（禁止半删，
> 参照 4 道 shadow parity 门整批退役先例）。`orchestratorCutoverGate` **不在**本次退役范围 —— 见 §4。

---

## 0. 判定

brain 契约簇已整簇退役：全仓 `brainContractGate` / `brainContractGateSelfTest` 任务注册为 0
（`./gradlew tasks --all` 实测无 brain 任务）；门禁全集 76 actionable tasks `BUILD SUCCESSFUL`；
三处同源门禁清单集合相等（源码守卫测试实测绿）；`platformBoundaryGate` / `SelfTest` 绿，
防御职责由 `platform-boundary-whitelist.json` 的 `deniedMarkers` 继续承担。

八模块测试未回退：13 条失败全部落在 lead 已标注的基线红类别（luciola dylib 加载 /
`AgyAuthProbe` / `LuciolaNativeDir`），并用「同一工作树 stash 掉本批改动后同类测试仍 4/4 红」
证明与本次删除**无因果关系**（§6.4）。cutover 门仍为诚实 SKIP，不计为通过。

---

## 1. 退役清单（逐项核实，整簇无遗漏）

| 类别 | 具体对象 | 处置 |
|---|---|---|
| 契约真源 | `agent-contract/brain-contract-spec.json` | `git rm`（tracked） |
| typed 文档 | `agent-contract/brain-contract-types.md` | `git rm`（tracked） |
| 量具 | `tools/brain-contract-gate.py`（`--check` / `--self-test` / `--check-intents`） | `git rm`（tracked） |
| 量具注册 | `tools/brain-contract-gate.gradle.kts` | `git rm`（tracked） |
| 构建接线 | 根 `build.gradle.kts` 的 `apply(from = "tools/brain-contract-gate.gradle.kts")` 与 4 行说明注释 | 删接线，留 3 行退役说明（指向本文） |
| 门禁清单 | `AGENTS.md` §1 两任务 + §2.1 两表格行 | 删条目；同时把 `botContractGate` / `pluginPortInvokeGate` 里「与 brain 契约并存」改为不指向已退役对象 |
| 门禁清单 | `README.md`「质量门禁与验证」两任务 | 删条目 |
| 门禁清单 | `.github/workflows/ci.yml` active 命令两任务 | 删条目 |
| 测试夹具 | `agentNode/src/test/.../plugins/BrainContractEngineSpikeTest.kt` | `git rm`（tracked） |
| 示例插件 | `examples/plugins/brain-contract-engine/`（`README.md` / `brain-manifest.json` / `fake-llm-cli.py` / `main.py` / `manifest.json`） | 5 个 tracked 文件 `git rm`，目录连未跟踪 `__pycache__` 一并清除 |
| 残留注释 | `tools/bot-contract-gate.py:8`、`tools/plugin-port-invoke-gate.py:8`、`tools/bot-contract-gate.gradle.kts:11`、`tools/plugin-port-invoke-gate.gradle.kts:10` 「仿 brain-contract-…」的类比引用 | 改为仍存在的单一源（driver/entity/bot spec）或不提已删文件 |
| 反向钉 | `agentNode/src/test/.../GateListSyncGuardTest.kt` 的 `retiredTaskAndPropertyNamesAreAbsentFromCi` | 把两任务名加进退役名单，防止有人从 CI 复活；集合相等断言本体不变 |
| 设计路线图 | `design/PLUGIN-FIRST-IM-ROADMAP.md` §1 定点快照 | **不改写快照**，加一条「退役补记」说明其 brain 条目属当时语境 |

删前逐项核对：`git ls-files` 列出上表全部 tracked 路径；删除的物理目标为工作树内上述精确路径，
无符号链接、无 `$HOME` 范围。`__pycache__/main.cpython-313.pyc` 为 ignored 未跟踪产物，已确认后清除。

**全仓 grep 结果**（排除 `.git` / 构建产物 / `design/runtime-evidence`）：剩余 `brain-contract` 字样只有
三类——① 历史证据（§6 不改写）；② 上文「退役补记」/ `build.gradle.kts` 退役说明里**指向本文**的引用；
③ `GateListSyncGuardTest` 退役名单里的两个任务名。**无活代码 / 构建接线 / 产品文档引用。**

---

## 2. 为什么整簇退役，而不是半删 / 冻结保留

- **自洽孤儿，不是防御资产**：生产消费者 0。两道门只校验 `brain-contract-spec.json` 的结构/取值域
  与 `brain-contract-types.md` 字段集对拍；有人重新引入大脑实现时，门**不会**因此判红。
- 早先证据把该簇写作「防御性保留」是不准确的；`AGENT-RESIDUE-AUDIT-2026-11-25.md` §3 已核实并给出
  两个选项，(a) 冻结保留需签字，(b) 整簇退役。本次用户「处理」授权 + lead 裁决取 (b)。
- **半删会制造假绿**：只删 spec/示例、留门在清单里空转，门要么因缺输入红、要么 SKIP 被当成通过；
  只删门、留 spec/示例，则留下无人消费的单一真源。两者都违背 4 门整批退役先例的判据——
  **生产者、用例、脚本、注册、三处同源同时消失**，不留「没验到冒充通过」的入口。
- 删除对象全部为契约/量具/spike/example，无生产 Kotlin、Rust、协议帧、数据库或 wire key 改动，
  因此**无兼容性后果**：不存在老端/老库升级问题（本簇从未进入运行时）。

---

## 3. 防御职责转移说明（防御没有消失）

真正防止「大脑重回宿主」的从来不是 brain 契约门，而是：

- 判据单一源 `tools/platform-boundary-whitelist.json` 的 **`deniedMarkers`**（禁止标识黑名单；
  `baseCapabilities` 只做分类打印，不参与判定）；
- `platformBoundaryGate` 的扫描根覆盖 `crates`、`agent-contract/src`、`core/src`、
  `app/src/commonMain`、`app/src/jvmSharedMain`、`app/src/jvmMain`、**`agentNode/src/main`**、
  `bot-im/src/main`、`desktopApp/src/main`（本次实测 **471 个生产源码文件**）；
- `platformBoundaryGateSelfTest` 反向钉住「注入判据必红、移除判据必红、注释/良性词不误拒」。

本次实测：`platformBoundaryGate` 与 `platformBoundaryGateSelfTest` 均绿，自检输出含
`ok 扫描根包含 agentNode/src/main`。`AGENTS.md` §2.1 的「super-agent 大脑一律做插件」与根
`build.gradle.kts` 的能力边界说明**保留** —— 它们描述的是现行防御，不是已退役的 brain 契约。

---

## 4. `orchestratorCutoverGate` 签字口径：保留，不退役

**核实结论：与 brain 簇无强绑定，可独立保留。** 逐项查过 `tools/orchestrator-cutover-gate.py` /
`.gradle.kts`，零 brain 引用；它守的是 Kotlin 编排状态接缝（`STATE_SRC`）的五项切换判据
（generation 兼容层、幂等键两处 payload digest、文件 store 0600+fsync+原子写、生产 LIVE 不可达、
effect 前 commitAtomic+receipt），与 brain 契约的 spec↔typed 对拍是**不同守卫对象**。

**签字口径（lead 裁决，用户已知悉）**：用户本次「处理」的授权对象是 brain 契约簇，
**不包含** `orchestratorCutoverGate` 的退役或改指向。它比 brain 契约更基础（守「编排不留宿主」的
边界），保留作防御哨兵。守卫对象已被 B1 移除，故它按设计打印诚实 SKIP：

```
SKIP: 编排源码不存在（守卫对象已消失），这不是通过 ——
需用户签字决定退役或改指向；本门禁未退役、未改指向、未切灰度
```

`orchestratorCutoverGateSelfTest` 仍绿（坏注入逐条报红），**SKIP 不计为通过**。
本次只签字保留口径，**不删门、不改指向、不切灰度**；后续退役/改指向仍需人签字。

---

## 5. 三处同源同步

`AGENTS.md` §1 / `README.md`「质量门禁与验证」/ `.github/workflows/ci.yml` 的 active 命令中，
`:brainContractGate` 与 `:brainContractGateSelfTest` 两任务**均已删除**；`AGENTS.md` §2.1 的两行
门禁说明同步删除。未新增第四处副本。

验证：`GateListSyncGuardTest`（`agentNode:test`，`--tests '*GateListSyncGuardTest'`）
`BUILD SUCCESSFUL`，其中：

- `gateTasksAreTheSameInAgentsReadmeAndCi`：三处门禁集合相等，下限 `>= 13` 仍满足，
  `|| true` / `|| :` 吞失败检查仍有效；
- `testTasksAreTheSameInAgentsReadmeAndCi`：三处测试集合相等，下限 `>= 8` 仍满足；
- `retiredTaskAndPropertyNamesAreAbsentFromCi`：新增两个 brain 任务名后仍绿（CI active 行无残留）。

---

## 6. 读数

### 6.1 门禁全集（删掉 brain 两门后）

```
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
  :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
  :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :botContractGate :botContractGateSelfTest \
  :pluginPortInvokeGate :pluginPortInvokeGateSelfTest \
  :pluginWriteScopeGate :pluginWriteScopeGateSelfTest \
  :pluginAdapterGate :pluginAdapterGateSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  :platformBoundaryGate :platformBoundaryGateSelfTest \
  :topicWireGate :topicWireGateSelfTest \
  :entitySpecParityGate :entitySpecSelfTest \
  :orchestratorCutoverGate :orchestratorCutoverGateSelfTest --continue
```

退出码 **0**；`BUILD SUCCESSFUL in 1m 34s`；**76 actionable tasks: 44 executed, 32 up-to-date**；
无 FAILED 任务。`./gradlew tasks --all` 无 brain 任务。

### 6.2 专项门禁

| 命令 | 读数 |
|---|---|
| `python3 tools/unused-imports.py --check` | 退出 0：`OK：没有未使用的 import。` |
| `python3 tools/check-design-palette.py --css-vars` | 退出 0：原型与桌面 Web UI 的 CSS 变量/色值语义均通过（`:root` 35 色 / 深色 34 + 白名单 1；`theme.css` 63 权威色，违规 0） |
| `./gradlew :platformBoundaryGate :platformBoundaryGateSelfTest` | 随全集绿；扫描 **471** 个生产源码文件；自检 `全部 ok` |
| `./gradlew :orchestratorCutoverGate` | **SKIP，不是通过**（见 §4） |
| `./gradlew :orchestratorCutoverGateSelfTest` | 绿（退出 0） |

### 6.3 八模块测试（验收口径 `--max-workers=1 --continue`）

```
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test \
  :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test \
  :desktopApp:test --continue --max-workers=1
```

`BUILD FAILED`，**13 failed / 34 skipped**，按 lead 标注的基线红分类如下：

| 失败类 | 条数 | 失败形态 | 归类 |
|---|---|---|---|
| `DeviceTrustPolicyStoreTest[jvm]` | 4 | `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` → `NoClassDefFoundError: uniffi.luciola_uniffi.UniffiLib` | luciola dylib（基线红） |
| `SecretlessPairingAdmissionTest[jvm]` | 6 | 同上 `NoClassDefFoundError` | luciola dylib（基线红） |
| `OfflinePatchBundleTest[jvm]` | 1 | `等了 30000ms 仍未发生：B 收到 patch.diff 并传完`（日志显示 luciola 传输通道已启动） | luciola 传输（基线红） |
| `AgyAuthProbeTest` | 1 | `expected:<UNKNOWN> but was:<AUTHENTICATED>` | AgyAuthProbe（基线红） |
| `LuciolaNativeDirResolutionTest` | 1 | `desktopApp/build.gradle.kts` 第 351 行移除后判据仍绿 | LuciolaNativeDir（基线红） |

其余测试任务（`:cli:test` / `:agent-contract:test` / `:composeApp:jvmTest` /
`:composeApp:testAndroidHostTest`）无失败。

### 6.4 「不是本次改动造成」的反向证据

- **同一工作树 stash 对照**：`git stash push` 撤掉本批全部改动后（工作树干净、仍在 `refactor/ra-orch`），
  重跑 `:core:jvmTest --tests '*DeviceTrustPolicyStoreTest' --rerun` → **4/4 仍红**，随后 `git stash pop`
  完整恢复本批改动。同一环境、同一提交、只差本批改动，红不变 ⇒ 无因果关系。
- **干净 main 检出对照**：同批类在另一检出上 `--rerun` 可绿（4/6/1 条全过），说明这些红依赖
  未入库的本地原生库/构建状态，而不是仓库代码；本工作树里的 `libluciola_uniffi.dylib` 是
  **ignored 本地产物**（`desktopApp/resources/common/native/.gitignore`），移开它单独重试也未转绿，
  进一步说明是环境而非本次删除。
- 本批删除对象（契约 JSON/MD、gate 脚本、spike 测试、example 插件、文档注释）不在上述测试的
  调用链上；失败栈零 brain 引用。**没有**为了让测试转绿而改断言、补 dylib 或重刷基线。

---

## 7. 诚实边界

- 历史证据 `design/runtime-evidence/*` 里多处提及 brain 契约，**按 §6 不改写**；它们是当时读数的记录，
  不是现行资产声明。
- `design/PLUGIN-FIRST-IM-ROADMAP.md` §1 是 **2026-11-24 定点家底快照**，只加退役补记、未改快照数据；
  §2 D2 / §3 P0、P2 的 brain 提法同属当时设计语境。
- 本批是契约/门禁/文档级改动，**未做真机验证**；§6.3 的 13 条基线红如实保留，未修复、未掩盖。
- **未 push、未合并 main**（由 lead 执行）；推送前四条自检见提交说明。
- `orchestratorCutoverGate` 的 SKIP 是签字保留，不是通过；本次没有替用户决定它的退役或改指向。
