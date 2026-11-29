# brain 引擎真跑 typed Intent 连线 spike · 2026-11-22

> worktree `refactor/ra-orch` @ `f47b641a`（复用上一轮地基，未新建 worktree）。
> 任务：把静态 `brain-contract-spec.json` 与能跑的进程外插件连起来 —— 真插件按 spec
> 输出 typed Intent，经现有 ExternalPluginDriver 的 NDJSON 通道落宿主台账，再由
> 契约 gate 真校验。**零平台生产改动**：只新增一个 `examples/plugins` 示例、一个
> `agentNode` 测试、扩展 gate 工具；未动 orchestration / 桌面 / 移动 / QuickJS /
> 协议 Rust 迁移。

---

## 1. 连线形状（真实通路）

```
测试(插件 spawner 注入) → PluginHost 拉起真 python 进程
   → /v1/plugin/task(prompt=WorkRequest JSON) → 生产 ExternalPluginDriver
   → POST /task/execute (NDJSON 事件行)
        thought/token  ← 假 CLI 输出 + 心跳（复用第二步基建）
        card{ brain-intent-envelope } × 2  ← UpdateCardIntent + CompleteIntent
        finished
   → DriverEvent.Card → 宿主会话台账（card body 原样 JSON）
   → brain-contract-gate --check-intents <台账 card bodies>  ← 用 spec 校验
```

`ExternalPluginDriver.parseEventLine` 不需要认识 `intent` 类型：`card` 通道本来就是
宿主唯一的 JSON 原样透传口（设计 §9「卡片从消息 payload 投影」）。信封作为 `card`
的载荷过线并原样落账，gate 校验的是**过了宿主通道之后**的那份字节，不是插件内存里的
草稿。这是本 spike 的接缝边界（见 §5）。

**单一源落实**：

- 引擎启动时从 `brain-contract-spec.json` 读 `hostContractVersion`、`WorkRequest` 字段集、
  意图字段集、幂等键五成分与 hash 名；`brain-manifest.json` 的版本是 `ref:` 指针，
  不是第二份字面量。改成字面量错版本 → 启动期 `REFUSING TO INSTALL`（退出 3、不注册）。
- 构造意图时遍历 spec 给出的字段名，从 per-field producer 取值；spec 新增无 producer 的
  字段就 fail-closed，不发明值。
- gate 的字段集 / 版本 / 幂等成分同样全部从 spec 读；`--check` 与 `--check-intents`
  与 `--self-test` 共用同一份 `validate()` 家族。

## 2. 真实读数（命令 → 结果）

| 命令 | 结果 |
|---|---|
| `python3 tools/brain-contract-gate.py --check --root .` | 退出 0：`hostContractVersion=1、2 类请求 / 5 类意图 / 5 个 HostAPI / 4 个 manifest 字段 / 5 个幂等键成分；typed 文档字段集逐项一致` |
| `python3 tools/brain-contract-gate.py --self-test` | 退出 0：`38/38 条坏注入逐条判红，4 条良性输入放行（总计 42 条检查）`（原 26 条 spec/doc 注入全保留，新增 12 条插件输出注入 + 2 条良性输出） |
| `./gradlew :agentNode:test --tests '*BrainContractEngineSpikeTest'` | `BUILD SUCCESSFUL`，6/6 通过 |
| `./gradlew :agentNode:test --tests 'plugins.*' --tests 'ExternalPluginDriverTest' ...` | `BUILD SUCCESSFUL`，**127 tests / 0 failed / 0 skipped** |
| 门禁全集（AGENTS §1 除 `jlinkModulesGate`） | `BUILD SUCCESSFUL in 1m 27s`，**40 actionable tasks: 40 executed**（含两道 brainContract 门） |
| `python3 tools/unused-imports.py --check` / `check-design-palette.py --css-vars` | 均 OK |
| `git status --short` | 仅 `M tools/brain-contract-gate.py` + 新增测试类 + 新增 `examples/plugins/brain-contract-engine/`；**无生产 Kotlin 改动** |
| 磁盘 | `df -h <仓库所在卷>` 前后均 4.4Gi 可用（未建 crate 下 target，cargo 目标走 `/tmp` 下的共享 target） |

### 插件输出的 Intent 样本（真实运行，台账 card body 原样）

`WorkRequest = {"workItemId":"wi-42","conversationId":"conv-7","topic":"brain/task","payload":{"task":"explain the brain contract"},"rev":3,"leaseToken":"lease-abc"}`，
假 CLI 注入 → 事件游标 1..6：`thought.delta / token.delta / token.delta / card / card / finished`。
两张卡（gate 逐条校验通过）：

```json
{"schema":"brain-intent-envelope","hostContractVersion":1,
 "request":{"workItemId":"wi-42","conversationId":"conv-7","topic":"brain/task",
            "payload":{"task":"explain the brain contract"},"rev":3,"leaseToken":"lease-abc"},
 "intent":{"intentType":"UpdateCardIntent","cardId":"card-wi-42","rev":3,
           "patch":{"progress":{"streamedChars":73,"summary":"LLM-FAKE-THINK::b0743e4aa9\nLLM-FAKE-ANSWER::b0743e4aa9::analysis-complete"}}},
 "target":"card-wi-42",
 "idempotencyKey":"b5c757d2e6e9b56c5a3d380f3b47014010b09e3668b210ffe10c087f91dd9663"}
```

