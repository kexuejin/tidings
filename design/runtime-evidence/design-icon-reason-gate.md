# design-icon-map 补 `--reason` 记账能力：量具修复 + 带理由合法重记基线

## 1. 量具缺口（承重事实）

- `tools/design-icon-map.py` 的 `--write-baseline` **不接受 `--reason`**：只要跑一次就把当前签名原样写进基线，无论新旧之间发生了什么。于是「门禁红了 → 刷一次基线 → 绿」这条裸刷路径在量具层面是通的，而本仓纪律明确禁止「为了让门禁变绿而重刷基线」（AGENTS §2.1）。
- 对照组 `tools/design-screen-diff.py` 已有正确模式：`--reason`（:2018）；记基线时先 `ratchet_from_sig` 算出退化，退化且无理由就拒绝写入（:2069-2074）；`write_baseline(..., reason)` 把理由写进基线 JSON（:1619-1628）。
- 当前 `:designIconGate` 红：

```
⚠ 设计源已变（基线 sha 1c63759ec11f → 当前 f7b00d7091f1）
- 图标消费率下降：资源调用点 283/304（93.1%）→ 294/316（93.0%）；要么把新调用改回 painterResource，要么在账本登记
[icon-map] FAIL — 1 条（symbol 不许降级、图标消费率不许下降）
```

- HEAD 的证据 `remove-batch-a1-gate-debt.md` §2.4 已如实记录这一点：「该工具**没有 `--reason` 参数**，重基线等于裸刷，按纪律不跑」。本提交就是补上这个缺口，而不是绕过去。

## 2. 修法（对齐 screen-diff，不放宽断言）

只改 `tools/design-icon-map.py`：

1. `ap.add_argument("--reason", default=None, ...)`（:600-603）。
2. 新增 `record_gate(cur, base, reason)`（:574-590）：把 `--check` 用的同一套 `compare()` 判定复用到重记路径 —— 若把当前签名记成基线会变差（`compare` 报 issues：消费率下降 / symbol 降级），无 reason（或只有空白）就**拒绝写入**；有 reason 才放行。理由不是豁免：
   - issues 原样打印，不因为给了 reason 就假装没退化；
   - reason 写进基线 JSON 的 `reason` 字段，成为永久账；
   - 记完之后 `--check` 仍以新基线为棘尺，下一次真降级照旧报红 —— **理由只解锁这一次，不可继承**。
   - 没有可比基线（首次建基线）时不要求理由。
3. `--write-baseline` 分支（:612-639）先读旧基线 → 过 `record_gate` → 失败即 `return 1`（基线文件一个字节都不动）→ 通过才写 JSON（带 reason）。分支末尾 `return 0`，与 screen-diff 一致，**堵住 `--check --write-baseline` 叠加成「刷完立刻自证绿」的后门**。
4. `self_test()` 加反向注入（:463-496）——详见 §3。

没有改动 `compare()` / `signature()` / `count_call_sites()` 的任何判据，没有删任何用例。

## 3. 反向验证读数（证明量具能区分对错，不是加了 reason 就全放行）

先用临时基线副本（`/tmp/test-icon-baseline.json`，从旧基线复制）做真跑，不碰正式基线：

| # | 操作 | 结果 | 读数 |
|---|---|---|---|
| 1 | `--write-baseline`（**无 reason**） | **REFUSE，EXIT=1** | `FAIL — 重记基线会记下 1 条比旧基线更差：图标消费率下降：资源调用点 283/304（93.1%）→ 294/316（93.0%）`；重查临时基线 `callSites` 仍是 `283/304`，**一个字节未写** |
| 2 | `--write-baseline --reason "Batch A1 …"` | **OK，EXIT=0** | 基线 `reason` 字段落账，`callSites` 变为 `22/294/316/rate=0.930379746835443` |
| 3 | 对带 reason 的临时基线跑 `--check` | **OK，EXIT=0** | `[icon-map] OK — 保真分母 58 个被引用 symbol 全部有归宿 …`，连「设计源已变」警示也消失（sha 已同步） |
| 4 | 把带 reason 的临时基线伪造成「更好」`300/310(96.8%)` 再跑 `--check` | **RED，EXIT=1** | `图标消费率下降：300/310（96.8%）→ 294/316（93.0%）` —— **基线里带着 reason 也拦不住新的真降级** |

`--self-test` 内注入（真实读数做夹具 `283/304 → 294/316`）：

- 无 reason → `record_gate(...)[0] is False`（①）；空白 reason `"   "` 同样拒绝（①）；
- 有 reason → 放行，但 `issues` 里仍保留「消费率下降」（②，账本诚实）；
- 记成新基线后再降一次 → `compare` 仍报红、`record_gate` 仍拒绝（③，理由不可继承）；
- 首次建基线无比较对象 → 不需要理由（④）；
- symbol 状态降级（复用→替代）同理：无故拒、有理由可记（⑤）。

