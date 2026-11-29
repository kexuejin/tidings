# 架构梳理（续）——大变更后遗留审计（2026-11-24）

> 承接 ARCHITECTURE-REVIEW-2026-11-24.md 与 CORE-CODE-REVIEW-2026-11-24.md。代码经历 B1 删编排 + 桌面换回 desktopApp + 2 P0 + 4 批 P1 后（main @ 9e5d9a5d），原有架构审视已过时。本次只读梳理，未改任何代码。
> 方法：并行审计（CI/发布、文档、死代码、依赖图、命名边界）+ 主 agent 逐条核实 A 类问题。B 类可接受遗留与"已覆盖非问题"如实区分，不硬凑。

## 0. 当前架构真实状态

模块（settings.gradle.kts include 10 个）：core(34.6k) / app(40k) / composeApp(60.9k) / agentNode(22.2k) / agent-contract(1.1k) / bot-im(197 行) / desktopApp(8.9k) / cli / androidApp / iosApp / testsupport。
- 依赖图无环、无孤儿模块；testsupport 只在 testImplementation；bot-im 职责单一（DriverEvent→一条 IM 文本投影）。
- 发布栈已统一到 desktopApp（release.yml 三个 job 从 `:desktopApp:package*` 出 DMG/MSI/DEB）。
- 三处同源门禁清单 35 token 集合完全相等；已退役 8 个 shadow 任务名 0 命中。

## 1. A 类真问题（按优先级）

### A1 CI 仍在给已退役 Tauri/Rust 栈交税，且概念与产品相反
- `.github/workflows/ci.yml:89-133` 的 `new-stack` job（14 步）构建待退役栈：`cargo test --workspace`(crates)、`desktop-native/ui` 的 npm ci/tsc/build、apt webkit2gtk、`cargo install tauri-cli --locked`、`cargo tauri build --no-bundle`；缓存也给它（:110-111 npm cache）。
- 发布早已从 desktopApp 出（release.yml:8-10,97-100,131-136,177-182,220-225）。待退役栈 135 tracked 文件 / ~2.3 万行。
- 后果：废弃栈的红阻断无关 PR；`cargo install tauri-cli` 冷缓存最慢；`:90` 命名 "New stack (Rust core + Web UI + Tauri shell)"、`:85-88` 称 Tauri "真正要交付"——与产品相反。
- 建议：删整个 job（或只留仍被对拍消费的 crate oracle），同步 :5-9/:85-88/:202 自述与 npm cache。

