# 第三轮 review 批4·控制面 P1 修复证据（fix-control-plane-p1）

来源：`design/runtime-evidence/DEEP-REVIEW-2026-11-25C.md` §3「agentNode 控制面（agent-191）」P1-1/2/3/5/6。
工作树：复用 `refactor/ra-orch`，基线 `e64bd226`（与 main 同步）；不新建 worktree、不合并 main。
每件独立绿提交，逐项反向钉（把旧行为放回去，新测试变红再恢复）。

## 提交清单

| 子项 | commit | 一句话 |
|---|---|---|
| 1 hook 注入池 check-then-act | `fb36b0f0` | 拷贝与 clear 合成一次 synchronized，堵住 feed 消息静默丢失 |
| 2 port-invoke manifest 白名单 | `95fa1060` | 落地 `callerDeclaredPorts` 运行期接缝，身份来源不可得如实标注 |
| 3 port-invoke 超时与取消竞态 | `c84d153c` | 取消标志插入前/后都可见；超时语义如实标注 |
| 4 受控写 pluginId 从 args 读 | `d80de709` | 权威身份注入接缝 + 潜伏标注；不造身份 |
| 5 台账无界增长 | `0a29c49b` | 会话级游标有界、注入池空闲淘汰、锁固定条带、幂等账故意永久 |

---

## 1 · hook 注入池 check-then-act（已核实，真 bug）

**根因**：`ControlPlaneHookRoutes.kt` 的 `agentHookInject` 先在
`synchronized(hookInjectPool)` 内 `toList()` 拷贝、释放锁，再另起一个
`synchronized` 对同一 key `clear()`。`agentHookInjectFeed` 在两段之间 `add` 的消息
已经拿到 202（调用方以为投递成功），却被这次 clear 抹掉 —— 正是 AGENTS §3 那类
「发送侧一切正常、接收侧什么都没有」的并发版静默丢失。

**修法**：同一次 `synchronized(hookInjectPool)` 内取走并清空。晚到的 feed 只能发生在
锁交出之后，那条消息留在池里等下一次拉取，不可能被本次 clear 吃掉。

**反向读数**：
- `HookInjectAtomicityGuardTest.injectPullTakesAndClearsUnderOneLock`（源码守卫）：
  `agentHookInject` 区间内 `synchronized(hookInjectPool)` 恰好一次，且块内同时有拷贝与
  `clear()`。把两段式旧写法放回去 → **实测红**（断言「出现第二个同步块」），已恢复。
- `concurrentFeedAndPullNeverLoseAnAcknowledgedMessage`：4 线程 400 条 feed 与 pull 对撞，
  断言每条拿到 202 的消息都被取走一次（不丢不重）→ 绿。
- `AgentHookBridgeTest`（含 `injectPoolFeedsByWsAliasAndDrainsOnPull`）既有断言不回退。

---

## 2 · port-invoke 运行期 manifest 端口白名单（身份不可得，接缝已备）

**核实调用方身份来源（关键结论：拿不到）**：
- `PortInvokeProtocol` 从 `plugin-port-invoke-spec.json` 投影请求信封，字段封闭为
  `schemaVersion / callId / port / args / timeoutMs`，**没有 pluginId**。
- `pluginPortInvoke` 路由只过 `pluginTokenGate.matches(presented)`；`PluginTokenGate`
  是**一把共享的** TENON_PLUGIN_TOKEN（env 或数据目录 0600 文件），`matches` 只做
  常时比较，没有 token → plugin 的映射。Python SDK 也只发 `Authorization: Bearer <共享 token>`。
- 因此鉴权成功后宿主**无法知道调用方是哪个 plugin**，spec 要求的「调用方 manifest
  ports 未声明即 REJECT_FAIL_CLOSED」今天没有身份载体可判。构建期 `pluginPortInvokeGate`
  只校验 spec/文档，不替代运行期执行点。

**修法（按 lead 裁决的最小接缝）**：
- `PluginPortRegistry.invoke(request, callerDeclaredPorts: Set<String>? = null)`：非 null 时，
  未声明端口即便 handler 已注册也返回 `PORT_NOT_DECLARED`，绝不给执行机会。
