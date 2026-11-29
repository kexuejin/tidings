# agent 时代残留概念排查（2026-11-25）

> 用户"继续排查还有没有类似的"（类似刚全清的 team folder）。只读排查，未改任何文件。基线 main @ e416f453（296 提交）。
> 方法：三路并行（core+app 域层 / composeApp UI+文案+原型 / agentNode 控制面+契约）+ 主 agent 全局核实。按**概念**分类而非名字——大量 `Agent*` 是 bot 时代仍需要的语义（wire key、bot 身份、控制面 session），不能一刀切。

## 0. 结论

**还有残留，且有几处和 team folder 同形状**（产品已不要、但投影/存储/写路径还活着、只靠自证测试证明自己）。按清理安全性排序：
1. 字符串孤儿键（186 个）——纯死资源，删了绝不误伤
2. 用户可见的 agent 时代字眼（文案 + 原型）——只改值即可
3. README「智能体与团队」节——还宣传刚删的团队/责任链/自愈，用户第一眼错误
4. 死投影/策略/端口（AgentHubProjection 等）——和 team folder 同形状的死概念
5. brain 契约簇——自洽孤儿，需重新定性

## 1. 桶 A·确认残留（建议清，按安全性排序）

### A-1 strings.xml 186 个孤儿文案键（最干净，零风险）
- 核实：中英各 2030 键完全对齐；抽查 `screen_agents`/`agent_title`/`team_roster_title`/`agent_approval_title` 全仓 `.kt` 消费方 = 0。
- 死簇：agent 导航/看板（screen_agents/agent_title/desktop_view_agents/desktop_menu_agents…）、agent 详情/工作区详情（agent_detail_*/workspace_detail_*）、团队/编制（agent_team_*/team_profile_*/team_roster_*）、员工档案（agent_employee_*/agent_profile_*）、上一代审批队列（agent_approval_*/agent_queue_*/agent_runs_*，活 UI 早改 tool_approvals_*）、空态/onboarding（agent_empty_*/agent_onboarding_*）。
- 清理：中英成对删 keystone；不改 Kotlin。designLocaleParityGate 需绿。

### A-2 仍可见的 agent 字眼——只改字符串值（机制保留）
- `conv_filter_agents`(strings:44"智能体") — ConversationsScreen:411 筛选 pill，与已有 `mobile_sender_bots="只看 bot"` 自相矛盾
- `chat_no_selection_message`(:70 "选联系人或智能体…") — ChatScreen:244 空态第一眼；原型 relay.html:6864/6891 同句
- `common_agent`(:24 "Agent") / `group_member_agent_badge`(:259) — **药丸机制是 bot 身份，语义正确，只把值改 bot**，别删徽标/键/符号名
- `set_plugins_subtitle`(:892 "扩展与智能体")、`set_more_notif_agent`(:871-872)、`tool_approvals_agent`(:802-803)、`desktop_tray_agent_running/stopped`(:1381-1382)、`chat_group_agents_ready`(:1239)、`r2_shell_empty_agent_title`(:1313)、`chat_composer_status_*`(:647-650)、`workspace_member_section_agents`(:1880) 等一批 live 键。
- 原型漏网（bot 化 11 处之外）：relay.html:1989 CAP_WORDS.Agent、:2586"Agent 离线"、:5411 通知项、:6434 输入框 placeholder"@ 唤起 Agent"、:6851"本机已在跑 Agent"、:5456/7008 内置智能体席位、:4147/4913 建群入口、:4503 群退出、:7196/7006 群创建/插件页。
- 原则：键名/符号名不动（wire 与 parity 保护），只改中文/英文**值**。

### A-3 README「智能体与团队」节（用户第一眼错误口径）
- README.md:46-48 整节：还写"群内声明团队席位与分工，按编制派活、交叉审查、失败闭环"——**这是刚全清的 team folder + 大脑责任链**，文档还在当当前功能宣传。ARCHITECTURE.md:42 已正确写"大脑归插件层"，README 没同步。
- README:4/23/27/30 标题理念部分"智能体"是 bot 时代可用表述，但 27/30 的"任务编排/自治循环"措辞要核。按 §6 README 是产品口径（回答"现在是什么样"），必须与实际一致。

### A-4 死投影/策略/端口（与 team folder 同形状）
以下均核实"生产活代码无消费者，仅自证测试 + 注释互引"（主 agent 复核：38 处 hubAgents 引用除定义行外全是 KDoc 自引；6 处 SelfIterationPolicy 是定义+写路径+空回调，无读取执行方）：
- `AgentHubProjection.kt`（app，824 行）：hubAgents/agentHubDetail，hub 屏已不存在
- `HubEmptyTier.kt`：依附 hub 的空态四档
- `AgentTeamProjection.kt:18` `pendingCountByGroup`：team 清理后的孤儿函数
- `CognitiveFlow.kt`：编排 P2 双流分诊，含已删 `team:` 语法，agentNode 自带 ReadOnlyToolPolicy 不依赖它
- `SelfIterationPolicy.kt` + RelaySettings 字段 + 写路径 + DesktopPaneActions 空回调 + 19 条死文案（strings:2461-2478）
- `AgentWorkstationPort.kt`：零实现零调用
- `DispatchBlockedCode.kt:24-46` 死枚举（注意同文件 :55 `ATTACH_TEAM_ACTION_PREFIX` 有 live 消费者，分开处理）

