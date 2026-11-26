# P3-E2E 真编排体 QuestRunner 经 port-invoke 双向桥跑通生命周期 · 真跑证据

> 工作树 `refactor/ra-orch`（起点 HEAD `d375a00a`，复用 ra-orch；未新建 worktree、未动 main、
> 未合并、未开生产开关、未下线原路径）。任务：让**真的有状态编排体** QuestRunner 经
> port-invoke 双向桥跑通 Quest 生命周期，且默认关、零生产代码改动。

---

## 1. 与 P2 trace 影子的本质区别（不是 replay）

| | P2 `QuestLifecycleShadowPluginGatewayTest` | 本次 P3-E2E |
|---|---|---|
| 谁在跑 | 宿主用**注入假端口**跑真 QuestRunner，插件只按 prompt 里的脚本**重放**四段 trace | **真 QuestRunner 实例**在宿主侧跑；三个 suspend 端口被换成桥接实现，编排逻辑逐字不变 |
| 端口结果来源 | 预造，直接塞进端口闭包 | 宿主 test-double handler 经 **HTTP 真往返**产出：插件侧发 `POST /v1/plugin/port-invoke` → 宿主路由 → 插件 token 鉴权 → `PortInvokeProtocol.parse` → `PluginPortRegistry.invoke` → handler → 响应 → 反序列化回 `CliTaskRun`/`Boolean` → 编排体继续 |
| 证明什么 | 「行为轨迹可被进程外 oracle 复现」 | 「编排体的端口调用真的走了一遍双向桥，且编排输出不变」 |

影子对拍**不等于**功能接管；本次也不等于——见 §6 诚实边界。本步证明的是更窄但更硬的一点：
**桥本身是通的，且真编排体能在桥上跑完一条完整生命周期**。

---

## 2. 交付物（逐接入点，全部 test 源集）

| 文件 | 作用 |
|---|---|
| `orchestration/src/test/.../QuestPortBridge.kt`（新） | 桥接适配器：`QuestPortBridge` Kotlin port-invoke client（与零依赖 Python SDK 投影同一份语言无关协议，字段集/错误码/超时上限从 `plugin-port-invoke-spec.json` 运行时读，不另立枚举）；`CliTaskRunJson` 可逆映射；`registerQuestBridgePorts` 把三个 test-only 端口装入宿主注册表；`BridgeClock` 注入式单调时钟 |
| `orchestration/src/test/.../QuestLifecycleBridgeProbe.kt`（新） | 驱动真 QuestRunner 经桥端口跑生命周期，按影子同口径归一化并记录四段 trace；同时记录客户端 `BridgeCall`、宿主 `HostPortInvocation`、已注册端口集 |
| `orchestration/src/test/.../QuestOnPortInvokeBridgeTest.kt`（新） | 10 条真跑测试：正向 3 条 + 五场景对拍 1 条 + 反向 6 条（含协议错误码逐条断言） |

**生产代码零改动**：`git status` 只有上述三个 test 文件为未跟踪新增；`QuestRunner.kt` /
`DesktopExtension` / `PluginPortRegistry.kt` / `ControlPlanePortInvokeRoutes.kt` 一行未改。

---

## 3. 非 JSON 端口经 JSON 桥的可逆映射（承重设计）

port-invoke 的 `args` / `result` 都是 JSON 对象，而 QuestRunner 端口签名含 `java.io.File` 与
领域类型 `CliTaskRun`。映射逐项如下（测试装配专用，kotlinx.serialization 单一映射）：

| 端口 | 入参 JSON args | 结果 JSON result | 可逆性判据 |
|---|---|---|---|
| `runTask(questId, worktreeDir: File, prompt, agentKey)` | `{questId, worktreeDir: <absolutePath>, prompt, agentKey}` | `{ok, patchPath, summary, error}`（null 写 `JsonNull`） | `File → absolutePath → File`；宿主 test-double 端口据此在**真 worktree** 写产物，主仓 ff-only 合流后出现该文件 = 路径语义未丢 |
| `runGateChecks(worktreeDir: File)` | `{worktreeDir: <absolutePath>, result}` | `{result: Boolean}` | 布尔经 `JsonPrimitive` 原样往返 |
| `autoMergeDecider(worktreeDir, patchPath?, summary?)` | `{worktreeDir, patchPath, summary, result}` | `{result: Boolean}` | 可空字符串：`null → JsonNull → null`，非 null 原样 |

