# Tenon 纯 Bot 底座、A2UI 原生界面与可替换 MCP 插件架构设计

> **文档定位**：确立 Tenon 宿主「纯 IM Bot 底座 + 原生 A2UI 动态界面 + 标准 MCP 能力挂载」的长期架构边界、协议规范与分级验证方案，作为后续宿主改造与首批生产插件（`t3code-mcp`、`team-bot`）的实施依据。
>
> **前置事实**：本仓已完成桌面栈回归 KMP（`:desktopApp`）、编排主体移除（`:orchestration` 删除）与 `bot:` 身份全范围收敛；同时历史 N4b-2 与数据库 Schema 已奠定 A2UI v0.9 卡片契约与 `card_json` / `card_payload` / `BoardCardRev` 存储基础。本文在此基础上收口**底座去 Agent 绑定**、**Bot 创建与入群机制**、**A2UI 动态原生组件**与**独立插件双向可替换**四大核心问题。

---

## 1. 核心设计原则（五条铁律）

1. **Bot 是纯 IM 底座能力，绝不为 Agent 特化宿主**
   - 对 Tenon 宿主而言，Bot 只是一个带身份的 IM 参与者（收事件、发消息/A2UI 卡片、处理按钮与表单回调）。
   - 宿主 Bot 协议中**不出现** `agent`、`model`、`prompt`、`worktree`、`driver`、`role` 等领域概念；写天气 Bot、提醒 Bot、RSS Bot 与写 Agent Bot 使用完全一致的底座协议。
2. **「Bot 身份」与「运行程序」解耦（Telegram Bot 模型）**
   - 身份注册与专属 `bot_token` 归 Tenon 宿主统一管理；后端程序可随时替换，不影响群成员与历史会话。
   - 同时支持**本地 BotFather 手工建号**（20 行脚本长轮询接入）与**插件托管一键建号**（免手工抄 Token）。
3. **插件独立存在、按需关联、双向可替换、多实例共存**
   - **能力/执行插件**（标准 MCP Server，如 `t3code-mcp`、`opencode-mcp`、`llm-api-mcp`）与 **编排/业务 Bot 插件**（如 `team-bot`、`rss-bot`）彼此独立，任意一侧可单独替换。
   - 底层可**同时挂载多个**执行插件，按 `serverId` 命名空间隔离路由，零冲突。
4. **插件间能力互联采用标准 MCP，不另造私有 Service Bus**
   - 宿主不发明专有跨插件 RPC；宿主只做进程托管、授权绑定与标准 `mcpServers` 配置注入，直接复用外部 MCP 生态。
5. **动态界面走三端统一的原生 A2UI（零 WebView 重包袱）**
   - 无论是**消息内定制卡片**还是**插件配置页/看板页**，统一通过 **A2UI v0.9 声明式 JSON + 宿主原生 Compose Multiplatform 渲染器** 呈现，一次适配 macOS/Windows/Linux + Android + iOS，天然安全、视觉统一；仅极少数重型可视化画布才补充本地 Web 页。

### 底座纯净度双试金石

同一套宿主协议必须同时、零特判地支撑两组完全不同领域的插件组合：

| 场景 | 能力插件（MCP Server） | Bot 插件（IM + A2UI + MCP Client） | 宿主是否需要改动 |
|---|---|---|---|
| **非 Agent 场景** | `translate-mcp`（0 个 Bot，提供翻译工具） | `rss-bot`（1 个 `@rss` Bot，A2UI 订阅配置页 + 摘要卡片，按需调翻译） | **0 改动** |
| **Agent 场景** | `t3code-mcp` + `llm-api-mcp`（可选直连 Bot，提供中立 Runner 工具） | `team-bot`（暴露 `@chief`/`@coder`/`@reviewer`，A2UI 角色配置与进度卡，Skills/Roles 编排） | **0 改动** |

---

## 2. 架构全景与四层边界

