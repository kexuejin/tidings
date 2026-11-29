# 第三轮 review 批5·自动化其它 P1 修复证据（fix-automation-p1）

来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §3「自动化底座（agent-189）」P1-1/2/3/4/5/6/7。
工作树：复用 `refactor/ra-orch`，基线 `d25cc725`（与 main 同步）；不新建 worktree、不合并 main。
每件独立绿提交，逐项把旧行为放回去做反向钉，红后恢复；不造假绿、不放宽断言。

## 提交清单

| 子项 | commit | 一句话 |
|---|---|---|
| 1 timezone 死数据 | `1c3ef1f8` | 重算一律取 `schedule.timezone`，宿主时区只作脏数据兜底 |
| 2 写失败内存回滚 | `8be1ccae` | 先落盘后提交内存，persist 失败内存零变化 |
| 3 UI 保存/运行在途 | `befc530d` | 保存与 runNow 单飞；失败留在表单不丢内容 |
| 4 tick 时钟/失败退避 | `107415ae` | tick 把同一个 now 传给派单；失败推进到下一窗口 |
| 5 目录 fsync | `487d019d` | rename 后对父目录 fd `force(true)` |
| 6 read-fail 重试 | `f52226d8` | 失败态重试重建 store，不再缓存构造异常 |
| 7 convId 会话校验 | 无新提交 | 批1 已覆盖，本件只核实并留证，不重复做 |

---

## 1 · timezone 死数据（真 bug，用户可见 12 小时偏差）

**根因**：`UserSchedule.create` 与 `DesktopAutomationController.save` 都按用户填的
`schedule.timezone` 算首个 `nextRunAt`；`UserScheduleRunner` 的构造参数 `zone` 默认
`ZoneId.systemDefault()`，`runScheduleNow` 的重算、tick 的窗口计数与 SKIP 重算三处都用它。
保存 `America/New_York`、宿主在 `Asia/Shanghai` 时，保存时是 NY 时刻，跑完重算变成上海时刻，
差 12 小时；既有测试把注入 zone 与 schedule timezone 设成同一个，因而全绿没暴露。

**修法**：runner 增加 `zoneOf(schedule) = ZoneId.of(schedule.timezone)`，三处重算全部改走它。
构造参数 `zone` 保留且仅作为 timezone 字段被改坏（空/不可解析）时的兜底——正常路径系统时区
完全不参与；写盘前 `UserScheduleValidation.validate` 已用 `ZoneId.of` 校验过该字段。

**反向读数**：
- `savedTimezoneBeatsHostZoneWhenRunNowRecomputesNextFire`：保存 NY、注入宿主 Shanghai，
  断言 `lastRunAt/nextRunAt` 为 NY 基准；把 `zoneOf(schedule)` 换回 `zone` → **实测红**。
- `tickCountsWindowsAndRecomputesInSavedTimezoneNotHostZone`：SKIP 路径按 NY 计窗口并按 NY
  重算 `nextRunAt`；同样换回旧写法 → **实测红**。两例前置都断言两个时区的答案确实不同，
  期望值全是显式 `ZoneId.of(...)` 算出的常量，不读机器时区（envDependentTestGate 绿）。

---

## 2 · 写失败内存回滚（UI 报失败但列表出现任务）

**根因**：`JsonUserScheduleStore` 的 `add/update/delete/setEnabled/saveRunState` 都先
`state = state.copy(...)` 再 `persistLocked()`；persist 抛异常时内存已改，UI 收到失败回执，
列表却出现那条任务，重启后又凭空消失——比单纯报错更坏。

**修法**：`persistLocked(snapshot: UserScheduleFile)` 只编码传入快照；五个写方法一律
「先落盘、后 `state = nextState`」。异常路径内存完全不动，tmp 清理与原 fail-closed 异常不变；
权限 0600 与原子 rename 不动（没有放宽任何断言）。

**反向读数**：`failedPersistLeavesInMemoryStateExactlyAsBeforeForEveryWriteMethod` 用
`File` 子类在构造成功后把落盘路径切到「父级是普通文件」的非法位置，逐方法注入 persist 失败，
断言内存与磁盘都不变。把顺序换回「先 state 后 persist」→ **实测红**
（`add 写失败不许在内存里留下新任务：expected [s-1] but was [s-1, s-2]`），恢复后绿。

---

## 3 · UI 保存/立即运行在途保护（双击 = 两条任务 / 两个 bot 派单）

