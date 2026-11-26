# 域 B 独立重验证据：移动端界面（Compose）

- 验收者：`verifier-mobile`（独立验收者，非实现者；不复用任何自报证据）
- 时间：2026-11-21（Asia/Shanghai）
- 工作目录 / 主线：`/Volumes/Work/source/teahouse-mobile/.agents/worktrees/refactor/im-agent-decouple`
- 分支 / commit：`refactor/im-agent-decouple` @ `2bd1e7af`
- 判据来源：`docs/plans/FULL-REVERIFICATION-PLAN.md` §1 域 B（B1–B4）+ §0 原则（真执行、反向验证、PASS/FAIL/未验到三元）
- 方法：真跑 gradle `jvmTest` / `testAndroidHostTest` 并解析 XML 读数 + 逐文件读源码守卫 + 反向注入验证。**不引用"某 agent 说绿"**。

## 判定汇总

| 项 | 判据 | 判定 | 真实读数（本次亲手取得） |
|---|---|---|---|
| B1 | 底导 5 项；旧 Agents/Automation 消失；守卫真跑且有效 | **PASS** | `MobileTab` 恰 5 项；`MobileNavigationGuardTest` 4/4 passed；反向注入 2 条变红 |
| B2 | 点卡带 conversationId+messageId；同 cardId 只留最新 rev；跨会话不折叠 | **PASS** | `BoardProjectionTest` 7/7 passed（含 3 条对应断言） |
| B3 | #主题从消息动态发现（不另立枚举）；派活/聊天按 agentIntent 区分；无 intent 不建卡守卫有效 | **PASS** | 源码无 topic 枚举；`dispatchKindOf` 有 jvmTest；守卫反向有效 |
| B4 | 八模块测试真实 passed/failed（环境性除外） | **FAIL**（环境性失败另标） | composeApp 全绿 1381/1381；core 10 失败（缺 dylib=环境）；agentNode 1 失败（本机装 agy=环境）；orchestration 3 失败（真实超时） |
| 真机 UI | Android/iOS 真机界面交互 | **未验到** | 见 §6：无 Compose UI 测试基建；未做真机交互断言（不算 FAIL 也不算通过） |

---

## §1 B1 — 底导 5 项（PASS）

### 源码读数
- `composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/MobileNavigation.kt:79-85`：`public enum class MobileTab` 恰 5 项——`Conversations / Board / Bots / Plugins / Settings`（会话/看板/Bot/插件/设置），顺序即底导顺序。
- 该 enum 内**不含** Agents/Automation/Files/Cabinet/Nodes（守卫 `mobileTabEnumHasExactlyFiveEntries` 逐条 assertFalse）。
- `ui/desktop/DesktopNavigation.kt:197-240` `CompactNavigationBar` 函数体：`MobileTab.entries.forEach`（line 215），无 `DesktopView.entries`、无 `DesktopView.Agents/Automation`、无 `desktop_view_agents/automation`。
- 注：`DesktopView`（`DesktopShell.kt:119-127`）仍是 7 项（含 Agents/Automation），供宽窗 rail/二级入口复用；窄屏底导只遍历 `MobileTab`，符合计划"旧 Agents/Automation 控制台入口消失"的口径（指一级底导）。

### 真跑读数
命令：`./gradlew :composeApp:jvmTest --tests "com.kapp.tenon.ui.desktop.MobileNavigationGuardTest" --tests "com.kapp.tenon.feature.board.BoardProjectionTest" --max-workers=1 --rerun-tasks`
- `TEST-com.kapp.tenon.ui.desktop.MobileNavigationGuardTest.xml`: `tests=4 skipped=0 failures=0 errors=0`
  - 4 条均实际执行：`bottomBarIteratesOnlyTheFiveMobileTabs`、`mobileTabEnumHasExactlyFiveEntries`、`boardUsesExistingCardModelNotANewOne`、`dispatchModeDefaultsOffAndPlainAtStaysChat`