- `ControlPlane.portCallerDeclaredPortsOf` 解析钩子：鉴权后由装配方解析调用方声明集并传入；
  默认 null = **接缝已备、身份未接**，不伪造一个身份源、不改请求信封契约、构建期门禁不动。

**反向读数**：
- `PortInvokeDeclaredPortsGuardTest.undeclaredButRegisteredPortIsRejectedWhenCallerPortsAreKnown`：
  显式传 `setOf("ping")` 调 `echo`（已注册未声明）→ `PORT_NOT_DECLARED`；传 `setOf("echo","ping")`
  或 null → 仍成功（证明不是「删掉端口蒙混」，既有测试不回退）。
- `hostRouteEnforcesCallerDeclaredPortsThroughTheSeam`：HTTP 路由层同一组正反注入 → 绿。
- `noIdentitySourceIsDeclaredInProductionWiring`：源码守卫钉住生产装配默认 null。
  把 `invoke` 的白名单执行点删掉 → 两条行为测试**实测红**，已恢复。
- `PortInvokeE2ETest` / `PortInvokeHostRouteTest` 全绿（echo/ping/sum、SelfTest 不受影响）。

**诚实边界 / 待人工口径**：per-plugin 身份（给共享 token 加身份，或把 pluginId 加进请求
信封）属于协议契约改动，本批未授权。身份来源接上之前，manifest 白名单是**潜伏**的：
接缝可用但不生效；不宣称已实现 fail-closed 的 per-caller 校验。

---

## 3 · port-invoke 超时与取消竞态（真竞态已修，超时是诚实限制）

**根因**：
- `cancel()` 写 `(inFlight[callId].cancelled, cancelledCallIds.add)` 两步；`invoke()` 原只在
  `putIfAbsent` **之前**查一次取消集。cancel 恰落在那次检查之后、`putIfAbsent` 之前时，
  在途表还没有条目、翻不到在途标志，取消只进了 set —— 本次调用照常执行掉。
- 超时：`elapsedMs > timeoutMs` 在同步 handler 返回后才算，handler 没有中断点。
- 幂等：在途条目完成后即移除，只在途幂等。

**修法**：
- `putIfAbsent` 之后**再查一次**取消集，命中则撤掉刚插入的在途条目并返回 `CANCELLED`；
  返回 Ok 前再查一次在途标志。取消在「插入前/后」都可见。
- 超时**如实**：KDoc 写明 handler 是同步 `(JsonObject)->JsonObject`、无中断点，事后判负守的
  是「超预算结果不当成功返回」，不是「到点掐断 handler」。真超时要改 suspend 契约/跨进程
  取消语义，属契约改动，本批不授权。
- 幂等最小正确解：在途唯一性 + spec `PLUGIN_GENERATED_UNIQUE`；完成后条目即移除，不做
  「已完成 callId 永久去重」（需另一张有界回执表 + 语义裁决）。

**反向读数**：
- `PortInvokeCancelRaceGuardTest.cancellationSignalIsCheckedBothBeforeAndAfterInsertion`
  （源码守卫）：两处 `cancelledCallIds.remove` + 插入后 `inFlight.remove` + 三处在途标志检查。
  去掉插入后那次检查 → **实测红**，已恢复。
- `preCancelledCallIsConsumedOnceThenCallIdReusable` / `cancelDuringHandlerStillWinsOverTheResult`
  / `synchronousHandlerOverBudgetFailsClosedWithoutPretendingTrueTimeout`：既有语义不回退，绿。
- `PortInvokeHostRouteTest` 的 `callIdIsRecordedInFlightAndCancellationReturnsCancelled` /
  `duplicateInFlightCallIdIsRejected` / `executionDeadlineExceededReturnsTimeoutFailClosed` 全绿。

---

## 4 · 受控写 pluginId 从 args 读（潜伏，按 lead 裁决不造身份）

**核实**：`HostEffectProxy` 的 KDoc 本已写明「宿主注册表是权威，绝不从 args 读调用方自己填的
scope」，但 `registerControlledWritePort` 的 handler 仍从 `args["pluginId"]` 读身份当
`writeScopeOf` 索引 —— 插件自报别人 id 即可借用其 scope。
与 item 2 同因：共享 token、信封无 pluginId，鉴权后拿不到真实身份。
**受控写端口目前只在 `HostEffectProxyTest` 装配，生产未挂** ⇒ 本项**潜伏**，不是已发生的漏洞。

