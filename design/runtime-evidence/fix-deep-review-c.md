# 第三轮 review 批4–6 全量修复证据（fix-deep-review-c）

来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §3 的四路问题（控制面 / 自动化 / 悬空断链 / 量具健康）。
工作树：复用 `refactor/ra-orch`，基线 `d25cc725`（与 main 同步）；**不新建 worktree、不合并 main、不 push**。
纪律：一件独立绿提交；逐项反向钉（旧行为放回 → 红 → 恢复 → 绿）；fail-closed、不造假绿、不刷无关基线；
不动 bot 身份 / wire key / 取值域 / 判据层 Rust 逻辑（唯一例外是任务明确允许的三条路由清单）/ 生产 decider；
不改写 `design/runtime-evidence/` 历史证据（§6）。

> 本文件是**第三轮批 4–6 的汇总**。批 4/5 的细节分别见
> `fix-control-plane-p1.md`、`fix-automation-p1.md`、`fix-plugin-installer-safe-delete.md`、
> `fix-p0-gauges.md`、`fix-automation-silent-loss.md`、`board-tab-removed*.md`，此处只作索引与反向读数汇总，
> 不重复抄写；批 6 是本轮最后一批，逐件展开。

## 0 · 本批提交清单（批6，按「一件事一 commit」）

| # | 子项 | commit | 一句话 |
|---|---|---|---|
| 1 | 写档位开关空转 | `61a178b3` | 撤整块 tier 链 + 两个自证测试 + 中英 10 键 + 桌面挂载点；守卫改「已退场」 |
| 2 | 员工档案链无消费者 | `23bc4c9a` | 退场登记簿/UI 入口链，改两个守卫的「符号存在=live」假绿；live 的 settings 字段与写路径保留 |
| 3 | 原型团队药丸 | `f9ddd658` | 删 relay.html 的 team pill/CSS/fixture；带 reason 重投影，逐键 diff 零变化 |
| 4 | 悬空 KDoc 批量订正 | `fa815789` | 6+1 处已删符号改中性当前事实；staleCommentRef 不覆盖裸符号，靠全仓零命中验证 |
| 5 | UI "Agent" fallback | `e0151b8e` | 4+1 处纯文案/fallback 改 Bot；wire key / 身份判据不动 |
| 6 | Rust 路由清单 | `aa60f6cf` | 三条已删 `/v1/bot/tools*` 从 ROUTES 摘除；route↔Kotlin parity 由红转绿 |
| 7a | 量具行为探针 | `dcd7c82b` | UnusedImportsGateGuardTest 加真实 subprocess 注入探针 |
| 7b | design-spec 投影同步 | `aaa64706` | 代码删除后 17 处易变计数重投影，书写段一字未改 |

批 4/5 的提交见 §1/§2 的表。

---

## 1 · 控制面五项（批4，索引 + 反向读数）

细节见 `fix-control-plane-p1.md`（该证据里的 SHA 是重整前旧号，现行工作树 SHA 为：
`d25cc725` hook 注入池 / `d25cc725` port 白名单 / `d25cc725` 超时取消 /
`d25cc725` 受控写身份 / `d25cc725` 台账有界；根因、修法、潜伏口径以证据文件为准）。

| 项 | 根因 | 反向读数（实测） |
|---|---|---|
| hook 注入池 check-then-act | 拷贝与 clear 分两把锁，之间的 feed 拿到 202 后被抹掉 | 两段式放回 → `HookInjectAtomicityGuardTest` 红；400 条并发对撞不丢不重 |
| port-invoke 运行期白名单 | spec 要求但信封无 pluginId、共享 token 无身份映射 | 删白名单执行点 → 两条行为测试红；**接缝已备、身份未接（潜伏）**，不冒充已 fail-closed |
| 超时/取消竞态 | cancel 落在检查与 putIfAbsent 之间即失效 | 删插入后检查 → 源码守卫红；同步 handler 无中断点，超时只事后判负 |
| 受控写 pluginId | handler 从 args 读调用方身份，可借他人 scope | 入口改回 args → 行为测试红；生产未挂端口，标**潜伏** |
| 台账无界 | 游标/注入池键/锁 forever 增长 | 空闲淘汰改 no-op → 两条测试红；`handled` 故意永久保留（幂等语义） |

诚实边界：per-plugin 身份是协议契约改动、本轮不授权；本批只交付接缝，两处标潜伏。

