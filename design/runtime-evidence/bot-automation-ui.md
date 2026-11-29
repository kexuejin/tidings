# bot 自动化定时任务 UI（第二批·界面入口）证据

工作树：`refactor/ra-orch`，基线 HEAD `c8da51f5`（与 main 同步）。本批**只做 UI + 接线 + 清悬空 + 证据**：
不改底座模型/存储/触发逻辑，不改原型 HTML，不动 bot 身份/路由/判据层 Rust/生产 decider，
不恢复 QuestRunner 自动编排，不合并 main。底座事实见同目录 `bot-automation-schedule-core.md`。

## 1. 入口：设置首页真有这一行

- 手机/平板：`SettingsHomeScreen.kt` 的「外观与能力」组，插件管理下一行新增 `SettingsNavRow`，
  图标 `Res.drawable.ic_clock_pending`（资源图标，图标消费率门禁不降级），主题色容器/图标色由
  `SettingsNavRow` 统一给（`primaryContainer` / `onPrimaryContainer`），不另立色值。
  标题/副标题走 `set_automation_entry_title` / `set_automation_entry_desc`
  （values = 定时任务 / 定时给 bot 派活；values-en = Scheduled Tasks / Dispatch work to a bot on schedule）。
  点击写 `onOpenPage?.invoke(SETTINGS_PAGE_AUTOMATION)` —— 页键此前是悬空常量，现在真有写入点。
- 桌面：`DesktopSettingsNav.Automation` 侧栏项（同组、资源图标、同一份屏），点击进设置窗的定时任务页。
- 另两个次级入口：助理会话详情的「定时任务」快捷按钮、设置「接入与通道」里的入口行 ——
  都从「只能读代码想象」变成真能点开同一屏（见 §3）。

## 2. 屏：列表 + 新增/编辑/启停/删除/立即运行，双端共用一份

新增 `composeApp/.../feature/automation/`：

- `AutomationController.kt`：UI 与宿主的**窄口**。composeApp 是 commonMain，不能依赖 JVM-only 的
  `:agentNode`（`File` / `java.time` / HttpServer），所以只投影任务形状与动作；真 store+runner
  由宿主实现本接口再注入。结果全是可判定值（`AutomationSave` / `AutomationAction` /
  `AutomationRunResult`），不靠异常让 UI 猜。
- `AutomationSchedulesScreen.kt`：列表读 `controller.load()`，逐条显示 name / cron / timezone /
  botPluginId / convId / 启用态 / lastRunAt / missedRuns；提供启停开关、编辑、删除、立即运行四个动作。
  表单校验 fail-closed：必填（name/cron/bot/prompt/convId）→ cron 走 `controller.validateCron`
  （桌面适配器里就是 `CronExpression.parse`）→ 时区走 `controller.validateTimezone`（`ZoneId.of`）
  → missedFirePolicy 取值域受控；任一不过就地显示理由，不进写入边界。
  保存走 `controller.save`（桌面适配器里就是 store 的原子写），写失败带异常消息回来，UI 不吞也不假报成功。

空态 / 错误态都有出路：

| 状态 | 界面 | 出路 |
|---|---|---|
| 空表 | 「还没有定时任务」+ 说明 | 常驻「新建任务」按钮 + 空态内再一个 |
| 读失败（文件损坏/schema 不认） | 「读取失败: <真实原因>」红色文字 | 「重试」按钮 |
| 手机端无本机控制面 | 「需要在宿主电脑上配置」+ 原因 | 明说去电脑端设置，不画一张永远空的任务表 |
| 立即运行失败 | 「未运行：<真实 reason>」 | 保持原列表，可改完再跑 |

文案 43 条 `sched_*` 全在 `composeResources/values/strings.xml` 与 `values-en/strings.xml`，键集逐项对齐；
颜色只用 `MaterialTheme.colorScheme`（surfaceVariant / error / errorContainer / primaryContainer 等），
无新增色值、无硬编码中文。

## 3. 清悬空：`onOpenAutomationConsole` / `SETTINGS_PAGE_AUTOMATION` 三处宿主真传实现

