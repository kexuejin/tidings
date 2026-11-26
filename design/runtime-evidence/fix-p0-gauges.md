# 修复第三轮 review 批 2：两个 P0 量具失效（2026-11-25）

> 基线：`refactor/ra-orch` @ `e64bd226`（与 main 同步），复用既有 worktree，未新建 worktree、未合并 main。
> 来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §2（主 agent 已逐行核实两处代码）。
> 用户指令「继续修复」。两件事两条 commit；每处修复都做了反向注入（坏输入 → 红，恢复 → 绿）。

## 1. P0-A：`GuardSourceScan.kotlinFiles()` 空根静默空转

**根因**：`testsupport/.../GuardSourceScan.kt:217-226` 旧写法 `if (!dir.isDirectory) emptyList()`，
与同文件 `:89-97` `resolveDir()` 的纪律直接矛盾 —— 后者明确写着「遍历不存在的目录会得到空集合，
守卫会静默通过 —— 所以这里直接报错」。纯反例守卫（「某符号不该出现」）的判据全靠这份清单表态：
根改名/搬家/写错 ⇒ 清单空 ⇒ 「没有 offender」恒真。315 提交大换血正是会触发根改名的改动类型。
当前 4 个在册根仍有文件（`composeApp/src/commonMain/kotlin` 167、`desktopApp/src/main/kotlin` 33、
`app/src/commonMain/kotlin` 113、`agentNode/src/main` 86），所以此前未实际爆发。

**顺带核实（不是 bug，未改）**：主 agent 看到 `filter` 里的
`it.path.contains("${File.separator}build${File.separator}")` 曾怀疑漏了 `!`。读完整行确认末尾是
`… .contains("/build/").not()` —— 确实**跳过** build 产物目录，没有「保留 build 文件」的缺陷。
该行一行未动。

**修法**：
- `kotlinFiles()`：未给根 / 根不是目录 / 根下一个 `.kt` 都没有，一律抛 `AssertionError`，
  消息照 `resolveDir()` 说清「空集合会让守卫静默通过」。
- 受影响守卫先拿清单、断言非空、再扫：`ToXSliceOnlyInTestsGuardTest`、
  `DeprecatedPhase4SymbolsGoneGuardTest`（两个用例）、`CarrierHoldTest`、
  `TeamToolRemovedGuardTest`、`CliDriverCoverageGuardTest`。`ToXSlice…` 另加常驻自检
  `aMissingScanRootFailsClosed()`，把「根写错必须红」钉成永久用例。
- **修后立刻抓到两处过期根**：`CardShapeContractGuardTest` / `DeadButtonGuardTest` 的扫描根
  里列着 `composeApp/src/jvmSharedMain` —— 该目录从来没有过（`jvmSharedMain` 只配在 `:core`
  和 `:app`，git 历史里也无此路径）。旧 `kotlinFiles()` 把它静默当空列表，正是这次修复要抓的
  假绿形态。两处已删掉该根并写明原因；`:composeApp:jvmTest` 全套重跑恢复全绿。这说明严格根
  检查不是纸面改动，它当场就发现了真实潜伏问题。

**反向读数**（`:composeApp:jvmTest` / `:agentNode:test`，只跑受影响类）：
- 修后基线：`BUILD SUCCESSFUL`，5 个守卫类全绿。
- 注入 1：把 `ToXSliceOnlyInTestsGuardTest` 的根改成 `desktopApp/src/main/kotlin-DOES-NOT-EXIST`
  → `:composeApp:jvmTest FAILED`，`productionUiDoesNotProjectTheWholeState[jvm]` 红，
  读数「源码根读不到：desktopApp/src/main/kotlin-DOES-NOT-EXIST … 遍历不存在的目录会得到空集合，
  守卫会静默通过 —— 所以这里直接报错」。
- 恢复根 → `BUILD SUCCESSFUL`。
- 注入 2：改成**存在但无 `.kt`** 的 `tools` 目录 → `FAILED`，读数
  「源码根下没有 .kt：tools —— 空清单会让守卫恒真（根写错、后缀写错、或被 build 过滤吃光都长这样）」。
- 再次恢复 → `BUILD SUCCESSFUL`。

