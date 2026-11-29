# 大脑 ↔ 宿主 typed 契约单一源地基（brain contract）· 2026-11-22

> worktree `refactor/ra-orch` @ `f47b641a`。bot 化第三步地基：把已确认的设计
> `ORCHESTRATOR-PLUGIN-DESIGN.md` v2 §3 / §5 / §7 的 typed 契约落成**单一机器可读真源 + gate**，
> 不重新设计、不预设实现语言。**零生产代码改动**：新增的只有 spec / typed 语义文档 /
> gate 工具 / gradle 注册 / 三处门禁清单。新增两道门：`:brainContractGate` /
> `:brainContractGateSelfTest`。

---

## 1. 单一源与投影（谁改哪里）

| 角色 | 落点 | 纪律 |
|---|---|---|
| 机器唯一真源 | `agent-contract/brain-contract-spec.json` | 字段、取值域、幂等键公式、lease 语义**只在这里定义**；`note` 明写「唯一真源 / 改它即生效 / 宿主与引擎只投影不另立取值域」 |
| 人类可读 typed 语义 | `agent-contract/brain-contract-types.md` | 对应 v2 §3 的语义真源；其中 ```brain-contract-types 块是**字段集对拍投影**，不是第二取值域 |
| 量具 | `tools/brain-contract-gate.py` | `--check` 与 `--self-test` 共用同一 `validate()` + `check_parity()`；缺输入 = 红 |
| 注册 | `tools/brain-contract-gate.gradle.kts`，由根 `build.gradle.kts` `apply` | 两道任务进三处门禁清单（见 §4） |

语言无关性：spec 里没有 Kotlin / Rust / Python 的类型语法，只有字段名和语言无关的语义参数。
自检里有一条正向钉子——**加一种意图 / 加一个 HostAPI 只改 spec + 文档即可放行，不需要改 gate**——
证明 gate 没有把意图 id / 字段名另抄一份。

## 2. 契约字段清单（与 v2 §3 逐项对拍）

| 类型 | 字段 |
|---|---|
| `WorkRequest`（宿主→引擎） | `workItemId, conversationId, topic, payload, rev, leaseToken` |
| `EventNotify`（宿主→引擎） | `eventId, type, sourceMessageId, payload` |
| `AssignIntent` | `workItemId, targetBot, instruction` |
| `UpdateCardIntent` | `cardId, rev, patch`（宿主校验 rev 单调） |
| `RequestApprovalIntent` | `workItemId, approver, action` |
| `CompleteIntent` | `workItemId, verdict, evidence` |
| `HandoffIntent` | `workItemId, targetEngine, reason` |
| `HostAPI`（引擎→宿主的受限能力） | `readWorkItems, appendMessage, updateCard, getApproval, audit` |
| `EngineManifest`（装载握手） | `key, hostContractVersion, supervisorMode, capabilities` |

语义参数（也只来自 spec）：

- `hostContractVersion = 1`；`versionCompatibility.rule = MISMATCH_REJECT_INSTALL`——不等即
  fail-closed 拒装，不降级兼容（v2 §3）。
- `idempotencyKey.formula = sha256(workItemId + rev + intentType + target + payload)`，
  五成分齐全（v2 §5）；`audit` 是宿主唯一写盘口。
- `lease`：`tokenField = leaseToken`（交叉引用 request 字段集）；`ttl.unit = ms`、
  `minMs = 1`；`renewal.mode = PERIODIC`；`onTimeout.action = REQUEUE_AND_ALERT`
  （超时 requeue + 告警，v2 §3/§6）。
- `engineManifest.forbiddenHostFields = [queue, ledger, projection]`（v2 §7 点名的宿主概念，
  夹带即红）；`supervisorModeDomain = [prompt, state-machine]`（v2 §4）；`capabilitiesMin = 1`。

**对源保真度实测**：用一段一次性 Python 从 v2 §3 的九个声明里抽字段集，与 spec 的九组字段集
逐项排序比对 → **9/9 MATCH**（`ALL_9_TYPES_MATCH_V2_SECTION3 = True`），没有多加也没有漏抄。

## 3. 反向验证（量具必须能区分对错）

`python3 tools/brain-contract-gate.py --self-test`：**26/26 条坏注入逐条判红**，另有 2 条良性
输入放行（基线 + 加意图/API 正向钉子）。逐条红因：

| # | 坏注入 | 红因摘要 |
|---|---|---|
| 1 | spec 缺失 | 真源不存在：…（缺输入 = 没验到，判红不是 SKIP） |
| 2 | typed 文档缺失 | typed 文档不存在：…（缺输入 = 没验到） |
| 3 | spec JSON 不合法 | JSONDecodeError |
| 4 | schemaVersion 不符 | 只认 1 |
| 5 | 顶层多键 / 6 顶层缺键 | 顶层多/缺键 |
| 7 | note 未声明单一源 | note 必须声明唯一真源 + 投影 |
| 8 | requestTypes 空 | 必须是非空对象 |
| 9 | request 缺字段 | lease.tokenField 不在 request 字段集里 |
| 10 | 空 intents | 空意图联合不是契约 |
| 11 | 重复 intent id | intentTypes 有重复 id |
| 12 | intent 字段缺失 | 字段集对拍：文档多出 evidence |
| 13 | hostApiMethods 重复 | 重复 name |
| 14 | hostContractVersion 缺失 | 顶层缺键 |
| 15 | 版本兼容放宽为告警 | rule 必须是 MISMATCH_REJECT_INSTALL |
| 16 | manifest 夹带宿主字段 | engineManifest 夹带宿主字段：['queue'] |
| 17 | manifest 字段缺失 | 字段集对拍：文档多出 capabilities |
| 18 | 幂等键公式漏 target | 公式漏成分 target |
| 19 | 幂等键成分缺 payload | 五成分缺一不可 |
| 20 | lease tokenField 野值 | 不在任何 request 字段里 |
| 21 | lease TTL 非正 | minMs 必须是正整数 |
| 22 | 文档缺对拍块 / 23 重复块 | 必须恰好一个块（实际 0 / 2） |
| 24 | 文档字段集少一字段 | WorkRequest 缺 rev |
| 25 | 文档字段集多一字段 | AssignIntent 多出 ghost |
| 26 | 文档类型集缺失 | 缺 CompleteIntent |

每一条注入都走与 `--check` 相同的 `validate()` + `check_parity()`；三条文件级坏输入走完整
`run_check()`。任一注入变绿就说明量具钝了，按本仓纪律应修工具而不是删用例。

## 4. 验证全集（真实读数）

| 命令 | 结果 |
|---|---|
| `python3 tools/brain-contract-gate.py --check --root .` | 退出码 0；读数：`hostContractVersion=1、2 类请求 / 5 类意图 / 5 个 HostAPI / 4 个 manifest 字段 / 5 个幂等键成分；typed 文档字段集逐项一致` |
| `python3 tools/brain-contract-gate.py --self-test` | 退出码 0；`26/26 条坏注入逐条判红，2 条良性输入放行（总计 28 条检查）` |
| `./gradlew :brainContractGate :brainContractGateSelfTest --offline` | BUILD SUCCESSFUL，2 actionable tasks |
| 一次性 Python 对 v2 §3 抽字段集 | `ALL_9_TYPES_MATCH_V2_SECTION3 = True`（9/9） |
| 门禁全集（AGENTS §1 全量，含新增两道） | 见下方「全集结果与磁盘边界」：40/40 门在排除受磁盘限制的 `jlinkModulesGate` 后干净全绿 |
| 三处同源核对 | `AGENTS.md:70` / `README.md:146` / `.github/workflows/ci.yml:232–233` 均含两道门；无第四处清单副本 |
| 改动范围 | `git status`：只改 4 个 tracked 文件（build.gradle.kts + 三处清单）+ 4 个新文件；**无生产 Kotlin 改动** |

### 全集结果与磁盘边界（必须连同表一起读）

第一次按 AGENTS §1 全量（含 `jlinkModulesGate`）跑：`--continue` 下**其余门禁全部执行且无
FAILED**（两道新门也在其中，读数见上表），但整次构建 `BUILD FAILED`，唯一 FAILED task 是
`:desktopApp:createDistributable`——`jpackage` 报
`FileSystemException: … Tenon.app/Contents/app/…jar: No space left on device`。
当时 `df -h /Volumes/Work` = **188Gi 用满、仅剩 167Mi（100%）**；`jlinkModulesGate` 因该依赖
失败而**根本没跑**（不是绿，也不是红，是没验到）。这是本机磁盘耗尽的环境问题，与本次
spec/gate 改动无关。

随后排除 `jlinkModulesGate` 重跑其余全部门禁：`BUILD SUCCESSFUL in 1m 19s`，
**40 actionable tasks: 40 executed**（含新增两道）。结论：可跑的门禁全集绿；`jlinkModulesGate`
在本机磁盘腾出空间前无法验证，不冒称通过。未清理任何构建产物或改动磁盘状态（避免误伤并行
任务与符号链接纪律）。

## 5. 诚实边界（没验到 ≠ 通过）

- **这只是 spec 地基**：引擎实现、宿主接线、Shadow 对账**都还没做**。spec 通过不等于两端行为
  一致，更不等于引擎能装载、意图能执行、回执能对账。
- **`target` 映射是开放问题**：v2 §5 的公式有 `target` 维度，但 v2 §3 的意图字段里没有名为
  `target` 的字段，也未规定逐意图如何取值。本 spec 只固化五成分公式，**不硬凑映射**；gate
  只校验公式未漏成分，不校验映射是否齐全。逐意图映射留给引擎实现时的人裁决。
- **TTL 具体数值未确认**：spec 只钉单位 `ms` 与下界 `minMs=1`，具体值归每产品配置；没有
  编造一个「看起来合理」的毫秒数。
- **设计文档不是运行期真源**：v2 文档在另一 worktree 的 gitignored `docs/plans/`，本工作树
  没有它；durable 真源是入库的 spec.json + typed 文档。v2 若继续改字段，先改 spec + 同步
  对拍块，再跑门禁，不要拿工作材料当判据。
- **运行期门禁不在本步**：`engineSwapProbe` / `engineCrashProbe`（双引擎进程切换、杀进程后
  lease 超时 requeue）按 v2 §7 属运行时断言，仍需真实环境，未纳入「源码门禁绿」口径。
- **未做投影验证**：没有宿主侧代码读这份 spec，也没有引擎按它生成类型；那是后续实现任务的
  范围。本步只保证取值域单一、结构自洽、spec↔文档不漂移、量具能报红。
- 未新增生产源码硬编码中文；未动 orchestration 生产代码、LLM 插件或 QuickJS。
