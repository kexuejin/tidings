# 全量修复 · 批5：composeApp P1 两条（证据与读数）

> 基线：`refactor/ra-orch` @ `8269897e`（与 main 同步，批1–4 已完成）。本批不新建 worktree、不合并 main。
> 依据：`design/runtime-evidence/IM-DEEP-REVIEW-2026-11-24B.md` §2 composeApp P1-1 / P1-2。
> 纪律：**先补能区分对错的测试（当前 bug 下红）→ 修 → 反向验证（回退→红）**，全程 fail-closed。

---

## P1-1 · DeviceTrustSection 跨壳重复（`duplicate_composables` 1，基线 0，判"变差"）

### 根因（读码核实）

| 位置 | 形态 |
|---|---|
| `SettingsAccessChannelSubpage.kt:600-736` | 手机壳：`private fun DeviceTrustSection(deviceTrust, tick)`，`SectionCard` 卡壳内写三档 `RadioButton` + `device_trust_note` + 待处理列表 + 批准/拒绝 `AppTextButton` |
| `DesktopTrustedDevicesPanel.kt:776-989` | 桌面壳：`private fun DeviceTrustSection(controller, nodeSlice, settingsSlice)`，手写 `Surface` 卡壳内**逐字重画**同一套语义；另多「邀请设备二维码 + 复制」整块（`:862-921`） |

两处同名 `fun DeviceTrustSection(` 分别落在 `desktopApp` 桌面侧与 `composeApp` 共享侧，
`ux-scoreboard.duplicate_composables()` 如实数出 1。桌面多出的邀请块让两侧功能不对等：
想加一条语义就得改两处，且桌面那处还多了第三个变体。**§2.6 回归**。

### 接缝设计（按 §2.6：先统一模型 → 统一组件 → 最后拆外壳）

1. **统一模型**：两端都收 `DeviceTrustHandle` 窄口（五项读写）。桌面壳用既有
   `ControllerDeviceTrust(controller)` 适配，不再直接握 `RelayController` 读这五项。
2. **统一组件**：新增 `composeApp/.../feature/settings/DeviceTrustContent.kt`，一份实现承载
   三档单选（含乐观置位 + 心跳校准）、`device_trust_desc` / `device_trust_note`、待处理列表、
   批准/拒绝。放在 `feature/settings/`（**不进** `ui/components/`）。
   - 可见性偏离说明：§2.6 建议领域组件 `internal`，但 `:desktopApp` 是独立 Gradle 模块，
     Kotlin `internal` 跨模块不可见；故显式 `public`，并在 KDoc 写明理由。
3. **拆外壳**：
   - 手机壳 `DeviceTrustSection` 只剩 `SectionCard(title, icon) { DeviceTrustContent(...) }`；
   - 桌面壳改名 `DesktopDeviceTrustSection`，只剩手写 `Surface` + 标题 + 共享内容调用。
4. **插槽保功能**：桌面独有的邀请二维码/复制整块作为 `inviteSlot: @Composable () -> Unit?`
   传入共享内容，位置在三档之后、说明之前（与改动前顺序一致）；手机不传即留空。
   `device_trust_invite_copy`、`QrCodeView` 仍在桌面文件里，功能未丢。

没有引入新文案或新颜色：所有 `device_trust_*` 文案早已在 `values/strings.xml` 与
`values-en/strings.xml` 存在；颜色/字阶仍走 `MaterialTheme` 与 `LocalAppSpacing`。

### 先红后绿的读数

| 阶段 | 证据 |
|---|---|
| 测试先写（当前 bug 下红） | `DeviceTrustContentSingleSourceGuardTest` 4 条全红：`contentLivesOnce…` 找不到共享原语、`bothShellsDelegate…` 两端都没调、`desktopHasNoSecond…` 桌面仍有第二份、`desktopInviteSurvives…` 无插槽 |
| 量具实跑（未裸刷基线） | `python3 tools/ux-scoreboard.py --check` → `跨壳重复的 Composable 处数 当前 1 / 基线 0 变差`；`--json` 中 `ci.duplicate_composables = 1` |
| 修后 | 同一条守卫 4/4 绿；`ux-scoreboard --check` 退出 0、`ci.duplicate_composables = 0`（与基线持平），`--check` 无"变差" |
| **反向钉** | 把两个壳恢复到 HEAD 版本并删掉 `DeviceTrustContent.kt` 后：守卫 4/4 红（`AssertionError`），`ux-scoreboard` 回到 `1 / 0 变差`；恢复修复后重新全绿 |

---

## P1-2 · 布局模式切换留下"看不见但吃返回键"的覆盖层标志

### 根因（读码核实）

`App.kt` 里 `tabletSettingsOpen`（两栏分支 `:1137` 才画）与 `globalSearchOpen`（手机分支
`:879/:1167` 才画）各挂一条**无条件注册**的 `BackKeyHandler`（`:338/:346`）。
原有的 `LaunchedEffect(twoPane)` 只清 `nav.scanning`，不清这两个标志。于是折叠屏展开或
平板旋转切壳后，旧端标志仍为 true：界面上没有对应渲染分支，却仍占着下一次返回键 ——
用户按返回什么都没发生。

### 修法（最小且对称）

