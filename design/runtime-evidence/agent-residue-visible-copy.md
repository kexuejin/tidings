# agent 残留清理·批 2：用户可见字眼只改值（2026-11-25）

> 来源：`design/runtime-evidence/AGENT-RESIDUE-AUDIT-2026-11-25.md` 桶 A-2。
> 工作树：`refactor/ra-orch` @ `86dc9324`（复用，未新建 worktree、未合并 main）。
> 原则：**只改中英文案字面值与原型可见文本**；string 键名、Kotlin 符号/变量名、wire key
> （`agentIntent`/`agentState`/`agentId`/`agentKind`）、CSS 类名（`.tag.agent`）、cap 标识
> （`CAP_AGENT`/`cap:'ag1'`）、SCREENS id、函数名、Subagent 层级专有名词一律不动。

## 1. strings.xml：40 个 live 键改值

用值匹配脚本扫 `composeApp/src/commonMain/composeResources/values{, -en}/strings.xml`：
先找出所有值含 `智能体`/`agent`（大小写不敏感）的键（59 个），再用
`Res.string.<key>` 消费点区分 live/dead。40 个 live 键改值（zh 39 处、en 36 处），
1 个 live 专有名词保留，17 个 dead 键留给批 1 的删除簇处理。

口径：zh 用 `bot`，en 用 `Bot`（句中保持原有大小写形态，`agent %1$s` → `bot %1$s`）。
格式说明符（`%1$d`/`%1$s`）、XML 转义（`&amp;` / `\'`）、标点全部原样保留。