**修法**：`registerControlledWritePort(proxy, callerPluginIdOf)` 接受宿主权威解析的真实
pluginId，handler 一律经它取身份再 `proxy.request`。默认从 args 读**仅为既有测试装配保留**，
KDoc 明写不是身份凭据、生产必须显式传入；绝不从 args 造身份当权威。

**反向读数**：
- `ControlledWriteCallerIdentityGuardTest.authoritativeIdentityOverridesSelfReportedPluginIdInArgs`：
  权威解析返回 `authoritative`、args 自报 `attacker` → 审计记 `authoritative` 且 `ALLOWED`
  （权限按真实身份的 scope 判）→ 绿。
- `argsFallbackDeniesWhenWhoamiCannotBeTrusted`：默认装配下 `ghost` 无写范围仍 `DENIED`。
- 源码守卫钉住入口必须经 `callerPluginIdOf`。把入口改回直读 args → 两条行为测试**实测红**，
  已恢复。`HostEffectProxyTest` 既有断言不回退。

**诚实边界 / 待人工口径**：同 item 2 —— per-plugin 身份是协议契约改动，本批未授权；
受控写未在生产挂接，标注潜伏即可，不冒充「已修好的防护」。

---

## 5 · 台账无界增长（逐项核实，取舍不同）

| 台账 | 核实 | 处理 |
|---|---|---|
| `pluginEventCursors` (:234) | 真无淘汰 | 写入点清「会话台账已无对应行」的孤儿游标 + 200 硬上限兜底 |
| `hookCardCursors` (:346) | 真无淘汰 | 同上；在途会话游标绝不动 |
| `hookInjectPool` 键 (:335) | 只在显式 SessionStop 清，崩溃永不发 stop | 30min 空闲 TTL + 200 键上限 |
| `hookWsAlias` (:343) | 同生命周期 | 按会话存在性清死别名（不按注入池成员清——别名指向会话而非消息） |
| `ChannelOrchestrator.locks` (:89) | 每新资源一把 Mutex、永不回收 | 改 64 条固定 Mutex 条带（O(1)，无「删在途锁」竞态） |
| `ChannelOrchestrator.handled` (:92) | 真无淘汰 | **故意永久保留，不淘汰**（见下） |

**为什么不一刀切加淘汰**：
- 游标：清掉**在途**会话的游标会让同会话下一张卡从 0 重数、就地覆盖已有事件 —— §3 的
  静默丢失。只清会话台账里已无对应行的孤儿键，200 上限只是兜底（会话台账自身也是 200）。
- 注入池：时刻与消息放同一个 `HookInjectBucket`（单一淘汰依据，仿
  `BotSessionRegistry.evictIfNeeded` 的 `updatedAt`）；「查空闲 → 删键」在**同一把锁内**，
  不再制造一次 check-then-act。
- 锁：照 `BotSessionRegistry.lockFor` 的教训，**不在途删锁对象** —— 正在等锁的协程拿旧锁、
  新来者拿新锁会让同一资源两把锁各自保护，互斥直接失效。固定条带无此问题；同帧撞同条带
  先去重再 lock，避免同一把 Mutex 锁两次。
- **handled 故意永久**：契约是「同 channelId 永远幂等」（RELIABLE 重传 / 队列重放可能迟到
  很久）。一旦清掉某个 id，迟到重投会被当新任务再跑一遍、写出两份产物。这是拿内存换语义的
  清醒取舍，不是漏了淘汰；KDoc 写明，源码守卫钉死 `handled` 无 `remove`。

**助手放置**：`ControlPlaneLedgerEviction.kt`（不声明路由私有状态，状态仍在装配文件），因
`ControlPlane.kt` 已 774 行、逼近 800 行硬门禁；实测所有 `ControlPlane*.kt` < 800。

**反向读数**：
- `ControlPlaneLedgerEvictionGuardTest`：注入合成时刻断言空闲 TTL 边界与 200 上限；游标测试
  断言在途游标保留、孤儿清空；源码守卫钉死固定条带、`handled` 无 `remove`、三处写入点都接了
  淘汰助手。把空闲淘汰改 no-op → 两条行为测试**实测红**，已恢复。