### A-5 agentNode 控制面残留
- 多棒审查选择链：`BotProfiles.kt:115-140` worker/reviewer preference + defaultWorker/ReviewerKey + crossVendorReviewerNames，`agent-contract/.../CliDriverSpecs.kt:203-242` 对应字段——全链零生产消费者；`platform-boundary-whitelist.json` deniedMarkers 明禁"多棒审查"。**只清岗位/优先序链，别删 BotProfiles 本体**（PluginRegistry 还用）。
- `employee.update` 工具面：`RosterTools.kt` + `RosterWritePort` + `ControlPlane.kt:214/595-597` 三条路由——`rosterWriter` 生产零赋值，路由恒 503（no-writer），agent 时代"改编制"工具，与 team 工具同批遗留。**只清工具目录/路由/端口，别删 RosterWritePolicy / EmployeeProfileProjection（bot 席位/工作区数据，live）**。
- 注释口径：`BotMessageBridge.kt:152`、`Payloads.kt:172` 引用已删的 `agentSenderIdFor` 且描述 agent: 形态（实际已 bot:）；`ControlPlanePluginGateway.kt:339` 描述已删的 AgentInvokeExecutor desktopApp 实现。

## 2. 桶 B·语义正确-保留（不可按名字清）

- **core 全部 57 个 Agent* 符号**：wire key / 取值域单一源（AgentAckKinds/AgentGrant*/AgentSessionStates/AgentExecPolicies…）——AGENTS §3 第 7 种缺陷就是取值域抄两份，删改会整帧拒收。
- **bot 身份与 @席位**：BotSenderId/AgentMemberName/sameAgent/agentKindOfSenderId——team 清理时明确救出。
- **控制面 session/event/grant/tool 的域层落点**：AgentStore/AgentInvokeLease/AgentPromptAdmission/RelayController*Component——协议帧真实承接方。
- **工作区/员工/driver（team 清理时救出）**：EmployeeProfileProjection/DriverAuthUi/AgentPromptTarget/agentKindOf/GroupDeclarationWritePath。
- **名字像 agent 语义是 bot 的投影**：`AgentInvokeBoardCard.kt:53`→产出 `team-task-board` wire 卡（live，被 composeApp AgentCards 消费）；`InboxWorkspaceUnits.kt:435` inboxWorkspaceUnits（live，bot 工作区列表）。
- **UI bot 身份模型**：AgentCard*/CapsuleAgentInfo/SetGroupAgentWorkspacesDialog 的 agentId/agentKind——身份唯一来源。
- **wire 字段名**：agentIntent/agentState（topicWireGate/entitySpecParityGate 保护，不可重命名）。
- **Subagent 分形层级**：SubagentWhiteboxView/FractalBreadcrumbBar/nav_breadcrumb_subagent——当前一等功能（主支线），非残留。
- **中性状态文案**：agent_session_state_*（值"空闲/进行中"无 agent 字眼）、chat_agent_* 失败提示（值描述真实失败原因）。

## 3. 桶 C·需人裁决

1. **brain 契约簇**（重点）：`agent-contract/brain-contract-spec.json` + brain-contract-types.md + gate.py/.gradle.kts + AGENTS §1 清单 + spike 测试 + example 插件——**生产消费者 0，gate 只验 spec↔typed 文档对拍，不会因"重新引入大脑"判红**。真正防重引入的是 `platform-boundary-whitelist.json` 的 deniedMarkers（扫根含 agentNode/src/main）。之前证据把它说成"防御性保留"是不准确的。选项：(a) 冻结保留为"未来大脑做插件"预备契约但如实标注非防御资产；(b) 整簇退役（禁止半删，参照 9e5d9a5d 整批退役 4 门）。**我倾向 (a) 但需签字**。
2. **ChannelOrchestrator + /v1/bot/channel**（C2）：良性休眠（bot 通道幂等接收/租约），生产零注入，B1 已选 null 降级——接线启用 or 删除需裁决。
3. **InboxInjectionTrace**（C3）：诊断台账有写入、snapshot() 无读取消费者——接线 or 删除需裁决（非 agent 残留，是接线缺口）。
4. **186 孤儿键处置**：直接删 vs 保留作未来复活（审批/队列能力当前以 tool_approvals_* 形式 live）——纯代码角度删安全。
5. **ATTACH_TEAM_ACTION_PREFIX / team-task-board**（A-4/C5）：是 live bot 派单卡的 wire 类型/动作前缀，名字 agent 时代遗留；改名需协议对拍+两端同版本，本排查不决定。
6. **AgentWorkstationPort**（A-6）：可能是"刻意保持 null 的扩展缝"（DesktopMinimalHosting:55）而非残留——缝 or 清需裁决。
7. **原型专有名词**：relay.html:6763 "Anthropic Agent SDK"、:7014 "Echo Mock Agent"、:5462 自愈巡检、:3689 toast——可能是有意产品/驱动名，不宜机器一刀切。
8. **ScreenshotPreviewsAgents.kt 文件名/KDoc**：改 Bot 名会动配对台账键；本地 42 张孤儿参考 PNG 被 .gitignore 排除（非入库残留）。

## 4. 诚实边界
- 全程只读，未改任何文件；brain gate `--check` 只读执行退出 0。
- 所有"零消费者"经全仓 grep 核实（排除 .agents/worktrees 旧分支与 build 产物），区分活代码与自证测试/KDoc 自引。
- 未替产品决定 A/C 边界；A-1/A-2 的文案清理需 designLocaleParityGate/设计门禁验证；A-4/A-5 的删除需反向钉真红真恢复。