### 反向验证（守卫有效性，关键）
备份两文件 → 注入旧入口 → 重跑 → 恢复（SHA256 复核一致、git status 干净、无 REVERSE-PROBE 残留）：
- 注入 `// REVERSE-PROBE-INJECT Agents(` 到 MobileTab enum 块 + `// REVERSE-PROBE-INJECT DesktopView.Agents` 到 CompactNavigationBar 块后重跑：
  ```
  MobileNavigationGuardTest > mobileTabEnumHasExactlyFiveEntries FAILED  (MobileNavigationGuardTest.kt:56)
  MobileNavigationGuardTest > bottomBarIteratesOnlyTheFiveMobileTabs FAILED (MobileNavigationGuardTest.kt:46)
  4 tests completed, 2 failed
  BUILD FAILED
  ```
- 结论：守卫能区分对错（注入旧入口确实变红），非"永远为真"的假守卫。
- 恢复后校验：`MobileNavigation.kt` SHA256 `43a33d36…885`，`DesktopNavigation.kt` SHA256 `f5f8aeb9…812`，与注入前完全一致。

## §2 B2 — 看板投影（PASS）

### 源码读数
- `feature/board/BoardProjection.kt`：
  - `BoardEntry(card, conversationId, messageId, at, topic)`（line 19-26）——点卡跳回源靠 `conversationId` + `messageId`，均来自消息本身（`message.id`、`map` 的 key），不另算 id。
  - `projectBoard()`（line 63-74）：按会话遍历；每会话用 `latestRevCardMessageIds(messages)` 过滤旧 rev；**跨会话不折叠**（循环在 `(conversationId, messages)` 层，过滤集按会话独立计算）。
  - `latestRevCardMessageIds()`（`feature/chat/AgentCardParse.kt:228-240`）：按 cardId 取 rev 最大者，同 rev 取到达序最后一条；不要求入参有序。
- `ui/desktop/MobileNavigation.kt:172,183`：LazyColumn items 用 key `"${it.conversationId}:${it.messageId}"`；`BoardCard` 点击回调 `onOpen(conversationId, messageId)`（line 203）——点卡跳回源的 UI 接线在。

### 真跑读数
`TEST-com.kapp.tenon.feature.board.BoardProjectionTest.xml`: `tests=7 skipped=0 failures=0 errors=0`，7 条全实际执行，其中直接对应 B2 的 3 条：
- `sameCardIdKeepsLatestRevAndKeepsSourceIds`：同会话同 cardId 只留最新 rev，且 `messageId == "m-new"`、`conversationId == "group:g1"`（点卡跳源 id 正确）。
- `sameCardIdAcrossConversationsIsNotCollapsed`：跨会话同 cardId 保留 2 张，不折叠。
- `topicComesFromCardOrTextAndGroupingUsesIt`：主题取自卡 payload 或正文 `#tag`。

## §3 B3 — #主题栏 / 派活徽标（PASS）

### 源码读数
- 主题动态发现、无独立枚举：`BoardProjection.topicOf()`（line 29-35）从 `message.renderCard["topic"]` 或正文 `Regex("#(...)")` 取值；`boardTopics(entries)`（line 88-89）从条目 distinct 派生；`GroupTopicBar(topics: List<String>, ...)`（`feature/chat/GroupTopicBar.kt:26-49`）参数驱动。
  - 全 `composeApp/src/commonMain/kotlin` 搜索 `enum class .*(Topic|Tag)`：无 topic 主题枚举（仅 `TagTone{Plain,Ok,Queued}` 是显示色、`BoardEmptyStage` 是空态阶段，均与主题维度无关）。满足"主题从消息动态发现，不另立枚举"。
- 派活/聊天按 agentIntent 区分：`feature/chat/DispatchIntentUi.kt`：`enum class MessageDispatchKind {CHAT, DISPATCH}`（line 26）；`dispatchKindOf(hasAgentIntent)`（line 28-29）；`DispatchBadge(kind)`（line 31-39）分别渲染 `mobile_badge_dispatch`（派活）/ `mobile_badge_chat`（聊天）。字符串资源在 `composeResources/values/strings.xml:1154-1155` 确认存在。
  - 看板卡固定标派活：`MobileNavigation.kt:209 DispatchBadge(MessageDispatchKind.DISPATCH)`（注释说明无 intent 的 @ 不会成为卡）。