```text
[手机端 (Android / iOS) · 桌面端 (Compose Desktop)]
   群聊 / 1:1 私聊 / 原生 A2UI 消息卡片 / 原生 A2UI 插件配置页
                     │
                     ▼  (IM 协议：bot:<hostNodeId>:<botId> + GroupMeta.virtualAgents + A2UI card)
┌─────────────────────────────────────────────────────────────────────────┐
│ Layer 1 · Tenon 宿主（极简纯 IM Bot 底座，0 业务/编排代码）                │
│  1. 本地 Bot 注册表：手工建号 / 插件一键建号，一 Bot 一专属 bot_token     │
│  2. 纯 Bot 收发通道：GET /v1/bot/updates (长轮询) + /bot/event (推送)     │
│                      + POST /v1/bot/send (文本 / A2UI 卡片 / 原位刷新)    │
│  3. 原生 A2UI 渲染引擎（composeApp）：统一渲染消息卡片 + 插件配置页        │
│  4. 安全与通信不变量：归属校验、24KiB/32KiB 预算、跨端广播、回声隔离       │
│  5. 托管与挂载：PluginHost 启停进程 + 注入 0600 权限 mcpServers 绑定配置  │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ 纯 IM Bot 协议 + A2UI JSON（无 Agent 概念）
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Layer 2 · 编排 / 业务 Bot 插件（独立进程，如 team-bot / rss-bot）          │
│  • 向上：持专属 bot_token 收发事件，产出 A2UI 卡片与 A2UI 配置页          │
│  • 内部：加载 Skills / Roles（YAML + Markdown 人设、协作流、熔断策略）    │
│  • 向下：标准 MCP Client，按 (serverId, toolName) 路由调用能力插件        │
└──────────────┬───────────────────────────────────────────┬──────────────┘
               │ 标准 MCP (serverId="t3code")              │ 标准 MCP (serverId="llm-api" / 其他)
               ▼                                           ▼
┌───────────────────────────────────┐   ┌───────────────────────────────────┐
│ Layer 3 · 执行/能力插件 A          │   │ Layer 3 · 执行/能力插件 B          │
│ t3code-mcp（封装官方 t3 CLI）      │   │ llm-api-mcp / opencode-mcp /      │
│ • 统一托管多模型/Worktree/会话     │   │ translate-mcp / memory-mcp ...    │
│ • 暴露中立 Runner MCP Tools       │   │ • 独立运行、可多实例共存           │
│ • 可选附带极简直连 @t3 Bot 入口    │   │ • 同样可供外部 MCP 客户端直接复用  │
└───────────────────────────────────┘   └───────────────────────────────────┘
```

---

## 3. Layer 1：Tenon 宿主协议设计

### 3.1 Bot 创建、鉴权与入群机制（Local-First 版 Telegram Bot 模型）

Tenon 桌面宿主节点本身即**本地 BotFather**，维护一张统一的本地 Bot 注册表（`botId → ownerPluginId?, botTokenHash, displayName, commands, privacyMode, online`）：

#### 两种建号方式（底层共用同一注册表）
1. **手工建号（本地 BotFather 模式）**：
   - 在桌面端「设置 → Bot 与插件 → 新建 Bot」填写 `botId`、显示名、群隐私模式（默认仅收 `@点名` / `/命令` / 回复，不窥探全群消息）；
   - 宿主创建 `bot:<hostNodeId>:<botId>` 并签发一把**该 Bot 专属 `bot_token`**；
   - 外部任意 20 行脚本（甚至无需打包插件目录）持 `bot_token` 即可接入收发消息。
2. **插件托管建号（声明式一键确认）**：
   - 托管插件在 `manifest.json` 的 `bots[]` 中声明所需公开 Bot（允许 0 个 / 1 个 / 多个）；
   - 用户首次启用插件（或插件后续动态申请新增角色 Bot）时，桌面端弹一次明确确认，批准后宿主自动建号、为每个 Bot 签发独立 `bot_token`，以 `0600` 权限配置文件注入插件进程；
   - **安全升级**：告别全局共享一把 `TENON_PLUGIN_TOKEN`，改为**一 Bot 一专属 Token**，可单独吊销/重置，杜绝跨插件冒充发言。

#### 角色 / Bot 进入群聊与私聊的方式（复用既有协议，零新帧）
- **加入群聊**：复用 `GroupMeta.virtualAgents`（随 `group.info` 同步全群，手机端即时生效）：
  - 在群资料「群成员 → 添加 Bot」按所属插件分组展示在线 Bot，支持**单选**或**一键拉入整组角色**（例如一键拉入 `Chief + Coder + Reviewer`），也可只拉单个 `@Chief` 保持群列表清爽；
  - 取代旧的按 `(agentId, wsId)` 暴露工作区弹窗——入群单位回归纯粹的 Bot 本身。