**踩过的坑（已修）**：`JsonNull` 是 `JsonPrimitive` 的子类型，`.content` 是**字符串** `"null"`。
初版脚本读取用 `run["error"]?.jsonPrimitive?.content`，把 fixture 的 `error: null` 变成了字符串
`"null"`，导致 `CliTaskRun` 往返后 trace 段 `"error":"null"` ≠ 直注 `"error":null`，测试真红。
修法：显式 `if (value is JsonNull) null else value.jsonPrimitive.content`。这正是「JSON 往返保语义」
必须真跑而不能靠类型直觉的理由。

**野响应 fail-closed**：宿主返回 `{"ok":"NOT_A_BOOLEAN","summary":42}` 时，
`Json.decodeFromJsonElement<CliTaskRunJson>` 抛异常 → 归一成 `PortBridgeException(BAD_REQUEST)` →
QuestRunner catch(Throwable) → FAILED（见 §5）。

---

## 4. 四段 trace 对拍读数（真跑）

桥测试与两个 oracle 对拍：① `tools/quest-shadow-parity-cases.json` 独立 fixture；
② `QuestLifecycleShadowProbe.hostTrace`（既有直注假端口跑真 QuestRunner 的影子 trace）。

`normal-merge` 桥 trace 原样读数（测试 stdout）：

```json
{
  "notices": [
    {"status":"RUNNING","rev":0,"clientToken":"tok-normal","convId":"assistant","questId":"<QUEST_ID>"},
    {"status":"COMPLETED","rev":2,"clientToken":"tok-normal","convId":"assistant","questId":"<QUEST_ID>"}
  ],
  "ports": [
    {"name":"runTask","args":{"questId":"<QUEST_ID>","prompt":"add quest.txt","agentKey":"dsh","ok":true,"summary":"did the job","error":null}},
    {"name":"gate","args":{"result":true}},
    {"name":"merge","args":{"result":"success"}}
  ],
  "ledger": [{"status":"RUNNING","op":"INSERT"},{"status":"DELETED","op":"DELETE"}],
  "terminal": {"kind":"Started","terminalStatus":"COMPLETED"}
}
```

桥调用序列（证明端口真的过线，不是同一个闭包直接返回）：

```
[P3E2E][bridge]  calls=[qbridge-1:questRunTaskStub, qbridge-2:questGateStub]
[P3E2E][host]    invocations=[questRunTaskStub, questGateStub]
```

- 客户端 callId 唯一、带 `qbridge-` 前缀；宿主注册表记录的端口集与客户端一致；
  `callId` 在响应里被严格校验（幂等/取消关联）。
- 已注册端口只含 `ping/echo/sum/questRunTaskStub/questGateStub/questAutoMergeStub`；
  断言 `runTask` / `ffOnlyMerge` **不在**其中。

五场景逐条对拍（`allShadowScenariosProduceIdenticalFourSegmentTracesThroughTheBridge`）：

```
normal-merge          (normal-merge)         四段 agree with direct-port trace
gate-failure          (gate-failure)         四段 agree with direct-port trace
automerged-rejected   (automerged-rejected)  四段 agree with direct-port trace
auth-wait             (auth-wait)            四段 agree with direct-port trace
cancel-after-confirm  (cancel-after-confirm) 四段 agree with direct-port trace
```

**同一编排逻辑，只是端口走桥**：`notices/ports/ledger/terminal` 四段逐字节等于直注假端口的影子 trace，
也等于独立 oracle fixture。合流没有可注入端口，沿用影子口径从 rev2 通知观察其语义结果。

---

## 5. 反向注入：逐条红 + 与直注假端口对照

每条都断言：失败端口**真的经桥调用**（`bridgeCalls` 里有它）→ QuestRunner fail-closed
（`terminalStatus=FAILED`、`FAILED` 通知、无 `merge` port）→ 与直注一个抛同类异常的假端口的
终态与通知序列**逐字一致**。