- 无 intent 不建卡守卫有效：
  - `BoardProjectionTest.dispatchIsExplicitNotInferredFromAt`（真跑通过）：`dispatchKindOf(false)==CHAT`、`dispatchKindOf(true)==DISPATCH`。
  - `MobileNavigationGuardTest.dispatchModeDefaultsOffAndPlainAtStaysChat`（真跑通过，且反向验证中未误伤）：源码守卫要求 `questDispatchMode by rememberSaveable(peerId) { mutableStateOf(false) }`（`ChatScreen.kt:566`）默认关 + `intentSelection != null && onSendWithIntent != null`（line 603）才走带意图发送——普通 @ 走 `onSend`（聊天），不建卡/不真执行。

## §4 B4 — 八模块测试（FAIL：含 3 类失败，2 类为环境性）

命令（AGENTS §1 口径，串行）：
```
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test \
          --continue --max-workers=1
```
结果：`BUILD FAILED in 7m 21s`，3 个 task 失败（core:jvmTest / orchestration:test / agentNode:test）。逐模块 XML 真实读数：

| 模块 task | tests | skipped | failures | errors | 判定 |
|---|---|---|---|---|---|
| :composeApp:jvmTest | 922 | 0 | 0 | 0 | **PASS**（移动端核心，全绿） |
| :composeApp:testAndroidHostTest | 459 | 0 | 0 | 0 | **PASS**（移动端 Android host，全绿） |
| :app:jvmTest | 1308 | 0 | 0 | 0 | PASS |
| :cli:test | 7 | 0 | 0 | 0 | PASS |
| :agent-contract:test | 33 | 0 | 0 | 0 | PASS |
| :desktopApp:test | 389 | 3 | 0 | 0 | PASS |
| :core:jvmTest | 1105 | 34 | **10** | 0 | 失败=环境（缺 dylib），见下 |
| :agentNode:test | 783 | 1 | **1** | 0 | 失败=环境（本机装 agy），见下 |
| :orchestration:test | 572 | 1 | **3** | 0 | **FAIL（真实失败）**，见下 |
| 合计 | 5578 | 39 | 14 | 0 | — |

### 失败分类（逐条读堆栈，不放水）
1. **core 10 失败 = 环境性「未验到」**：`DeviceTrustPolicyStoreTest`（4 条）+ `SecretlessPairingAdmissionTest`（6 条），堆栈均为
   `java.lang.UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` → `NoClassDefFoundError: Could not initialize class uniffi.luciola_uniffi.UniffiLib`；本机 `RustBuild/` 下无 `libluciola_uniffi.dylib`。属任务书点名的"缺 libluciola_uniffi.dylib 导致的环境性"失败，**不算通过也不算 FAIL**。另 core 34 skipped 中大量为 Luciola* 真通道用例（同因缺 dylib/GUI 环境）。