### A2 CI 残留 3 个已退役 shadow 门的 -P 开关——"看着在强制，实际无副作用"
- `.github/workflows/ci.yml:265-267`：`-PbotShadowParity.requireArtifact=true` / ticket / autoMerge。
- B1 已整批退役四道 shadow 门（19 文件，证据 b1-orchestration-removed.md:70-82）。当时只 grep 了 8 个**任务名**（`:botShadowParityGate` 等），漏了 `-P` **属性名**。
- 核实：这三个属性全仓无读取方（*.kt/*.kts/*.py/*.gradle 0 命中）。`GateListSyncGuardTest.kt:38` 的 token 正则 `^:` 起头，注释明说"`--flag` 天然不命中"——三处任务集合相等也发现不了死开关。
- 建议：删三行；给 GateListSyncGuardTest 加否定断言——CI 的 `./gradlew` 命令不得出现已退役任务/属性名。

### A3 "当前状态"文档/构建注释仍声称编排存在（模块清单漂移，非门禁漂移）
- 三处同源门禁清单本身一致（见 §0），漂移在别处：
  - README.md:70 结构列 orchestration 且不列 bot-im；:133 "九个测试任务"（实际 8，第 9 曾是 orchestration:test）
  - ARCHITECTURE.md:5,18,42,85,140-141 四处断言冻结编排层存在；:520-524 示例含 `:orchestration:test`（照抄会失败）
  - README_EN.md:38,70,126 同样问题
  - release.yml:98 注释 "desktopApp 依赖 … :orchestration"
  - agent-contract/build.gradle.kts:15,18、bot-im/build.gradle.kts:18 依赖链注释过时
- 建议：改成"已删除，历史见 b1-orchestration-removed.md"或删除；README_EN 测试命令同步 8 条。

### A4 成包孤儿类型：为编排准备的类型 + 只为自证而存在的测试
- `app/.../domain/orchestrator/{OrchestrationStage,ChannelDispatchCoordinator}.kt`：全仓只命中各自定义 + 自己 Test，无生产消费者。
- `agent-contract/.../workflow/WorkflowModels.kt`：7 个 @Serializable 类型，消费者只有自己 + WorkflowModelsSerializationTest；WorkflowRetryPolicy/WorkflowExecutionState 连测试都没有。
- `agent-contract/.../contract/plugin/PluginSyncSummary.kt`：唯一引用者 PluginSyncSummaryTest。
- 后果：对外暗示"编排/workflow 契约仍有效"；自证式测试假绿。B1 处理 shadow 门用的是正确姿势（连生产者一起删），这里没照做。
- 建议：确认插件侧无未来消费者后连定义带测试一起删。

### A5 SDLC 对比脚本仍挂两个已清除的 HTTP 方案
- `scripts/sdlc-compare.py:35-40`(chain POST /v1/agent/chain、team POST /v1/agent/invoke)、`:375` 真探测 chain、`:502` 静态断言 chain-entry-real/invoke-entry-real、`:571-573` 报"未装配 chainDispatcher"；`sdlc-lifecycle.py:29` 同。
- Kotlin 源码中 `agent/invoke|agent/chain` 0 命中、chainDispatcher/invokeDispatcher 0 声明（只剩 hook/dispatch，ControlPlane.kt:585）。脚本两档永远 unavailable、静态断言恒 false。
- 建议：删除两档或改挂 hook/dispatch；同步 ARCHITECTURE.md:347-352。

### A6 生产 KDoc/工具注释仍把已删 DesktopExtension 写成当前装配方
- 全仓无 `class DesktopExtension` 声明，但以下以现在时引用：DesktopMinimalHosting.kt:31-33,39（"双跑期仍可编译"——双跑期已不存在）；RelayController.kt:1438,1444,1484,1489 + DesktopPaneActions/App/ChatDialogs/WorkspaceGroupCreation 等；agentNode 多处（RosterWritePort:13、ControlPlane:181,427,757 等）；app TeamPromptRouting.kt:193（链接指向已删 orchestration.TeamExecutionResolver）；tools/jlink-modules.py:14（catch 理由成立但类名已删）。
- 后果：端口 null 是当前诚实降级而非缺陷，但 KDoc 指向已删类让排查走错方向、甚至重新引入编排依赖；staleCommentRefGate 只抓 `X.kt:NN` 抓不到符号名腐坏。
- 建议：批量替换为"桌面宿主装配（DesktopMinimalHosting）"；给注释门禁加"已删符号"deny 清单做反向钉子。

## 2. B 类可接受遗留（不动）

1. platform-boundary-whitelist.json 的 deniedMarkers 引用已删编排符号——是防御性黑名单（有人重新引入则判红），b1 证据明确要求保留，非门禁钝化。
2. orchestratorCutoverGate 仍在三处清单——B1 决定"不退役、不切灰度"，守卫消失后诚实 SKIP 非通过，待用户签字。
3. 历史证据/spec/plan 里的旧 Tauri/orchestration 叙述——按 AGENTS §6 不改写旧证据。
4. worktree 快照里的旧门禁注册——非 main 工作树。
5. 磁盘残留 orchestration/ 目录（build 产物 + 密钥，均被 gitignore 覆盖）——git ls-files 为 0，非入库遗留。
6. ci.yml:302-307 prototype/check-refs.py 的 continue-on-error——存量漂移临时措施，注释已写明。

## 3. 最该先处理的 3 件事

1. **A1+A2 一次改完 ci.yml**：删 Tauri new-stack job + 文件头自述 + 3 个死 -P 开关——前者是每条 PR 每天交的废弃栈税，后者让 CI 假装仍强制已退役门。
2. **A3 修"当前是什么"文档**：ARCHITECTURE.md / README.md / README_EN.md / release.yml:98 / 两个 build.gradle.kts——clone 后第一眼口径，错一处带偏接线与依赖决策。
3. **A4+A5 清孤儿与死方案**：删 OrchestrationStage/ChannelDispatchCoordinator/WorkflowModels/PluginSyncSummary 及自证测试；sdlc-compare 两档改挂 hook/dispatch 或标注历史未接线。参照 B1"连生产者一起删、不留假绿入口"。

## 4. 诚实边界

- 全程静态审计（git grep / 读文件），未跑构建验证删除建议的影响；A4 删类型前必须确认插件侧无消费者。
- 一个需人裁决的边界问题（审计未判 A）：platform-boundary-whitelist.json 的 scanRoots 不含 agentNode/bot-im/desktopApp 的 src/main——考虑到 agentNode 是插件宿主、大脑允许在插件里，全扫可能误报，属设计边界，需边界裁决人确认。
