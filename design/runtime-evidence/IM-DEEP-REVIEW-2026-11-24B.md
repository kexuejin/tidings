# IM 架构与代码深度 review（2026-11-24 第二轮）

> 基于大换血后的当前代码（main @ e9610a8b）：B1 删编排、agent→bot 全范围收敛、2 P0 + 4 批 P1 修复、大脑簇清零。之前的 review（CORE-CODE-REVIEW / ARCHITECTURE-FOLLOWUP / AGENTNODE-ROLE）发现的问题已修完，本轮找**新问题**，不复述。
> 方法：四路并行深审（core / app / composeApp / 跨模块架构门禁）+ 主 agent 逐条读码核实 P0。全程只读，未改代码。
> 判据：AGENTS §2/§3 血泪清单 + 用户交付纪律（界面硬需求、真正产品化不是 demo、空态给出路、打开就知道做什么）。

## 0. 结论速览

| 桶 | 数量 | 最严重 |
|---|---|---|
| P0 真 bug | 6 | 远程中继收件箱 100% 静默丢弃、冒名结果帧吃掉真结果、桌面 Bot/插件底导页永远空态 |
| P1 风险 | 20+ | bot 收敛新接缝的双归一化函数、unused-imports 门禁红、修了一半的快照时序 |
| A 架构问题 | 9 | A1-A6 未修 + A7/A8/A9 新发现（见 ARCHITECTURE-FOLLOWUP 与本报告 §3） |

**共同形态**：这批问题大多是"大变更后留下的半迁移"——agent→bot 收敛改了协议/路由/类名，但消费侧/文档/门禁没跟全；以及"测试绿但测错了"（桌面底导页写死空表、远程收件箱零测试覆盖）。

## 1. P0 真 bug（全部亲自核实）

### P0-1【app】远程中继收件箱消息 100% 静默丢弃，游标已前推永不重取
- `RelayControllerSettingsComponent.kt:419-427`：从 `item.envelope` 读顶层 `text`/`body`/`content`。
- agentNode 写入的是**完整 Envelope**（`ControlPlaneInboxRoutes.kt:52-55` 写 `Codec.encode(envelope)`），顶层键只有 `v/type/id/from/ts/payload`，正文在 `payload.text`（`Envelope.kt:17-25`）。三个键全不存在 → `text==""` → return。
- 游标在调用**之前**已推进（`:395-398` `lastRemoteSeq = item.seq`），下一轮 `since` 不再含该条。无异常、无回执、无日志，零测试覆盖。
- 这是 §3 教科书形态：中继正常、healthz 绿、界面显示"在线"，就是收不到消息。

### P0-2【app】结果帧在校验来源节点前就把租约翻终态，冒名/重放帧吃掉真结果
- `RelayControllerAgentInvokeLeases.kt:112-126`：先 `leases.markDone/markFailed`（:120-122），`transition` 只从 RUNNING 迁终态且一次成功不可逆；`:125` 才 `if (envelope.from != lease.targetNode) return`。
- 后果：另一个已配对节点或延迟重放发同 `invokeId` 结果 → 租约被伪帧翻成 done/failed（带伪 summary），真承接节点后报的结果因租约已终态被幂等丢弃 → 看板卡永不出。「没验到」被当「已验到」。（§2.7-3）

### P0-3【app】启动恢复把 1:1 仍排队消息折成「发送失败」，再也贴不回 Queued
- `MessageStore.kt:597/603`：`toRestored` 把 `mine && Queued/Sending` 全折 `Failed`；`RelayControllerMessagesComponent.kt:1143-1145` 只把 `delivery == Sent` 的行改回 Queued。
- core 排队路径只发 `QUEUED`（`Messenger.kt:576-581`），SENT 只在出队/直发成功时发——1:1 排队行在内存里从来不是 Sent，故永不恢复。与 `MessageStore.kt:571-573` 的 KDoc（"重启未发出的按 Queued 处理"）直接矛盾。群扇出恰好是 Sent，所以"正确的那条"被写进通用逻辑。