## 2 · 自动化六件（批5，索引 + 反向读数）

细节见 `fix-automation-p1.md`、`fix-automation-silent-loss.md`（现行工作树 SHA：
`d25cc725` timezone / `d25cc725` 写失败回滚 / `d25cc725` UI 单飞 / `d25cc725` tick /
`d25cc725` 目录 fsync / `d25cc725` read-fail 重试）。六件真修 + 第七件核实已覆盖：
timezone 死数据（NY/SH 差 12h）、写失败内存回滚、UI 保存/runNow 单飞、tick 同一 now + 失败退避、
rename 后父目录 fsync、read-fail 后重试重建 store；convId 校验在批1已做，只核实未重做。
每件都做了「旧实现放回 → 红 → 恢复 → 绿」，反向断言与实际报错写在该证据 §1–§7。
autoFireEnabled 生产仍默认 false、宿主从不打开，退避/tick 修复属潜伏，本批不开自动触发。

---

## 3 · 批6 逐件展开

### 3.1 写档位开关空转（P1-1，用户裁决 A：撤整块）

**核实结论**：写路径 `RosterTools` / `RosterWritePort` / `ControlPlaneToolRoutes` 已在批5删除
（`TeamToolRemovedGuardTest:27-29` 断言三文件不存在）；`tier()` 唯一生产调用是
`DesktopRosterWriteSection:23`（`PolicyRosterWriteTierSource.tier() = policy.tier()`）读回显示；
`setTier` 只写 `roster-write.json`，**无任何生产 decider 读它决定是否问**
（`BotGrants.kt:175` 的 `AgentGrantPolicies.AUTO` 是 grant 档，另一回事）。
界面承诺的「直接执行」不控制任何行为——「按下去没反应的入口比没有更糟」。

**裁决**：lead 明确选 A（撤整块，含守卫改断言）；理由「未来插件若需写编制授权应做自己的界面/策略，
不让宿主死开关占位」。

**退场清单**（逐处）：
- core `protocol/RosterWriteTier.kt`、composeApp `feature/settings/RosterWriteSection.kt`、
  agentNode `RosterWritePolicy.kt`、desktopApp `DesktopRosterWriteSection.kt` 四文件 + 两个自证测试
  （`RosterWriteAdminTest` / `RosterWritePolicyTest`）；
- `strings.xml` / `values-en/strings.xml` 的 10 条 `roster_write_*` 键；
- `DesktopTrustedDevicesPanel` 的参数与挂载点、`DesktopHosting` 传参、
  `DesktopMinimalHosting` 的字段/实例/构造传参、`ControlPlane` 构造参数；
- `DesktopMinimalHostingDataIsolationTest` 的 8 个落盘字段改 7 个，删 tier 写入探针；
- 三处 KDoc（`SettingsHostAuthSubpage` / `SettingsPageChrome` / `TeamToolRemovedGuardTest`）同步口径。

**反向读数**：`--rerun-tasks` 下把 `RosterWritePolicy.kt` 放回 →
`TeamToolRemovedGuardTest.theToolSurfaceIsGoneFromLiveCode` 在 `:41` 报 `AssertionError`；删回即绿
（2 tests / 0 failures）。四模块编译绿。

### 3.2 员工档案链无消费者（P1-2，用户裁决 A：退整链 + 改守卫）

**核实结论**（全仓 grep，区分生产/测试）：
- `employeeProfileLedger` / `AgentEmployeeProfileUi`：唯一调用在 `EmployeeProfileLedgerTest:66`（测试）；
  生产仅定义在 `EmployeeProfileProjection.kt:34/59`。用户提到「有 1 处命中」核实为**定义 + 测试调用**，不是生产消费者。
- `saveEmployeeProfile` / `forgetEmployeeProfile`：只有 `DesktopPaneActions:195/215` 默认空实现 +
  `RelayController:1463/1490` override，无生产 UI 调用点（其余全是测试）。
- `EmployeeEditInput`：`DesktopShell.kt:184` 一处定义、零引用——死私有类。

**裁决**：lead 选 A（零生产消费者，守卫把「符号存在」当 live 是假绿）。

**退场清单**：`EmployeeProfileProjection.kt` + `EmployeeProfileLedgerTest`；
`DesktopPaneActions` 两方法 + `RelayController` 两 override；`DesktopShell.EmployeeEditInput`；
写路径两个界面入口 `saveEmployeeProfileEntry` / `forgetEmployeeProfileEntry`（115 行）；
四个行为测试从界面入口改打 `applyEmployeeProfile(Forget)` 命令面，保留 detach 语义与失败群报数。

