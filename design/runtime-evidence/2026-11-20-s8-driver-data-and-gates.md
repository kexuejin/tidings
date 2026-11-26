# S8：driver 声明数据化 + 三个防假绿门禁（证据）

> 任务板 task-21，分支 `refactor/s8-gates`。设计依据：`FINAL-PLAN §4 S8`、
> `2026-11-20-master-plan-v2 §6.2`、`2026-11-20-stage-gates §1/§3`、
> `2026-11-20-im-agent-decouple-design-v5 §9`、`2026-11-20-agent-plugin-form-spec §5`。
> 证据口径：**文字入库、截图不入库**；真机读数只留结构化字段，正文/信封 ts/真 nodeId/序列号不入库。

---

## 1. 交付了什么

### 1.1 driver-specs.json 成为运行期单一真源（S8 只动工具链侧）

| 动作 | 结果 |
|---|---|
| `tools/driver-spec-project.py` 从「JSON→Kotlin 投影器」改为**纯校验器** | 删掉 `render()` / `_kt_string()` / `out_path()` / `--write` / 生成物逐字节比对（净删 ~300 行）；保留全部校验与反向用例；新增 `--driver-keys` 供 manifest 门禁消费同一个真源 |
| 删 `:driverSpecProject` 任务注册 | `tools/driver-spec-gate.gradle.kts` 与根 `build.gradle.kts` 均无该任务；门禁不再需要「改 JSON 后重投影」这一步 |
| `:driverSpecDrift` 语义改写 | 现在是「校验 `driver-specs.json` 结构与取值域」，不再与任何编译期生成物比对 |
| `driverSpecSelfTest` 升级为 `:pluginManifestSelfTest` | 保留旧任务名做兼容（Kotlin 侧 `GateListSyncGuardTest` 断言它存在），新入口额外跑 manifest 反向注入 |
| 新增 `:pluginManifestDriverRefGate` | `provider.driver` 必须在真源 key 集内；manifest 顶层/provider 不得出现 argv/env/sandbox/probe 等驱动字段 |

**「加一家驱动只写 JSON 零代码」的钉子**：`driver-spec-project.py --self-test` 里有一条
`加一家驱动只写 JSON` 正向用例——从零构造第 8 家声明（key/displayName/vendor/envKeys/
discovery/sandboxHomeLinks owner）追加进 JSON，校验器直接放行。若将来要改工具或 Kotlin
才能通过，这条先红。

**边界裁决（lead，2026-11-20）**：`DriverSpecTable.generated.kt` 本轮保留，文件头已改为
「孤儿产物：不再由构建任务投影、不参与门禁判定；迁 drivers 纯契约时删除本文件与
`CliDriverSpecs` 的引用」。**不碰任何 Kotlin 驱动消费方**；因此当前是破坏性重构的
**中间态**：JSON 加一家驱动能通过校验器与 manifest 门禁，但 Kotlin 侧 `CliDriverSpecs.builtins`
仍读孤儿表，端到端运行时可见性要等 S1 完成删除/运行期加载后才成立。这一条不冒充已验证。

### 1.2 三个防假绿门禁

| 门禁 | 判据 | 反向用例（必须红） |
|---|---|---|
| `:receivePersistenceGate` | ① 每条落库行 `at` 是正整数（落库时刻，不是信封 `ts`）；② 一条 `dir=out` 必须在另一端日志有**同一 id** 的 `dir=in`；③ 6 个协议取值域（Kotlin 单一源）逐值遍历，漏一个或出现域外值即红 | 缺 at / 只有单侧 id / 漏 `revoke_session` / 域外值 `typo` / 0 行 / 值域解析 0 项——6 类全部实测报红 |
| `:wcagContrastGate` | 按 token × 字号 × 背景算 WCAG 2.x 比值；小字（<24sp，粗体 <18sp）<4.5:1 红，大字 <3:1 红；颜色值只从 `design/design-spec.json` 解析 | `12sp RelaySuccess #2E9E5B on #FFFFFF = 3.4102:1` 固化为**必须判红的回归用例**；量具若不再判红或比值跑出区间即门红 |
| `:inputCompletenessGate` | 声明过的输入 count=0 必须 `empty-input` error；空账本（0 条声明）也红 | 0 张参考图 / 空目录 glob=0 实测报红；1 张放行（证明不是永远红） |

另外把 `tools/render-preview.py --dup` 的**原始假绿**修掉：参考图目录不存在时它原本打印
`OK — 0 张参考图两两互异（无重复）` 并返回 0。现改为默认 red，并给显式
`--allow-empty`（打印 WARN「这不是通过」）。实测当前工作树该目录 0 张 PNG，
`python3 tools/render-preview.py --dup` 退出码 1、输出 FAIL；`--allow-empty` 退出码 0、
输出 WARN。

---

## 2. 真机证据（落库门）

- 来源：真机调试包 `files/relay/stores/messages.log`（`run-as` 可读）+ 桌面调试端
  `stores/messages.log`。手机侧 586 行、桌面侧 532 行；**两端共同出现的 envelope id 428 个**。
