# 全量修复·批6 架构 A 九条（2026-11-25）

> 依据：`ARCHITECTURE-FOLLOWUP-2026-11-24.md` §1、`IM-DEEP-REVIEW-2026-11-24B.md` §3，
> 以及用户裁决「把上面都修复」；A8 的「需人工口径」由用户判定为可执行：
> **纳入扫描根 + 把 benign 例外做成可执行**，属于量具修复而非产品口径变更。
> 工作树：`refactor/ra-orch`（HEAD 起点 27261463，与 main 同步），不新建 worktree、不合并 main。
> 历史证据（`design/runtime-evidence/` 旧文档）与 `ACCEPTANCE.md` 的真机读数按 AGENTS §6 不改写。

## 0. 结论速览

| 条 | 根因 | 修法 | 反向读数 |
|---|---|---|---|
| A1 | CI `new-stack` job 构建待退役 Tauri/Rust/Web UI 栈，与发布栈（desktopApp）相反 | 删整个 job + 文件头自述 + npm cache；**保留源码** | YAML 解析只剩 `gate` job；cargo/npm 在 CI 中 0 命中 |
| A2 | 三个 `-P*ShadowParity.requireArtifact` 无读取方，四门已退役 | 删三行；`GateListSyncGuardTest` 增退役任务/属性否定断言 | 放回 `-PbotShadowParity…` → 新断言判红；移除后绿 |
| A3 | README/README_EN/ARCHITECTURE/构建注释仍称编排存在、计数 9/8 | 同步为「已删除 / 八任务七模块 / bot-im / `/v1/bot/hook/dispatch`」 | 三份清单守卫绿；注释三门禁绿 |
| A4 | 四个成包孤儿类型只有自证测试 | 逐个核实消费者后连定义带测试一起删（8 文件） | `git grep` 生产消费方 0；`:agent-contract:test` 绿 |
| A5 | sdlc-compare 两档挂已删 `/v1/agent/chain|invoke`，断言恒 false | 整档删除；探测改挂唯一派单入口空 body；sdlc-lifecycle 去掉假路由 | 放回 chain 档 → 2 项自检判红；py_compile 绿 |
| A6 | 生产 KDoc 把已删类写成当前装配方 | 真接线改 `DesktopMinimalHosting`，其余标「历史，已删除」 | 编译五模块 + 注释三门禁绿 |
| A7 | entity-spec note 写两段 `bot:<kind>`，写侧权威产三段 | note 改三段 + 两段仅读侧；gate 解析 note 做硬断言 | 旧 note 放回 → `--check` 判红；3 条注入全红 |
| A8 | scanRoots 漏四条生产根；benignCounterexamples 只在 self_test 复制成第二份字面量 | 补四条根；`check()` 逐条读 benign 过 matcher；self_test 从 JSON 取词 | 删根 / 把 benign 加进 denied → 判红；纳入后 0 命中 |
| A9 | PROTOCOL-EXTENSION/SECURITY 仍写已删路由与 `AgentSenderId` | 改当前入口 `/v1/bot/hook/dispatch`、`BotSenderId`；旧入口标历史 | 文档内无自相矛盾的「当前入口」 |

## 1. 逐条根因、修法与反向读数

### A1 — CI 给退役栈交税（`.github/workflows/ci.yml`）

- **根因**：`new-stack` job 14 步跑 `cargo test --workspace`（crates）、`npm ci/tsc/build`
  （desktop-native/ui）、`cargo install tauri-cli`、`cargo tauri build --no-bundle`，并为它
  配 npm cache。而 `release.yml` 三个发布 job 都从 `:desktopApp:package*` 出包。文件头
  「真正要交付的是 Tauri 壳」与产品事实相反；废弃栈的红阻断无关 PR，tauri-cli 冷缓存最慢。
- **修法**：删整个 job（含其 14 步与 npm cache）；文件头与 step 名计数同步为
  「七个模块的八条测试任务 + 门禁全集」；留一条说明为什么源码还在、CI 不再构建。