- **1:1 私聊**：桌面宿主将公开 Bot 目录（不含 token）同步给已配对手机；两端在 Bot 目录点击任意 Bot 即可直接进入 `bot:<hostNodeId>:<botId>` 1:1 私聊（无需 `@`）。
- **权限边界**：建号、授权挂载 MCP、把 Bot 拉进群，最终确认权始终归**机主/群成员**，插件绝不能擅自改 `GroupMeta` 往群里塞成员。

#### 无中心 P2P Bot 拓扑、宿主机主权与多机协作

Tenon 无中心服务器，每一台运行桌面端或 `--headless` 的节点都是自治的微型 Bot 宿主，通过 P2P 加密通道拼成分布式协作网络：

1. **身份归属与密码学防冒充**：Bot 身份固定为三段式 `bot:<hostNodeId>:<botId>`。不同机器上的同名 `botId` 天然不冲突（群内重名时附宿主标签区分）；接收端强制校验 `envelope.from == hostNodeId`，配合跨网双向 TLS 证书指纹锁定，杜绝第三方节点冒充他人 Bot 发言。
2. **运行落点与离线语义**：
   - 插件进程只跑在具体在线宿主机（桌面端，或用户自托管在 NAS / 小主机 / 个人 VPS 上的 `tenon --headless` 私有 24/7 节点），手机端仅作聊天与控制端；
   - 宿主机休眠/离线时，界面如实展示离线宿主徽标，不假装在线；发出的消息走 Tenon 标准离线队列，宿主机上线后自动补发（或由用户取消）。
3. **无中心发现路径**：已配对手机通过宿主握手同步获得本机公开 Bot 清单（不含任何 token）；多人协作群里的其他成员无需与宿主机单独配对，只需经 `GroupMeta.virtualAgents` 同步即可在群内 `@` 该 Bot 并接收宿主机广播的回复。
4. **宿主机主权（Host Sovereignty）**：
   - 仅**宿主机主（或其授信设备）**有权把 `bot:<hostNodeId>:*` 暴露进群的 `virtualAgents`，他人无权擅自拉取；
   - 触发执行前须过宿主机本地授权表（`BotGrantStore`）：默认仅机主授信设备可调用；多人协作群须由机主显式授权成员/群范围，未授权者 `@` 时由宿主机诚实拒绝，既不静默吞消息也不越权执行。
5. **多机分布式同群协作**：可将不同物理机上的 Bot（如本机开发机上的编译 Bot + 个人 VPS 上 24/7 在线的调度 Bot）拉进同一个 Tenon 群，消息按 `virtualAgents` 的 `hostNodeId` 自动路由至对应宿主机，数据全程留在个人设备之间。

### 3.2 Manifest 升级（去 Agent 强绑定，向后兼容）

旧字段（`leader`/`members`/`writeScope`/`provider.driver`）保留为可选兼容，**纯 Bot / 纯 MCP 插件无需填写工作区或驱动字段**：

```json
{
  "pluginId": "team-bot",
  "name": "Team Bot",
  "version": "1.0.0",
  "entrypoint": "python3 main.py",
  "bots": [
    {
      "botId": "chief",
      "displayName": "Chief",
      "privacyMode": "mention-or-command",
      "commands": [
        { "name": "bots", "description": "查看团队角色与状态" },
        { "name": "use", "description": "绑定当前群的默认工作项目" },
        { "name": "new", "description": "为指定角色开启新会话" },
        { "name": "status", "description": "查看运行中任务与待答问题" },
        { "name": "stop", "description": "中断任务并熔断协作链" }
      ]
    },
    { "botId": "coder", "displayName": "Coder", "commands": [] },
    { "botId": "reviewer", "displayName": "Reviewer", "commands": [] }
  ],
  "ui": {
    "a2uiPages": [
      { "id": "settings", "title": "角色与编排配置" },
      { "id": "runs", "title": "运行中任务" }
    ],
    "webFallback": "/ui"
  },
  "mcp": {
    "server": null,
    "consumes": [
      { "profile": "runner", "required": true, "multiple": true },
      { "profile": "generic", "required": false, "multiple": true }
    ]
  }
}
```

