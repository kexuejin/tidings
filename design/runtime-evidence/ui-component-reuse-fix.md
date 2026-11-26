# 组件复用漂移修复证据 —— @ 候选菜单 / 空态（review 批次 4）

> 工作树 `refactor/ra-orch` @ `5ff847b0`（与 main 同 HEAD，未合并）。
> 依据 `design/runtime-evidence/CORE-CODE-REVIEW-2026-11-24.md` §2 composeApp P1-1 / P1-2。
> 只修这两项；bot 桥 / agent-contract / 判据层 Rust / Tauri 栈 / 大脑已清路由均未触碰。

## 1. 两份漂移的根因

### P1-1 桌面 @ 候选：**数据在，渲染丢了**

- 数据链一直是通的：`ChatScreen` 由身份解析派生
  `isHostOffline = identity.isAgent && identity.online == false`（在线态 null 不标），
  装进统一的 `MentionTarget` → `ChatScreenArgs` → `DesktopChatPane` 的
  `mentionTargets = args.mentionTargets` → `DesktopComposer` 的同名参数。
- 渲染链断了：共享 `MentionDropdownItems` 会置灰离线候选、画
  `chat_mention_host_offline`（「休眠/离线」）徽标并保留候选副文；桌面 `DesktopComposer`
  曾把 `DropdownMenu` 里的 `DropdownMenuItem` 候选行**内联抄了一份**，只读 `isAgent` 与
  `note`，完全不读 `isHostOffline`（review 时 grep = 0）。于是桌面用户 @ 一个休眠/离线的
  宿主时，收不到「这条派单不会立刻开始」的前置提醒 —— 发出去后才从沉默里猜，正是
  UX 规范里的「幽灵假死」。
- 两道观测同时漏：`OfflineHostAwarenessGuardTest` 的扫描根只有
  `MessageComposer.kt` + `ChatScreen.kt`；`ux-scoreboard` 的 `duplicate_composables`
  按**同名 Composable 声明**计数，而桌面那份是无函数名的内联块，量具看不见它。

### P1-2 空态两份、桌面缩水

- 共享 `ui/AppStates.kt` 的 `EmptyState`：居中图形锚点 + 标题 + 副文 + 主/副出路按钮。
- 桌面 `ui/desktop/MobileNavigation.kt` 私有的 `EmptyState(title, hint)` 只剩两行 Text；
  `BoardPane` 与 `NameListPane` 都调它。视觉已经不同，后续任何单边改动必然不同步。
- 当前副文案自带原因与出路（「在会话里 @bot 派活，任务卡会聚合到这里；点卡可跳回源会话」
  等，zh/en 都在 `strings.xml`），所以没有用户级功能故障 —— 但这是内容重复，按 §2.6
  必须收敛到一份。

## 2. 共享接缝设计（§2.6：先统一模型 → 统一组件 → 保留两外壳）

- **模型**：`MentionTarget` 本就已统一（含 `isHostOffline`，默认 false），本次未动，
  没有第二份模型类型。
- **组件**：`MentionDropdownItems(visibleTargets, showMentionAll, mentionAllToken,
  onSelectMention)` 是候选行的**唯一**渲染处：图标、token、置灰、离线徽标、副文、
  BOT 徽标只在那里定义。为了让「徽标画没画」可测，新增纯投影
  `mentionItemVisual(target) → MentionItemVisual(titleMuted, offlineBadge, note, botBadge)`，
  Composable 只消费投影，外壳不许再按 `MentionTarget` 各判一次。
- **接缝**：`onSelectMention: (token: String) → Unit` 是唯一回调缝。手机在回调里改自己的
  `fieldValue` + `onDraftChange`；桌面在回调里改自己的 `value` + `focusRequester.requestFocus()`。
  光标、`TextFieldValue` 状态、焦点意图、键盘、DropdownMenu 宿主都留在各自外壳 ——
  两侧状态模型没有差异冲突，不需要「硬合并留半截」。
- **桌面内联副本已删除**：`DesktopComposer` 只保留共享过滤
  （`mentionQueryBeforeCursor` / `filterMentionTargets`）与对共享渲染的调用；
  随之清掉 `DropdownMenuItem` 与三个图标的死 import。
- **空态**：`BoardPane` / `NameListPane` 改调 `com.kapp.tenon.ui.EmptyState`，
  显式 `actionLabel = null`（文案已给出路，不凭空加按钮），私有副本删除。
  未新增硬编码文案（文案全在 zh/en `strings.xml`），未新增色值（走 `MaterialTheme` token）。

## 3. 测试怎么区分对错

本仓没有 Compose UI-test 基建，所以采用「纯投影行为判据 + 源码守卫」，**不是**只数
「某个词在文件里出现过」：

- `OfflineHostAwarenessGuardTest.wired()` 要求十组事实同时成立，其中包括桌面三组
  （仍接同一个 `MentionTarget` 模型、调 `MentionDropdownItems(`、把过滤后的
  `visibleTargets` 交给它、用 `onSelectMention` 回调持有光标逻辑）与透传一组
  （`mentionTargets = args.mentionTargets`）。共享侧要求投影**读**离线位且渲染**消费**
  投影（`if (visual.offlineBadge) {`），不再接受「模型里有字段、界面不画」。
- `everyCriticalFragmentIsRemovalSensitive` 逐段摘除所有关键片段（含桌面四段与透传
  一段），每次都必须判红；另有反向对照：换掉无关文本不许变红、注释里的片段不算、
  空源码必须红。
- 行为级：`offlineHostIsDimmedAndBadgedInTheSharedProjection` 断言离线宿主置灰 +
  徽标 + 保留副文 + BOT 徽标共存；`onlineHostHasNoOfflinePresentation` 断言在线宿主
  不置灰不画徽标；`filteringCandidatesKeepsTheOfflineFlag` 证明过滤不会把离线位抹掉。
