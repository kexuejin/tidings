# B1 — 编排主体移除（4 门整批退役 + cutover 诚实 SKIP + 零 schema）

> **性质声明**：本批**实际删了源码**（`orchestration/` 全模块），不是只读复核。
> **没有**合并 main、**没有**碰备份 `.agents/backups/before-b1.bundle`、**没有**改 3 张边界表 /
> Agent DDL / 判据层 Rust / 生产 decider 灰度开关 / `bot-im` 桥 / 插件地基契约。
> **`orchestratorCutoverGate` 没有退役、没有改指向、没有切灰度** —— 见 §3，**需用户签字**决定后续。
>
> **基准**：工作树 `refactor/ra-orch`，动手前 HEAD `9e5d9a5d`（`git rev-parse HEAD` 实测），
> `git status --short` 为空；B0 证据 HEAD `1b6a2785`，其后仅 `1b6a2785`（B0）与
> `9e5d9a5d`（忽略备份 bundle 的 .gitignore）两提交。备份 bundle 动手前用
> `git bundle verify` 实测 **The bundle records a complete history**。
>
> **规模**：294 files changed, 110 insertions(+), 48341 deletions(-)：
> 编排模块 **192** 个 tracked 文件、编排专属桌面测试 **36** 个、shadow 门工具 **19** 个，
> 其余 47 个文件为改接 / 注释 / 清单同步，新增 1 个文件（迁移后的 `GrantDecision.kt`）。

---

## 0. 判定

**B1 完成**：宿主只剩 IM 底座 + bot 通道 + 插件运行时 / 驱动契约；全项目编译通过；
4 道 shadow parity 门连生产者、脚本、快照、用例、gradle 注册与三处同源整批退役（不是让门 SKIP 假绿）；
`orchestratorCutoverGate` 在守卫对象消失后打印 **SKIP，明确「这不是通过」，需用户签字**；
零 schema 改动；门禁全集绿（cutover 门是诚实 SKIP，不计为通过）。

**没有报 blocker 的前提**：B0 已把桥搬到 `bot-im`、桌面最小装配 `DesktopMinimalHosting` 已 0 编排依赖、
UI 9 处读宿主事实已改接。删编排后桌面壳**没有**大面积编译断裂（§5.1 逐模块编译读数）。

---

## 1. B1-1 — 编排模块删除与改接

### 1.1 删了什么

| 类别 | 内容 |
|---|---|
| 模块本体 | `orchestration/` 全目录（**192** 个 tracked 文件；`DesktopExtension` 大脑 / StageChain / WorkerOrchestrator / 台账 / 自愈 / 规划 / TriggerEventDrain / AgentEventForwarder 全在其中）。磁盘目录也已清除（物理删除前确认无符号链接） |
| 构建接线 | `settings.gradle.kts` 的 `include(":orchestration")`；`desktopApp/build.gradle.kts` 的 `implementation(project(":orchestration"))`；`cli/build.gradle.kts` 的 `testImplementation(project(":orchestration"))` |
| 桌面测试 | **36** 个只测编排行为的测试类（`*StageChain*` / `*Worker*` / 各 Ledger / 各 WiringGuard / `HighRiskLease*` 等），连同它们的源码级守卫一起删 —— 守卫对象随模块消失，不迁成空断言 |
| 生产装配 | `Main.kt` 的双跑对象构造（含 `schedulerStore` 注入、`extensionRef`、`DesktopHost.extension` 字段、退出时 stop）全部移除；运行时唯一宿主是 B0 的 `DesktopMinimalHosting` |
| 类型迁移 | `GrantDecision`（纯数据类，8 字段带默认值）从编排搬到 `desktopApp` 同包 `com.kapp.tenon.desktop`；`DesktopHosting` / `DesktopTrustedDevicesPanel` / `TrustedDeviceDecisionsTest` 改为同包引用。发帧实现仍只有 `ControlPlane.sendGrantReply` 一份 |
| 诊断出口 | `DesktopWindow` 的 `RelayLog.lines()` 改为 `emptyList()` 并写明「日志环已随编排移除、不伪造内容」；`DesktopServices` 对应 KDoc 同步 |
| 测试改接 | `BotImProductionSeamTest` 去掉 `AgentEventForwarder` 双跑对照（会话台账改为 `AgentSessionRegistry()`），保留「一条 `bot-msg-`、无 `agent-ev-`」判据；`TrustedDeviceDecisionsTest` 只换 `GrantDecision` 来源 |
| CLI 测试改接 | `FakeDriverChainAcceptanceTest` 去掉 `StageChainGate` / `BoardCardFlip`（随编排消失），保留 agentNode 的 `StageChainRunner` 无 UI 建链验收；原先经编排传递的 `agentNode` / `kotlinx.serialization` 改为 CLI 的显式 `testImplementation`；`CliHasNoDesktopShellTest` 同步断言新依赖 |