- 证据文件：`design/runtime-evidence/s8-receive-persistence.json`（入库）。
  只保留 `seq / at / peerHash / direction / id / type / kind / op / state`；
  `peer` 做 sha256 前 8 位哈希，**正文、信封 `ts`、真 nodeId、真设备型号、序列号一律不入库**。
- `at` 判据现场（同 id、两端落库时刻不同，证明 at 确实是各自的落库时刻、不是信封 ts）：

  | envelope id（前 8 位） | 桌面 `out` 的 at | 手机 `in` 的 at | kind |
  |---|---|---|---|
  | `ef6801c3` | 1794805050494 | 1794805051255 | text |
  | `e609c9f6` | 1794806043971 | 1794806044717 | text |
  | `9a390532`（手机发） | 手机 out 1794888848370 | 桌面 in 1794888846444 | group-text |

- 取样 8 对（16 行）跨 text / group-text / file-ctl 三类；门实测输出：
  `OK — 16 条真机落库行 at 齐全、同 id 双向命中；26 条取值域遍历全覆盖`。
- **值域遍历的诚实边界**：6 个域共 26 个取值来自 Kotlin 单一源对象
  （`AgentAckKinds`=8 / `AgentGrantScopes`=3 / `AgentGrantAccess`=4 /
  `OfferDeliveryStates`=5 / `AgentRunStates`=4 / `AgentExecPolicies`=2），由门禁直接解析
  `.kt` 的 `const val`；证据里的 26 条 `domainRows` 标 `fixture=traversal`，是**遍历夹具**，
  不是这次真机会话里发生过的 agent 审批流。它证明门能逐值遍历、能抓漏值和域外值，
  **不冒充真机 Ran**。真机部分只覆盖 at 与同 id。

---

## 3. 五道闸自检（stage-gates §1）

| 闸 | 本任务的落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | `:pluginManifestSelfTest` + `:stageGateSelfTest` 共跑 5 个工具的反向用例，全部逐条报红 | ✅ |
| 闸2 输入完备 | `:inputCompletenessGate` 4 项前置输入非空；截图空目录由 `--dup` 硬失败 | ✅（截图未入库，正确判红） |
| 闸3 过程审计 | 本证据 + 结构化证据 JSON + 提交信息写「为什么」 | ✅ |
| 闸4 输出判据 | 8 条新/改门禁 Gradle 实测 BUILD SUCCESSFUL；18 条门禁（除 jlink）实测 BUILD SUCCESSFUL | ✅（jlink 见 §5） |
| 闸5 反向验证 | 每把门的 `--self-test` 用坏注入变红后恢复；`--dup` 旧行为（0 张 OK）已改为红 | ✅ |

---

## 4. 门禁清单三处同源

`AGENTS.md §1` / `README.md 质量门禁与验证` / `.github/workflows/ci.yml` 三处的 gradle 命令
**集合相等**，均为 19 条门禁（新增 6 条：`pluginManifestDriverRefGate` /
`pluginManifestSelfTest` / `receivePersistenceGate` / `wcagContrastGate` /
`inputCompletenessGate` / `stageGateSelfTest`）。用与 `GateListSyncGuardTest` 相同的抽取规则
独立复算过，三处集合差集为空；该 Kotlin 守卫测试本身也单跑通过。

---

## 5. 未验到 / 环境边界（不写成通过）

- `:jlinkModulesGate` 在完整门禁链里**红**：`desktopApp:createDistributable` 报
  `luciola dylib missing in produced bundle`。本机没 stage native 库，与本任务改动无关；
  按 AGENTS §1 的前置条件，缺库时该门本就不该判通过。**未验到 ≠ 通过**。
- 旧 `DriverSpecTable.generated.kt` 仍留在源码树（按裁决留给 S1 删）；Kotlin 消费方的
  运行期可见性未验到，见 §1.1。
- 插件 manifest 的 `provider.driver` 字段目前只在门禁自持的样例清单
  （`tools/fixtures/plugin-manifest-gate/valid-bot/manifest.json`）里出现；真实 bot 插件
  落地由 S3 负责，本门保证「一旦出现，引用必被校验」。
- 截图按 AGENTS §6 不入库；参考图目录当前为空，`designDupFrameGate` 若手动跑会红——
  这是修好量具后的**正确红**，不是回归。

---

## 6. 验证命令与结果（可复现）

```bash
# 全部 8 条新/改门禁（绿）
LUCIOLA_LOCAL=1 ./gradlew :driverSpecDrift :driverSpecSelfTest \
  :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  --continue --console=plain

# 门禁全集（除 jlink，绿）
LUCIOLA_LOCAL=1 ./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift \
  :designTokenUsageGate :designStateSlotGate :designLocaleParityGate \
  :driverSpecDrift :driverSpecSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest \
  :receivePersistenceGate :wcagContrastGate :inputCompletenessGate :stageGateSelfTest \
  --continue --console=plain

python3 tools/unused-imports.py --check                 # OK
python3 tools/check-design-palette.py --css-vars        # OK
python3 tools/render-preview.py --dup                   # FAIL（0 张参考图，正确红）
LUCIOLA_LOCAL=1 ./gradlew :agentNode:test --tests "com.kapp.tenon.agent.GateListSyncGuardTest"  # 绿
```