### 3.3 原生纯 IM Bot 收发协议（双接入模式）

彻底脱离 `AgentDriver` / `DriverEvent.Card` 借壳形态：

1. **入站接收（支持 Telegram 式双模式，二选一）**：
   - **长轮询拉取（最轻量）**：`GET /v1/bot/updates?offset=<seq>&timeout=30`（持专属 `bot_token`），无需插件自己监听端口，适合轻量脚本与外部进程；
   - **回调推送（托管常驻插件）**：宿主向插件 `POST /bot/event` 投递事件，插件短时返回 `202 Accepted`，长任务一律异步执行。
   - 入站事件封闭三型：`command` / `message` / `callback`（按钮点击或 A2UI 表单提交，携带 `surfaceId`、`actionId` 与表单 `dataModel` 快照）。
2. **出站发送（统一回复、主动推送与 A2UI 原位刷新）**：`POST /v1/bot/send`（持专属 `bot_token`）
   ```json
   {
     "schemaVersion": 1,
     "conversationId": "group:dev-room",
     "replyToMessageId": "msg-uuid",
     "text": "降级纯文本摘要（必填，供通知栏/检索/旧端与兜底显示）",
     "a2ui": [ ... ],
     "surfaceUpdate": { "surfaceId": "run-42", "rev": 2 },
     "inlineControls": [
       { "kind": "button", "label": "让 Reviewer 审查", "callbackData": "review:run-42" }
     ],
     "idempotencyKey": "sha256(...)"
   }
   ```
3. **宿主 5 条通信不变量**：
   - **Token 归属强校验**：`bot_token` 直接决定发声身份 `botId`，无法冒充他人；
   - **发送侧硬预算**：单聊 TCP 4096 B、群文本 32 KiB、A2UI 卡片 `CARD_BYTES = 24 KiB`（超限 `400` 拒绝不截断）、整帧 64 KiB；
   - **落库 + 真广播**：写入本地库并经 IM 协议广播给群成员与手机端，A2UI 原位更新沿用 `card_json` / `card_payload` 与 `BoardCardRev` 单调 rev 防止重启回退旧态；
   - **回声隔离（Echo Guard）**：`BotSenderId.isBotSenderId(senderId)` 为真的消息默认不再触发任何 Bot 的入站事件，彻底杜绝群内递归死循环；
   - **幂等去重**：按 `idempotencyKey` 派生稳定消息 ID（`bot-msg-<hash>`）。

### 3.4 A2UI v0.9 原生动态界面层（三端 Compose 统一渲染）

沿用本仓 N4b-2 已确立的 **A2UI v0.9 JSON 邻接表契约**（`createSurface` / `updateComponents` / `updateDataModel`，`catalogId: "https://tenon.app/catalogs/relay-v0.9.json"`），在 `:composeApp` 内实现一套原生 **`A2uiSurfaceRenderer`**，三端（Compose Desktop / Android / iOS）共用一份实现：

1. **同一套引擎通吃两大场景**：
   - **消息内定制卡片（Message Surface）**：随 `POST /v1/bot/send` 投递；支持进度条、步骤清单、代码/Diff 摘录、投票项、审批确认卡、天气/摘要卡，并支持按 `(surfaceId, rev)` **原位翻面更新**不刷屏。
   - **插件原生配置页 / 独立页（Page Surface）**：用户在设置页或 Bot 资料页点进插件页面时，宿主向插件请求对应页面 Surface（`GET /ui/surface?page=<id>`），直接以原生 Compose 页面渲染；用户修改开关/下拉框并点保存时，宿主将 `dataModel` 经 `callback` 回传插件持久化。
2. **极简受控 Catalog（视觉一致 + 零脚本注入风险）**：
   - **布局**：`Column`、`Row`、`Card`、`List`、`Tabs`、`Divider`
   - **展示**：`Text`（支持语义档位 + Markdown）、`Badge`、`Progress`、`KeyValue`、`CodeBlock`、`FileRef`
   - **交互**：`Button`、`Switch`、`Select`、`TextInput`、`ConfirmAction`
   - **设计系统约束**：插件只能声明语义色档（`primary / muted / success / warning / danger`），全部映射到 `MaterialTheme` / `Color.kt`，不破坏全端视觉与深色模式，且不允许任意 HTML/JS 注入。