### P0-4【app】重发把群消息的 @ / 卡片 / 执行状态语义全丢
- `RelayControllerMessagesComponent.kt:235-273` 的 `OutgoingReplay`（:244-256）只传 `peerId/msgId/text/group*/replyTo/senderId`；core 的 `OutgoingReplay`（`NodeOutbound.kt:286-306`）有 `mentions/card/agentIntent/agentState/createdAt` 却没传；`MessageUi.kt:321/367/376` 明明有这些字段。
- 后果：带 @ 的群消息发失败后点重发 → 重放帧 `mentions=null` → 被点名者收不到 @ 通知（`mentionsSelf` 直接 false）；卡片/带 agentState 的消息降级纯文本。文本到了、语义没到。

### P0-5【composeApp】桌面/平板壳 Bot 与插件底导页永远空态——数据写死空表
- `DesktopShell.kt:1039-1040`（Wide/Expanded/Medium）与 `:1073-1074`（Compact）硬传 `botNames = emptyList(), pluginNames = emptyList()`；消费端 `MobileNavigation.kt:116-132,221-242`。
- 两页可达且永远显示"还没有可用的 Bot / 还没有安装插件"。空态文案给出的出路（"到插件页安装一个"）指向同样永远空的页；插件页是纯 `NameListPane`，行不可点、无安装/启停入口。
- 真实数据存在（`SettingsPluginsSubpage` 已接 `controller.pluginCatalog` 三态），但 DesktopShell 连 catalog 参数都没有——U4 底导落地时留的桩。**用户硬纪律直接命中："真正产品化不是 demo、空态给出路、打开就知道做什么"。**

### P0-6【门禁】unused-imports 当前是红的（bot 收敛残留）
- `python3 tools/unused-imports.py --check` 报 ~77 条未使用 import / 12 文件，含 agent 时代截图预览残留（ScreenshotPreviewsAgents.kt 38 条）、bot 收敛后悬空的资源引用（`screen_agents` / `desktop_title_agents`）与删 UI 后没清的 import。
- 这是 AGENTS §1 硬门禁，红着不算绿。

## 2. P1 风险（择要）

### core（agent-160，0 P0 / 6 P1）
- **P1-1 双归一化函数（最强）**：`BotSenderId.of()` 先 lowercase 再 `slugForSenderId`，但 `slugForSenderId`（BotSenderId.kt:89-104）自身不 lowercase，`AgentMemberName.kt:108` 的另一份 slug 内部 lowercase；注册侧 `PluginManifest.kt:201-213/389-400` 直接调 `slugForSenderId(原文)`，发帧侧走 `of()`（会 lowercase）。后果：①`Dsh`/`dsh` 注册去重算出不同 slug 放行、线上 senderId 相同 → 两个 bot 合成一个人；②`DSH` 被 `validateAgentId` 误拒；③24+ 字符混合大小写名注册按短 slug 通过、发帧时截断 → 台账 agentKey 与线上 agentId 漂移 → 授权明明在却"点了没反应"。bot 收敛把 slug 提升为注册侧公开入口后暴露的 §2.4 破坏。
- **P1-2** `BotSenderId.of()` 只约束 agentId 不约束 hostNodeId：可产出 >64 senderId 被整帧拒；host 含冒号时 `parse()` 静默改写身份。
- **P1-3** `CodecInvoke.agentInvokePayload` 无构造期互斥校验，能产出被所有接收端拒收的派单帧（op=task 带 actionId / op=action 带 prompt）——对照 `CodecChannel`/`groupTextPayload` 都有构造期 require。
- **P1-4**（latent）`groupTextPayload` 构造侧不校验 topic 长度（接收侧 >32 拒）；当前无生产调用方传 topic，下次接 #主题 会踩。
- **P1-5** agentState 四态在 CodecMsg 是私有字面量、AssistantQuestNotice 生产者另写一份字面量，parity 只覆盖一半。
- **P1-6** BotSenderId KDoc 声称按 UTF-8 字节，实际 CodecWire 用 UTF-16 码元——预算推导理由写错，可能误导后续放宽。

### app（agent-161，4 P0 / 7 P1）
- **P1-1** `refreshPeers()`（`RelayController.kt:3254-3268`）仍把 4 个 UI 字段在锁外写回，能盖掉 commit 的新快照——与已修 P1-2 同类，漏在另一条写路径。
- **P1-2/3/4** 多处 `runCatching{}.getOrNull().orEmpty()` 把"读不到"当空（agent 台账恢复 / 消息恢复先置 restored=true 再静默 return / 恢复数据解码失败静默丢且 ACK 即清待拉集合）。
- **P1-5** 成员面板去重键不含 host（`SenderIdentity.kt:446/530-549`），三段式 `bot:<host>:<agentId>` 下两个宿主的同名 agent 合成一行。
- **P1-6** quest 通知 rev 门锁外读-判-写，并发重发可把卡片打回旧 rev。
- **P1-7** 动作 id 超长时截断而非拒绝（`RelayControllerAgentCardActions.kt:402-406`），产出"合法但语义被改"的帧。

