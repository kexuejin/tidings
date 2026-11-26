# 核心代码深度 review（2026-11-24）

> 对 B1 删除编排后现存核心代码的结构性 code review。只读，未改任何代码。
> 基线 main @ 5ff847b0（228 提交）。范围：core / app / composeApp / agentNode / agent-contract / bot-im / desktopApp 主源码（约 16.6 万行），排除待退役的 Tauri/crates。
> 判据：AGENTS.md §2/§3 血泪清单 + 用户交付纪律。只收有 file:line + 触发场景的真问题；风格偏好不收。

## 0. 方法

四路并行深审（core / app / agentNode+桥+装配 / composeApp），主 agent 对每条 P0 亲自读码复核（不照单全收）。所有 P0 均已定位到具体行并确认，不是听 subagent 转述。

## 1. P0 — 真 bug（静默丢失 / 生产路径不可用）

### P0-1 桌面生产控制面从不监听：`DesktopMinimalHosting.syncOnce()` 漏调 `created.start()`
- **位置**：`desktopApp/.../desktop/hosting/DesktopMinimalHosting.kt:152-201`（构造 `created` 后只做 `observeInbound` / `host.start`，全文件无 `created.start()`）；对照 `agentNode/.../ControlPlane.kt:385-412`（`start()` 是唯一 `HttpServer.create` + `s.start()` 处，也是 `boundPort` 从初值 `httpPort` 更新为真实端口的唯一处，`:301`）。
- **触发**：正常启动桌面（Debug 默认）——`Main.kt` 调 `hosting.start()` → 跟随循环 `syncOnce()` 挂控制面，但不开 HTTP。
- **后果（AGENTS §3 教科书形态）**：回环 8788/18788 无监听，所有 `/v1/plugin/*`、`/v1/send`、healthz 连接被拒；而 `controlPlanePort = plane?.boundPort ?: 0` 返回初值 `httpPort`（非 0），UI 显示"已连接"；`PluginHost` 把 `TENON_CONTROL_URL` 注入插件指向死端口 → **插件运行时 + bot→IM 桥整条生产链是死的**。
- **根因**：B1 提交 `5ff847b0` 的删除 diff 里有 `- created.start()`（原在被删的 DesktopExtension 装配中），B0 新建的 `DesktopMinimalHosting` 从未包含它，B1 删编排后它成唯一装配却没补。
- **测试为何没抓到**：`DesktopMinimalHostingAssemblyTest` 只断言源码含 `"ControlPlane("`；`BotImProductionSeamTest` 自己调 `plane.start()`——都是文本/自启动，没验"生产装配真监听"。
- **修法**：`DesktopMinimalHosting.kt:186` 附近、`created.observeInbound(scope)` 前插入 `created.start()`，与 `detach()` 的 `plane?.stop()` 对称；补一条"真起 hosting 后探测 controlPlanePort 可 TCP 连接"的运行期测试。

### P0-2 `agent-session` 的 `gitBranch` / `segmentId` 全链路断在发送侧，UI 永远读不到
- **位置**：
  - 接收侧读 + UI 显示：`app/.../domain/ChatInteractions.kt:277-278`（`gitBranch = text("gitBranch", prev?.gitBranch)` / `segmentId = ...`）；`composeApp/.../ui/components/WorkspaceBar.kt:49,90-96`（`gitBranch` 非空才显示分支行）。
  - 发送侧断裂：**（勘误）codec 本身没错**——`Codec.agentSessionPayload(...)` 与 `AgentSessionPayload` data class 从初始骨架就带 `gitBranch`/`segmentId`（修复时用 `git log -S gitBranch` 证实），本 review 初稿"We check Codec 签名止于 origin、无这两参"的描述不准确。真正的断点在 `core/.../session/NodeOutbound.kt:829-868` 的 `sendAgentSession` 及其 payload 调用（:855-858）不传这两参，上游 `NodeRuntime` / `RelayControllerAgentComponent` / `RelayController` / `agentNode/ControlPlaneAgentRoutes|HookRoutes` 同样止于 `wsPath`。详见修复证据 `fix-p0-agent-session-fields.md` §2。
- **触发**：真机任一 `agent-session` 帧（hook 回调 / `/v1/agent/session` / 移动端 runtime）。
- **后果**：线上帧永不含这两个键；接收端只能保留旧值或 null，WorkspaceBar 分支/分段展示永不触发。全程无异常、ACK 正常、无日志——静默丢失。
- **假绿**：`composeApp/.../WorkspaceBarTest.kt:25-39` 构造 payload 后直接 `Json.decodeFromString<AgentSessionPayload>(...)`，不过 `Codec.encode`/`decodeTcp`/`validateAgentSession`、不经 `sendAgentSession`——"测试绿但测错了"。
- **修法（勘误后）**：① 全发送链（`NodeOutbound → NodeRuntime → RelayControllerAgentComponent → RelayController → 两个 agentNode route`）补 `gitBranch`/`segmentId` 参数并透传——codec 的 payload/builder 本就有这两参，无需改；② 两键加入 `AGENT_SESSION_EXPECTED_KEYS`（`CodecAgent.kt:40-45`）并加长度上限，否则接线后会被 `tolerantKeys` 未知键预算（≤8 键/≤1024B，`CodecWire.kt:126-144`）整帧拒收（P1 同源风险）；③ 测试改走 `payload → Codec.encode → decodeTcp → agentSessionFrom` 全链路 + 源码守卫钉全链签名含这两参。

