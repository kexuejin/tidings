# bot 自动化定时任务（第三批·原型同步 + 平台边界 + 全链路收尾）证据

工作树：`refactor/ra-orch`，基线 HEAD `c8da51f5`（与 main 同步，未新建 worktree、未合并 main）。
本批**只做原型同步、配对台账/基线、preview 帧、平台边界说明、验证与本文档**：
不改底座模型/存储/触发，不改 UI 生产代码，不动 bot 身份/路由/判据层 Rust/生产 decider，
不恢复 QuestRunner/StageChain 自动编排，不开常驻自动触发。前两批事实见同目录
`bot-automation-schedule-core.md` 与 `bot-automation-ui.md`。

## 1. 原型同步（`prototype/relay.html`）

两屏按真实落点补进原型，口径是「定时调度 / bot 定时任务」，全稿新增段落零 agent 字样：

| 屏 | SCREENS 注册 | 设置组导航 | 派发表 | 渲染函数 |
|---|---|---|---|---|
| `m-set-automation` | `form:'mobile'`, `tab:'settings'` | 设置首页「外观与能力」组，插件管理下一行 `setEntry('clock','定时调度','定时给 bot 派活','2 条',…)` | `SCREENFN['m-set-automation'] = screenSetAutomation` | `topbar('定时调度','定时给 bot 派活',…)` + 任务列表卡 + 新建入口 + fail-closed 说明 |
| `d-set-automation` | `form:'desktop'` | 设置窗左栏 `DSET_GROUPS` 的「外观与能力」组，图标 clock，`to:'d-set-automation'` | `SCREENFN_D['d-set-automation'] = screenDSettingsAutomation` | `setTitlebar() + dsetPage('automation', …)` |

**没有加顶层 NAV / DVIEWS / DVIEW_SCREEN**：这两屏是设置子页，与代码侧
`SETTINGS_PAGE_AUTOMATION` / `DesktopSettingsNav.Automation` 是设置窗内子页一致；
把子页塞进顶导会画出产品里不存在的入口。两屏只复用既有 CSS class（card / grphead /
kv / tag / hint / btn / padc / annot），**没有新增 CSS 规则**，所以原型取值集合不会因本批
在别的屏上漂移（逐键证明见 §2）。

原型 sha `1ffaacbb0b7b` → `94bfe489f105`（`design-screen-diff.py` 的 sha 保护因此判红，
这是**预期**：新稿冻结为权威源后才可重投影）。`node --check` 对抽出的 `<script>` 块通过；
`prototype/check-refs.py` 退出 0（其既有漂移告警与本批无关）。

## 2. 台账 + 基线（带 reason，逐键保证）

- 台账 `docs/plans/2026-10-10-relay-screen-pairing-ledger.md`（gitignored 工作材料，**未
  force-add、未伪装成可提交文件**）新增两行，落点都写真身
  `feature/automation/AutomationSchedulesScreen.kt`；`m-` 行配手机帧、`d-` 行配桌面帧。
- 用 `design-screen-diff.py --all --baseline --reason "补 bot 自动化任务屏：m-set-automation/d-set-automation 新纳入配对台账，新键无基线故重投影；原屏判据不变"` 重投影
  `tools/design-screen-diff-baseline.json`。**没有裸刷**：工具先验 `ratchet_from_sig`，
  只有新键、没有比旧基线更大的差集；reason 已写进基线自陈字段。

逐键 diff（重投影前签名存 `/tmp/bot-auto-baseline-before.json`，重投影后逐键比对）：

| 项 | 结果 |
|---|---|
| 键数 | 387 → 396（**新增 9**，删除 0） |
| 新增键归属 | 全部属于 `m-set-automation`（5 键）与 `d-set-automation`（4 键），无一属于原屏 |
| 原有 387 键的取值 | **一字不变**（changed=0），`original 73 屏签名逐键相同` |
| rowCount | 73 → 75（新增正好两行） |
| generatedAt | `1ffaacbb0b7b` → `94bfe489f105`（= 新原型 sha） |

新增键明细：`m-set-automation` 的 font-size proto/code、font-weight proto、spacing proto、
radius proto；`d-set-automation` 的 font-size code、font-weight proto、spacing proto、
radius proto。没有改门禁工具、没有改任何原屏判据。重投影后
`designScreenDiffGate` 绿：`OK — 396 组差集无扩大（共 953 个对不上的值；基线 396 组）`。