## 2. P0-B：screen-diff ratchet 忽略「键消失」+ 无覆盖率下限

**根因**：`tools/design-screen-diff.py:1597-1607` 的 `ratchet()` 只遍历 `current.items()`，
基线有、当前消失的键既不算扩大也不算改进 —— 事实上从未参与判定；`--check` 也不校验
`rowCount` / 有效签名键数。台账 `docs/plans/2026-10-10-relay-screen-pairing-ledger.md` 被
`.gitignore:3`（`/docs/plans/`）排除，删行/改标记无 diff 可审。这不是假设：`1eb6e971` 自述
「补三屏后覆盖 70→73，之前 gate 一直绿但那 3 屏没被测到」—— 门禁绿 ≠ 测到了。

**修法**（只改 `tools/design-screen-diff.py`，基线文件未动）：
- 新增 `ratchet_missing()` / `coverage_findings()`；`--check` 在原差集扩大的判据之外再加三条：
  1. **键消失要有签字**：基线有、当前无的键，若所属屏在台账末列标「已撤」则放行（合法退休），
     否则判红。非退休类的消失由人确认后 `--baseline --reason "…"` 重记基线 —— 理由即签字。
  2. **行数下限**：当前有效行数 ≥ 基线 `rowCount` − 本次合法退休且在基线在册的屏数。
  3. **有效签名键数下限**：当前键数 ≥ 基线键数 − 已撤签字键数。
- `write_baseline()` 新写 `rowIds`；老基线没有 `rowIds` 时回退到「基线签名键里的屏 id」推断在册屏。
  低覆盖的下限是**相对基线**的，不是拍脑袋的固定数，因此不会把合法退休判红。
- `--screen` 是子集视图，不判行数/键数下限（CI 门禁固定 `--all --check`，不受影响）。
- `self_test()` 新增四条反向钉：键消失判红 / 「已撤」放行 / 行数塌缩判红 / 键数塌缩判红。

**`withdrawn()` 协同（重点核实）**：`read_ledger()` 本就把末列以「已撤」开头的行排除在差集之外，
所以早先退休的 9 屏（`m-nodemenu`/`m-agents`/…）在基线签名里根本没有键，新判据下天然仍绿；
而**基线之后**新退休的屏在基线里仍有键，靠同一份 `withdrawn()` 末列判据识别并放行。本次把台账
解析抽成 `ledger_rows()`，`read_ledger()` 与新增的 `withdrawn_ids()` 共用它，避免长出第二套
「已撤」识别口径。

**反向读数**（本机台账在位；`--root . --all --check`）：
- 修后基线：`--self-test` 绿；`--check` 绿，读数
  `[screen-diff] OK — 391 组差集无扩大（共 937 个对不上的值；基线 391 组，本轮改进 0 组，
  合法退休签字 0 键；台账 74 屏 / 基线 74 屏）`，exit 0。
- 注入 1：**删掉台账里 `m-chat` 整行**（模拟整屏掉下去）→ exit 1，读数三条同时红：
  「6 组基线差集键从当前结果里消失，且台账没有「已撤」签字：m-chat|…」；
  「台账有效行数从基线 74 掉到 73（下限 74）」；
  「有效签名键从基线 391 掉到 385（下限 391）」。
- 恢复台账（sha256 `cb12d612adc9ae5ca3db582f58fdbdc6105c39113062cc29c871214a6709ee31`
  前后逐字节相同）→ 回到上面的绿读数。
- 注入 2（合法退休不误伤）：把 `m-chat` 末列临时改为「已撤（反向验证用的临时签字）」
  → **绿**，读数变为「385 组差集无扩大 … 合法退休签字 6 键；台账 73 屏 / 基线 74 屏」，exit 0；
  恢复 → 绿。证明新判据区分「漏测」与「合法退休」。

## 3. 台账机制问题（需人裁决，本批未改）

门禁的覆盖率判据现在依赖一个被 `.gitignore` 排除的工作材料：新克隆/worktree 天然没有它，
入口默认 `SKIP` 并打印「这不是通过」，只有显式 `--require-artifact` 才硬失败（既有口径，未动）；
但在本机有台账时，删行或改「已撤」不进 `git diff`，**评审看不到判据被改动**。这是结构性风险，
不是这次两行代码能闭合的。两条可选方向，需人裁决：

