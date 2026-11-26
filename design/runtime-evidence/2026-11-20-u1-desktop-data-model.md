# U1 桌面清爽数据模型 + Tauri command · 2026-11-20

> 分支 `refactor/ui-data`。task-40 rev2。依据 `2026-11-20-web-ui-redesign-final.md §5`、
> `WEB-UI-DESIGN-SEC4-DATA.md`、`WEB-UI-DESIGN-SEC1B-CHANNELS.md`（#主题增量）、
> `WALKTHROUGH-GAPS.md` P0 增量。边界：桌面彻底重来、不迁旧 SQLDelight 库、群不绑目录。

## 0. 结论

- 新建 `crates/ui-data`（rusqlite 0.32.1，已在 Cargo.lock，未手写存储引擎）：四实体
  Conversation / Message / TaskCard / BotPlugin 字段完整，**群无目录字段**。
- **单一源硬判据**：看板、右栏投影都从同一张 `task_cards` 表读；测试断言
  `task_cards(None) == task_cards_for_conversation("c1")`，动作后两者 rev 同时变化。
- **持久化实测**：写入 → 关闭连接 → 重新打开同一文件 → 会话/消息/卡字段与 rev 完全一致（3 项数据测试）。
- **Tauri command 端到端**：6 个新命令（conversations / messages / taskcards / taskcards_for_conversation /
  create_task / task_action）的 inner impl 由 `cargo test` 直接断言；cargo 全量 **89 passed / 0 failed**。
- #主题增量：`Message.topic` 与 `TaskCard.topic` 可空，看板按 topic 过滤（第二分组维度）；
  topic 必须 `#` 前缀，测试反向拒绝 `bug`。
- P0 增量：`Message.agent_intent/invoke_mode/reply_to`（@派活判据是 agentIntent，不是识别 @；
  群成员=可达性非授权）、`TaskCard.source_conversation_id/source_message_id` 必填、
  `context_refs` 来自 replyTo、`issue_key/attempt`、`push_on=terminal_only` 默认、
  `participants`、可扩展 `payload`（预留 chips/steps/artifacts/options/state 等约 20 字段）。
- **协议风险已标注但不在本任务范围**：`topic` 要进 `CodecMsg.GROUP_TEXT_KEYS` 且两端同版本，
  否则对端整帧拒收（AGENTS §3 第 1 种静默丢失）。需单独派协议任务（topicWireGate 反向）。

## 1. 数据模型与命令

| 实体 | 关键字段 |
|---|---|
| Conversation | id / kind(single\|group) / members / unread / last_message / ts（**无目录字段**） |
| Message | id / conversation_id / sender_id / ts / topic? / agent_intent? / invoke_mode? / reply_to? / payload |
| TaskCard | card_id / rev / kind / title / status / assignee / source / progress / actions / source_message_id / push_target / topic? / source_conversation_id / context_refs / issue_key? / attempt / push_on / participants / payload |
| BotPlugin | id / name / kind(bot\|plugin) / status / config |

命令经 `AppState.store`（flavor 隔离的 `tenon-ui-data-<flavor>/ui.db`）访问；旧 relay.db 从未被打开。
`create_task` 在同一次写入里产生源 Message（payload 只含 cardId/topic）与 TaskCard，
保证点看板卡可跳回源消息；`task_action` rev+1，投影立刻一致。

## 2. 门禁读数与诚实边界

- 门禁 24 项中 **designLocaleParityGate 红**：`desktop-native/ui/src/main.ts` 344→348、
  `plugin-page.ts` 0→57（基线 597，当前 658）。这 61 处新增中文来自 V2 spike 的 UI 代码
  （本任务写作用域不含 `desktop-native/ui/src`，U1 新增中文数 = 0）；
  N4c 基线在 V2 之前记录，V2 未同步基线。
  **本任务没有擅自 `--baseline` 重记**（棘轮只升不降需人评审），留给 lead 决定：接 i18n 或带理由重记基线。
  其余门禁项（cjkLiteral / wcagContrast / platformBoundary / check-design-palette 等）全绿。
- 真实推送（mail/cron → 群）依赖后端触发器；本层只持久化 `push_target/push_on` 配置，
  没有发帧。"审批按权限可见"、takeover 权限门在卡契约/权限层，本层只把 `takeover` 纳入 action 取值域。
- 数据库放在临时目录按 flavor 隔离，重启读回已验；真机应用数据目录与备份策略未定。
- 没有跑真 WebView UI 断言（U2/U3 是数据层消费者，UI 不在本任务写作用域）；
  命令可达性由 cargo test 证明，不是 WebView 画面证明。

## 3. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 单一源/重启一致/取值域反向测试全绿 | ✅ |
| 闸2 输入完备 | 四实体字段、P0 增量、topic 白名单风险、门禁红原因全入库 | ✅ |
| 闸3 过程审计 | 命令 impl 可测、数据源表、flavor 隔离记于本文 | ✅ |
| 闸4 输出判据 | §0–§2：字段完整 / 重启一致 / 命令可调 | ✅ |
| 闸5 反向验证 | 坏 topic、坏 action、缺源消息、不存在卡逐条判红 | ✅ |