## 2. P1 — 潜在风险

### app（agent-141）
- **P1-1 mDNS 回调在锁外读写受保护表**：`RelayController.kt:2673-2681/2688/2703` 直接读写 `core.mdnsServices`，未持 `stateLock`；而 `RelayCoreState.kt:28-44` 规定该表受锁保护、回调来自非受控线程。并发回调或回调与 clear 并发 → `ConcurrentModificationException` / 幽灵设备。建议统一 `withLock` 改表+生成快照，锁外 `_state.update`（照 `RelayStateWriter.commit` 形状）。
- **P1-2 `RelayStateWriter.commit` 快照锁内取、`flow.update` 锁外落地**：`RelayCoreState.kt:130-171` + 全场调用模式（先 `withLock` 改表→出锁→publish），协程 A 取旧快照挂起、B 取新快照先落地、A 恢复后旧快照覆盖 → UI 里 B 的变更消失。有 `refreshPeers` 每 2s 自愈，非永久。建议把 `flow.update` 移进同一 `withLock`。
- **P1-3 `handlePersist` 读-改-写无锁**：`RelayControllerOps.kt:33-36` + `RelayControllerSettingsComponent.kt:366` 等多处"读 `state.value.settings.copy(...)` 再写"，并发写互相覆盖。建议原子 `_state.update` 变换或专用 mutex。
- **P1-4 `localMessageId()` 的 `localSeq++` 非原子**：`RelayController.kt:980,3230-3232`，多协程 `Dispatchers.Default` 调用，同毫秒拿到同 seq → 重复 `local-N-<ms>` id → DB 按 id 覆盖、一条本地消息被顶掉。建议 `AtomicInteger` 或计数锁。

### agentNode + 装配（agent-142）
- **P1-1 Debug token 路径错配**：`DesktopMinimalHosting.kt:152-162` 未传 `pluginTokenGate`，`ControlPlane` 默认 `PluginTokenGate.fromEnvironment()` 回退 Release 目录（`PluginTokenGate.kt:77,112-122`）；`PluginHost`（`PluginHost.kt:139-145`）却按 Debug `dataDir` 写 token → Debug 下所有插件注册 503/401。建议显式 `PluginTokenGate.fromFile(File(pluginsDir,"plugin-token"))`。
- **P1-2 B1 后多份台账落 Release 目录，破坏 §2.9 隔离**：`ControlPlane.kt:118,126,132,134,156,157,232` 默认经 `HostDirs.default()`（无 flavor 后缀），`DesktopMinimalHosting` 只显式传了 grants/execPolicies/pluginStateManager/pluginsDir，**漏 toolApprovals/hostDirectoryStore/conversationLedger/rosterWritePolicy**。Debug 调试读改 Release 生产数据。建议这四处也用 `dataDir` 显式构造 + 构造期 fail-fast。
- **P1-3 JSON 路由与 port-invoke 请求体无字节上限**：`ControlPlane.kt:680-681` `readBytes()`、`ControlPlanePortInvokeRoutes.kt:25` 鉴权前 `readBytes()`；绑回环 + token="" 恒真 → 本机进程可 OOM。webhook 路由已有 `readBoundedBody`（`SourceWebhookRoute.kt:474-477,531-542`），其余不一致。建议提取公共有界读、超限 413、鉴权前先有界读。
- **P1-4 NDJSON 事件流无总量上限**：`ExternalPluginDriver.kt:119-140` 只有单行 BoundedLineReader、`ControlPlanePluginGateway.kt:420,423,304,309-316` 的 `taskEvents`/`collected` 无界；插件持续吐行 → OOM。CLI 驱动有 `DriverLineLimits.MAX_TOTAL_CHARS`，插件驱动不对称。建议读循环累计字符/行超预算以 `DriverEvent.Error` 收口断连。
- **P1-5（低危）CORS `isLoopbackOrigin` 放行自定义 scheme 与 `Origin: null`**：`ControlPlaneCors.kt:57,66-67`，突破注释声明的"只有回环来源"边界；暴露面仅 healthz 节点名/邻居数/端口。建议白名单具体 scheme 或如实改边界描述。