**桥不删**：`bot-im` 模块（B0 从编排搬出）保留，desktopApp 继续单向依赖它；编排删除后
`settings.gradle.kts` 的依赖方向注释同步为当前事实。

### 1.2 门禁扫描根同步（AGENTS §2.7-4）

删模块必须同步「扫描根」，否则门禁会在不存在的根上静默失真。已同步：
`tools/cjk-literal-gate.gradle.kts`、`tools/construction-trace-gate.gradle.kts`、
`tools/construction-trace.py`、`tools/domain-compose-free.py`、`tools/stale-comment-ref.py`
各去掉 `orchestration/src/main`；`tools/jlink-modules.py` 的 own-prefix 去掉 `orchestration`；
`tools/cjk-literal-baseline.txt` 去掉 7 个已删文件的 **39** 处命中（90→51，19→12 文件，棘轮只降不升）。

`tools/platform-boundary-gate.py` / whitelist 的 `com.kapp.tenon.orchestration` **禁止标识保留** ——
这是 deny marker，不是指向现存模块的引用；保留它才能在有人重新引入该依赖时继续判红（不许钝化）。

---

## 2. B1-2 — 四道 shadow parity 门整批退役（无 SKIP 假绿）

**四门使命**：验证「编排决策可被进程外插件替代」。编排已删、bot 桥已接生产，使命完成。

**整批删除 19 个文件**（不是只删生产者）：

| 组 | 文件 |
|---|---|
| bot | `tools/bot-shadow-parity-gate.py` / `.gradle.kts` / `-cases.json` / `-snapshot.json` |
| ticket | `tools/ticket-shadow-parity-gate.py` / `.gradle.kts` / `-cases.json` / `-snapshot.json` |
| autoMerge | `tools/auto-merge-shadow-parity-gate.py` / `.gradle.kts` / `-cases.json` / `-snapshot.json` |
| quest | `tools/quest-shadow-parity-gate.py` / `.gradle.kts` / `-cases.json` / `-snapshot.json` |
| 一键入口 | `tools/{bot 无, ticket, auto-merge, quest}-shadow-apply.sh`（3 个；它们直接调用已退役任务名与 `:orchestration:test`，留着就是断链） |

**同源同步**：`AGENTS.md` §1 门禁清单 + §2.1 表格 4 行、`README.md` 质量门禁清单、
`.github/workflows/ci.yml` 8 个任务名、`build.gradle.kts` 的 4 个 `apply(from=...)` 与注释全部移除。

**判定证据**：
- `git grep` 在 `AGENTS.md` / `README.md` / `ci.yml` / `build.gradle.kts` / `tools/**` 内对 8 个任务名 **0 命中**；
- `./gradlew tasks --all` 无 `*ShadowParity*` 任务注册；
- `git ls-files | grep shadow-parity|shadow-apply` 无残留。
- **不是**「只删 `:orchestration:test` 的生产者让门 SKIP」：门本身、脚本、用例、快照、gradle 任务同时消失，
  没有留下任何一个会以「没验到」冒充「通过」的入口。

> 历史证据文档（`design/runtime-evidence/p2-*`、`bot-shadow-takeover.md` 等）仍文字提及这四门 ——
> 它们是**历史记录**，按 AGENTS §6 不改写旧证据（先例：`nativeShadowClearGate` 退役后同样保留在旧证据中）。
> 「无残留」的判据针对**当前生效的清单 / 注册 / 工具**。