**根因**：`AutomationSchedulesScreen` 的新建/编辑保存与每行「立即运行一次」按钮无在途标志。
快速双击保存走两次 `controller.save`，新建路径每次生成新 UUID ⇒ 两条不同 id 任务；
双击 runNow 并发派两个 bot 任务（真实 CLI 副作用/成本）。同一 review 项还指出失败回调
无条件 `onSaved()`，关掉表单丢掉用户填的内容。

**修法**：编辑屏加 `saving` 标志（`if (saving) return@AppTextButton` + `enabled = !saving`，
`finally` 复位）；列表屏加按任务 id 的 `runningIds` 集合（`if (task.id !in runningIds)` +
`enabled = !runInFlight`，`finally` 复位）。保存只有 `AutomationSave.Ok` 才关表单，
`Rejected/Failed` 把 reason 留在表单上，用户不用重填。

**反向读数**：`saveAndRunAreSingleFlight` 与 `failedSaveKeepsTheFormSoTypedContentIsNotLost`
两条源码守卫；把屏幕换回 HEAD 旧版 → **两条实测红**（缺 saving / 失败仍关表单），恢复后
`:composeApp:jvmTest` 绿。本仓没有 Compose UI test 基建，纪律只能在源码层钉住（沿用
`AutomationUiGuardTest` 同一取舍）；控制器层未加幂等键，程序化重复调用不在本件保护范围。

---

## 4 · tick 时钟分叉 + 失败无退避（时钟分叉真修，退避按最小口径）

**根因**：`tick(now)` 用注入 `now` 算到点窗口，却调 `runScheduleNow(id)` 由它内部再读一次
`nowMillis()` 写 `lastRunAt/nextRunAt` ⇒ 同一拍两个「现在」，注入时钟失效。
派单失败（`TargetMissing/FireFailed` 等）时 `nextRunAt` 不推进，autoFire 打开后每拍重试无退避。

**修法**：抽出 `runScheduleNowAt(id, at)` 作为唯一时钟入口；`runScheduleNow(id)` 传
`nowMillis()`，`tick` 传自己的 `now`。失败分支推进 `nextRunAt = cron.nextAfter(now, zoneOf(schedule))`，
并把这批没跑成的窗口计入 `missedRuns`，失败原因仍在 results 里如实呈现。

**最小口径**：退避取「每个 cron 自然窗口最多试一次」，不引入指数退避、抖动或新配置——
没有人工裁决的退避参数就不臆造。autoFireEnabled 生产仍默认 false、宿主仍从不打开，
因此退避当前属**潜伏**修复；本批不打开自动触发。

**反向读数**：`tickUsesItsInjectedNowForRunStateNotTheRealClock`（注入时钟与 `nowMillis()`
相差 5 天，断言运行态用 tick 的 now）与 `failedTickAdvancesNextRunAtSoItDoesNotRetryEveryBeat`
（同一 now 再拍一次不再派单，错过窗口记账）。把 tick 换回旧实现 → **两条实测红**
（`expected 1795572420000 but was 1796004420000` / `失败也要推进到下一窗口`），恢复后绿。

---

## 5 · 目录 fsync 缺口（原子但非持久）

**根因**：`persistLocked` 只对文件内容 `out.channel.force(true)`；tmp rename 成 target 后
没有对父目录 fd 做 fsync，掉电时可能出现「文件内容在、目录项丢失」——原子不等于持久。

**修法**：`Files.move` 之后 `FileChannel.open(parent.toPath(), StandardOpenOption.READ).use { it.force(true) }`，
放在同一 try 内；失败仍走原 fail-closed 异常分支，且因第 2 件内存零变化。

**反向读数**：`persistFsyncsParentDirectoryAfterAtomicRename` 源码守卫按出现顺序钉住
`Files.move < FileChannel.open(父目录) < force(true)` 且目录只读打开（文件内容早先那次
`force(true)` 不算）。删掉目录 fsync 块 → **实测红**，恢复后绿。
目录项是否落盘无法从单测返回值观察，故用源码守卫而不是假装做了行为观测。

**平台边界**：本机 macOS + OpenJDK 21 实测对目录 fd `FileChannel.open(READ)` + `force(true)`
可用；无需要标注的平台限制。若某些文件系统不支持目录 fsync，本实现会 fail-closed 报写失败，
不会谎称持久。`file.parentFile == null`（无父目录）时跳过——这种相对路径在宿主装配里不会出现。

---

## 6 · read-fail 重试永远无效（缓存构造异常）

**根因**：`DesktopAutomationController` 构造时 `storeOrError = runCatching { JsonUserScheduleStore(...) }`
永久缓存；修复坏文件后 UI 的「重试」只是 `reloadEpoch++` → `load()` 再读一次同一个 `Result`，
永远返回同一异常，表单也一直不可用。