### composeApp（agent-162，1 P0 / 3 P1）
- **P1-1** `DeviceTrustSection` 手机/桌面各画一份（`SettingsAccessChannelSubpage.kt:600-736` vs `DesktopTrustedDevicesPanel.kt:776-989`），ux-scoreboard `duplicate_composables`=1（基线 0，判"变差"），且桌面版多了邀请设备二维码功能不对等。§2.6 回归。
- **P1-2** 布局模式切换留"看不见但吃返回键"的覆盖层标志（`App.kt:275-277,339,347`：`globalSearchOpen`/`tabletSettingsOpen` 在两栏/单栏渲染分支各自不消费对方的 handler）。
- **P1-3** unused-imports 红（见 P0-6）。

## 3. 架构问题（agent-163，9 A）

A1-A6（CI 仍构建退役 Tauri 栈 / CI 3 个死 -P 开关 / 当前状态文档仍称编排存在 / 孤儿自证类型 / sdlc-compare 挂已清路由 / 生产注释以已删类为现在时）**全部仍在、未修**。新增：
- **A7** entity-spec:220 的 senderId note 写 `bot=bot:<kind>` 两段，而权威 `BotSenderId.kt:22,26,32` 写侧只产三段 `bot:<host>:<agentId>`、预算 23——`entitySpecParityGate` 按设计只比字段集不读 note，是"门禁绿≠语义对"的实证。
- **A8** platformBoundaryGate scanRoots 漏 agentNode/src/main、bot-im/src/main、desktopApp/src/main、app/src/jvmMain；benignCounterexamples 在 check() 路径从不读取（只在 self_test 复制成第二份字面量）。当前 0 命中所以不是现行假绿，是覆盖洞。
- **A9** 协议事实文档 A9：`PROTOCOL-EXTENSION.md:401` 仍把已删的 `POST /v1/agent/invoke` 写当前入口；`:266`/`SECURITY.md:230` 仍写 `AgentSenderId`（已改 BotSenderId）——同一文档内部自相矛盾。

需人裁决 3 项：ChannelOrchestrator / InboxInjectionTrace 接线还是删、agentNode 是否纳入平台边界扫描、orchestratorCutoverGate 退役还是改指向（B1 决定保留但诚实 SKIP，待签字）。

## 4. 已覆盖非问题（核实为绿，不重复投入）
依赖图无环无孤儿；三处同源门禁清单集合相等；平台边界/实体规格量具 self-test 真判红；帧预算三处一致、队列重放全 decodeTcp、去重在投递成功后记；FTS 不变量 + 版本 25=24 sqm+1；bot 身份单一源 + 老 agent: 硬切有反向测试；导航存档完整、大列表 keyed、wcag/token/locale 门禁绿；大脑簇清零（删 22 文件 ~4580 行）。

## 5. 建议优先级
1. **立刻修 P0-1/P0-2**（真实静默丢消息/结果被吃，都是本仓最贵缺陷形态，零或弱测试覆盖，必须先补测试再修）。
2. **修 P0-5 + P0-6**（桌面底导页永远空 + unused-imports 硬门禁红——前者直接违背用户交付纪律，后者让主干不算绿）。
3. **P0-3/P0-4**（恢复与重发的语义丢失，用户可感知但非全量）。
4. **core P1-1**（bot 收敛新接缝的身份合并/误拒，改动小但要反向钉）+ A7/A8（单一真源语义与扫描覆盖）。
5. A1/A2 一次改 ci.yml（每条 PR 交的废弃栈税 + 假强制开关）；A3/A9 文档口径（clone 第一眼 + 照抄命令会失败）。

## 6. 诚实边界
全程静态读码 + 只读量具实跑，未跑真机、未跑全量测试。P1 触发场景由代码路径推断，P1-4 明确为 latent（当前无生产调用方）；P0 均已定位到具体行并确认触发链，但修复后仍需真机回归。