**守卫改「已退场」**（关键：别留阻止清理的守卫）：
- `AgentResidueDomainRemovedGuardTest.liveCapabilitiesSurviveTheRemoval`：原 `:72-74` 断言 ledger 符号
  「live 能力、删 hub 不得连带删除」→ 改为断言投影文件**不存在**；
- `TeamToolRemovedGuardTest.theToolSurfaceIsGoneFromLiveCode` 原 `:44-47` 断言
  「EmployeeProfileProjection 是 bot 席位/工作区数据，不能随工具面删」→ 改为断言不存在。

**反向读数**：`--rerun-tasks` 下放回 `EmployeeProfileProjection.kt` 桩 → 两个守卫分别在 `:72` / `:47` 报红
（2 tests / 1 failed ×2）；删回即绿。写路径改打命令面的 28 + 2 条测试绿；unused-imports OK。

**诚实边界（升级兼容）**：`RelaySettings.employeeProfiles` 字段**不退**——
`GroupDeclarationWritePath.kt:451` 是 live 读取点（`byAgentIdentity` 决定同底座多人的席位认领），
删字段会让同键席位认领退化；老 settings.json 残留因字段保留而**不构成升级风险**，
`ignoreUnknownKeys` 覆盖无变化。`EmployeeProfile.kt` / `applyEmployeeProfile` / `mintEmployeeEntry`
同为 live，原样保留。未发现任何未覆盖的读取点。

### 3.3 原型团队药丸（P1-3）

**清理**：`prototype/relay.html` 的 `GROUPS` fixture（`entityType:'team'` / `teamMembers` / `virtualAgents`）、
`convRow` 的 `teamPill` / `teamLines` 与 `teamOpen` 形参、`screenHomeRecent` 的 `teamOpen` 形参、
CSS `.tag.team` / `.tag.team.run` / `.trow` / `.tav`。
**没动**：bot 卡 `card.type:'task-board'`（:2182）与用户资料字段 `ME.team`（公司/部门/团队）。

**逐键 diff 证明（重投影前实测）**：391 组差集键 **0 新增 / 0 删除 / 0 变更**，`rowCount` 74 不变；
团队药丸用的色值/尺寸在同屏其它元素里仍有同源值，故原型 sha 变化（`ea03c1554254 → 79d6ac841000`）
没有带来任何差集位移。带 reason 重投影后基线 git diff **只有 `generatedAt` + `reason` 两字段**，
`signature` 与 `rowIds` 一字未动——不是刷基线放宽判据。

**反向读数**：把旧原型放回 → `designScreenDiffGate` 立刻报「基线是另一个版本的原型」红；收回即绿。
`designScreenDiff / designPreviewPairing / designConverge / designDpDebt` 全绿，
`check-design-palette --css-vars` OK；`designDupFrameGate` 仍是基线红（0 张参考图），如实保留。

### 3.4 悬空 KDoc 批量订正（P1-4）

`staleCommentRefGate` 只抓 `X.kt:NN`、不抓裸符号名，这批全靠全仓零命中读数验，不假装门禁能自动抓。

| 位置 | 旧（已删符号） | 新（当前事实） |
|---|---|---|
| `DriverModelFlags:9/17` | `TeamExecutionMemberSpec.models` / `TeamExecutionValidation` | 员工登记与派单配置 / 派单配置校验 |
| `HostDirectoryStore:56/280` | `TeamExecutionStore`(.loadLocked) | 本仓其它台账（加载同口径） |
| `DriverAuthUi:6-9` | 「工位端口」 | 员工登记页与设置页 |
| `RelayController` KDoc | `agent:<self>:assistant` | 宿主可解析的 bot 身份（三段形态，见 BotSenderId） |
| `ACCEPTANCE:1251` | `CognitiveFlow.allowsTool` | 派单侧注入的只读工具白名单纯函数 |
| `DesktopMinimalHosting:56`（sweep 额外发现） | `TeamExecutionPort`（`e416f453` 已删） | `HostDirectoryPort / AccessChannelPort`（两个 live 缝） |