- **为什么保留 `crates/` 与 `desktop-native/ui/` 源码**：`entitySpecParityGate` 的 Python
  投影仍从 `crates/ui-data/src/lib.rs` 与 `desktop-native/ui/src/board.ts` 读三栈真源对拍；
  删源码会让门禁缺输入（`缺输入=没验到=红`）。本条只停止 CI 构建这颗栈，不动产品判据层
  Rust 逻辑，也不动源码。
- **反向读数**：`python3 -c "import yaml; …"` 解析 `ci.yml` → `jobs: ['gate']`；CI 中
  `cargo tauri`/`npm ci` 0 命中；`entitySpecParityGate` 仍绿（说明投影源没被误删）。

### A2 — 死 `-P` 开关与守卫缺口

- **根因**：B1 整批退役四道 shadow parity 门时只 grep 了 8 个任务名（`:` 起头），
  漏掉 `.github/workflows/ci.yml` 的三个属性名 `-PbotShadowParity.requireArtifact=true`
  / ticket / autoMerge。全仓 `*.kt/*.kts/*.py/*.gradle` 无读取方 —— CI 假装仍强制已退役门。
- **修法**：删三行；`GateListSyncGuardTest` 新增
  `retiredTaskAndPropertyNamesAreAbsentFromCi()`：剥注释后扫描 ci.yml，退役名单
  （bot/ticket/autoMerge/questShadowParity、orchestration）不得以 `:` 任务或 `-P…` 属性出现。
- **反向读数**：临时放回 `-PbotShadowParity.requireArtifact=true`，新测试
  `AssertionError at GateListSyncGuardTest.kt:139`；移除后 `:agentNode:test` 绿。

### A3 + A9 — “当前是什么”的文档口径

- **根因**：B1 删除编排后，多处“当前状态”文档未同步：
  README.md:70/133、README_EN.md:38/70/126（含失效 badge 锚点）、
  ARCHITECTURE.md:5/18/42/85/140-141/287/291/331-366/520-524、
  release.yml:98、bot-im/agent-contract 的 build.gradle.kts、settings.gradle.kts、AGENTS.md:59、
  entity-spec.json:3、`PROTOCOL-EXTENSION.md` 的已删 HTTP 入口与 `AgentSenderId`、
  `SECURITY.md:230`。实际测试是**七模块的八条任务**（composeApp 两条），模块树里没有
  orchestration；权威身份类是 `BotSenderId`；唯一派单入口是 `POST /v1/bot/hook/dispatch`。
- **修法**：全部同步为当前事实或显式标「已删除，历史见 b1-orchestration-removed.md」；
  §7.4 明确标注为历史装配，同时保留一条诚实说明：`ChannelOrchestrator` 类仍在 `:agentNode`，
  只是桌面壳不再装配该编排通路（避免把「类还在」写成「类已删」）。
  不为对齐新增任何路由；`agent-invoke` / `agent-invoke-result` 两帧仍是合法协议帧，
  只把已删的 HTTP 入口标历史。
- **诚实边界**：`PROTOCOL-COVERAGE.md:61`、`scripts/e2e/README.md:33` 与
  `docs/` 下的历史方案仍描述旧派单链；它们不在本批九条的显式清单内，历史方案按 §6 不改写。
  本批同步的是显式列出的“当前事实”文档与同一协议文档中的同类语句（含 §6.14 的 channel 入口）。
- **反向读数**：显式清单文件中 `orchestration` 仅以「已删除 + 历史指针」形态出现；
  `AgentSenderId` 0 命中；`POST /v1/agent/invoke|channel` 仅以「历史/已删除」形态出现；
  `GateListSyncGuardTest`、`:cjkLiteralGate`、`:constructionTraceGate`、`:staleCommentRefGate` 全绿。

### A4 — 孤儿自证类型（逐个消费者核实）

