# P2 第二个影子增量：`AutoMergeRiskClassifier.classify` 的进程外对拍验证（不接生产）

> worktree `refactor/ra-orch`（起点 HEAD `d375a00a`），复用既定工作树、未新建 worktree。
> 本轮只加一条**影子对账受控路径**：`classifyWithPluginShadow` 包装函数 + 一个进程外 Python
> 插件 + 一道对拍门禁。生产调用链 `AutoMergeGate.kt` → `AutoMergeRiskClassifier.classify`
> 一行未改、未接、未下线；开关默认关闭。这是影子验证，不是上线切换。

---

## 1. 选点理由（为什么是这个决策点）

| 判据 | `AutoMergeRiskClassifier.classify(patchText: String?): Verdict` |
|---|---|
| 纯函数边界 | String 进、`enum(LOW/HIGH)` 出、零副作用；69 行，无 IO / 协程 / 时钟 / 宿主状态，判据完全可序列化（符合「能进程外对拍」的前提，未触发 blocker 条款） |
| 真实生产消费者 | 有：`AutoMergeGate.kt:45` 直接调用；不是测试专用函数（区别于 round 26 被否决的 `decideStateJson`） |
| 判据明确、可独立重实现 | 黑名单路径命中即 HIGH（黑名单优先）→ 测试/文档 LOW → 其它生产代码 ≤2 文件且增减合计 ≤40 行 LOW → 空/解析失败/无改动 fail-closed HIGH |
| 与愿景方向一致 | 该类在 `platformBoundaryGate` 的 `deniedMarkers` 里（宿主不该有的业务标记），外移它符合 Plugin-First 愿景 |
| 有现成范式 | round 26 的 ticket 影子层（插件 + Takeover + 对拍门禁 + 三处同源）逐段照抄，只把「effect-type 序列」换成「LOW/HIGH verdict」 |

本轮**不动** `AutoMergeGate.kt` / `AutoMergeRiskClassifier.kt` 的生产实现。

---

## 2. 路径形状（真实通路）

```
fixture(tools/auto-merge-shadow-parity-cases.json)  ── 原路径：AutoMergeRiskClassifier.classify(patchText) → Verdict → verdict 签名
                                                     └─ 插件路径：AutoMergeRiskShadowSwitch(默认 false)
                                                          └─ 显式开 → PluginAutoMergeRiskDecider(注入)
                                                               → 宿主唯一派单路由 {pluginId=auto-merge-risk-shadow, prompt={patchText}}
                                                               → 真 python 插件独立重实现判据 → card 信封过 NDJSON 通道
                                                               → AutoMergeRiskProjection.fromPluginEnvelope → verdict 签名
  对账：逐条相等 → adopted++ / 否则 fail-closed 返回原判定 + diverged++ 红账
```

- **签名口径（最小可判定子集）**：verdict 本身。分类器只有 LOW/HIGH 两个值、无字段子结构，
  所以单个 verdict 就是完整投影；插件给野 verdict 时无宿主投影（空签名）→ 记 DIVERGED，
  绝不把「看不懂」当成「一致」。两侧共用 `AutoMergeRiskProjection` 一个规则。
- **开关**：`TENON_AUTOMERGE_SHADOW_TAKEOVER` / `-Dtenon.autoMerge.shadow.takeover`，**只有显式 true 才开**；
  测试用 `AutoMergeRiskShadowSwitch.force()` 注入，结论不依赖机器环境。
