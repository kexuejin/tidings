# Bot 化第二步 · 真 LLM driver 进程外插件单轮 spike

- 日期：2026-11-22
- 工作树：`refactor/ra-orch` @ `f47b641a`（第一步「统一 manifest schema」之后）
- 结论：**证实**——真 LLM 能在这个插件宿主里跑通一个完整单轮；不是 echo 回声桩的推论。
  插件是**真 python 子进程**，由生产 `PluginHost` 用真实 ProcessBuilder 拉起，派单走生产
  `ControlPlanePluginGateway` 的唯一入口 `/v1/plugin/task`，事件经生产 `ExternalPluginDriver`
  逐行解析后落台账。**平台生产代码零改动**（只新增插件样例、新增测试、给 `:agentNode:test`
  加了一行 opt-in 系统属性转发）。

## 1. 被测物与两路 LLM

| 项 | 位置 |
|---|---|
| 真 LLM driver 插件 | `examples/plugins/llm-task-plugin/{manifest.json,main.py,README.md}` |
| CI 假 LLM CLI | `examples/plugins/llm-task-plugin/fake-llm-cli.py` |
| 单轮 spike 测试 | `agentNode/src/test/kotlin/com/kapp/tenon/agent/plugins/LlmDriverPluginSpikeTest.kt` |

插件把 prompt 交给环境变量 `TENON_LLM_COMMAND` 指定的**外部命令**（shlex argv 模板，
`${prompt}` 占位符），把该命令的 stdout 当 LLM 输出流式回传。假 CLI 与真 CLI 走的是
**同一条 argv 模板调用路径**，区别只有命令字符串本身。假 CLI 输出的是 prompt 哈希派生的
标记（`LLM-FAKE-*`，从不回显 prompt 原文），所以「token 里出现标记、且不含 prompt」是可判定的
非回声证据。

## 2. 假 LLM CLI 路径 · 单轮时序与真实读数

宿主先用 `PluginHost.start()` 拉起插件 python 进程，插件带 token 自报家门（注册回执
`status=online`，`agentSenderIds` 三条前缀形如 `agent:<host-nodeId>:llm-driver`）。
派单请求：`POST /v1/plugin/task {"pluginId":"llm-task-plugin","prompt":"explain the spike contract"}`。

读回（光标 1..5 单调，原文摘录）：

```
cursor1 thought.delta  dispatching prompt to external LLM
cursor2 token.delta    LLM-FAKE-THINK::7f033d0423
cursor3 token.delta    LLM-FAKE-ANSWER::7f033d0423::analysis-complete
cursor4 card           {"type":"team-task-board",...,"cardId":"llm-card-llm-session-1-1","rev":1,...}
cursor5 finished       stop
```

- 派单回执 `status=finished`；会话 `llm-session-1` 进台账，`total=1`；
  `agentId=llm-driver`、`agentKind=llm-task-plugin`（身份来自注册清单，没有第二来源）。
- 卡片 JSON 在 `GET /v1/agent/sessions?sessionId=…` 的事件行里**逐字节原样落账**
  （测试断言派单回执的 card body 与台账 card body 完全相等）。
- 反回声断言：token body 含 `LLM-FAKE-` 标记，且不含 prompt 文本 `explain the spike contract`。

### 2.1 慢首 token 心跳（CI 可重复）

注入 `FAKE_LLM_DELAY_S=6`（假 CLI 在输出前睡 6 秒），同一条流读出光标 1..6：
`thought.delta`（派单）→ `thought.delta`（**waiting for LLM (liveness heartbeat)**）→
两个 token → card → finished。心跳由插件在等待外部命令时按 5 秒间隔发 thought 行，
逐行 flush，不需要改宿主；这条让「首 token 慢」不会撞上 `ExternalPluginDriver` 的
30s 单读预算（观测预算，不是断言）。

## 3. 反向注入 · fail-closed（都写台账、不假成功）

| 注入 | 读回 |
|---|---|
| 假 CLI 退出 3（`FAKE_LLM_FAIL=1`） | `status=error`；事件 `[thought.delta, error:"LLM call failed: LLM command exited 3: fake LLM deliberately failed", finished:error]`；**无 card**；台账 session `state=error`，error 行进账 |
| 插件吐坏 NDJSON（`TENON_LLM_FAULT=bad-ndjson`） | `status=error`；`error:"plugin event is not a JSON object: this line is deliberately not a JSON object"`；**无 card**；坏行进台账 |
| 空输出（离线手测 `FAKE_LLM_EMPTY=1`） | `error:"LLM command produced no output"` + `finished:error`，不产卡 |

三条都走真实的「插件进程 → NDJSON → 宿主解析 → 台账」链路，没有在测试里绕过驱动。

## 4. 热拔（真 kill python 进程）