| 类型 | 定义文件 | 生产消费者核实 | 处置 |
|---|---|---|---|
| `OrchestrationStage` | `app/.../domain/orchestrator/OrchestrationStage.kt` | `git grep` 仅命中自身 sealed 子类 + `OrchestrationStageTest` | 定义 + 测试同删 |
| `ChannelDispatchCoordinator`（含 `TaskDispatchPayload` / `DispatchOutcome` / `Default…`） | `app/.../domain/orchestrator/ChannelDispatchCoordinator.kt` | 仅自身 + `ChannelDispatchCoordinatorTest`；无宿主装配点 | 定义 + 测试同删 |
| `WorkflowModels` 的 7 个 `@Serializable` | `agent-contract/.../workflow/WorkflowModels.kt` | 仅自身 + `WorkflowModelsSerializationTest`；`WorkflowRetryPolicy` / `WorkflowExecutionState` 连测试都没有 | 定义 + 测试同删 |
| `PluginSyncSummary`（含 `AgentPluginSyncPayload`、kind `agent-plugin-sync`） | `agent-contract/.../contract/plugin/PluginSyncSummary.kt` | 仅自身 + `PluginSyncSummaryTest`；该 kind 无任何编解码/帧消费方，**未进 wire** | 定义 + 测试同删 |

- **为什么不保留**：`design/spec/tenon-plugin-extensibility-detailed-spec-2026-11-05.md`
  提到 `WorkflowDefinition` / `agent-plugin-sync`，但该文档同时把已删的 `:orchestration` 与
  从未存在的 `StreamFormat` 写成当前，属历史设计材料；不构成生产或插件侧消费者。
  `platform-boundary-whitelist.json` 的 `WorkflowStepRunner` 是防御性禁止标识（有人重新引入
  则判红），不是消费者，按 B 类遗留保留。
- `@Serializable` 本身不是 wire 证据：没有任何 `Codec*` / 帧白名单 / manifest schema 引用这些类型。
- 按 B1 的正确姿势「连生产者一起删」，8 个文件（4 定义 + 4 自证测试）共 725 行删除，
  不留会以「没验到」冒充通过的入口。若将来插件侧真要接 workflow 契约，应重新设计并同时
  提供生产消费者，而不是复活自证测试。
- **反向读数**：`git grep` 四类符号在 `*.kt` 中 0 命中；`:agent-contract:test` 与
  `:domainComposeFreeGate` 绿。

### A5 — SDLC 脚本挂已清路由

- **根因**：`sdlc-compare.py` 的 `SCHEMES` 有 `chain`（`POST /v1/agent/chain`）与
  `team`（`POST /v1/agent/invoke`）两档；Kotlin 源码两路由 0 命中，真探测恒 unavailable，
  静态断言 `chain-entry-real` / `invoke-entry-real` 恒 false。`probe_host()` 空 stages 探测
  的是已删 chain 执行器。`sdlc-lifecycle.py:29` 声称 `/v1/bot/chain`「已在宿主实现」——假事实。
- **修法**：两档整档删除（**不新增路由**），`SCHEMES` 只剩 `single`；`probe_host()` 改为
  对 `/v1/bot/hook/dispatch` 发空 body，400 `bad-request` = 路由在场且不会真派单；
  dry-run 自检同步为「single 唯一档 / 两档死路由不得出现 / 空 body 探测」，删两条恒 false
  断言；缺档仍如实 `unavailable`，不造绿。`sdlc-lifecycle` 改为「编排/责任链属插件层，
  宿主只有 `/v1/bot/hook/dispatch`」。
- **反向读数**：临时把 chain 档放回 `SCHEMES`，dry-run 中 `single-scheme-only` 与
  `no-deleted-route-in-schemes` 两条同时判红（2 项红）；恢复后 21 项自检 0 红。
  两脚本 `py_compile` 通过。
- **基线红（未改）**：`python3 scripts/sdlc-compare.py --dry-run` 仍因
  `docs/TEST-PLAN-AGENT-CALL-COMPARISON.md` 不存在而 `FileNotFoundError`。该路径本批未改、
  也不新建文档（历史证据不改写）；上面 21 项是用合成文档只验证源码侧判据，不是把真 dry-run 刷绿。

### A6 — 生产注释里的已删类现在时

- **根因**：`DesktopExtension` / `DesktopStageChain` / `StageChainGate` /
  `TeamExecutionResolver` / `DesktopWorkerOrchestrator` 全仓无类声明，却在 KDoc 与工具注释里
  以现在时作为装配方/判据出现。`staleCommentRefGate` 只抓 `X.kt:NN`，抓不到符号名腐坏，
  排查者会照注释重新引入编排依赖。