3. **严格校验与坏卡兜底（沿用 N4b-2 铁律）**：
   - 发送侧与渲染侧共享校验器：拒绝非法 JSON、非 v0.9、未知 `catalogId`、重复组件 ID、悬空 `children` 引用、超 24 KiB；
   - 渲染失败时展示**可见兜底卡**（回落展示必填的 `text` 摘要 + 原因提示），绝不空白、绝不吞消息。
4. **重型页面补充**：极少数需要复杂画布/图表的插件，仍可在 `manifest.ui.webFallback` 声明本地 Web 入口，桌面端签发短效 ticket 唤起系统默认浏览器打开，不往桌面安装包塞 Chromium。

### 3.5 MCP 托管与授权挂载

- `PluginHost` 托管声明了 `mcp.server` 的插件进程，登记 `serverId (= pluginId)`、回环地址与访问 token；
- 用户在设置页（或 `plugin-mcp-bindings.json`）为各 Bot 插件勾选授权挂载的 MCP Server（支持本地托管与外部自定义 MCP）；
- 宿主在启动消费方插件时，通过 `TENON_MCP_CONFIG_FILE`（`0600` 权限）注入标准 `mcpServers` JSON；多个同类 MCP Server 以 `serverId` 隔离共存，宿主不介入 MCP 数据面。

### 3.6 落地路线与现仓代码接缝（新建 `:bot-host` 渐进替代 `:agentNode`）

为避免在功能分支中与旧 `:agentNode`（含 20+ 个历史 CLI driver 及 300+ 处构建/门禁引用）大面积冲突，宿主侧采用**新建干净模块、渐进切换、最终在 `main` 退役旧模块**策略：

| 模块 / 符号 | 改造职责 |
|---|---|
| **`:bot-host`（新建纯净模块）** | 纯 IM Bot 底座与插件/MCP 托管宿主，零 `agent`/`driver`/`worktree` 耦合：本地 Bot 注册表（手工/插件建号 + 一 Bot 一 `bot_token`）、`BotGrantPolicy` 宿主机主权授权、`GET /v1/bot/updates` 长轮询 + `/bot/event` 推送、`POST /v1/bot/send`（文本/A2UI/原位 rev 校验/帧预算硬拒/回声隔离）、`McpHostManager`（`0600` 注入 `mcpServers`）与 `GET /v1/ui/surface` 代理 |
| `:bot-im` · `BotMessageBridge` | 后续对接 `:bot-host` 的 `BotMessageSink`，把出站文本与 A2UI 卡片经宿主标准消息通道落库并广播到群与手机 |
| `:desktopApp` · `DesktopMinimalHosting` | 后续挂载 `:bot-host` 同进程回环网关，接通 `RelayController` 入站事件与出站广播；待稳定后在 `main` 退役旧 `:agentNode` |
| `:composeApp` · 新增 `A2uiSurfaceRenderer` 与群添加 Bot 弹窗 | 落地三端共享的 A2UI v0.9 原生渲染器（消息卡 + 插件页容器）；群资料「添加 Bot」按插件分组展示在线 Bot；旧写死「Agent 看板」留待 `main` 清理收口为纯底座 4 项导航 |

---

## 4. Layer 2：中立执行插件约定与 `t3code-mcp`

### 4.1 厂商中立的 Runner MCP Tool 约定（5 个异步原语）

遵循 `"profile": "runner"` 的执行插件统一暴露 5 个**不含厂商前缀**的异步 Tool，规避长任务超时并确保底层可自由替换与多实例共存：