- `ChannelOrchestratorTest` / `AgentHookBridgeTest` / `PluginDispatchTest` / 路由拆分门禁全绿。

---

## 验证读数（2026-11-25 实跑）

- **`:agentNode:test` 全量**：`BUILD SUCCESSFUL`，100 个 suite / **731 tests / 0 failures /
  0 errors / 1 skipped**（唯一 skip 是 `RealCliChainEvidenceTest`，因本机无 `ANTHROPIC_*`
  凭证按设计跳过，不是本批引入）。新增 5 组守卫测试全部在内。
- **门禁全集**（`./gradlew :cjkLiteralGate :constructionTraceGate :staleCommentRefGate
  :domainComposeFreeGate :commonJvmApiGate :envDependentTestGate :designSpecDrift
  :jlinkModulesGate :driverSpecDrift :driverSpecSelfTest :pluginManifestDriverRefGate
  :pluginManifestSelfTest :brainContractGate :brainContractGateSelfTest :botContractGate
  :botContractGateSelfTest :pluginPortInvokeGate :pluginPortInvokeGateSelfTest
  :pluginWriteScopeGate :pluginWriteScopeGateSelfTest :pluginAdapterGate
  :pluginAdapterGateSelfTest :receivePersistenceGate :wcagContrastGate
  :inputCompletenessGate :stageGateSelfTest :platformBoundaryGate
  :platformBoundaryGateSelfTest :topicWireGate :topicWireGateSelfTest :entitySpecParityGate
  :entitySpecSelfTest :orchestratorCutoverGate :orchestratorCutoverGateSelfTest --continue`）：
  `BUILD SUCCESSFUL`（75 tasks / 43 executed）。其中 `pluginPortInvokeGate` /
  `pluginPortInvokeGateSelfTest` / `platformBoundaryGate` / `platformBoundaryGateSelfTest`
  逐项绿；`orchestratorCutoverGate` 按设计 SKIP（守卫对象已消失，打印「这不是通过」）。
- **`tools/unused-imports.py --check`**：OK（无未使用 import）。
- **`tools/check-design-palette.py --css-vars`**：OK（原型与桌面 Web UI 变量/色值均通过）。
- **反向钉**：5 项各一条确定性守卫 + 行为测试，逐条完成「放旧 → 红 → 恢复 → 绿」：
  item1 两段式 → 源码守卫红；item2 删白名单执行点 → 两条行为测试红；item3 删插入后检查 →
  源码守卫红；item4 入口改回直读 args → 两条行为测试红；item5 空闲淘汰改 no-op → 两条
  行为测试红。均已恢复且复跑绿。
- **基线红（如实标注，非本批引入、未放宽）**：
  - `LuciolaNativeDirResolutionTest`（`:desktopApp:test`，本批未改该模块）：仓库里已有的
    结果文件显示 1 条失败——`desktopApp/build.gradle.kts` 的反向自检「拿掉 `project.rootDir.resolve(`
    后判据仍绿」；这是量具自身的历史基线红，与本次控制面改动无关。
  - `AgyAuthProbeTest`（真 CLI/auth 状态依赖本机）：本次全量在树上 **15/15 全绿**，未复现
    先前 review 标注的红；如实记录为「本机本轮绿，环境依赖仍是潜在基线红」，不据此改断言、
    不重刷基线。

## 诚实边界汇总

1. **身份来源不可得**：共享 TENON_PLUGIN_TOKEN 无 pluginId 映射，请求信封也无该字段。
   item 2/4 只交付接缝，per-caller 白名单与受控写身份校验处于**潜伏**；per-plugin 身份是
   协议契约改动，lead 明确本批不授权，标为后续口径。
2. **超时不是真超时**：同步 handler 无中断点，`TIMEOUT` 只是事后判负，不掐断执行。
3. **幂等最小解**：在途唯一性；已完成 callId 不永久去重（spec 要求插件生成唯一 id）。
4. **handled 故意永久**：以内存换「同 channelId 永远幂等」语义。
5. **基线红如实**：AgyAuthProbe / LuciolaNativeDir 依赖环境，本批不放宽、不重刷基线。
6. fail-closed 不造假绿、不放宽 SelfTest、不动 bot 身份 / wire key / 判据层 Rust / 生产 decider；
   构建期门禁未动；既有测试无回退。