- **修法**：当前确实存在的接线改用真实类名 `DesktopMinimalHosting`（控制面持有、
  `sendGrantReply`、`rosterWritePolicy`、`plugins-state.json`、`agent-grants.json`、
  `syncOnce` 的 catch）与 bot-im 的 `BotMessageBridge`；已删除的接线一律标
  「历史 + 已删除，见 b1-orchestration-removed.md」。共修 26 个文件的生产/工具注释。
  任务提到的 `BotMinimalHosting` 在本仓**不存在**（实际是 `BotMessageBridge`），未凭空引用。
- **反向读数**：主源码中这些符号仅以「历史/已删除」形态出现；五模块编译与三个注释门禁绿。

### A7 — entity-spec note 的语义真源

- **根因**：`agent-contract/entity-spec.json` 的 `Message.senderId.note` 写
  `bot=bot:<kind>` 两段，而写侧权威 `BotSenderId.kt` 只产 `bot:<hostNodeId>:<agentId>` 三段
  （`Limits.ID=64`，`MAX_AGENT_ID = 64-4-36-1 = 23` 码元预算）。`entitySpecParityGate` 按设计
  只比字段集/取值域，不读 note —— 「门禁绿 ≠ 语义对」的实证。
- **修法**：note 改三段写侧形态，旧两段明确「仅读侧兼容（历史消息），写侧禁止」，预算引用
  `BotSenderId.MAX_AGENT_ID` 而非复制数字；`spec_issues()` 新增 `sender_note_issues()`：
  必须有三段 backtick 形态、两段形态必须带「读侧/历史」限定、note 缺失即红。
  `entitySpecSelfTest` 增 3 条注入（退回两段 / 两段无读侧标注 / note 缺失）。
- **反向读数**：把真源 note 临时恢复成旧 `bot:<kind>`，`--check` 输出
  `FAIL Message.senderId.note 缺三段写侧形态 …` 且退出码 1；复原后 OK。gate 与 self-test 全绿。

### A8 — 平台边界量具的覆盖与单一真源

- **根因**：`platform-boundary-whitelist.json` 的 `scanRoots` 只有 5 根，漏
  `agentNode/src/main`、`bot-im/src/main`、`desktopApp/src/main`、`app/src/jvmMain`；
  `benignCounterexamples` 在 `check()` 路径从不读取，只在 `self_test()` 里被复制成第二份
  字面量。当前 0 命中，所以不是现行假绿，而是覆盖洞 + 判据双定义。
- **修法（按用户裁决）**：
  1. `scanRoots` 补四条生产根（含 `app/src/jvmMain` 共享接缝旁的 JVM 实现）；
  2. `check()` 新增 `benign_issues()`：逐条把 benign 词当活代码过 matcher，命中即判红
     （禁止集过宽/判据自相矛盾）；`load_config()` 缺良性清单也 fail-closed；
  3. `self_test(root)` 从真源 JSON 读良性清单与 deniedMarkers，不再复制第二份；
     新增「bot 桥命名不误报」、四条新增根逐根注入→红/移除→绿、「根必须在 JSON 在册」断言；
     gradle self-test 入口补 `--root .`。
- **反向读数**：
  - 纳入前扫描 369 个生产源码文件，纳入后 **491 个**，当前仍 **0 命中**；
  - 从 JSON 删掉 `bot-im/src/main` → self-test 两条 FAIL（根缺失 + 遍历只剩 3 根）；
  - 把 benign 的 `channelOrchestrator` 加进 `deniedMarkers` → `check()` 报
    `FAIL 良性例外 'channelOrchestrator' 被 deniedMarkers 命中…`，退出码 1；
  - 复原后 `:platformBoundaryGate` / `:platformBoundaryGateSelfTest` 全绿。
- **边界说明**：`deniedMarkers` 引用已删编排符号是防御性黑名单（重新引入即判红），
  按 B 类遗留保留；`baseCapabilities` 只打印、不参与判定，不是可执行白名单。