1. 读宿主写的 `process.pid`，`ProcessHandle.destroyForcibly()` 杀插件；
2. 探测周期（100ms）后 `GET /v1/plugins` 翻 `offline`；
3. `GET /healthz` 与 `GET /v1/plugins` 全程 200——**主程序不崩**；
4. 离线派单回 `502 plugin-unreachable: … Connection refused`，不编 session 进台账；
5. 守护进程模式重注册（不注入 token，插件从旁置 0600 受控文件自读）：
   `GET /v1/plugins` 回 `total=1`、`status=online`——重注册是**替换**不是新增；
6. 再 kill 一次，再翻 `offline`，宿主仍 200。

## 5. 真 LLM 冒烟（本机 CLI 可用，已验到）

- 裸 CLI：`dsh headless "Reply with exactly LLM_SMOKE_OK and nothing else."` 真实输出含
  `dsh: reasoning:` 推理段与最终 `LLM_SMOKE_OK`（exit 0）——确实调用了 LLM，不是固定脚本。
- 全插件路径：`-Dtenon.llmDriver.realCli='dsh headless ${prompt}'` 让同一个插件改调真 CLI，
  派单回执原文摘录：

```
cursor1 thought.delta  dispatching prompt to external LLM
cursor2 token.delta    LLM_SMOKE_OK
cursor3 thought.delta  waiting for LLM (liveness heartbeat)
cursor4 card           {"cardId":"llm-card-llm-session-1-1",...,"summary":"LLM_SMOKE_OK",...}
cursor5 finished       stop
```

  `status=finished`；真实正文字节 `LLM_SMOKE_OK` 与 prompt 原文不同（是 LLM 按指令回答），
  且真实跑出了一个心跳行（慢首 token 机制在真 LLM 上也生效）。
- 不加 `-Dtenon.llmDriver.realCli` 的默认测试如实打印
  `[spike][real-llm] NOT VERIFIED`，**绝不拿假 CLI 冒充真 LLM**。
- 没有 API key / 个人路径写进插件或测试；命令模板从 env / opt-in 系统属性注入。

## 6. 测试与门禁读数

- `./gradlew :agentNode:test --tests 'com.kapp.tenon.agent.plugins.*'`：
  **13 个测试类 / 101 tests / 0 failures**（本 spike 类 6 个用例 + 既有插件守卫全绿）。
- **门禁全集（AGENTS.md §1 的 38 条）全绿**：`./gradlew … --continue` exit 0，
  `BUILD SUCCESSFUL in 2m 12s`；另 `tools/unused-imports.py --check`、
  `tools/check-design-palette.py --css-vars` 全绿。首轮跑到 `:jlinkModulesGate` 时
  jpackage 因 Kapp 卷只剩 ~640Mi 报 `No space left on device`（与本改动无关）；清掉该
  工作树 `desktopApp/build/compose` 的半成品产物（322M）后重跑全集全绿，随后再次清掉
  构建产物把卷恢复到 ~910Mi 可用。新增 `provider.driver=dsh` 是第一步统一 schema 的引用
  （值域来自 `driver-specs.json`），门禁认可的清单 Kotlin 注册也认可
  （`PluginManifestFixtureGuardTest` 绿）。
- **全量 `:agentNode:test` 有 1 条与本 spike 无关的红**：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`
  期望「裸名 `agy` 启动失败 ⇒ UNKNOWN」，但这台机器 PATH 上真有 `agy` 可执行文件，探针拿到
  AUTHENTICATED。该测试与改动文件无交集，属既有环境依赖失败；按纪律**不放宽断言、不修改它**。

## 7. 诚实边界（这不是完整大脑）

- 这是**单轮**验证：一条 prompt → 一次外部 LLM 调用 → 一张卡 → 完成。没有规划/拆解/多轮
  反思、责任链、自愈循环——super-agent 大脑仍需后续分阶段实现。
- **流式与台账**在这里只验了「一条会话、一条流、光标 1..N、卡片原样落账」；跨会话续跑、
  并发派单、卡片折叠/修订、台账重放仍是后续工作。
- **崩溃恢复**只验了「kill → offline → 重注册 online → 再 kill 不崩」；进程内未完成任务的
  接管、幂等键、receipt 归零属 orchestration 门禁管辖，本轮不碰。
- **真机未验**：读数来自工作台（JDK HttpServer 控制面 + 真 python 子进程 + 本机 dsh CLI），
  不是桌面 App 装机后的真机现场（M2 echo 真机证据见 `2026-10-29-m2-plugin-host-gateway-smoke.md`）。
- 真 CLI 的命令形状（codex `--json` / dsh `--json`）解析只做了「文本字段尽力提取」，
  不是完整 CLI 事件协议适配；不同 CLI 的结构化事件需要各自适配后再谈生产化。