---

## 3. B1-3 — orchestratorCutoverGate 保守处理（关键，需用户签字）

**边界**：objective 明确「不动生产 decider 灰度切换」；agent-137 标注「退役或改指向需人签字」。
本批**不退役、不改指向、不切灰度**，只让它在「守卫对象（编排源码）不存在」时**诚实 SKIP**。

**具体处理**（`tools/orchestrator-cutover-gate.py` / `.gradle.kts`）：
- `--check` 先判断 `STATE_SRC`（编排源码目录）是否为目录；不存在则打印
  `SKIP: 编排源码不存在（守卫对象已消失），这不是通过 —— 需用户签字决定退役或改指向；本门禁未退役、未改指向、未切灰度`
  并返回退出码 **2**（沿用本仓 shadow 门的 SKIP 协议）。
- gradle 注册把 2 当作 SKIP 打印，**不抛异常也不谎称 PASS**；0=PASS，其余=FAIL。
- **5 项检查的判据一字未改**（`CHECKS` 与 `run_checks` 未动）；单个 guard 文件缺失而目录仍在时仍走
  `FAIL (NOT VERIFIED)`（缺输入=没验到=红）。
- `orchestratorCutoverGateSelfTest` 的 5 类坏输入注入**全部仍逐条判红**（实测 exit 0）。
- 门禁文件、两个任务名在 `AGENTS.md` / `README.md` / `ci.yml` 三处**全部保留**；
  §2.1 的描述同步写明「SKIP 不是通过、是否退役/改指向需人签字」。

**实测读数**（编排删除后）：
```
$ python3 tools/orchestrator-cutover-gate.py --check
SKIP: 编排源码不存在（守卫对象已消失），这不是通过 —— 需用户签字决定退役或改指向；本门禁未退役、未改指向、未切灰度
exit=2
$ ./gradlew :orchestratorCutoverGate :orchestratorCutoverGateSelfTest
orchestratorCutoverGate: SKIP — 守卫对象已消失，这不是通过（需用户签字决定退役或改指向）
BUILD SUCCESSFUL
```

**未做的事**：没有把 STATE_SRC 改指向 Rust-only（那会让 5 项里 4 项无处可查、等于伪装成改指向的退役）；
没有放宽任何断言；没有代替用户签字退役。**待用户裁决**：退役整门，或在有人签字后改指向保留的 seam 文件。

---

## 4. B1-4 — 残留清理（与可以选择性不做的项）

- `app/src/commonMain` 中 **13** 处 `:orchestration` KDoc 字面引用改为当前事实的措辞（宿主装配 / 插件侧 / 不再存在），
  `git grep ':orchestration' app/src/commonMain` = 0；其余「编排层」概念性叙述保留（描述的是历史缺陷形状，不是模块引用）。
- 修掉 2 条因删文件而暴露的腐坏行号引用（`AgyAuthProbe.kt` 的 `QuestGitCli.kt:55-64`、
  `AgentCardTypeCoverageTest.kt` 的 `BoardCardFlip.kt:45/71/99`），换成符号名/说明 —— `staleCommentRefGate` 由红转绿。
- `composeApp` 两语各删 1 个孤儿键 `orchestration_revision_supersedes_card`（`values` / `values-en` 同批，
  `designLocaleParityGate` 实测绿，无需 `--reason` 记账：是删键不是新增）。
- 测试侧两处「扫描数量下限」随模块删除做**最小重标定**，并在代码注释写明原因：
  `GateListSyncGuardTest` 的测试任务数 9→8（`:orchestration:test` 消失）；
  `CardVocabularyGuardTest` 的 tone 扫描数 `>5`→`>=5`（删编排扫描根后实测 5，正则/根失效仍会归零判红）。
  **词表判据、集合相等判据本身未放宽**。