核实过的悬空形状：`SETTINGS_PAGE_AUTOMATION` 只有常量没有路由分支；`onOpenAutomationConsole`
在 `ConversationInfoDialog` / `SettingsAccessChannelSubpage` / `ChatScreenArgs` / `ChatScreen` 四处出现，
三处宿主都没传实现，界面上那一块永远不画（`!= null` 门）。本批选「真接到新屏」而不是删净，因为新屏存在且
语义一致；三处写入点：

1. `App.kt` → `ChatScreenActions.onOpenAutomationConsole = { settingsPage = SETTINGS_PAGE_AUTOMATION }`
   （手机/平板会话详情快捷按钮）；
2. `App.kt` → `SettingsAccessChannelSubpage.onOpenAutomationConsole = { settingsPage = SETTINGS_PAGE_AUTOMATION }`；
3. `DesktopHosting.kt` → `SettingsAccessChannelSubpage.onOpenAutomationConsole = { selectedNav = DesktopSettingsNav.Automation }`。

`App.kt` 新增 `SETTINGS_PAGE_AUTOMATION -> AutomationSchedulesScreen(...)` 路由分支，
`DesktopHosting.kt` 新增 `DesktopSettingsNav.Automation ->` 分支。两处共用同一份屏（§2.6）。
顺带把助理快捷按钮那条**过期的旧自动化计数**去掉：它读的是 `settings.automationTasks`（QuestRunner 时代
的遗留字段，本批不恢复那条编排），现在改成不带计数的「定时任务（给 bot 派活）」，避免「数字是旧的、
点进去是新屏」的假读数。删掉 `ConversationInfoDialog.automationTaskCount` 参数及其两个调用点。

## 4. 接线：桌面宿主接真 store+runner，默认关

- `DesktopMinimalHosting.automationController`：`JsonUserScheduleStore(File(controller.dataDirectory,
  "user-schedules.json"))` + `plane.userScheduleRunner(store)`（runner 每次由当前 plane 现造，跟随
  控制面重挂）。dataDirectory 已按 flavor 收窄（§2.9），Debug 的定时任务不会写进 Release 文件。
- `DesktopAutomationController`：只做投影与转发，store 写失败（0600 / fsync / move）抛的
  `IllegalStateException` 被如实翻成 `AutomationSave.Failed(reason)`；表单非法（含重复 id/上限）
  翻成 `Rejected`；`ScheduleRunResult` 九个分支逐项映射，只有 `Ran` 才落 `AutomationRunResult.Ran`。
- `RelayApp` 新增可选参数 `automationController: AutomationController = UnavailableAutomationController`：
  手机端没有本机控制面（agentNode JVM-only），默认给诚实空态而不是假装有任务表。
- **默认关口径**：全仓生产源码里 `autoFireEnabled = true` 与 `.tick()` 调用均为 **0 处**（已 grep 核实）；
  runner 只在 `ControlPlane.userScheduleRunner(store)` 的默认状态被构造，`autoFireEnabled` 保持 false。
  UI 里唯一的派单口是「立即运行一次」→ `runScheduleNow(id)`，fail-closed 不造假绿。

## 5. 真跑与反向读数

命令（工作树内）：

```
./gradlew :composeApp:jvmTest --tests '*AutomationUiGuardTest*' --rerun-tasks
./gradlew :desktopApp:test --tests '*DesktopAutomationControllerTest*' --rerun-tasks
./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test \
          :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test \
          --continue --max-workers=1
```

- 新测试 **12 条全绿**：源码守卫 8 条（入口/路由/接线/屏接真 controller/cron 表单校验/结果如实/空错态有出路/双语对账）
  + 桌面适配器行为 4 条（真解析器校验、非法表单不落半条、真 runner + 真 store 下只有 `Ran` 才报成功、
  文件损坏读失败带原因）。