照 `nav.scanning` 既有修法，在 `LaunchedEffect(twoPane)` 里把两个覆盖层标志**都**清掉。
把"切换后应该是什么样"抽成纯函数 `AppOverlayFlags.afterLayoutModeChange()`（两端都置 false），
effect 只负责写回；纯函数使状态机能不靠 Compose 直接断言。
effect 移到两个标志声明之后，以便对称写回（Kotlin 局部变量不能前向引用）。

### 先红后绿的读数

| 阶段 | 证据 |
|---|---|
| 测试先写（当前 bug 下红） | `AppOverlayModeSwitchGuardTest` 红：`LaunchedEffect(twoPane)` 里没有 `afterLayoutModeChange()`；`AppOverlayFlagsTest` 因 `AppOverlayFlags` 不存在而编译失败（`Unresolved reference` ×3） |
| 修后 | 两条测试全绿：投影在「手机→两栏」「两栏→手机」「两端同开」三种输入下都返回两个 false；守卫确认 effect 真的写回两个标志 |
| **反向钉 1** | 把 `App.kt` 恢复为 HEAD 版本并删除 `AppOverlayFlags.kt`：`AppOverlayFlagsTest` 编译失败（3×`Unresolved reference`），`BUILD FAILED` |
| **反向钉 2** | 仅恢复 `App.kt`（保留纯函数）：`AppOverlayModeSwitchGuardTest` 红（`AssertionError`，"写而不调"不算修） |
| 恢复修复 | 两条测试重新全绿 |

---

## 验证矩阵（本批实跑）

- `:composeApp:jvmTest`、`:composeApp:testAndroidHostTest`、`:desktopApp:test`（见下"诚实边界"）。
- 设计门禁：`:designSpecDrift` / `:designTokenUsageGate` / `:designStateSlotGate` /
  `:designLocaleParityGate` / `:designIconGate` / `:designConvergeGate` 绿；
  `:designScreenDiffGate` / `:designDupFrameGate` 基线红（见下）。
- `python3 tools/ux-scoreboard.py --check` 退出 0（真实实跑，未改基线文件）。
- AGENTS §1 门禁全集（`:cjkLiteralGate` … `:orchestratorCutoverGateSelfTest`）`BUILD SUCCESSFUL`。
- `python3 tools/unused-imports.py --check`：绿（抽取后清掉 3 条失效 import）。
- `python3 tools/check-design-palette.py --css-vars`：绿。

## 诚实边界（基线红，如实标注，不裸刷）

1. `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
   **在干净 HEAD（main 工作树）同样红**；该守卫只读 build 脚本，本批未触碰任何 build 脚本。
2. `:designScreenDiffGate`：`d-home-more` / `d-nodes` / `d-settings` 三组 `font-weight`
   `proto 新增 ['500']`，在干净 HEAD 读数完全一致 —— 与本批的 `device_trust_*` 无关。
   **未执行 `--baseline`，不刷基线**（那会把别人欠的债算成已评审通过）。
3. `:designDupFrameGate`：`ra-orch` 工作树下 `androidApp/src/screenshotTestDebug/reference`
   下 0 张 PNG（空集判红）；main 工作树下则是 1 组重复帧。两处都是环境/存量产物差异，
   与本次源码改动无关；未用 `--allow-empty` 豁免。
4. 全量八模块串行测试（`--max-workers=1`）在本工作树与干净 HEAD **都不全绿**，且红项
   与本次改动无因果关系（本批只改 composeApp/desktopApp 的 UI 文件，未触碰 core/app/agentNode
   的源码、build 脚本或原生库）：
   - 干净 HEAD：`:core:jvmTest` 1 条（`LinkK1Test`）、`:app:jvmTest` 1 条
     (`OfflinePatchBundleTest`)、`:agentNode:test` 1 条 (`AgyAuthProbeTest`)、
     `:desktopApp:test` 1 条 (`LuciolaNativeDirResolutionTest`)；
   - 批5 工作树：`:core:jvmTest` 10 条（`DeviceTrustPolicyStoreTest` /
     `SecretlessPairingAdmissionTest`，报 `UnsatisfiedLinkError`，缺 luciola 原生库）、
     上述 app / agentNode / desktopApp 各 1 条同项红。
   - 关键区分项 `:composeApp:jvmTest` 与 `:composeApp:testAndroidHostTest` 在两边全绿，
     `:desktopApp:compileKotlin` 通过（桌面壳的新调用已编译验证）。不把这些基线红记成通过。
5. 未跑真机：`DeviceTrustContent` 的邀请插槽在桌面上仍生成同一份 `invitePayload` 与
   `inviteCode`，但合并后共享内容的行内边距/按钮族以手机版为准，桌面该段视觉会与改动前
   **略有收敛**（内容一致、卡壳仍为手写 Surface）。若产品要求桌面保留原来的按钮强调档，
   应作为参数化接缝的后续决策，而不是在这里偷偷复制第二份内容。
6. 选了"切换时两端都清"而非"只清离开那一端"：`LaunchedEffect(twoPane)` 在首次组合也会跑，
   所以进程重建后 `rememberSaveable` 恢复的覆盖层会被清掉（平板转屏不改变 `twoPane` 布尔值，
   那条路不受影响）。这是与"照 `nav.scanning` 既有修法、两标志对称清"一致的取舍，
   代价是重建后不回到覆盖层；若要保留该语义需改成方向性投影，另批决策。
7. 本批未动：bot 身份/路由/判据层/Rust/Tauri/生产 decider；未合并 main；未改任何
   `strings.xml` 与主题色定义。
