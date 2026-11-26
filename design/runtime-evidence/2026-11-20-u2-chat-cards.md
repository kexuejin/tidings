# U2 会话流 + 任务卡 + 话题栏 + 右栏投影 · 2026-11-20

> 分支 `refactor/u2-chat-cards`。task-43 rev2。依据 `UI-VISUAL-BASELINE.md`、
> `WEB-UI-DESIGN-SEC2-CARDS.md`、`WEB-UI-DESIGN-SEC1B-CHANNELS.md` 与 ui-mockup 原型 styles.css。
> 写作用域：`desktop-native/ui/src/`、`desktop-native/src/`（临时探针已回滚）、本证据。

## 0. 结论

- **真 WebView 会话主屏混排可见**（无障碍树读数，不是空壳）：
  `card-1795184275899…` + `fix crash` + `已完成` + `任务已完成`；
  `card-1795184349368…` + `fix crash` + `已阻塞` + `任务阻塞，需要动作`；
  `card-1795184401528…` + `fix crash` + `待处理` + `开始/转人工`。
  三态（待处理 / 进行中 / 已完成 / 已阻塞）+ 警示卡动作按钮全部实测。
- **@派活芯片默认关**：无障碍树里 `checkbox: 派活` 初始未勾选；未勾选发送 `plain hello`
  得到聊天气泡 + `聊天` 徽标，**没有**建卡；勾选后发送才经 U1 `cmd_create_task`
  建卡（`agentIntent=invoke_agent`），卡片带 `派活` 徽标。
- **#主题栏**：`#all3 / #bug1 / #design0 / #release0 / #chat0`；勾选 #bug 派活后，
  流中卡片出现 `#bug` 徽标，#bug 计数变 1；"在看板查看"按钮存在（跳看板由 U3 实现）。
- **右栏与看板同源**：右栏"待你处理: 3 / 本群 Bot: 1 / 正在运行: 0"读 U1
  `cmd_taskcards_for_conversation`，与 store 中 4 张卡（1 已完成、1 阻塞、2 待处理）一致；
  视图不自存 TaskCard。
- **视觉基准**：原型 token 语义落地到 theme.css；茶绿只用于主操作/选中/焦点，
  非权威色值用 `color-mix(var(--relay-primary), …)` 派生，不另立 hex；
  `check-design-palette --css-vars` 绿（63 个权威声明色，0 硬编码/死引用/深色漏覆盖）。
- **门禁全绿**：cargo **89/0**；24 项门禁 BUILD SUCCESSFUL；Web CJK 0 硬编码中文（基线 0）。

## 1. 架构与接线

- `chat-stream.ts`：`relay-chat-workspace` 组合话题栏 + 混排流 + composer + 右栏；
  `relay-task-card` 渲染三态/进度/步骤/动作，`relay-approval-card` 渲染审批卡；
  A2UI 卡片消息挂 `<a2ui-card-host>`（复用 N4b-2 官方 renderer，未手写）。
- 消息源改为 U1 `cmd_messages`（持久化），不再用控制面易失 `cmd_inbox`；
  卡片源 `cmd_taskcards_for_conversation`，动作走 `cmd_task_action`；
  approve/reject/tune 因 U1 action 取值域未含，先映射到 done/escalate/delegate 并标注，
  权限门留给卡契约层（不伪造"批准已生效"）。
- 所有文案 `t('key')`，新增 key 同时进 ZH/EN（U1.5 约定）；临时 WebView 探针已全部删除。

## 2. 反向验证与现场修正

- 假绿防护：首轮无障碍树只有 topic bar/composer，卡片不出现——定位到：
  1) `RelayApp.render()` 在早前编辑中丢失（shadow root 仅 7 字符）→ 恢复；
  2) 消息仍读控制面 inbox，重启即空 → 改读 U1 `cmd_messages`；
  3) U1 `messages` 行解析把 payload 从列 4（topic）读成 String，遇 NULL 报
     `Invalid column type Null at index 4` → 修正为列 8。
- 默认关守卫：无 intent 不起卡；勾选后才建卡，反向判据实测通过。
- 坏格式/取值域：approve/reject/tune 映射前直接调用会因 U1 取值域报错，映射后仍有明确状态栏读数。

## 3. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | DOM/无障碍树逐条文本、按钮与徽标，非解析成功假绿 | ✅ |
| 闸2 输入完备 | 三态读数、话题计数、右栏同源、U1 bug 现场全入库 | ✅ |
| 闸3 过程审计 | 三处假绿成因与修复记于 §2 | ✅ |
| 闸4 输出判据 | §0–§2：混排/默认关/话题/右栏/视觉 | ✅ |
| 闸5 反向验证 | 无 intent 不建卡、缺 render/错列号均现场抓出并修正 | ✅ |

## 4. 诚实边界（没验到 ≠ 通过）

- 本次没有 bot 向会话投递 `payload.kind='a2ui-card'` 的消息，聊天流里的 A2UI 分支
  **未在真 WebView 触发**；N4b-2 已单独验过官方 renderer 与茶绿 catalog，此处只是接线。
- 审批卡的"批准/拒绝/改参数"目前映射到既有 action 取值域，**不是真正权限门生效**；
  权限校验（canApproveAgentRequest）属卡契约层，未实现。
- 三档自适应与全屏看板由 U3 实现；本任务只做会话主屏，窗口在验证时被临时拉高以便点按钮。
- 中文/英文输入经 GUI keystroke 会被输入法吞字（现场出现"不g fix"），文案本身走 t()；
  产品输入体验未在真机键盘下逐项验证。
- 截图仅本机查看未入库，视觉对拍按 token 语义与层级，不是逐像素相等。