- `DesktopMentionFilterWiringTest` 明确禁止桌面再出现 `DropdownMenuItem(`（内联候选行
  回潮即红），并要求过滤后的列表交给共享渲染。
- `MobileNavigationGuardTest.emptyStatesUseTheSharedComponentNotAPrivateCopy` 断言桌面
  无私有 `EmptyState`、两处调用共享组件、共享组件仍有图形锚点。

**反向验证（真跑，均先红后恢复绿）**：

| 注入的旧行为 | 结果 |
|---|---|
| 用 HEAD 的桌面文件替换（恢复内联候选副本） | `DesktopMentionFilterWiringTest` 1 红 + `OfflineHostAwarenessGuardTest` 2 红（13 用例 3 失败） |
| 共享投影改成 `offlineBadge = false`（去掉徽标） | `OfflineHostAwarenessGuardTest` 3 红（含行为用例，9 用例 3 失败） |
| 用 HEAD 的 MobileNavigation 替换（恢复私有 EmptyState） | `MobileNavigationGuardTest` 1 红（5 用例 1 失败） |

三次注入后都已恢复修复版，恢复后三组守卫全绿。

## 4. ux-scoreboard 读数

- 改动前：`ci.duplicate_composables = 2`（`EmptyState` + `DeviceTrustSection`），
  棘轮基线 `0`。
- 改动后：`ci.duplicate_composables = 1`，只剩 `DeviceTrustSection` —— 它是 review
  的 **P1-3**（`SettingsAccessChannelSubpage.kt` vs `DesktopTrustedDevicesPanel.kt`），
  明确不在本批次范围。
- **没有刷基线**。`python3 tools/ux-scoreboard.py --check` 仍会以 `1 > 0` 退出 1：
  这是诚实的「未清零」，不是本批次带来的回退（本批次把读数从 2 降到 1）。
  为了让它变绿而把基线改成 1 是本仓明令禁止的「为了让门禁变绿重刷基线」。

## 5. 设计门禁记账

`./gradlew`（全八模块测试 + §1 全部门禁 + UI 设计门禁，`--continue --max-workers=1`）实测：

- **本次修复相关、已处理**：`:designIconGate` 初跑红——「资源调用点 294/316 → 291/313」，
  原因是桌面内联候选副本里的 `ic_groups` / `ic_bot` / `ic_user` 三处 `painterResource`
  随副本删除、同一资源改由共享渲染调用，不是把资源换回 `Icons.*`；58 个被引用
  symbol 保真分母不变。按工具要求用
  `python3 tools/design-icon-map.py --repo . --write-baseline --reason "…"` 重记基线，
  理由写进 `tools/design-icon-baseline.json`；重记后 `:designIconGate` 绿，下一次真降级照红。
- **绿**：`:designStateSlotGate` / `:designLocaleParityGate` / `:designSpecDrift` /
  `:designTokenUsageGate` / `:wcagContrastGate` / `:cjkLiteralGate` /
  `:constructionTraceGate` / `:staleCommentRefGate` / `:designConvergeGate`（有「设计源已变」
  警告但判定 OK）/ `:designFormPairingGate` / `:designPreviewPairingGate` /
  `:designDpDebtGate`（产物缺失诚实 SKIP，不是通过）/ `:inputCompletenessGate` /
  `:domainComposeFreeGate` / `:commonJvmApiGate` 及其余契约/自检门禁。
- **红但与本批次无关，未刷基线**：
  - `:designScreenDiffGate`：`d-home-more` / `d-nodes` / `d-settings` 的
    `font-weight` 原型新增 `500`。在未改动的 main HEAD 检出上直接跑同一命令**同样红**，
    属原型侧既有差集漂移；本次没有改字体/落点，**没有** `--baseline` 刷它。
  - `:designDupFrameGate`：worktree 里 `androidApp/src/screenshotTestDebug/reference`
    无 PNG（0 张不通过）；main HEAD 检出上则报一组重复参考图。两种形态都是**既有**
    截图夹具欠账，worktree 差异来自 gitignore 产物未随 checkout 复制；未刷基线。
  - `:core:jvmTest` / `:agentNode:test` / `:desktopApp:test`：在 main HEAD 检出上复跑
    同样红（core 是 `libluciola_uniffi.dylib` 缺失 / 轮换的用例；agentNode 是
    `AgyAuthProbeTest` 读到本机真实的 `agy` 登录态；desktopApp 是
    `LuciolaNativeDirResolutionTest` 的既有变异自检失败）。都与本批次的 UI 文件无关。
- `python3 tools/unused-imports.py --check` 与 `python3 tools/check-design-palette.py --css-vars` 绿。

## 6. 诚实边界

- 无 Compose UI-test / 截图级证明：徽标「真的出现在像素上」没有真机截图背书。证明链是
  纯投影行为断言 + 源码守卫（桌面必须调共享渲染并传过滤后的候选；共享渲染必须消费
  离线投影）。真机视觉回归仍需人工。
- 桌面空态从私有的「居中两行字」变为共享组件（图形锚点 + 标题 + 副文），这是**有意的
  视觉对齐**，不是像素等价；共享组件在 `icon = null` 时退化为无图形的居中版。
- `DeviceTrustSection` 的跨壳重复仍未解决（P1-3 不在本批次），所以
  `ci.duplicate_composables` 没有精确回 0；未对其做任何「顺手修」或基线放宽。
- 未跑真机；未合并 main；未新增第三方依赖；未改任何协议 / 存储 / 门禁判据本身。