| Tool 名称 | 核心入参 | 返回值 | 说明 |
|---|---|---|---|
| `runner_list_targets` | — | `{ healthy, targets[], projects[] }` | 探测后端存活、可用模型与项目列表 |
| `runner_open_session` | `project?`, `target?`, `options?`, `isolation?` | `{ sessionId, meta }` | 创建或绑定持久执行上下文（支持 worktree 等隔离参数） |
| `runner_start_turn` | `sessionId`, `prompt`, `outputSchema?` | `{ jobId, status: "running" }` | 异步启动一轮执行，秒级返回 |
| `runner_poll_job` | `jobId` | `{ status: "running"\|"done"\|"waiting_human"\|"failed", text?, structuredOutput?, question?, progress?, externalRef? }` | 查询执行态；`waiting_human` 表示等待人工回答 |
| `runner_cancel_job` | `jobId` | `{ cancelled: true }` | 取消运行中任务 |

### 4.2 `t3code-mcp` 实现映射（统一复用 T3 Code 全部 Agent）

通过官方 `t3` CLI 驱动本机 T3 Code 服务，零重复接入各家模型 CLI：
- `runner_list_targets` → `t3 status` + 项目/模型配置探测；
- `runner_open_session` → 绑定 `(project, provider, model, option[], worktree, branch)`，首轮后持久化 `t3ThreadId`；
- `runner_start_turn` → 后台异步运行 `t3 thread start` / `t3 thread send`（stdin 传 prompt，`--output-schema`、`--worktree`、`--wait --json`）；
- `runner_poll_job` → 退出码 `0` 记 `done`、退出码 `1` 记 `failed`、**退出码 `2` 调 `t3 thread show --json` 读取待答问题记 `waiting_human`**；
- `runner_cancel_job` → 中止等待进程并记录取消状态。

单装 `t3code-mcp` 时可启用自带的 `@t3` 直连 Bot 与 A2UI 配置页；与 `team-bot` 共存时可按需关闭直连 Bot，纯作执行后端。

---

## 5. Layer 3：角色编排插件（`team-bot`）与「Agent 生成 Bot」闭环

### 5.1 `team-bot`（GrokBot / DS-Bot 形态）

- **配置化角色与 Skills**：`roles.yaml` + `skills/*.md` 声明 `chief`、`coder`、`reviewer`、`researcher`，支持为不同角色混编不同 Runner MCP（如 `chief → llm-api` 快路由、`coder → t3code` worktree 改码、`reviewer → t3code` 另一模型或 `opencode` 独立审查）。
- **原生 A2UI 体验**：
  - 在配置页通过 A2UI 动态增删角色、切换每个角色绑定的 `runner` serverId 与模型、编辑群默认项目；
  - 在群聊中通过 A2UI 卡片原位刷新多棒任务进度（`Chief 拆解 → Coder 实现 → Reviewer 审查`），遇到 `waiting_human` 或打回时直接在卡片上提供原生操作按钮，手机一点即续跑。
- **持久化与熔断**：插件自有 SQLite 维护 `(conversationId, botId) -> (runnerServerId, sessionId)`；单次触发强制 `MAX_HOPS = 4` 上限、单步超时与随时 `/stop` 熔断；超长输出在插件层做摘要/分片以严守 Tenon 帧预算。

### 5.2 用 Agent 直接生成专属 Bot（受控自扩展）

由于 Tenon 纯 Bot 协议 + A2UI JSON 足够薄且标准，用户可在聊天中直接让 Coding Agent（如 `@coder` / `@t3`）按规范生成全新的个人 Bot 插件（例如每日新闻摘要 Bot、股票提醒 Bot、团队值班 Bot）：

1. **生成与自测**：Agent 在隔离目录写出 `manifest.json` + Bot 脚本（长轮询 `getUpdates` / `POST /v1/bot/send`）+ A2UI 配置页/卡片 JSON + 单测并验证通过；
2. **提交安装草案**：Agent 向用户发回一条带审查摘要的 A2UI 安装草案卡；
3. **人类显式确认（不可绕过的安全闸门）**：
   - 宿主展示声明的 `bots[]`、申请挂载的 MCP 列表、本地目录权限与源码路径；
   - **必须由人点击「确认安装」**，宿主才建号、签发专属 `bot_token` 并拉起进程；再由人决定拉进哪个群。
   - 严禁 Agent 静默安装可执行插件、静默拉进程或静默进群。

---

## 6. 诚实边界与 V0 实测踩点结论

以下关键边界已在本机临时测试仓通过官方 `t3` CLI 实测确认（零假绿、临时仓与临时项目已清理）：