- 生产调用方仍直调 `AutoMergeRiskClassifier.classify`；`classifyWithPluginShadow` 目前只被两个测试类调用。
- 真跑中暴露并修掉两处**只有走真派单才会发现**的问题（fake decider 永远发现不了）：
  1. manifest 的 `leader.agentId` 初版写满插件 id（22 字符），被宿主以 `bad-agent-id`
     （超过 21 字符 senderId 预算，超预算帧会被接收侧静默丢弃）拒绝注册 → 插件不上线；
     改为 17 字符的 `auto-merge-shadow` 后注册通过。
  2. 网关测试手写的 JSON 字符串化只转义了 `"` 和 `\`，unified diff 里的真实换行
     让插件收到非法 JSON（`Invalid control character at line 1 column 73`）→ 无 card 返回；
     补上 `\n`/`\r`/`\t` 转义后 22 条 case 全部对拍一致。

---

## 3. 真实读数（命令 → 输出）

| 命令 | 结果 |
|---|---|
| `:orchestration:test --tests '*AutoMergeRiskShadowTakeoverTest'` | BUILD SUCCESSFUL，6/6 通过；oracle 覆盖全部 9 类、开关关零变化、一致采信、分歧回退、缺插件/插件异常 SKIP |
| `:orchestration:test --tests '*AutoMergeRiskShadowPluginGatewayTest' -Dtenon.autoMergeShadow.export.out=tools/auto-merge-shadow-parity-snapshot.json` | BUILD SUCCESSFUL，3/3 通过；真 python 插件经宿主唯一派单路由对 22 条 case 各派单 1 次 + 1 次真插件反向注入 |
| 真跑快照 `tools/auto-merge-shadow-parity-snapshot.json` | `adopted=22 diverged=0 skipped=0`；22 条 case 的 original/plugin/oracle 三方逐条一致 |
| `:orchestration:test`（全量） | BUILD SUCCESSFUL；`tests=665 failures=0 errors=0 skipped=1`（skip 为既有 `QuestRunnerHostFaceAcceptanceTest`；新增 9 条影子用例无回退） |
| `python3 tools/auto-merge-shadow-parity-gate.py --check --root .` | 退出 0：`auto-merge-shadow parity PASS: 22 cases, 9 categories covered, adopted=22 diverged=0 skipped=0 (shadow only; no cutover)` |
| `python3 tools/auto-merge-shadow-parity-gate.py --self-test --root .` | 退出 0：`SELF-TEST PASS: 8 bad injections red + missing SKIP + require-artifact FAIL + corrupt FAIL + good snapshot green` |
| 缺快照 `--snapshot <absent>` / 加 `--require-artifact` | 退出 2：`SKIP ... this is NOT a pass` / 退出 1：`FAIL: SKIP ...`（不冒充绿） |
| `:autoMergeShadowParityGate :autoMergeShadowParityGateSelfTest -PautoMergeShadowParity.requireArtifact=true` | BUILD SUCCESSFUL，两门 executed |
| `:cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate :pluginManifestDriverRefGate :pluginManifestSelfTest :autoMergeShadowParityGate :autoMergeShadowParityGateSelfTest :orchestration:test --continue` | BUILD SUCCESSFUL，全部通过 |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import。` |
| `tools/auto-merge-shadow-apply.sh` | 一键跑上述门禁 + 两个影子测试类 + 刷新快照 + requireArtifact 复验；工作目录由脚本位置派生，无个人路径 |

### 3.1 快照里的 22 条判定（真跑原文）

| category | cases | original == plugin == oracle |
|---|---|---|
| blacklist（14 个 marker） | blacklist-protocol / security / transport / crypto / credentials / sq / sqm / build-gradle / settings-gradle / libs-versions / github / agentnode / core-common / desktopextension | 全部 `HIGH`（每条都是 1 文件 1 行，黑名单优先压过小补丁规则） |
| test | test-path | `LOW` |
| docs | docs-path | `LOW` |
| small-patch | small-patch（2 文件 4 行） | `LOW` |
| long-patch | long-patch（1 文件 41 行） | `HIGH` |
| multi-file | multi-file（3 文件 3 行） | `HIGH` |
| empty | empty-patch | `HIGH`（fail-closed） |
| no-header | no-diff-header（有 ± 行但无 diff 头） | `HIGH`（fail-closed） |
| boundary | boundary-2files-40lines（恰好 2 文件 40 行） | `LOW`（边界仍算小补丁） |

JVM 测试报告原文（真 `/v1/plugin/task` 回环读数，节选）：

```
[AUTO-MERGE-SHADOW][gateway] blacklist-protocol (blacklist): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] blacklist-desktopextension (blacklist): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] test-path (test): plugin=[LOW]
[AUTO-MERGE-SHADOW][gateway] docs-path (docs): plugin=[LOW]
[AUTO-MERGE-SHADOW][gateway] small-patch (small-patch): plugin=[LOW]
[AUTO-MERGE-SHADOW][gateway] long-patch (long-patch): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] multi-file (multi-file): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] empty-patch (empty): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] no-diff-header (no-header): plugin=[HIGH]
[AUTO-MERGE-SHADOW][gateway] boundary-2files-40lines (boundary): plugin=[LOW]
```