`RosterWriteTier` 的「agent 写编制授权」KDoc 随 §3.1 整文件退场，无残留。
`ACCEPTANCE` 是协议事实文档，按 §6 只改当前事实；**§5i 的 2026-11-09 补记、真机读数一字未改**。
验证：生产 kt 对上表全部已删符号全仓 grep 零命中（守卫测试里的反符号清单与历史证据文件除外）；
`staleCommentRefGate` / `cjkLiteralGate` / `constructionTraceGate` 全绿；四模块编译绿。

### 3.5 UI "Agent" fallback（P1-5）

`WorkspaceGroupCreateDialog:485` 的 `agentKind ?: "Agent"` → `"Bot"`；
`SenderIdentity:251`（agentDisplayName 末档）/ `:299`（三段解析 name 末档）/ `:441`（kind 末档）
及 `:107` 的 `mentionToken` 哨兵 `name != "Agent"` → `Bot/bot`。
只改**文案/fallback**，wire key（`AGENT_SENDER_PREFIX = "bot:"`）、三段形态解析、
`agentIdentityKey`、`mentionKeys` 并集、`EmployeeProfile` 的 token/过滤键一律未动。

**诚实边界**：全仓没有把该兜底字面量钉死的测试，反向验证是 grep _zero-residual_
（改前 6 处、改后目标文件 0 处旧字面量），**不是**「旧值放回测试变红」——纯文案项不假装行为测试。
`SenderIdentityTest` 34 + `WorkspaceGroupCreateDialogGuardTest` 4 条绿；`cjkLiteralGate` 绿。

### 3.6 Rust 路由清单（P1-6，任务明确例外）

`crates/control-plane/src/lib.rs` 的 ROUTES 仍列 `GET/POST /v1/bot/tools` 与 `GET /v1/bot/tools/employees`；
Kotlin 侧工具面已在批2/批5删除。**只摘清单，不改 `known_route` 的 `ROUTES.iter().any`、
不改 dispatch/鉴权/proxy 逻辑**。
`TeamToolRemovedGuardTest` 补扫描面说明：只扫 JVM/Kotlin 生产源根，`crates/` 是待退役历史 Rust 栈，
不强制纳入；三条路由由 Rust 自己的 ROUTES↔Kotlin parity 测试钉住，不在这里重复扫描、不因缺席假绿。

**反向读数**：`non_plugin_route_table_matches_kotlin` 在 HEAD 上**本来就是红的**
（Rust left 多出 3 条 `/v1/bot/tools*`）；摘掉后转绿（12 条 lib 用例全绿）。
把三条放回 → 该测试立刻红；摘回即绿。
**基线红如实**：`n1_native_decision.rs:53` 的 `base_routes` 计数断言 HEAD 上已红
（left 29 / right 28，PARITY 录制集合没算 `POST /v1/plugin/port-invoke`），
与这三条无关（都是 `/bot/`，从不进 `base_route_strings`），保持原样、不放宽。

### 3.7 量具 P1（P1-1 证据失真 / P1-2 文本钉）

**① `e416f453` 证据失真澄清（不改历史 commit）**：
该 commit 说「0 added, 0 changed」是对的，但**它把先行 commit `c8da51f5` 的吸收没在理由里说**。
`c8da51f5` 已把 automation 两屏（`m-set-automation` / `d-set-automation`）的 **9 组键**写进基线
（rowCount 73→75，sig keys 387→396）；`e416f453` 的父 `e416f453` 已含这 9 键，所以从父到该 commit
的逐键 diff 确实是 -5/+0/~0（5 个 `m-home-team-folder-open|*` 键删除）。
按 **commit message 复核**（`c8da51f5` → `e416f453`）会看到 +9 而觉得「0 added」失实：
two different diffs / both true。本文件记清：**9 键是新覆盖、不是放宽**；
`e416f453` 的 reason 未提先行吸收属措辞不全，**历史 commit 与历史证据不改写**（§6）。

**② `UnusedImportsGateGuardTest:20-33` 文本钉 → 行为探针**：
原两条只读 `tools/unused-imports.py` 源码字符串，工具被改成无条件 `return 0` 仍绿。
第三条用 `ProcessBuilder("python3", tool, "--check", "--root", tempRoot)` 调 CI 真跑的命令行：
临时根写一条 `import com.example.NeverUsedProbe` → 必须非零且输出点名该 import；
删掉 import → 必须零退出；`finally` 只用 `File.delete()` 删自己造的普通文件与空目录
（不用 `deleteRecursively`，AGENTS §2.8）。
**反向读数**：给工具 main() 注入 `return 0` → 探针用例在「必须判红」断言红
（3 tests / 1 failed）；还原即绿（3 tests / 0 failures）。文本钉两条保留。