```json
{"schema":"brain-intent-envelope","hostContractVersion":1,
 "request":{ ...同一 WorkRequest... },
 "intent":{"intentType":"CompleteIntent","workItemId":"wi-42","verdict":"done",
           "evidence":"LLM-FAKE-THINK::b0743e4aa9\nLLM-FAKE-ANSWER::b0743e4aa9::analysis-complete"},
 "target":"done",
 "idempotencyKey":"22a77fa3e910a150effe7ffd1d407c2ddbe921a65bcbe6216bea0e2d028a89ff"}
```

`token.delta` 只见 `LLM-FAKE-` 标记、不含 WorkRequest 回声 —— 证明 CLI 真跨进程跑了。
台账 card body 与派单响应里的 card body **逐字节相等**（测试断言 `assertEquals(cards, ledgerCards)`）。

## 3. 反向验证（每条都必须被 gate 拒，恢复绿）

`TENON_BRAIN_FAULT` 让插件**故意**产出坏信封；gate 是防线，不是插件自我检查：

| 注入 | gate 退出码 | 真实拒因（摘录） |
|---|---|---|
| `wild-intent` | 1 | `野 Intent 类型 'BogusIntent' 不在 spec 的意图联合里` |
| `missing-field` | 1 | `UpdateCardIntent 字段集不一致：缺 ['patch'] / 多 []` |
| `version-mismatch` | 1 | `hostContractVersion 不匹配：信封 100 / spec 1（MISMATCH_REJECT_INSTALL，fail-closed 拒装）` |
| `idem-missing-component` | 1 | `幂等键成分漏项：['target']（五成分缺一不可）` |

另有 manifest 握手注入：把 `brain-manifest.json` 的 spec 引用改成字面量 `99` → 插件
在启动期打印 `REFUSING TO INSTALL: hostContractVersion mismatch: manifest=99 spec=1` 并
退出 3，不注册（派单 404，未被接单）。量具自身 `--self-test` 的 38 条注入覆盖同一批
坏形态 + 多字段 / 坏 JSON / 空输出 / schema 不符，逐条判红。恢复默认环境后 6/6 全绿。

## 4. 反向验证的纪律

- 没有放宽任何断言、没刷基线、没删用例：`tools/brain-contract-gate.py` 的原有 26 条
  spec/doc 注入全部保留，只是新增了输出校验的注入与两个正向钉子。
- 没新增硬编码中文到生产源码：插件 `main.py` 全英文消息；gate 工具在 `tools/`（既有
  中文护栏口径），`cjkLiteralGate` 已跑绿；测试断言消息中文不受该门禁约束。
- 没写死个人路径：`TENON_BRAIN_SPEC` / `TENON_BRAIN_ROOT` 由测试从仓库根注入，插件
  自身也只向上遍历找 spec；假 CLI 路径由测试按临时目录拼出。

## 5. 诚实边界（没验到 ≠ 通过）

- **仍是单兵单轮**：一个 WorkRequest → 一次假 CLI 调用 → 两条 Intent。没有多轮规划、
  没有任务图、没有真正的责任链执行体；`orchestration` 生产代码一行没动。
- **宿主窄接缝未做**：宿主驱动只把信封当 `card` 透传 + 落账，**不解析 Intent 类型、
  不执行意图、不调 HostAPI（readWorkItems / updateCard / audit 等）、不做幂等去重**。
  gate 是在测试里对台账字节做事后校验，不是宿主运行期的执行门禁。把 `card` 当载体是
  现有 NDJSON 通道的原样透传用法，不是宿主已经理解 typed Intent。
- **Shadow 对账未做**：没有把引擎决策与宿主执行结果做双轨对账，也没有双引擎切换 /
  lease 超时 requeue 的运行期断言。
- **`target` 仍是插件本地选择**：spec 明写逐意图映射是开放问题；插件用
  `UpdateCardIntent→cardId` / `CompleteIntent→verdict`，gate 只校验成分存在与五成分
  公式可复现，不替 spec 发明规则。
- **manifest 版本拒装只发生在插件侧**：生产 `PluginManifest` 还没有 brain 契约握手字段
  （本任务禁止动生产代码），所以「版本不匹配拒装」由插件启动期 fail-closed 体现，宿主
  台账侧只看到「未注册」；真正的宿主拒装门禁属于后续宿主窄接缝工作。
- **CI 用假 CLI，零环境依赖**：真实 LLM CLI 没跑；`TENON_LLM_COMMAND` 走与真 CLI 完全
  相同的 argv 模板路径，但本 spike 的证据只对假 CLI 成立。
- **真机未验**：没有桌面 / 手机实机跑过这个示例插件；端口、托盘、移动后台均不在范围。
- **环境噪声（与本次改动无关）**：全量 `:agentNode:test` 800 条里有 1 条
  `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` 红 —— 该用例
  假定机器上没有 `agy`，本机 `which agy` 命中用户本地 bin 目录里已安装的 `agy`，探针因此
  返回 `AUTHENTICATED` 而非 `UNKNOWN`。单独重跑同样红，与本次新增文件无依赖；未改该
  用例，也未刷断言。其余 799 条通过、1 条 skip。
- `jlinkModulesGate` 未纳入本次门禁全集（与地基 spike 同样的本机磁盘边界：`jpackage`
  需要额外空间）；不冒称通过，也未清理任何构建产物。