### 3.2 反向注入（逐条判红）

- **gate 量具自检**（`--self-test`，8 条坏快照注入逐条红）：翻转某一条 verdict、插件恒错、
  开关关却记插件采信、分歧计数非 0、skipped 非 0、少一条 case、多一条 case、schema 漂移。
  缺快照 → SKIP 并打印 `this is NOT a pass`（`--require-artifact` 升 FAIL）；坏 JSON → FAIL。
- **影子单元测试**（fake decider 路径）：分歧 → 原路径逐字返回 + `diverged=1` 红账；
  缺插件 / 插件抛错 → `skipped=1`、零 adopted；开关关 → 插件零调用、零 ledger 写入。
- **真插件路径**（`realPluginFaultIsFailClosedAndRed`）：受管 python 插件以 opt-in
  `TENON_AUTOMERGE_FAULT=flip-verdict` 启动，翻转后的 verdict 真的穿过派单路由与 NDJSON 桥回来。
  测试先断言原始 card 信封里**确实出现**翻转后的 verdict（排除「其实是测试替身」的假红），
  再验返回值逐字等于原判定、`adopted=0/diverged=1/skipped=0`。真跑读数：

```
[AUTO-MERGE-SHADOW][real-fault] diverged=1 record=AutoMergeShadowRecord(caseId=blacklist-protocol,
  verdict=DIVERGED, original=[HIGH], plugin=[LOW], detail=) (real task route, NOT a pass)
```

---

## 4. 单一源与不变量

- 用例与期望只写在 `tools/auto-merge-shadow-parity-cases.json`，Kotlin 测试与 Python gate 读同一份；
  9 类覆盖集由同一文件的 `categories` 字段派生，gate 里没有第二份硬编码枚举。
- 规范化规则只有 `AutoMergeRiskProjection` 一处：原判定侧与插件信封侧共用。
- 开关、ledger、verdict 自成一个 `AutoMergeRiskShadow*` / `AutoMergeShadow*` 命名空间，
  与 `TicketShadow*` / `BotShadow*` ledger 隔离，互不串账。
- 插件侧的黑名单/低危 marker 列表是**独立 oracle**（故意与 Kotlin 原实现分开写）；
  行为对齐由对拍门禁证明，而不是靠共享常量文件（共享会让对拍退化为同一份代码自证）。
- 门禁清单按 §2.7 三处同源同步：`AGENTS.md`（§1 清单 + §2.1 表）、`README.md`「质量门禁与验证」、
  `.github/workflows/ci.yml`（任务 + `-PautoMergeShadowParity.requireArtifact=true`）。

---

## 5. 授权边界（不接生产）

- 生产链 `AutoMergeGate.kt` → `AutoMergeRiskClassifier.classify` 一行未删、未接、未下线；
  `classifyWithPluginShadow` 目前没有生产调用方，只被两个测试类调用。
- 开 `TENON_AUTOMERGE_SHADOW_TAKEOVER=true` 也只是让两侧都跑并对账，返回值永远是原判定，
  不改变任何合流行为。
- 宿主若要真实接管，需显式注册 decider 并做人工灰度，那是授权边界外的另一次改动。

---

## 6. 诚实边界（这不是通过就切换）

1. **这是影子验证、不接生产**：见 §5；原路径保持生产唯一判定来源。
2. **真机未验**：证据来自 JVM 真跑 + 真 python 插件进程 + 回环 HTTP，未在真机双跑，
   也未接桌面/移动 UI 的自动合流表现。
3. **子集边界**：22 条代表性输入不是穷尽；未覆盖 Unicode 换行变体、路径大小写混排组合、
   超长 diff 的字节上限行为、以及历史遗留的特殊路径写法（这些仍由 `AutoMergeRiskClassifier`
   原有生产语义负责，本轮不扩判据）。
4. **分歧形态只验一条真插件路径**：真插件反向注入只覆盖 `flip-verdict` 一种；gate 的 8 条注入
   是快照级 mutated，不等于穷尽所有线上分歧。随机差分/长时间双跑未做。
5. **不是正式切换**：任何「让插件 verdict 成为生产 verdict」的改动都必须经人工评审、
   真机双跑、明确灰度后再决定。