| key | zh 旧 → 新 | en 旧 → 新 |
|---|---|---|
| `assistant_persona_desc` | `选择当班的智能体员工人设与执照` → `选择当班的 bot 员工人设与执照` | — (未变) |
| `banner_agent_ack_not_confirmed` | `…最终以对方智能体的实际执行为准。` → `…最终以对方 bot 的实际执行为准。` | `…up to the peer's Agent.` → `…up to the peer's bot.` |
| `cabinet_agent_artifacts_title` | `智能体产物` → `bot 产物` | `Agent deliverables` → `Bot deliverables` |
| `capsule_sheet_empty` | `这个智能体还没有授权的项目目录…` → `这个 bot 还没有授权的项目目录…` | `…for this agent yet…` → `…for this bot yet…` |
| `chat_composer_status_stopped` | `智能体已停止（执行出错）` → `bot 已停止（执行出错）` | `Agent stopped after an error` → `Bot stopped after an error` |
| `chat_composer_status_thinking` | `智能体正在思考 / 执行中…` → `bot 正在思考 / 执行中…` | `Agent is thinking / working…` → `Bot is thinking / working…` |
| `chat_composer_status_unresponsive` | `智能体已停止响应（最近没有新动作）` → `bot 已停止响应（最近没有新动作）` | `Agent stopped responding (no recent activity)` → `Bot stopped responding (no recent activity)` |
| `chat_group_agents_ready` | `%1$d 个智能体就绪` → `%1$d 个 bot 就绪` | `%1$d agents ready` → `%1$d bots ready` |
| `chat_no_selection_message` | `选联系人或智能体，就能开始聊。` → `选联系人或 bot，就能开始聊。` | `Select a colleague or Agent to start chatting.` → `Select a colleague or bot to start chatting.` |
| `chat_notice_external_chat_disabled` | `…消息未交给本机 agent` → `…消息未交给本机 bot` | `External agent chat is disabled; …local agent` → `External bot chat is disabled; …local bot` |
| `chat_offline_host_send_hint` | `智能体宿主（%1$s）当前休眠…` → `bot 宿主（%1$s）当前休眠…` | — (未变) |
| `common_agent` | `Agent` → `bot` | `Agent` → `Bot` |
| `conv_filter_agents` | `智能体` → `bot` | `Agents` → `Bots` |
| `desktop_tray_agent_running` | `本机智能体运行中` → `本机 bot 运行中` | `Local Agent running` → `Local Bot running` |
| `desktop_tray_agent_stopped` | `本机智能体未运行` → `本机 bot 未运行` | `Local Agent stopped` → `Local Bot stopped` |
| `device_trust_desc` | `…与下面的 agent 授权是两回事。` → `…与下面的 bot 授权是两回事。` | `…the agent permissions below.` → `…the bot permissions below.` |
| `device_trust_note` | `…能调用哪些 agent 由下面的授权决定。` → `…能调用哪些 bot…` | `…which agents they may use…` → `…which bots they may use…` |
| `dispatch_blocked_not_authorized` | — (未变) | `You can't call this agent` → `You can't call this bot` |
| `employee_profile_rejected` | `…或这个智能体已经有档案了。` → `…或这个 bot 已经有档案了。` | `…or this agent already has one.` → `…or this bot already has one.` |
| `group_auth_note` | `…本机智能体入驻后默认继承…` → `…本机 bot 入驻后默认继承…` | `…a stationed agent inherits…` → `…a stationed bot inherits…` |
| `group_auth_stationed_empty` | `本机还没有可入驻的智能体。` → `本机还没有可入驻的 bot。` | `No agents on this device to station.` → `No bots on this device to station.` |
| `group_auth_stationed_section` | `本机智能体入驻` → `本机 bot 入驻` | `Agents on this device` → `Bots on this device` |
| `group_auth_title` | `智能体与项目目录授权` → `bot 与项目目录授权` | `Agents &amp; project directory authorization` → `Bots &amp; project directory authorization` |
| `group_member_agent_badge` | `智能体` → `bot` | `Agent` → `Bot` |
| `quest_input_dialog_hint` | `请输入给 Agent 的指示或解答…` → `请输入给 bot 的指示或解答…` | `…for the agent…` → `…for the bot…` |
| `r2_shell_empty_agent_title` | `本机已在跑智能体` → `本机已在跑 bot` | `This computer runs an Agent` → `This computer runs a Bot` |
| `roster_write_desc` | `agent 改员工档案名字…` → `bot 改员工档案名字…` | `Whether an agent must ask you…` → `Whether a bot must ask you…` |
| `roster_write_note` | `…agent 侧没有写入口…` → `…bot 侧没有写入口…` | `…agents have no write route…` → `…bots have no write route…` |
| `roster_write_title` | `智能体改编制的授权` → `bot 改编制的授权` | `Agent roster-write authorization` → `Bot roster-write authorization` |
| `set_access_bridge_empty` | `…@ 到 agent 的消息。` → `…@ 到 bot 的消息。` | `…any agent-addressed message yet.` → `…any bot-addressed message yet.` |
| `set_access_bridge_never_inject` | `…@ 到 agent 的消息没找到…` → `…@ 到 bot 的消息没找到…` | — (未变，原文无 agent 字眼) |
| `set_access_cause_no_session` | `…没有该智能体可投的会话` → `…没有该 bot 可投的会话` | `…for this agent in…` → `…for this bot in…` |
| `set_access_cause_no_unbound_session` | `这个智能体还没有能接活的会话…` → `这个 bot 还没有能接活的会话…` | `This agent has no session…` → `This bot has no session…` |
| `set_external_chat_desc` | `…可通过 agent 协议…` → `…可通过 bot 协议…` | `…via agent protocol` → `…via bot protocol` |
| `set_more_notif_agent` | `智能体消息通知` → `bot 消息通知` | `Agent Notifications` → `Bot Notifications` |
| `set_more_notif_agent_sub` | `智能体会话有新消息时提醒` → `bot 会话有新消息时提醒` | `…in Agent sessions` → `…in Bot sessions` |
| `set_plugins_subtitle` | `扩展与智能体` → `扩展与 bot` | `Extensions &amp; agents` → `Extensions &amp; bots` |
| `tool_approvals_agent` | `agent %1$s` → `bot %1$s` | `agent %1$s` → `bot %1$s` |
| `tool_approvals_all_agents` | `全部智能体` → `全部 bot` | `all agents` → `all bots` |
| `workspace_member_section_agents` | `入驻智能体 (%1$d)` → `入驻 bot (%1$d)` | — (未变，原已是 `Resident Bots (%1$d)`) |

中英键集仍各 1830 键、逐键相等（`designLocaleParityGate` 实测：缺失 0 / 多余 0 / 含中文 0 / 空串 0）。

## 2. 原型 relay.html：20 处可见文本改值