**修法**：`storeOrError` 改 `var` 并抽出 `openStore()`；`currentStore()` 在失败态重新构造，
成功态继续复用同一实例（内存态仍是写操作的真相）。五个动作统一走 `currentStore()`。

**反向读数**：`修好文件后重试重建store不再返回构造时的缓存异常` 行为钉：写坏 JSON → load 带错 →
改成合法信封 → load 无错且可继续 save 并读回 1 条；换回 HEAD 缓存实现 → **实测红**，恢复后绿。

---

## 7 · convId 会话校验（批1 已覆盖，不重复做）

主 agent 要求核实而非重做。批1 修复（`design/runtime-evidence/fix-automation-silent-loss.md`
§派单口判定/④ 反向钉 B，commit 见该证据）已在 fire port 接上
`plane.triggerTargetConvKnown`：未接线也拒（fail-closed），不存在会话返回
`FireVerdict.TargetMissing` 且运行态不推进；真接缝测试
`BotImProductionSeamTest.unknownConvIdMakesRunScheduleNowTargetMissingWithoutFiring`
断言幽灵会话里零消息。当前 `UserScheduleRunner.kt` 的 `ControlPlaneBotFirePort.fire` 仍保留
这两道检查（本批未触碰），本件只在证据里注明已覆盖。

---

## 验证（2026-11-26 实跑，工作树 refactor/ra-orch）

**定向（每件改完即跑，均绿）**：
- `:agentNode:test --tests '*UserScheduleCoreTest*'`（含 8 条新增/既有钉）：绿。
- `:composeApp:jvmTest --tests '*AutomationUiGuardTest*'`：绿。
- `:desktopApp:test --tests '*DesktopAutomationControllerTest*'`：绿。

**八测试任务串行**（`--continue --max-workers=1`，本仓验收口径）：
- `:app:jvmTest` / `:cli:test` / `:agent-contract:test` / `:composeApp:jvmTest` /
  `:composeApp:testAndroidHostTest`：绿。
- `:core:jvmTest`：**基线红**——`DeviceTrustPolicyStoreTest` /
  `SecretlessPairingAdmissionTest` 因 `libluciola_uniffi.dylib` 缺失报
  `UnsatisfiedLinkError` / `NoClassDefFoundError`（与自动化改动无关，review §5 已列）。
- `:agentNode:test`：**基线红**——`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
  断言 `expected UNKNOWN but was AUTHENTICATED`（本机装了 agy，review §5 已列）。
- `:desktopApp:test`：**基线红**——`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （review §5 已列）。
  本批涉及的 `DesktopAutomationControllerTest` / `BotImProductionSeamTest` 在串行全跑里未出现在失败清单。

**门禁全集**（AGENTS §1 的 38 项，`--continue`）：BUILD SUCCESSFUL，逐项绿；
`orchestratorCutoverGate` 为诚实 SKIP（守卫对象已消失，明确打印「这不是通过」），非本批引入。

**脚本**：`tools/unused-imports.py --check` → OK；`tools/check-design-palette.py --css-vars` → OK。

**额外 UI 门禁 / 稳定性**（`--continue`）：
- `designScreenDiffGate` / `designIconGate` / `designConvergeGate` / `designFormPairingGate` /
  `designPreviewPairingGate` / `designDpDebtGate`：绿（本批只改按钮 `enabled` 与状态，未动 token/截图夹具）。
- `designDupFrameGate`：**基线红**——参考图里有重复组（review §5 列的 dupFrame 0 图一类基线），
  与本批自动化改动无关；不刷基线、不掩盖。
- `:testStabilityGate`：**基线红**——它连跑 3 轮 `:core:jvmTest + :app:jvmTest`，3 轮都因上面
  那份 luciola dylib 缺失的 10 条用例失败（`SecretlessPairingAdmissionTest` 等），不是偶发竞态，
  也不是本批引入；本批没有新增并发测试替身，未放宽任何断言。

## 诚实边界

- autoFireEnabled 生产仍默认 false，桌面宿主从不打开；本批不开自动触发，退避与 tick 修复属潜伏。
- 未跑真机；目录 fsync 的持久性只在源码层钉住 + 本机 JVM 能力实测，未做掉电实验。
- 本批不动 bot 身份 / wire key / 判据层 Rust / 生产 decider。
- 已知基线红（luciola dylib / AgyAuthProbe / LuciolaNativeDirResolution / dupFrame 0 图）如实保留，不掩盖、不刷基线。