## 2. 提交拆分（按模块，可独立评审）

| commit | 内容 |
|---|---|
| `9c8740db` | ci.yml：A1 删 Tauri job + A2 删死 `-P` + 否定断言 |
| `c55e0be5` | 文档：A3 + A9 当前事实口径 |
| `9867fcce` | 量具：A7 entity-spec note 可执行断言 |
| `13221d73` | 量具：A8 扫描根 + benign 单一真源 |
| `f5c0b97b` | 孤儿：A4 四个类型 + 自证测试同删 |
| `0e243605` | scripts：A5 SDLC 两档删除与入口改挂 |
| `f22991ed` | 注释：A6 生产 KDoc/工具注释 |
| 证据 | 本文件（`fix-architecture-a.md`） |

## 3. 验证读数与诚实边界

### 3.1 全绿部分（HEAD `f22991ed` 之后实测）

- **门禁全集**：AGENTS §1 的 35 个 Gradle 门禁 `GATES_EXIT=0`，含
  `:platformBoundaryGate` / `:platformBoundaryGateSelfTest`（新增注入）、
  `:entitySpecParityGate` / `:entitySpecSelfTest`（note 断言）、
  `:orchestratorCutoverGate` 及其 self-test。
- `python3 tools/unused-imports.py --check` → 0；`tools/check-design-palette.py --css-vars` → 0。
- **YAML**：`ci.yml` jobs 只剩 `['gate']`；`release.yml` 五个 job 不变，解析成功。
- **测试（8 任务，`--continue --max-workers=1`）**：`:core:jvmTest`、`:app:jvmTest`、
  `:cli:test`、`:agent-contract:test`、`:composeApp:jvmTest`、
  `:composeApp:testAndroidHostTest` 全绿。`:core:jvmTest` 需要显式
  `-PluciolaNativeDir=/Volumes/Work/RustBuild/cargo-target/release`：worktree 位于
  `.agents/worktrees/refactor/` 下，仓库根的「兄弟/祖父 RustBuild」约定目录随之偏移，
  默认解析不到 dylib（真引擎用例报 `UnsatisfiedLinkError`）；显式指定后 core 全绿。
  这不是产品缺陷，也未改任何构建脚本。
- **反向钉逐条实测**：A2 死 `-P`、A5 chain 档、A7 旧 note、A8 删根 / benign 冲突
  （见各条读数）全部按预期判红，复原后绿。

### 3.2 基线红（在干净 HEAD 27261463 复现，非本批引入，未掩盖）

| 用例 | 读数 | 基线核实 |
|---|---|---|
| `:agentNode:test` → `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` | `expected:<UNKNOWN> but was:<AUTHENTICATED>`（本机 agy 已认证） | main cwd 未改动 HEAD 单跑同样 1 failed |
| `:desktopApp:test` → `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` | `第 351 行的 project.rootDir.resolve( 拿掉之后判据仍绿 —— 它没被真正检查` | main cwd 未改动 HEAD 单跑同样 1 failed |
| `OfflinePatchBundleTest`（真 UDP） | 独立单跑曾 `等了 30000ms 仍未发生：B 收到 patch.diff 并传完`；全量串行两轮均绿 | 干净 HEAD 单跑也红 ⇒ 低频时序基线，两处工作树一致 |
| `scripts/sdlc-compare.py --dry-run` | `docs/TEST-PLAN-AGENT-CALL-COMPARISON.md` 缺失 ⇒ `FileNotFoundError` | 本批未改该路径，也不新建文档；源码侧 21 项用合成文档验证 |

上述红**没有**通过放宽断言、改预算、刷基线或改环境配置来伪造绿。

### 3.3 未做 / 边界

- 未跑真机；未合并 main；未改判据层 Rust 逻辑与生产 decider；
  Tauri/crates 源码全保留（只删 CI 构建）；未为对齐新增任何 HTTP 路由。
- 历史证据与 `ACCEPTANCE.md` 真机读数不改写；`docs/` 下的历史方案
  （如旧的 agent 编排/派单链）按 AGENTS §6 保留。
- 证据文件本身是本批第 8 条提交；7 条改动提交均为独立可评审单元。