1. **存活探针必须用真实 RPC，不能只看 `t3 status`**：实测桌面 App 在跑但后台服务未装时，`t3 status` 报 `Service: not installed`，而 `t3 thread list --json` 正常成功。`runner_list_targets` 须以真实 RPC 判活。
2. **`stdout` 与 `stderr` 必须分开解析**：实测 `t3 thread start/send --wait --json` 在退出码 `2` 时，`stdout` 为合法 JSON，`stderr` 会追加一行人类提示文本；合并 `2>&1` 会导致 JSON 解析失败。
3. **交互式 `pendingRequest`（退出码 `2`）的真实边界与规避**：
   - 实测当底层 Agent 调用 T3 交互式提问工具触发 `exit=2` 时，`t3 thread show --json` 只返回 `pendingRequestCount: 1` 与线程 `link`（不含问题正文），且 `t3 thread send` 会排队在待答请求后、**无法解锁**。
   - **V1 规避与诚实兜底**：① 在 `team-bot` 的角色 Skill 与 `outputSchema` 中约束：**需要向人类确认时，直接以普通文本或 `ask_user` 结构化输出结束本轮（不触发交互式挂起）**，用户手机回复后经 `t3 thread send` 100% 正常续跑；② 万一底层仍触发 `exit=2`，`t3code-mcp` 如实返回 `waiting_human` 并附带 `thread.link` 供点击处理，绝不静默卡死。
   - 另已实测：CLI 线程默认 `runtimeMode: "full-access"`，在隔离 `--worktree` 中真实改文件与跑单测全程无审批弹窗挂起，主仓 `main` 零污染。
4. **取消语义诚实性（CLI 无 `interrupt` 子命令）**：实测 `SIGTERM` 终止本地 `t3 thread send --wait` 后，T3 服务端上的回合仍保持 `status: "running"`。因此 V1 的 `runner_cancel_job` 语义明确为「立刻停止插件侧等待并熔断后续多角色交棒，并回传 T3 线程链接」，绝不谎称已中止服务端进程。
5. **宿主机在线与 A2UI 范围克制**：桌面或 T3 服务离线时，手机端须收到明确离线原因；A2UI 首版 Catalog 严控组件数，按 V2/V3 渐进解锁。

---

## 7. 四级递进验证方案（先低成本踩坑，再真机闭环）

每一级均包含正向验收与**反向 fail-closed 断言**，杜绝“测试绿但没测到”：

### 第 1 级：T3 CLI 可编程性 Spike（零改 Tenon 代码）
在临时 git 仓实测 5 项行为并记录真实读数：
1. `t3 status` 与 `t3 thread list --json` 机读稳定性；
2. `t3 thread start --worktree --wait --json`（stdin 传 prompt）+ `t3 thread send` 第二轮上下文连续性；
3. `--output-schema` 结构化 JSON 输出稳定性（供 Chief 路由）；
4. 触发追问时 `--wait` 是否确切返回退出码 `2`、`t3 thread show --json` 提取问题、`t3 thread send` 续跑，以及工具改文件/跑命令时的审批行为；
5. 中断等待进程后后端线程的实际状态。

### 第 2 级：Tenon 纯 Bot + A2UI 底座闭环（真手机 ↔ 桌面，0 Agent）
用 50 行极简 `echo-bot`（零 `writeScope` / 零 `driver`）在真手机与桌面联调：
- **正向**：手机群发 `/ping` 与 `@echo` → 桌面投递事件 → `echo-bot` 异步经 `POST /v1/bot/send` 返回文本 + 一张带按钮的 A2UI 卡片 → **手机真机渲染出原生卡片**，点按钮触发 `callback` 并原位更新卡片 rev。
- **反向 1（防冒充）**：用错误的 `bot_token` 或越权发声 → 宿主 `401/403` 拒收，手机 0 消息。
- **反向 2（防回声）**：Bot 回复文本含 `@echo` → 宿主不再次触发入站事件（调用次数严格为 1）。
- **反向 3（预算与坏卡）**：发送 40 KiB 超限文本或非法/超 24 KiB A2UI JSON → 发送侧 `400` 拒收；注入坏 A2UI 到渲染层 → 显示可见兜底卡不空白。
- **反向 4（离线诚实）**：杀掉插件进程后再 `@echo` → 明确报错/离线提示，不静默。