## 3. Preview 配对（`designPreviewPairingGate` / `designFormPairingGate`）

`AutomationSchedulesScreen.kt` 生产源里没有 `@Preview`（已核实）；按门禁判据在
`androidApp/src/screenshotTest/.../ScreenshotPreviewsAutomation.kt` 补两帧，**函数体直调真屏**
`AutomationSchedulesScreen(controller = …, onBack = {}, modifier = …)`，不是替身、不复制版面：

| 帧 | widthDp × heightDp | 夹具 |
|---|---|---|
| `AutomationSchedulesPhonePreview` | 393 × 852（`zh-rCN`） | 纯投影假控制器：两条假 schedule（启用/停用各一，含 cron / 时区 / bot id / convId / missedRuns），文案走生产 strings，配色走 `AppTheme` |
| `AutomationSchedulesDeskPreview` | 1100 × 720（`zh-rCN`） | 同一份屏内容放到设置窗实际画幅；两端共用一份 Composable 的证据 |

- `design-preview-pairing.py` 报告两行都判 **本屏**（`rendered = {AutomationSchedulesScreen}`），
  `underArmed` 仍 15 处、无新增（显式传 `onBack`，不画按不动的假返回）。
- **form pairing 先红后修**：第一次全量门禁里 `designFormPairingGate` 报
  `[form] d-set-automation 只有手机形态帧（393×852）` —— 这是本批自己引入的真缺口，
  补了 1100×720 的桌面帧后回到基线的 4 条既有违规（全是 A1 删除 agents 截图夹具的
  历史欠债），`OK — 形态对账无退化`。**没有为让它变绿而重记 form baseline**。
- `designPreviewPairingGate` 仍红，且只剩三条**与本批无关**的既有项：
  `d-settings-plugins|(未列帧)`、`m-set-plugins|(未列帧)`（插件二级屏无帧）、
  `m-home-team-folder-open|ChatHomeTeamFolderExpandedPhonePreview`（跨域）。
  按任务口径如实标注、不动（暂停项）；补两帧前后红项集合完全相同。
- `designDupFrameGate` 仍红：`androidApp/src/screenshotTestDebug/reference` 下 0 张 PNG
  （截图参考图是 gitignored 生成物），干净 main 上同样形态，本批未生成/未篡改参考图。

## 4. 平台边界判据（`tools/platform-boundary-whitelist.json`）

只在 `baseCapabilities` 追加一条说明：

- `id=scheduling` / `name=定时调度`
- `where=agentNode/.../schedule（UserSchedule/CronExpression/MissedFirePolicies）`
- `why=用户定义的 cron 定时任务是 bot 时代基础能力，到点经 bot 派单通道触发；≠ deniedMarkers 的 QuestAutomationExecutor/QuestRunner 自动编排执行体`

**`deniedMarkers` 一字未动**（工单编排/责任链/自愈循环/QuestRunner 等仍在防御黑名单里），
`benignCounterexamples`、`scanRoots`、豁免目录均未改。该文件的 `baseCapabilities` 只打印、
不参与机器判定，所以这条**不是**「把编排放进白名单」；它只把「调度 ≠ 编排执行体」这条
用户裁决写进唯一判据源，防止后来人把两者混为一谈。

真跑：`./gradlew :platformBoundaryGate :platformBoundaryGateSelfTest --continue` **BUILD
SUCCESSFUL**；gate 打印 `基础能力白名单：… bot-identity, scheduling`，自检里注入编排依赖
逐条变红、移除后变绿、注释/字符串/良性词不误拒，全部通过，**没有回退**。

## 5. 全链路验证（真跑读数）