- **3 个端口接口**（`AgentWorkstationPort` / `AccessChannelPort` / `TeamExecutionPort`）**保留**：
  B0 已定「最小装配不注入、controller 默认 null、UI 按 null 分支画『读不到』」，
  它们仍被 UI 的 null 分支消费，不是全孤儿；删除它们会扩大本批范围并破坏 B0 的诚实降级口径。

---

## 5. B1-5 / B1-6 — 零 schema 与真跑读数

### 5.1 零 schema（B1-5）

- `git diff HEAD --name-only -- '*.sq' '*.sqm'`（含 `--cached`）**为空**；24 个 `.sqm` 一个未删、未加迁移。
- `app/src/jvmTest/.../ScreenHistoryRecordTest.kt:228` 断言仍为 `assertEquals(25L, RelayDatabase.Schema.version, ...)`。
- 3 张边界表（`BoardCardRev` / `SchedulerTaskState` / `TriggerEvent`）按 Batch C 人工口径未动；Agent DDL 留在历史迁移里。

### 5.2 编译与全量测试（B1-6）

编译：`core:compileKotlinJvm` / `app:compileKotlinJvm` / `composeApp:compileKotlinJvm` / `agentNode:compileKotlin` /
`desktopApp:compileKotlin` / `desktopApp:compileTestKotlin` / `cli:compileTestKotlin` / `bot-im:compileKotlin` /
`agent-contract:compileKotlin` 全部 **BUILD SUCCESSFUL**（无 Unresolved reference）。

全量测试（`--continue --max-workers=1`）与 B0 基线对照：

| 任务 | B0 基线（1b6a2785） | B1 实测（本批） | 判定 |
|---|---|---|---|
| `:core:jvmTest` | 1127，**10 failed**（luciola dylib 缺失，`UnsatisfiedLinkError`） | 1127，**10 failed**，34 skipped，同类 `UnsatisfiedLinkError` / `NoClassDefFoundError` | 环境存量债，非本批 |
| `:app:jvmTest` | 1310 / 0 failed | 1310 / 0 failed | 一致 |
| `:composeApp:jvmTest` + `testAndroidHostTest` | 1214 / 0 failed | 800 + 412 = 1212 / 0 failed（删了 2 条随编排消失的接线守卫测试） | 一致 |
| `:agentNode:test` | 846，**1 failed**（`AgyAuthProbeTest` 本机登录态） | 846，**1 failed**（同为 `AgyAuthProbeTest`），1 skipped | 环境存量债，非本批 |
| `:desktopApp:test` | 405，**1 failed**（`LuciolaNativeDirResolutionTest` 存量守卫缺口） | 192，**1 failed**（同一条），删 36 个编排测试类后总数下降 | 环境存量债，非本批 |
| `:cli:test` / `:agent-contract:test` | 7 / 30 全绿 | 7 / 30 全绿 | 一致 |
| 桥测试（`:desktopApp:test --tests "*BotIm*"`） | 13 条全绿 | 13 条全绿 | 一致 |

最终一次全量串行跑（`--continue --max-workers=1`，4m19s）的失败清单**只有 3 条存量环境红**
（`DeviceTrustPolicyStoreTest` 4 + `SecretlessPairingAdmissionTest` 6 归 `:core:jvmTest`；
`AgyAuthProbeTest` 归 `:agentNode:test`；`LuciolaNativeDirResolutionTest` 归 `:desktopApp:test`），
**没有任何本批新引入的红**（`:app:jvmTest` / `:cli:test` / `:agent-contract:test` /
`:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` 全部 0 failed）。

> 三处环境红均为 B0 证据 §5.3 已记录的存量债（本机无 luciola dylib、本机 agy 登录态、`luciolaVersion()` 存量守卫缺口）。
> 本批**不放宽断言、不刷基线、不修这些存量门**。本批自己引入的两条红（`GateListSyncGuardTest`
> 任务数下限、`CardVocabularyGuardTest` 扫描数下限）与一条编译红（`AccessChannelHonestyGuardTest`
> 残留 `desktopExtension` 引用）均已修复并单独复验绿。

### 5.3 四项集成判据（定向真跑，全部 0 failed）