**③ design-spec 易变计数同步**：删落点后 `designSpecDrift` 报 3 条
（`debt.dimension` 127→126、`shapeSemantics.bubble/control.slotSites` 各 58→56）。
按门禁指引 `:designSpecProject` 重投影，diff 17 增 17 删，全为 `sites/slotSites/first/dimension`
四类易变字段；书写段（componentSpecs/stateSlots/gates/shapeSemantics/pendingNotes）一字未改。
重投影后 `designSpecDrift` OK——不是刷 baseline。

---

## 4 · 全量验证读数（2026-11-26 实跑，工作树 refactor/ra-orch）

### 4.1 门禁（AGENTS §1 全 38 项 + 3 项 UI/脚本）

```
./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :domainComposeFreeGate \
  :commonJvmApiGate :envDependentTestGate :designSpecDrift :designTokenUsageGate \
  :designStateSlotGate :designLocaleParityGate :jlinkModulesGate :driverSpecDrift \
  :driverSpecSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest :brainContractGate \
  :brainContractGateSelfTest :botContractGate :botContractGateSelfTest :pluginPortInvokeGate \
  :pluginPortInvokeGateSelfTest :pluginWriteScopeGate :pluginWriteScopeGateSelfTest \
  :pluginAdapterGate :pluginAdapterGateSelfTest :receivePersistenceGate :wcagContrastGate \
  :inputCompletenessGate :stageGateSelfTest :platformBoundaryGate :platformBoundaryGateSelfTest \
  :topicWireGate :topicWireGateSelfTest :entitySpecParityGate :entitySpecSelfTest \
  :orchestratorCutoverGate :orchestratorCutoverGateSelfTest --continue --max-workers=1
→ BUILD SUCCESSFUL（78 actionable tasks / 43 executed / 35 up-to-date）
```
- `orchestratorCutoverGate`：**诚实 SKIP** —— 守卫对象（编排源码）已消失，打印「这不是通过 ——
  需用户签字决定退役或改指向」；门禁未退役、未改指向、未切灰度。
- `python3 tools/unused-imports.py --check` → OK（0 条）。
- `python3 tools/check-design-palette.py --css-vars` → OK（原型 64 变量/917 引用、深色无漏；Web UI 63 色 0 项）。
- UI 增量门禁：`designScreenDiffGate` / `designPreviewPairingGate` / `designConvergeGate` /
  `designDpDebtGate` 全绿；`designDupFrameGate` **基线红**（0 张参考图，空集通过不算验证），
  不拿 `--allow-empty` 刷绿。
- Rust：`cargo test --manifest-path control-plane/Cargo.toml` → lib 12/12 绿；
  `base_routes` 1 条 HEAD 既有基线红（见 §3.6），如实保留。

### 4.2 八模块测试（`--continue --max-workers=1`，6m05s）