- **A 台账入库**：改 `.gitignore` / force-add，让每次签字可审；代价是逐日工作材料进入公开仓，
  与 `AGENTS.md §7` 的「工作材料绝不入库」冲突。
- **B 从原型/基线自动推导 `withdrawn`**：原型派发表里删掉屏就自动认定退休，不再靠手改台账末列；
  需要先定义「谁有权宣布退休」的签字口径，否则等于把签字权交给原型改动本身。

本批**不改台账忽略规则、不 force-add、不刷基线、不动 SKIP 口径**，只把问题记录在这里。

## 4. 诚实边界

- 只改了 `testsupport` 守卫工具、5 个受影响守卫测试、`tools/design-screen-diff.py` 和本证据；
  未动 bot 身份 / wire key / 其它门禁逻辑；未跑真机。
- 基线文件 `tools/design-screen-diff-baseline.json` **未改**（既没 `--baseline`，也没裸刷）；
  台账两次临时注入后按 sha256 恢复原状，工作区不留改动。
- 覆盖率下限取「相对基线 + 已撤签字扣除」；老基线缺 `rowIds`，零差集的屏在签名里没有键，
  那种屏的退休需要重记基线登记（当前 74 屏中 73 屏有签名键）。不把它伪装成精确覆盖统计。
- `--screen` 子集视图有意不判覆盖率下限；门禁只用 `--all --check`。
- 全量门禁与测试读数见 §5；既有红项如实保留，不为本批伪造全绿。

## 5. 全量验证读数

**门禁全集**（AGENTS §1 的 gradle 门禁清单 + 七个 design gate，`--continue`）：
`GATES_EXIT=1`，**唯一红项是 `:designDupFrameGate`**：
`FAIL — 0 张参考图：androidApp/src/screenshotTestDebug/reference 下没有任何 PNG。『0 张互异』是空集通过，不是验证`。
这是 review §5 已登记的基线红（`dupFrame 0 图`），本批不动它、也不伪造绿。
其余全绿，其中本批相关的 `:designScreenDiffGate` 绿，读数即 §2 的 `OK — 391 组差集无扩大`；
`designIconGate` / `designConvergeGate` / `designFormPairingGate` / `designPreviewPairingGate`
绿但带既有警示（设计源 sha 变化、4 条形态欠债等）；`designDpDebtGate` 按既有口径 `SKIP`
（产物不存在，打印「没验到，不是通过」）。

**Python 工具**：`tools/unused-imports.py --check` → `OK：没有未使用的 import`（exit 0）；
`tools/check-design-palette.py --css-vars` → 原型与桌面 Web UI 均 OK（exit 0）。

**八条测试任务**（`--continue --max-workers=1`）：`TESTS_EXIT=1`，失败分为三类：
1. `:composeApp:jvmTest` 初跑红在 `CardShapeContractGuardTest`（2 条）/ `DeadButtonGuardTest`（1 条）
   —— 是严格根检查当场抓出的过期 `composeApp/src/jvmSharedMain`，已按 §1 删除；全套重跑
   `BUILD SUCCESSFUL`（exit 0）。
2. `:core:jvmTest` 的 `DeviceTrustPolicyStoreTest`（4 条）/ `SecretlessPairingAdmissionTest`（6 条）
   红在 `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` —— 本机缺原生 dylib，
   review §5 已登记的基线红（`luciola dylib`）。
3. `:agentNode:test` 的 `AgyAuthProbeTest`（1 条 `expected:<UNKNOWN> but was:<AUTHENTICATED>`）与
   `:desktopApp:test` 的 `LuciolaNativeDirResolutionTest`（1 条「第 351 行 `project.rootDir.resolve(`
   拿掉之后判据仍绿」）—— 同为 review §5 已登记的基线红（`AgyAuthProbe` / `LuciolaNativeDirResolution`）。

后两类与本批改动无关（本批未动协议、原生库、驱动探针、桌面 build 脚本），如实保留不掩盖。