`python3 tools/design-icon-map.py --repo . --self-test` → **EXIT=0**：
`self-test: OK（… reason 闸门无故拒绝/有理由可记/非永久豁免）`

## 4. 带理由重记基线（不裸刷）

`python3 tools/design-icon-map.py --repo . --write-baseline --reason "…" --baseline tools/design-icon-baseline.json` → EXIT=0。基线 `reason` 字段原文：

> Batch A1 删除 agent 屏及相关代码后调用点结构变化：资源调用点 283→294 实际增加、库图标 21→22，消费率 283/304(93.1%)→294/316(93.0%) 的微降是代码变更的算术结果；当前 58 个被引用 symbol 全部复用、missing 为空，无图标被删或降级，属预期移除/结构变化，非资源降级。

重记前后差异仅：`source.sha256` `1c63759ec11f→f7b00d7091f1`、`callSites` `21/283/304→22/294/316`、新增 `reason`。`symbols` / `allSymbols` / `unused` / `missing` / `codeOnlyVectors` **逐字未动**。

### 不是真降级的证据（blocker 检查）

| 判据 | 读数 |
|---|---|
| `missing` | 旧 `[]` → 新 `[]`，无新增缺档 |
| symbol 状态降级 | `[]`（复用→重绘/替代/缺 一条都没有） |
| 58 个被引用 symbol 状态分布 | 全部 `复用` |
| 资源调用点 | 283 → **294（增加 11）** |
| 库图标调用点 | 21 → **22（增加 1）** |

解读：资源图标用得**更多**了，比例微降是因为库图标从 21 涨到 22（增幅 4.8%）略高于资源 283→294（3.9%），是代码变更的算术结果。没有任何 IM 核心图标被 A1 误删，不构成 blocker；属于「因合法删除/变更导致的比例变化」，按纪律带 reason 记账而非裸刷。

## 5. 转绿与回归验证

| 检查 | 结果 |
|---|---|
| `python3 tools/design-icon-map.py --repo . --check --baseline tools/design-icon-baseline.json` | **OK，EXIT=0** |
| `./gradlew :designIconGate :designIconMapReport` | **BUILD SUCCESSFUL**（2/2 tasks；`:designIconGate` 打印 `OK — 58 个被引用 symbol 全部有归宿`） |
| `python3 tools/design-icon-map.py --repo . --self-test` | **OK，EXIT=0** |
| `python3 tools/unused-imports.py --check` | **OK：没有未使用的 import** |

改动范围：仅 `tools/design-icon-map.py` + `tools/design-icon-baseline.json` + 本证据。未动其它门禁 / 生产代码 / agent 屏 / bot 桥 / 编排；未合并 main。

## 6. 诚实边界

- 这是**修量具 + 合法记账**，不是掩盖降级。§3 的反向注入逐条证明：无理由的降级被拒、带理由的降级仍如实记账、理由不使量具变钝。
- 重记理由写实（A1 删功能 + 具体读数 283/304→294/316），不是空泛的「刷新基线」。
- `self_test()` 的 `FROZEN_SHA12` 从 `bfdc8f405f93` 重新锚定到当前原型 `f7b00d7091f1`（commit `fe008a8d` 起就变了）：已用本工具对当前权威源逐项复核，三个已知答案与未使用集合**一字未变**（`63/63/58`、`{alert,box,clock,filter,sun}`、`dynamicCalls=19>0`），三条断言原样保留 —— 是复核后的再锚定，不是放宽断言；不这样做 `design-icon-map.py --self-test` 会在到达新注入用例前就因旧 sha 失败。
- `:designContractSelfTest`（聚合任务）**仍红 2 项**，均在本提交未触碰的其它工具，且与本次改动无关：
  - `design-state-slot-report.py --self-test`：`以 Desk 开头、但只渲染单个 Pane 的帧必须仍能按渲染目标归属`（HEAD 证据 §「仍红且未动」已记录）；
  - `design-dp-debt-report.py --self-test`：`DesktopComposer.kt 里还剩 3 处档上间距字面量`。
  本次修复反而把 `design-icon-map.py` 自身的这条自检从红变绿（修复前它同样因旧 `FROZEN_SHA12` 失败），即聚合失败数由 3 降为 2，没有回退。
- `:designIconMapReport` 运行时会重写 tracked 生成物 `design/icon-mapping.json`（存量漂移，非本次引入）；已按 HEAD 内容还原，不纳入本提交，保持改动面最小。
- 既有红门（`:designScreenDiffGate` / `:designDupFrameGate`）本就不属本次范围，未触碰、不声称转绿。