### 第 3 级：纯净度、可替换性与多 Runner 共存验证（零改宿主代码）
1. **非 Agent 纯净度**：跑通 `rss-bot + translate-mcp`（含 A2UI 配置页），证明宿主零 Agent 绑定；
2. **多 Runner 共存**：同时挂载 `t3code-mcp`（`serverId="t3code"`）与轻量 `llm-api-mcp`（`serverId="llm-api"`），`chief` 走 `llm-api`、`coder` 走 `t3code`，同名 `runner_start_turn` 零冲突；
3. **热替换与故障隔离**：只改 `roles.yaml` 切换 `coder` 后端，零改插件与宿主代码照常工作；停掉 `t3code-mcp` 时 `@chief` 仍正常响应并诚实报 `t3code` 离线。

### 第 4 级：真机端到端 Dogfood 验收
在真手机群聊里完成一次真实开发小任务（`/use <测试仓>` → `@chief` 拆解 → `@coder` 隔离 worktree 写单测 → `@reviewer` 审查并验证打回 `MAX_HOPS` → A2UI 进度卡原位刷新 → `/stop` 中断 → 重启 `team-bot` 后从 SQLite 续接原 T3 thread）。

---

## 8. 渐进开发步骤（严格按步骤解锁，绝不一口气铺开）

> **节奏纪律**：本文前七章定义的是「不把路走死的长期边界」，**不是第一期全量需求清单**。实际开发严格按以下 V0 → V4 逐级推进：每一步交付最小可用闭环并在真机用起来，**确认真痛点后再解锁下一步**，避免提前过度设计。

| 迭代 | 本步只做什么 | 本步明确不做（延后） | 完成判据 |
|---|---|---|---|
| **V0 · T3 CLI Spike** | 在临时 git 仓实测 `t3 status`、`t3 thread start/send --worktree --output-schema --wait --json`、退出码 `2` 与取消行为 | 不改 Tenon 任何生产代码 | 拿到 5 项实测读数，摸清审批与取消边界 |
| **V1 · 极简端到端闭环（核心 MVP）** | ① 宿主 3 处极小接线（去 `"ping-bot"` 硬编码、接 `onAgentPrompt`、补 `POST /v1/bot/send` 广播到群/手机 + 回声隔离、Manifest 支持多公开 `botId` + 群添加 Bot）；② `t3code-mcp`（5 个中立 `runner_*` 工具）；③ `team-bot`（读本地 `roles.yaml` + `mcp.json`，纯 Markdown 回复 + 熔断） | 不做 A2UI 渲染器、不做 BotFather UI、不做每 Bot 独立 Token、不做宿主 MCP 绑定 UI、不做第二执行插件 | 手机群里 `@chief` / `@coder` / `@reviewer` 跑通真实改码与审查闭环，并收到回复 |
| **V2 · 多执行插件与消息体验升级** | ① 接入第二个轻量 Runner（如 `llm-api-mcp`），验证 `chief` / `coder` 混编与零改代码热替换；② 引入**最小 A2UI 消息卡片**（先只做文本/进度/按钮 3–5 个核心组件 + 原位翻面刷新） | 暂不做完整 A2UI 配置页引擎与 Agent 造 Bot | 双 Runner 同群混用无冲突；长任务进度在手机原位翻面不刷屏 |
| **V3 · 开放接入与插件自配置界面** | ① 落地本地 BotFather 建号 UI、每 Bot 专属 `bot_token` 与 `GET /v1/bot/updates` 长轮询；② 扩展 A2UI 表单组件支持插件原生配置页（重型页面补本地 Web 入口）；③ 宿主提供 MCP 图形授权挂载 | 暂不做自动造 Bot | 20 行脚本持 `bot_token` 接入成功；手机/桌面可视化调整 `team-bot` 角色与 MCP 绑定 |
| **V4 · Agent 生成 Bot（自扩展生态）** | 打通「Agent 生成 Bot 插件与 A2UI 卡片/配置页 → 宿主展示安全审查草案卡 → 人类一键确认建号安装」 | 严格保持人类显式确认，不做静默自动安装 | 聊天一句话生成新 Bot，人工点确认后即刻上线可用 |