- 行为测试不是纯文本守卫：临时目录里真 `JsonUserScheduleStore` + 真 `UserScheduleRunner`，只把 fire 端口换成
  可判定的假实现（Dispatched / TargetMissing）。读数：`Ran(sessionId=session-1)` 且 lastRunAt 推进；
  停用后 `NotRan(task-disabled: …)`；目标缺失 `NotRan(no registered plugin: ping-bot)`；
  坏 cron 在写入边界 `Rejected` 且 `user-schedules.json` 不存在。
- **反向验证**：① 从 `SettingsHomeScreen` 删掉入口行 → `entryIsOnSettingsHome` 立刻红，恢复后绿；
  ② 把适配器的 `TargetMissing -> NotRan` 改成假的 `Ran` → 行为测试「立即运行只在真派单成功时报 Ran」立刻红，
  恢复后绿。两条不是摆设断言。
- 八条测试串行全量：本批相关模块全绿（composeApp:jvmTest / testAndroidHostTest、agentNode:test 的
  `schedule.*`、desktopApp:test 的新适配器 4 条）。**三条与本批无关的既有失败如实记录，没刷基线、没放宽断言**：
  1. `:core:jvmTest` 的 `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest` 10 条 ——
     `UnsatisfiedLinkError: libluciola_uniffi.dylib`（本机原生库未落到该 worktree 的加载路径）；
  2. `:agentNode:test` 的 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` ——
     依赖本机有没有 agy 登录态；
  3. `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive` ——
     既有量具钝化欠债，本批未改该文件。
  与第一批证据 §7 完全同源。

## 6. 门禁与投影

- AGENTS §1 门禁清单 37 条全绿（`designSpecDrift` 因新增两处 `MaterialTheme.shapes.medium` 消费点，
  按门禁自身提示用 `:designSpecProject` 重投影易变的计数/行号字段，**书写段未改**；
  `orchestratorCutoverGate` 按既有设计诚实 SKIP）。
- `python3 tools/unused-imports.py --check`、`python3 tools/check-design-palette.py --css-vars` 全绿。
- `designScreenDiffGate` 全绿（387 组差集无扩大）。
- 两条 UI 门禁在**干净 main worktree 上同样红**、与本批无关，如实记录不擅自修：
  - `designPreviewPairingGate`：台账里 `d-settings-plugins` / `m-set-plugins` 声明无帧、
    `m-home-team-folder-open|ChatHomeTeamFolderExpandedPhonePreview` 跨域；
  - `designDupFrameGate`：本 worktree 的 `androidApp/src/screenshotTestDebug/reference` 下 0 张 PNG
    （截图参考图是未入库的生成物）；干净 main 上是另一形态的失败（1 组重复帧），两者都不是本批引入。
- 图标门禁：入口图标从 `Icons.Outlined.Alarm` 换成资源 `ic_clock_pending`，消费率不降级后才放行。

## 7. 诚实边界

- **没有自动触发**：没有常驻 tick 协程、没有新执行器、`autoFireEnabled` 全仓生产源码保持 false。
  「到点自动跑」仍未接通；本批只给手动派单口。
- **手机端是诚实空态**：agentNode 是 JVM-only，手机侧默认注入 `UnavailableAutomationController`，
  屏上明说「需要在宿主电脑上配置」，不伪造一张空表假装功能可用。
- **不改底座**：`UserSchedule` / `JsonUserScheduleStore` / `UserScheduleRunner` / `CronExpression` /
  `MissedFirePolicies` 一行未改；编辑时按新 cron 重算 `nextRunAt` 用的是底座公开 API，不复制解析逻辑。
- **不恢复旧自动化**：`RelaySettings.automationTasks`（QuestRunner 时代字段）仍留在领域层，本批没用也没删，
  只是不再让助理快捷按钮读它显示过期计数。真正的清理（删字段/迁移）不在本批范围。
- **失败 reason 是技术串**：UI 上显示的 reason 来自底座诊断消息（如 `no registered plugin: ping-bot`、
  `task-disabled: <id>`），是英文技术串而非本地化句子；它如实、可诊断，但没有 i18n。需要产品文案口径时再单独处理。
- **没有真机证据**：本批是桌面 JVM + 源码守卫证据，没有手机/桌面真机截图或点击读数。