原型 sha `586832f5a271` → `6f1c7b1516fe`。只改渲染文本/字符串字面值；`CAP_WORDS` 变量名、
`ag1` cap 标识、SCREENS id、函数名、CSS 类名（`.tag.agent`）、`--agent` 系列 CSS 变量、
`agentId`/`agentKind`/`isAgent` 等字段与 wire key 均未改动。

| 行 | 旧 → 新 |
|---|---|
| 1989 | `CAP_WORDS` 的 `ag1:'Agent'` → `ag1:'bot'`（变量名与 `ag1` 键不动） |
| 2261 | `Agent 检测到依赖冲突` → `bot 检测到依赖冲突` |
| 2272 | `Agent 请求在 CI 流程中` → `bot 请求在 CI 流程中` |
| 2586 | `Agent 离线` → `bot 离线` |
| 3689 | toast `已向 Agent 注入修改约束…` → `已向 bot 注入修改约束…` |
| 3974 | 筛选胶囊说明 `群聊 / Agent / 同事` → `群聊 / bot / 同事` |
| 4147、4913 | `从智能体已有工作区快速建群 (推荐)` → `从 bot 已有工作区快速建群 (推荐)`（2 处） |
| 4503 | `本群消息与 Agent 广播` → `本群消息与 bot 广播` |
| 4956 | `驻群智能体` → `驻群 bot` |
| 5411 | `srow('Agent 消息通知','Agent 会话有新消息时提醒'…)` → `bot 消息通知` / `bot 会话有新消息时提醒` |
| 5456 | `内置智能体席位 (CLI 驱动)` → `内置 bot 席位 (CLI 驱动)` |
| 5462 | `多智能体自愈巡检` → `多 bot 自愈巡检`（驱动名 `Antigravity CLI` 不动） |
| 6434 | placeholder `@ 唤起 Agent` → `@ 唤起 bot` |
| 6851 | `本机已在跑 Agent` → `本机已在跑 bot` |
| 6864、6891 | `选一个人或 Agent，就能开始聊。` → `选一个人或 bot，就能开始聊。`（2 处） |
| 7006 | `集中管理已安装的智能体驱动…` → `集中管理已安装的 bot 驱动…` |
| 7008 | `内置智能体席位 (6)` → `内置 bot 席位 (6)` |
| 7196 | `选择人类成员与入驻智能体` → `选择人类成员与入驻 bot` |

## 3. 保留项（明确未改）

- **专名**：`nav_breadcrumb_subagent` 值 `Subagent: %1$s`（桶 B 的 Subagent 分形层级，当前一功能）；
  原型 `:6763` `Anthropic Agent SDK`、`:5464/:7014` `Echo Mock Agent`（产品/驱动名）。
- **机制正确的药丸**：`common_agent` / `group_member_agent_badge` 只换值，徽标/键/符号名保留。
- **17 个 dead 键**（`agent_title`/`screen_agents`/`desktop_view_agents`/`agent_offline_title`/
  `group_auth_agents_section`/`workspace_board_subtitle`/`automation_empty_desc` 等）值仍含 agent 字眼，
  但它们 `Res.string.*` 消费点为 0，属于批 1「死簇键删除」的范围，本批不扩权处理。
- **注释里的 agent 字眼**：源码/原型注释中的 `Agent*` 类名、wire 说明、KDoc 引用全部不动
  （`constructionTraceGate`/`staleCommentRefGate` 口径）。
- **README 桶 A-3**：不在本批具体任务清单内（本批硬边界仅文案值 + 原型文本 + screen-diff 基线 + 证据），未改。

## 4. 基线重投影与逐键 diff 证明

`designScreenDiffGate` 按设计先红（sha 保护）：

```
FAIL — 基线是拿**另一个版本的原型**记的，两边不可比：
  · 基线记于原型 sha 586832f5a271
  · 当前原型   sha 6f1c7b1516fe
```

按 AGENTS 流程带 reason 重投影：
`./gradlew :designScreenDiffBaseline -PscreenDiffBaselineReason="原型可见文案 bot 化只改文本值；键/id/函数名/CSS 类名未动"`

逐键 diff（旧基线 `/tmp/screen-diff-baseline-before.json` vs 新基线
`tools/design-screen-diff-baseline.json`）：