| 反向注入 | 触发方式 | 读数 |
|---|---|---|
| runTask 执行失败 | handler 抛 `PortExecutionException` | terminal=FAILED, notices=[RUNNING, FAILED] |
| runTask 超时 | `BridgeClock.jumpMs=6000` > 请求 `timeoutMs=5000`，注册表确定性报 TIMEOUT（**不靠固定 delay**） | terminal=FAILED, notices=[RUNNING, FAILED] |
| runTask 野响应 | handler 返回错误类型 JSON，`CliTaskRunJson` 解码失败 | terminal=FAILED, notices=[RUNNING, FAILED] |
| 未声明端口 | 端口名改 `questNotDeclaredPort`，注册表 `PORT_NOT_DECLARED` | terminal=FAILED, notices=[RUNNING, FAILED] |
| gate 执行失败 | gate handler 抛异常 | terminal=FAILED, notices=[RUNNING, FAILED] |
| autoMergeDecider 执行失败 | decider handler 抛异常（场景 `automerged-rejected`，该端口才会被调用） | terminal=FAILED, notices=[RUNNING, FAILED] |

协议层错误码也真的过桥（`specErrorCodesCrossTheBridgeUnchanged`）：野端口 → `PORT_NOT_DECLARED`、
超预算 → `TIMEOUT`、handler 抛错 → `PORT_EXECUTION_FAILED`，逐条断言 `PortBridgeException.code`。

**反向验证（证明测试不是假绿）**：把桥客户端 token 临时改成错误值 →
`normalMergeRunsRealQuestRunnerAcrossTheBridgeAndMatchesFixture` 立刻变红（UNAUTHORIZED 使端口全失败），
恢复正确 token 后立即绿。这说明「真走了宿主鉴权路由」是被测试钉住的，不是自证。

---

## 6. 诚实边界（如实）

- **测试装配**：桥适配器、host test-double 端口、探针全在 `orchestration/src/test`；生产装配
  不可能引用它们，也没有任何默认开关可打开。
- **生产端口未注册**：注册表只装 `ping/echo/sum` + 三个 test-only `quest*Stub`；
  `runTask/runGateChecks/autoMergeDecider` 与四个高危写端口（`ffOnlyMerge` 等）一律不注册。
- **不下线原路径**：原 QuestRunner 直注端口路径与 P2 影子全部保留，一条用例未删、断言未放宽、
  基线未刷。
- **非真机 / 非进程外插件**：测试中「插件侧」与宿主同进程同文件系统；host test-double 端口
  经路径字符串在真 worktree 写产物。它证明协议往返与编排语义，不证明跨进程/跨机器可靠性。
- **不是编排外移完成**：P2-A spike 的五个 blocker（反向端口往返之外的状态恢复、取消链、
  主仓 ff-only 写、dedup 双权威）不因本步消失。开生产开关/切生产端口需人工决策。
- **编排体端口集的事实来源**：本次使用的是任务给定的三个 suspend 端口 + `onNotice`；
  合流阶段无独立可注入端口，trace 里的 `merge` 段是经 rev2 通知观察的语义结果，不是新端口。

---

## 7. 真跑与门禁读数

- `./gradlew :orchestration:test`：**680 tests, 0 failures/errors, 1 skipped**（含本步 10 条）。
- `./gradlew :agentNode:test`：846 tests, **1 failure** =
  `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（既有**环境依赖**用例：
  它假设机器没装 `agy`，而本机 `$HOME/.local/bin/agy` 已装且 `agy models` 返回 AUTHENTICATED，
  故期望 UNKNOWN 实际 AUTHENTICATED）。该用例与本步无关；本步 `git status` 仅三个
  orchestration test 文件，不触碰 agentNode 任何源码。
- 门禁（全绿）：`:cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate
  :pluginPortInvokeGate :questShadowParityGate`；`python3 tools/unused-imports.py --check` OK。
  反向自检（`:pluginPortInvokeGateSelfTest` 等）属既有门禁，本步未改其量具。
- 未完成真机验证（⌘ 见 §6），故本证据只覆盖测试装配。

---

## 8. 可复用方法（已补 skill）

`非 JSON 端口经 JSON 桥`的方法已写入 skill `plugin-host-bidirectional-bridge` 的
`references/non-json-ports-over-json-bridge.md`：File↔绝对路径、领域对象↔`@Serializable` data class、
`JsonNull` 显式判空、野响应解码 fail-closed、注入式单调时钟做超时（不靠 sleep）、客户端 callId↔响应
严格校验，以及「反向 token 变红」验证法。