| 验证 | 命令 / 口径 | 读数 |
|---|---|---|
| AGENTS §1 全量门禁（37 条） | `./gradlew … --continue` | 全绿；`orchestratorCutoverGate` 按既有设计诚实 SKIP（守卫对象整体不存在，不是通过） |
| 逐屏差集 | `:designScreenDiffGate` | `OK — 396 组差集无扩大` |
| Preview 配对 | `:designPreviewPairingGate` | 仍 3 条既有欠债（§3），本批两行均本屏 |
| 形态配对 | `:designFormPairingGate` | `OK — 形态对账无退化（基线 4 条，当前 4 条）` |
| 其余设计门禁 | `designIconGate` / `designConvergeGate` / `designDupFrameGate` / `designDpDebtGate` | 前两条绿；后两条既有红/SKIP（§3、§6），未动 |
| 文本工具 | `python3 tools/unused-imports.py --check`；`python3 tools/check-design-palette.py --css-vars` | 两条全绿（原型 64 变量 / 921 处 var() / 深色无漏覆盖） |
| UI 测试 | `:composeApp:jvmTest` + `:composeApp:testAndroidHostTest` | 832 + 415 条，0 failure / 0 error（含 `AutomationUiGuardTest` 8 条） |
| 底座测试 | `:agentNode:test --tests 'com.kapp.tenon.agent.schedule.*'` | 19 条（`UserScheduleCoreTest` 10 + `CronExpressionTest` 9），0 failure / 0 error |
| 原型语法 | `node --check`（抽出的 `<script>` 块） | 通过 |

### 反向验证（不是摆设断言）

1. **移除 preview → 门红**：把 `ScreenshotPreviewsAutomation.kt` 移走后跑
   `design-preview-pairing.py --check`，从 3 条红变成 5 条，新增的两条正是
   `m-set-automation|AutomationSchedulesPhonePreview：函数不存在` 与
   `d-set-automation|AutomationSchedulesDeskPreview：函数不存在`；文件字节级恢复后回到 3 条。
2. **去掉台账两行 → 新键红**：临时从台账删掉两行、用**不带 reason**的 `--baseline`
   重投影（387 键），再恢复台账跑 `--check`，立刻报
   `9 组差集比基线更大`，逐条都是这两个屏的键；恢复带 reason 的基线后回到
   `396 组差集无扩大`。台账与基线都已字节级恢复。
3. **form pairing 反向**：只给桌面行配手机帧时门报 1 条新违规；补桌面帧后消失 ——
   证明桌面帧不是装饰，是这道门的真输入。

### 既有失败（如实记录，未刷基线、未放宽断言）

- `:androidApp:compileDebugScreenshotTestSources` 红在三个**本批未碰**的旧文件：
  `ScreenshotPreviewsAgents.kt`（@Composable 调用未标注）、`ScreenshotPreviewsDesktop.kt`
  与 `ScreenshotPreviewsTablet.kt`（`Unresolved reference 'Agents'`）—— A1 删除 agents
  截图夹具后的残留欠债；编译器输出中没有本批新文件的任何报错。本批没有为它改夹具或门。
- 第一批证据 §7 / 第二批证据 §5 记录的三条环境性测试失败
  （`libluciola_uniffi.dylib`、`AgyAuthProbeTest`、`LuciolaNativeDirResolutionTest`）
  本批未重跑全八模块，也未触碰相关文件；不把它们写成通过。

## 6. 诚实边界

- **默认关、无真机**：`autoFireEnabled` 生产源码仍是 false，没有 `tick()` 调用点、没有常驻
  扫描协程、没有新执行器；UI 唯一派单口仍是「立即运行一次」。本批没有真机截图或点击读数，
  全部是桌面 JVM / 源码守卫 / 门禁读数。
- **常驻扫描未开**：定时任务要「到点自动跑」仍需有人显式打开开关并挂到宿主节拍；
  原型上那句「自动触发默认关闭」是产品现状，不是待办隐藏项。
- **台账是 gitignored 工作材料**：两行只落在工作树，不 force-add、不入库；新克隆/worktree
  里缺台账时 `design-screen-diff.py` 默认 SKIP（缺输入 = 没验到，不是通过）。
- **原型 sha 已变**：基线 `generatedAt` 跟着重投影到新稿；若有人再改原型，`designScreenDiffGate`
  会按 sha 保护继续判红，需按规矩重新冻结与记账，不能静默放行。
- **未合并 main**：三条提交只落在 `refactor/ra-orch`，合并由 lead 做。
- **未恢复旧自动化**：`QuestRunner` / `StageChain` 自动编排、`RelaySettings.automationTasks`
  均无改动；`deniedMarkers` 保持完整防御。
- **未动身份/路由/判据层**：bot 身份、派单路由、Rust 判据与生产 decider 一行未改。
