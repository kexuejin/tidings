# 批2·P0 UI + 硬门禁修复（2026-11-24）

> 基线：`refactor/ra-orch` @ `27261463`（与 main 同步，批1 四个 P0 已修）。
> 依据：`design/runtime-evidence/IM-DEEP-REVIEW-2026-11-24B.md` §1 P0-5 / P0-6。
> 范围纪律：只修这两条 + 测试 + 证据；不动 bot 身份/路由/判据层 Rust/Tauri/生产 decider；不合并 main。

## 1. P0-5：桌面/平板底导 Bot 与插件页永远空态

### 根因（读到行号时的现场）
- `DesktopShell.kt` 两个 `MobileTabScreen` 调用（Wide/Expanded/Medium 与 Compact）分别硬传
  `botNames = emptyList()` / `pluginNames = emptyList()`；壳里连 catalog 参数都没有。
- 真数据其实早接好了：`controller.pluginCatalog`（`RelayController` 上的端口，默认
  `NoLocalControlPlaneCatalog`）→ `SettingsPluginsSubpage` 的 `rememberPluginCatalogResult`
  三态（LOADING / READY / ERROR），但底导页完全没接这条线。
- 用户可见后果：两页可达却永远显示「还没有可用的 Bot / 还没有安装插件」，空态文案还把
  用户指向同样永远空的插件页 —— 直接命中用户交付纪律「真正产品化不是 demo、空态给出路」。

### 修法
- `DesktopShell` 新增 `pluginCatalog: PluginCatalog = NoLocalControlPlaneCatalog` 参数；
  平板（`App.kt`）、桌面主窗（`DesktopWindow.kt`）、会话窗（`DesktopPeerWindow.kt`）三处都传
  `controller.pluginCatalog`。**不需要改 domain/controller** —— 只在 UI 层加了一个参数。
- 复用 `rememberPluginCatalogResult` 与 `pluginFailureText`（设置页同一份端口/同一份原因文案），
  不另造目录、不另写解析。新增纯投影 `mobileCatalogUi` 把 LOADING / FAILED / EMPTY / READY
  分开：`Failed` 永远不是 `EMPTY`；`null` 是加载而不是「已加载且为 0」。
- Bot 页名字取 `agentSlice.agentSessions` 已上报会话的 `alias` / `agentKind`（去重排序）——
  这是当前 UI 状态里唯一能证实「有哪些 bot」的事实，不凭空造 bot 目录；没有会话就如实空着，
  沿用原有「邀请 bot 插件 / 到插件页安装」两条出路。
- 插件页失败态画原因（`set_plugins_error_*`，含 `NO_LOCAL_CONTROL_PLANE` 的诚实文案），
  加载态画 `set_plugins_loading`，只有真 READY 且零条目才画「还没装」；新增文案进中英
  `strings.xml`，颜色走 `MaterialTheme`，无硬编码中文/色值。

### 测试判据与反向读数
- 新增 `MobileTabCatalogTest`（纯投影 + 源码守卫，本仓无 compose ui-test 基建）。
- **先红**：未修时 4/4 失败（`emptyList()` 守卫、catalog 派生守卫、三处调用点守卫、
  空/错误态文案守卫）。
- **后绿**：修后 10/10 通过；纯投影覆盖 READY 真名、`Failed` 不退化成空、
  `NO_LOCAL_CONTROL_PLANE` 与设置页同一句原因、`null`=加载、真 EMPTY、bot 名去重。
- **反向钉**：把两处调用退回 `botNames = emptyList() / pluginNames = emptyList()`，
  `desktop shell must not hardcode empty bot and plugin names` 立刻红（EXIT=1）；
  恢复即绿。
- `:composeApp:jvmTest` + `:composeApp:testAndroidHostTest` 全绿；
  `designStateSlotGate` / `designLocaleParityGate` / `designSpecDrift` / `designTokenUsageGate`
  / `cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` 均绿。

### 诚实边界
- 静态截图预览里 `LaunchedEffect` 不执行 → 插件页停在加载态（不再伪装成空态）；这是
  诚实读数，不是「有数据」的证明。
- 若要按插件维度真正管理 bot（安装/启停/列表），需要 domain 新增一个 bot 目录端口
  （最小方案：在 `PluginCatalogResult.Ready` 的条目上带一个机器可读的 `providesBot` 标志，
  由控制面 `/v1/plugin/states` 投影，UI 只读；本次不做，不越界改 domain/控制面）。

## 2. P0-6：unused-imports 硬门禁红（77 条 / 12 文件）

### 根因（两层）
1. **被清理的死 import**：agent 时代截图预览残留（`ScreenshotPreviewsAgents.kt` 38 条）、
   bot 收敛后的悬空资源引用（`screen_agents` / `desktop_title_agents`）、删 UI 后没清的 import，
   合计 77 条 / 12 文件。