### composeApp（agent-143）
- **P1-1（已发生用户可见漂移）桌面 @-mention 候选菜单复制手机实现且已漂移**：共享 `MessageComposer.kt:266-356`（`MentionDropdownItems`，:307 置灰 + :324-336 画 `chat_mention_host_offline` 徽标），桌面复制版 `DesktopComposer.kt:660-759` 不读 `isHostOffline`（数据已由 `ChatScreen.kt:353-365` 备好并传 :1293→DesktopChatPane:303，渲染丢了）。桌面 @ 离线宿主收不到"休眠/离线"提醒。`OfflineHostAwarenessGuardTest.kt:34-35` 只扫手机侧，`ux-scoreboard` 同名函数识别不到内联块副本。建议按 §2.6"先统一模型→统一组件→保留两外壳"，并扩展 guard 扫描根。
- **P1-2 `EmptyState` 两份、桌面版缩水**：共享 `ui/AppStates.kt:73-113`（图形锚点+标题+副文+出路按钮）vs `ui/desktop/MobileNavigation.kt:254-263`（仅两行 Text）；`ux-scoreboard` `ci.duplicate_composables`=2（基线 0）。桌面空态视觉不同、后续单边改不同步。建议桌面改调共享 `EmptyState`。
- **P1-3 `DeviceTrustSection` 跨壳重复**：`SettingsAccessChannelSubpage.kt:600-736` vs `desktopApp/.../DesktopTrustedDevicesPanel.kt:776`，KDoc 自称"同一套语义各自画法"违背 §2.6 内容共享。优先级低于前两项。

## 3. 已覆盖 / 非问题（核实有门禁或实现正确，不重复投入）

- core：GROUP_TEXT_KEYS 含 topic 且禁 `#`（topicWireGate）、帧预算发送/接收/队列三处一致（Limits + NodeOutbound clamp + `decodeTcp`）、caps≤16（CapsBroadcastTieringTest）、FTS docsize 恒等 + 版本 25=24 sqm+1（ScreenHistoryRecordTest:228）、取值域全单源对象、commonMain 0 JVM API（common-jvm-api-guard 698 文件 0 offender）、soTimeout 复位（TlsLinkTransportTest 反向钉）、Messenger ACK 只投递成功后记。
- app：FTS 触发器与 INSERT OR REPLACE 前显式删索引正确、agent 身份单一源（AgentSenderId.of，无第二拼接）、用户消息 senderId=selfNodeId、B0 三端口 null 降级 `?: return` 无静默吞、`!!` 全有前置过滤、catch 转带类型回执、离线重放按原 id。
- agentNode+桥：高危写端口禁直调三保险、callId 幂等/取消/超时真实可证、bot 桥 convId 贯通+按 id 去重+白名单防串身份+runCatching 兜住（均在 P0-1 修好后才在生产生效）、webhook 503+HMAC+幂等键、`when/else→404` 严格路由+只绑 127.0.0.1+token 未配回 503、6 份 spec 原样打包 + 运行时 check 字段集无第二副本。
- composeApp：文案全进 strings.xml（cjk baseline 屏内 0）、颜色走 token + 深色三态单点、wcag 6 用法达标且回归用例仍判红、空态/错误态"原因+出路"且失败态手机桌面共用一份、nav/settings/drafts 全 `rememberSaveable` + 显式 Saver、列表 keyed + remember 派生、IME 用 safeDrawing 不重复 imePadding、交互图标有 contentDescription。
- **编排残留**：`app/.../TeamPromptRouting.kt:193` KDoc 仍引用已删的 `com.kapp.tenon.orchestration.TeamExecution...`（全限定类名，staleCommentRef 只查 `X.kt:NN` 行号故漏）——P2 文档债，不影响运行。

## 4. 结论与优先级

**两个 P0 都是真的且在最要害处**：P0-1 让桌面生产控制面（含刚接的 bot 桥）整体不工作，P0-2 是一处教科书式静默丢失。二者共同点：都有测试"绿"，但测试只验文本/绕过真实链路，没验端到端——正是本仓反复强调的"测试绿≠测到了"。

建议顺序：
1. 立刻修 P0-1（一行 `created.start()` + 运行期端口探测测试）——当前桌面 IM 底座在生产实际不监听，这是最紧急的。
2. 修 P0-2（全链路补字段 + 加入 expected keys + 测试走编解码）。
3. P1-1/P1-2（mDNS 锁、commit 快照时序）指向 `RelayCoreState` 这个反复出事的并发护栏，建议同批处理。
4. agentNode P1-1/P1-2（Debug token + 台账目录）——否则 P0-1 修好后 Debug 下插件仍注册不上、多份台账仍写进 Release 目录。
5. 其余 P1 按需排期；composeApp P1-1 已有用户可见漂移，宜早修。

诚实边界：本 review 全程静态/单测级，未跑真机；P1 竞态为窄窗口推断、非稳定复现；P0 均已读码确认触发链，但修复后仍需真机回归。