| 判据 | 用例 | 读数 |
|---|---|---|
| IM 消息收发 | `:core:jvmTest` / `:app:jvmTest` 消息族（全量套件内） | 与 B0 一致，无新增失败 |
| bot 任务投影一条 `bot-msg-` 从 relay.db 读回 | `BotImProductionSeamTest`（6）+ `BotImBridgeE2ETest`（7） | 13 tests / 0 failed / 0 skipped；`bot-msg-` 唯一写入方，无 `agent-ev-` |
| 授信设备切换 | `TrustedDeviceDecisionsTest` | 11 tests / 0 failed |
| webhook 期望行为（503 期望） | `SourceWebhookRouteTest`（无持久化出口 503 `no-consumer` 等） | 23 tests / 0 failed |

### 5.4 门禁全集

AGENTS §1 修正后的 **35** 个门禁任务（4 shadow 门已退役、cutover 两任务保留）一次性
`--continue` 全跑：**BUILD SUCCESSFUL**；其中 `orchestratorCutoverGate` 输出 §3 的 SKIP（不计为通过），
`orchestratorCutoverGateSelfTest` 5 项坏输入逐条判红；`platformBoundaryGate` / `topicWireGate` /
`entitySpecParityGate` / `wcagContrastGate` / `receivePersistenceGate` 等反向自检全部逐条判红。
附带：`python3 tools/unused-imports.py --check` → OK；`python3 tools/check-design-palette.py --css-vars` → OK。

---

## 6. 不可逆收缩边界（诚实写清）

删编排后**不可通过配置恢复**的能力（B0 未迁走的部分）：

- 工单编排 / 责任链 / 自愈循环 / 台账治理 / 规划推理（whole module）；
- agent 拟人化交棒发言 / 只读问答直答（`broadcastAgentSpeech` / `sendDirectAgentSpeech`）；
- webhook → 触发执行、cron 自动任务（B0 已明确停用并接受 `503 no-consumer`，不是 bug）；
- 编排注入的 `AgentWorkstationPort` / `AccessChannelPort` / `TeamExecutionPort` 实现（端口声明保留、null 降级）；
- 4 道 shadow parity 的实时对拍能力（退役后只剩历史快照与历史证据文字）。

**不受影响**：协议 / 编解码 / 传输 / 存储 / 会话消息流（app/core 0 编排 import）；
bot 身份与消息通道（`bot-im` 桥保留）；插件运行时 / 驱动契约 / 控制面（agentNode / agent-contract）；
`BoardCardRev` 卡 rev 台账。`SchedulerTaskState` / `TriggerEvent` 为休眠表，schema 保留；Agent DDL 留历史迁移。
`orchestratorCutoverGate` 的后续处置（退役或改指向）**仍需用户签字**，本批没有替用户决定。

---

## 7. 诚实边界

- **非真机**：本文所有读数来自本工作树的编译、单测、源码级门禁与进程内集成测试。
  没有真机安装、没有 `adb` / 桌面 `.app` 装机验证；B0 证据同样标注「非真机」。
- 本机三处环境红（luciola dylib / agy 登录态 / LuciolaNativeDirResolutionTest）按 B0 口径如实保留，
  不以任何方式伪造为绿。
- cutover 门的 SKIP 是**未验证**，不是通过；把它算作「门禁全绿」是本批最容易被误读的一点，故在此重申。

---

## 8. 提交与自检

按 AGENTS §7.1，本批按可独立成立的批次拆分提交：cutover 门 SKIP 处理、4 门整批退役、
编排删除与改接、残留清理与证据。提交信息写明「为什么整批退役而不是留门 SKIP」「为什么 SKIP 不是通过」
「为什么 3 个端口保留」「存量红是什么」。

提交后自检（逐条执行）：备份 bundle 未触碰；`.sq` / `.sqm` 零改动；apply 脚本与门禁 py 在 HEAD 的
**当前状态**（shadow 的 3 个 apply 脚本与 4 个 gate py 已从 HEAD 删除，cutover gate py 与 gradle 注册
仍在 HEAD）；三处同源清单一致；`git ls-files` 中无被忽略却入库的文件。