2. **门禁自身的假绿（本次发现）**：`tools/unused-imports.py` 用绝对路径的 `path.parts`
   判断「点开头目录跳过」。工作树住在 `.agents/worktrees/refactor/ra-orch` 下时，整棵树
   一个 `.kt` 都不扫，`--check` 恒为 OK —— 门禁在跑、其实什么都放行。用
   `--root /tmp/.dotgate-fixture`（一个只有 1 条死 import 的点目录）实测复现：
   修前 EXIT=0 假绿，修后 EXIT=1 真判红。

### 修法
- `tools/unused-imports.py` 改为按 `path.relative_to(root)` 的**相对路径段**做跳过判据；
  保留对嵌套点目录、`build/`、`luciola-src/` 的原有跳过语义。
- 用工具报告的 77 条逐条删除（`--fix` 走同一份报告，不手漏）；清理后 diff 仅含 import 行
  （额外消除了 3 个文件的 EOF 换行噪声）。
- 删除前逐个确认过「按名字被反射/源码守卫引用」的风险：`screen_agents` / `desktop_title_agents`
  只在 strings.xml 与生成的 accessor 里存在，删的是 unused import、资源本身保留；
  `sessionPageKeyOf` / `mayDecideApproval` 的源码守卫指向别的文件，不受影响；
  测试夹具里的 import 同样按报告全清。

### 测试判据与反向读数
- 新增 `UnusedImportsGateGuardTest`：**先红**（工具仍用绝对路径判据时 1 条失败），
  修工具后 2/2 绿，钉住修后不会退化回假绿。
- **先红（门禁本体）**：修好扫描后在工作树跑 `python3 tools/unused-imports.py --check`
  真报 77 条 / 12 文件，EXIT=1。
- **后绿**：逐条清理后 EXIT=0（"OK：没有未使用的 import。"）。
- **反向钉**：把 12 个文件从 HEAD stash 回来（= 恢复 77 条 import），门禁立刻回到
  77 条 / EXIT=1；`git stash pop` 恢复清理后又 EXIT=0。

### 诚实边界
- 只是删未使用的 import，没有改任何运行时行为；`--fix` 的判定是「简单名在正文词边界出现过」，
  显式排除 `getValue`/`setValue`/`provideDelegate` 委托约定与通配 import，这两类本来就不在报告里。
- 主检出（工作树路径无点目录的那一份）在本批提交合并前仍会报 77 条；
  本批只提交在 `refactor/ra-orch` 工作树，不代改 main。

## 3. 全量验证读数（含基线红，未动）
- 八模块串行测试（`:core:jvmTest` :app:jvmTest :cli:test :agent-contract:test
  :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test，
  `--continue --max-workers=1`）：
  - `:core:jvmTest` 1130 用例 / 10 红 / 34 跳过：`DeviceTrustPolicyStoreTest` 4 条 +
    `SecretlessPairingAdmissionTest` 6 条，全部 `UnsatisfiedLinkError` / `NoClassDefFoundError`
    起于 `NativeLibrary.java:325`（本机缺 luciola dylib）。
  - `:agentNode:test` 714 用例 / 1 红：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`。
  - `:desktopApp:test` 194 用例 / 1 红：`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`。
  - 其余五套（含两条 composeApp 全量）全绿；`:composeApp:jvmTest` 中本次新增 12 条全绿。
  - 上面三条红在**无改动的 clean HEAD（同一 27261463）**上逐条复现同样红（另跑
    `:agentNode:test --tests *AgyAuthProbeTest` 与 `:desktopApp:test --tests *LuciolaNativeDirResolutionTest`），
    属既有基线红，与本次修复无关。`OfflinePatchBundle` 相关用例本环境按既有口径 SKIP。
- AGENTS §1 门禁全集（36 个 Gradle 门禁）**全绿 BUILD SUCCESSFUL**；
  `python3 tools/check-design-palette.py --css-vars` EXIT=0；
  `python3 tools/unused-imports.py --check` EXIT=0。
- `:designScreenDiffGate`：`d-home-more|font-weight` / `d-nodes|font-weight` /
  `d-settings|font-weight` 原型新增 `['500']`，差集比基线大。
- `:designDupFrameGate`：参考图存在重复组（帧名不同、图相同）。
- 这两条设计门禁在**无改动的 clean HEAD（同一 27261463）**上复现同样红，属既有基线红，
  与本次两条修复无关；按纪律未裸刷基线、未加 `--reason` 重记（不是本次引入的漂移）。
- luciola dylib / 原生库校验类门禁依赖本机未提供的原生产物与真机证据，本环境按既有口径
  SKIP / 基线红，未为求绿改校验或补造假产物。

## 4. 提交拆分
- P0-5 一条：`2e008d7c`（UI 接线 + 纯投影 + 测试 + strings）。
- P0-6 一条：工具守卫修复 + 77 条清理 + 本证据文档。
- 两条各自独立绿；未新建 worktree、未合并 main。