| 模块 | 结果 | 说明 |
|---|---|---|
| `:core:jvmTest` | **基线红** 1101 tests / 10 failed / 34 skipped | `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 因 `libluciola_uniffi.dylib` 缺失报 `UnsatisfiedLinkError`/`NoClassDefFoundError`（review §5 已列） |
| `:app:jvmTest` | 1139 tests / 1 failed | `OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte` 真 UDP 等超时，**既有基线红**（多份历史证据记录；单独 `--rerun-tasks` 复跑绿，说明是环境时序，非本批引入） |
| `:cli:test` / `:agent-contract:test` | 6 / 27 tests，0 failed | 绿 |
| `:composeApp:jvmTest` / `:composeApp:testAndroidHostTest` | 805 / 399 tests，0 failed | 绿（含本批行为探针与文案改动） |
| `:agentNode:test` | 736 tests / 0 failed / 1 skipped | 绿（唯一 skip 是 `RealCliChainEvidenceTest` 无本机凭证按设计跳过） |
| `:desktopApp:test` | **基线红** 203 tests / 1 failed | `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`（review §5 已列）；本批改动的 `DesktopMinimalHostingDataIsolationTest` 定向绿 |

总计新增/修改的守卫与行为测试全数在内并通过；**没有为这批放宽任何断言、没有重刷无关基线**。

### 4.3 反向钉汇总（每件「旧行为放回 → 红 → 恢复 → 绿」实测）

| 项 | 放回什么 | 红的判据 | 结果 |
|---|---|---|---|
| 1 写档位 | `RosterWritePolicy.kt` 桩 | `TeamToolRemovedGuardTest:41` | 红→恢复绿 |
| 2 档案链 | `EmployeeProfileProjection.kt` 桩 | 两守卫 `:72` / `:47` | 红→恢复绿 |
| 3 团队药丸 | 旧 `relay.html` | `designScreenDiffGate` sha 不可比 | 红→恢复绿 |
| 4 KDoc | （无类型系统钉） | 全仓零命中读数 + gate 绿 | 静态核实 |
| 5 文案 | （无字面量测试钉） | grep zero-residual | 静态核实 |
| 6 Rust 路由 | 三条 `/v1/bot/tools*` | `non_plugin_route_table` parity | 红→恢复绿 |
| 7a 量具 | 工具注入 `return 0` | 新行为探针「必须判红」 | 红→恢复绿 |
| 7b 投影 | （易变计数） | gate 自动指出 3 条漂移 | 红→重投影绿 |

### 4.4 提交后自检（§7.0 推送前四条，工作树内预演）

- ① 增量身份噪声过滤：本工作树 `origin/main` 比 `HEAD` 落后 350 提交（本轮**未 push、未 merge main**），
  所以按本批实际增量 `git diff d25cc725..HEAD`（8 条提交）跑 §7.0 的同一条过滤器
  （匹配 12 位以上大写字母数字串、`/Users/` 小写开头路径、`/Volumes/` 路径、家网段 `192.168` 与 `2408` 开头地址）
  → **0 行**（无序列号 / 家网段 / 私人路径 / 真 nodeId）。若按 `origin/main..HEAD` 跑会有 4575 行历史噪声，
  那是全树既有形态，不是本批引入，按 §7.0 的「噪声过滤器、逐条过眼」口径不据此下结论。
- ② 提交邮箱：本批全部提交沿用 noreply 身份（`git log --format="%an <%ae>"`）。
- ③ `git ls-files | while read f; do git check-ignore -q "$f" && echo "$f"; done`：无输出
  （被忽略的台账/工作材料未 force-add 入库）。
- ④ `settings.gradle.kts` / `libs.versions.toml` 无 `mavenLocal` / `SNAPSHOT`（本批未动依赖）。
- 未 push、未合并 main。

---

## 5 · 诚实边界 / 潜伏未做（总账）

1. **人工裁决两项已落地**：写档位开关撤整块、员工档案链退整链，均经 lead 明确选 A；
   守卫断言已从「符号存在=live」改为「已退场」，不再阻止清理。
2. **潜伏能力未接**（批4）：port-invoke 的 per-caller manifest 白名单与受控写身份校验只交付接缝，
   身份来源（共享 token 无 pluginId）属协议契约改动、本轮不授权，不冒充已 fail-closed。
3. **潜伏修复**（批5）：autoFire 生产默认 false、宿主从不打开，退避/tick 修复当前不生效；
   本批不打开自动触发。目录 fsync 只源码层钉 + 本机 JVM 能力实测，未做掉电实验。
4. **`e416f453` 证据失真已澄清但不改写历史**：9 键来自先行 `c8da51f5` 的新覆盖（非放宽），
   `e416f453` 自身 -5/+0/~0 属实，理由未提先行吸收属措辞不全；历史 commit/证据按 §6 不改写。
5. **量具边界**：`staleCommentRefGate` 不覆盖裸符号名、UI 文案无字面量测试钉——
   批6 用全仓零命中与 grep 读数验证，不假装门禁能自动抓这两类。
6. **基线红如实**：luciola dylib（core 10 条）/ AgyAuthProbe（环境依赖，本轮全量在树上未复现）/
   LuciolaNativeDirResolution / OfflinePatchBundleTest（真 UDP 时序）/ dupFrame 0 图 /
   Rust `base_routes` 计数（HEAD 既有）——全部非本批引入、不放宽、不刷基线。
7. **未跑真机**；`orchestratorCutoverGate` 按设计 SKIP（需人签字决定退役/改指向）。
8. 本轮未动 bot 身份 / wire key / 取值域 / 判据层 Rust 逻辑（唯一例外是任务明确允许的三条路由清单）/
   生产 decider；未改写 `design/runtime-evidence/` 任何历史证据；未 new worktree、未 merge main、未 push。