2. **agentNode 1 失败 = 环境性「未验到」**：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`，断言 `expected:<UNKNOWN> but was:<AUTHENTICATED>`（`AgyAuthProbeTest.kt:202`）。该用例前提是"PATH 里没有 agy 时裸名启动失败 → UNKNOWN"，但本机已安装且已登录 agy（探针返回 AUTHENTICATED）。计划 §3 明确"本机装 agy"属环境性未验到，**不算通过也不算 FAIL**。
3. **orchestration 3 失败 = 真实 FAIL（须上报）**：`TeamDispatchTwoNodeTest` 三条（`withASecondAgentHostInTheGroupOnlyTheTargetSeatHostDispatches`、`aPeerMemberMentionReachesTheSeatHostAndTheBlockCardIsVisibleToTheWholeGroup`、`anUnauthorizedMemberMentionIsBlockedOnTheHostAndVisibleToTheSender`），均为
   `AssertionError: 30000ms 内没有等到：A 出卡 / A 出团队 blocked 卡 / A 出授权拒绝卡 | rows(node 0)=card=false notice=null text=@coder fix the login timeout`（`TeamDispatchTwoNodeTest.kt:249/251`）。
   - 单跑复验（`./gradlew :orchestration:test --tests "com.kapp.tenon.orchestration.TeamDispatchTwoNodeTest" --max-workers=1 --rerun-tasks`）：`3 tests completed, 3 failed`——**非全量并跑负载抖动，隔离仍红**。
   - 堆栈中无 dylib/agy/NoClassDef 错误，无法归因到上述两类环境因素；测试装置用真 UDP/TCP 端口（`TeamDispatchTwoNodeTest.kt:68-87`），卡未在 30s 内产出。故如实记为真实 FAIL，交 lead 判断（此域不属 B，但 B4 要求报真实读数）。

## §5 反向验证汇总（计划 §0.5：判据必须能区分对错）
| 判据 | 注入的坏输入 | 结果 |
|---|---|---|
| B1 底导守卫 | MobileTab enum 注入 `Agents(` + CompactNavigationBar 注入 `DesktopView.Agents` | `mobileTabEnumHasExactlyFiveEntries`(L56)、`bottomBarIteratesOnlyTheFiveMobileTabs`(L46) 双双变红，2 failed — 有效 |
| B1/B3 默认关守卫 | 见 §1/§3（真跑通过；源码断言串真实存在于 ChatScreen） | 有效 |
| B2 投影断言 | `sameCardIdKeepsLatestRevAndKeepsSourceIds` 等断言钉死 id/rev/跨会话 | 真跑红绿可区分（断言值具体，非空泛） |

所有注入均已在测试后按 SHA256 恢复原状，`git status` 对这两文件无改动。

## §6 真机 UI（未验到）
- 本仓无 Compose UI 测试基建（`GuardSourceScan.kt:12` 明确："本仓没有 Compose UI 测试基建（没有 ui-test 依赖、没有 createComposeRule）"），无法用 UI 自动化断言真机界面像素/交互。
- 环境探测：`adb` 存在，Android AVD 目录有 `cp-visual.avd`/`vc-multipack.avd`，但 `emulator` 可执行未进 PATH；iOS 侧检测到 `iPhone 17 Pro` Booted。但本次按计划 §2 规定的域 B 方法（jvmTest + 源码守卫）执行，未起模拟器做界面交互/截图断言。
- 结论：**真机 UI 交互未验到**（不算 FAIL 也不算通过）。底导五视图、看板点卡、主题过滤、徽标的最终视觉/手势表现需真机复核。

## §7 环境性 skipped（如实标注）
- `:core:jvmTest` 34 skipped、`:orchestration:test` 1 skipped（`realCliQuestLifecycleEndToEnd`）、`:agentNode:test` 1 skipped（`RealCliChainEvidenceTest.twoRoundsAccumulateThroughTheRollingBase`）、`:desktopApp:test` 3 skipped（`DesktopLuciolaHostTest` 三条）。多数为 Luciola 原生库/真 CLI 链/GUI 环境门控，属计划 §3 的环境性未验到。

## §8 命令清单（可复现）
```
# B1/B2/B3 定向
./gradlew :composeApp:jvmTest \
  --tests "com.kapp.tenon.ui.desktop.MobileNavigationGuardTest" \
  --tests "com.kapp.tenon.feature.board.BoardProjectionTest" \
  --max-workers=1 --rerun-tasks

# B4 八模块全量（串行）
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test :orchestration:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test \
          --continue --max-workers=1

# orchestration 失败隔离复验
./gradlew :orchestration:test --tests "com.kapp.tenon.orchestration.TeamDispatchTwoNodeTest" \
          --max-workers=1 --rerun-tasks

# 读数解析：解析各模块 build/test-results/**/TEST-*.xml 的 tests/skipped/failures/errors
# 反向验证：备份源码→注入旧入口→重跑守卫→按 SHA256 恢复（已执行，见 §1/§5）
```

## §9 给 lead 的 FAIL 项
- **真实 FAIL（非 B 域，但 B4 要求报）**：`:orchestration:test` 的 `TeamDispatchTwoNodeTest` 3 条超时失败，隔离单跑仍红，堆栈无 dylib/agy 环境因素——需实现者排查团队派单卡未产出（30s 超时）。
- 环境性未验到（不算 FAIL）：core 10（缺 dylib）、agentNode 1（本机装 agy）。
- B1/B2/B3 移动端本体：全部 PASS；真机 UI 未验到。