| 项 | 旧 | 新 | 结论 |
|---|---|---|---|
| `generatedAt`（原型 sha） | `586832f5a271` | `6f1c7b1516fe` | 唯一预期变化 |
| `reason` | 无 | `原型可见文案 bot 化只改文本值；键/id/函数名/CSS 类名未动` | 按流程记录 |
| `rowCount` | 74 | 74 | 不变 |
| `signature` 组数 | 391 | 391 | 不变 |
| **signature 中有取值变化的键数** | — | **0** | **无非文本键变化** |

即：391 组差集的键集与每组取值逐项相同，只有 sha 与 reason 变化。
若 diff 出现任一非文本键变化，按任务要求应停下查是否误动结构——本轮为 0，无需停下。

## 5. 门禁与测试结果（全绿）

```
./gradlew :designLocaleParityGate :designScreenDiffGate :designPreviewPairingGate \
          :designFormPairingGate :designIconGate :designStateSlotGate :designSpecDrift \
          :designTokenUsageGate --continue
BUILD SUCCESSFUL (8 tasks)
```

- `designLocaleParityGate`：缺失 0 / 多余 0 / 含中文 0 / 空串 0；Web 侧硬编码中文 0。
- `designScreenDiffGate`：391 组差集无扩大，本轮改进 0 组。
- `designPreviewPairingGate`：112 条判定无退化。
- `designFormPairingGate`：4 条历史欠债，无新增。
- `designIconGate`：OK（有 design 源 sha 变化与消费率上升的提示，非退化）。
- `designStateSlotGate`：62/62 覆盖。
- `designSpecDrift` / `designTokenUsageGate`：逐键一致 / 采用率棘轮无退化。
- `:composeApp:jvmTest :composeApp:testAndroidHostTest --continue --max-workers=1`：BUILD SUCCESSFUL。

### 测试判据锚同步（经 lead 裁决 A）

`ProjectDirectoryWordingGuardTest.kt:86-87` 是直接读字符串资源断言文案值的守卫：
`assertEquals("智能体"/"Agents", …["conv_filter_agents"])`。改值后必然红。
经 lead 裁决，按「测试判据锚随修复迁移」只同步这两行的**期望文案值**
（`bot` / `Bots`），函数名、测试逻辑、生产 Kotlin、符号与 wire 均未动。

## 6. 反向验证（证明改的是被门禁测到的值）

| 对象 | 临时恢复成旧值 | 对应门禁 | 结果 | 还原后 |
|---|---|---|---|---|
| 原型 `:6851` `本机已在跑 bot` → `本机已在跑 Agent` | 原型 sha `6f1c7b1516fe` → `7b958e3f358b` | `designScreenDiffGate` | **FAIL**：基线记于 `6f1c7b1516fe`，当前 `7b958e3f358b` | 还原 → sha `6f1c7b1516fe`，OK，`BUILD SUCCESSFUL` |
| `conv_filter_agents` zh `bot` → `智能体` | 值回退 | `ProjectDirectoryWordingGuardTest`（`:composeApp:jvmTest --tests …`） | **FAILED**：`ComparisonFailure at ProjectDirectoryWordingGuardTest.kt:86` | 还原 → `BUILD SUCCESSFUL` |

两条反向读数均为真红、真恢复。

## 7. 诚实边界

- `designLocaleParityGate` 只守**键集 / CJK-in-en / 空串**，并不逐值比对中英文案；
  所以「值对账」实际由 composeApp 的文案守卫测试与上面的逐键 diff 证明，不宣称 parity gate 测了值。
- 原型只改可见文本，**非像素等价验证**：未做真机截图比对、未在真机运行。
- `designIconGate` 输出的 design sha 变化/消费率提示是警示而非退化，未改图标基线。
- 未改 Kotlin 生产代码、string 键名、wire key、CSS 类名、SCREENS id、函数名、专名、
  其它门禁基线；未 force-add 任何 gitignored 台账；未合并 main。
- 桶 A-3（README）与 17 个 dead 键不在本批范围，留给后续批次/裁决。

## 8. 提交拆分

1. strings 一条（values + values-en + 测试判据锚 2 行同步）。
2. 原型 + 带 reason 的 screen-diff 基线重投影一条。
3. 本证据一条。
