# N4c：桌面 Web 六屏 ↔ 旧 Compose 九屏 语义对齐表

> task-37。用户裁决：旧 Compose 九屏**移动端保持不动、不删**；新桌面 Web UI 方向正确，
> 不重画。本表证明两端**领域模型同源、外壳各平台独立**（AGENTS §2.6 组件复用纪律在
> 跨技术栈后的形态），不是把桌面屏照搬成第二套领域。

## 1. 两侧清单（实测，来自代码/已入库证据）

**新桌面 Web 六屏**（`desktop-native/ui/src/main.ts` nav + `screens.ts`；N4b-3 无障碍树实测）：
`会话` / `聊天` / `插件` / `群管理` / `设置` / `传输`。

**旧 Compose 九屏**（`composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/` 的 9 个屏目录，
与 `2026-11-20-ui-design.md §2.1` 的取舍表一致）：
`Conversations` / `Chat` / `Nodes` / `Group` / `Scan` / `Search` / `Settings` / `Cabinet` /
`Agents+Automation`。

## 2. 逐屏映射

| Web 六屏 | Compose 九屏 | 取取舍（来自 ui-design §2.1） | 领域模型归属 | 外壳差异 |
|---|---|---|---|---|
| 会话（列表 + 空态出路） | Conversations | 保留 | Rust `Conversation` / `Message` | Web：Lit `relay-conversation-list`；Compose：`ConversationsScreen` |
| 聊天（消息流/输入/@bot/A2UI） | Chat + Group（群模式并入 Chat） | 保留；agent 卡片改通用 A2UI | Rust 会话编排 + `bot-rpc`/`bot-stream` 两帧 | Web：`relay-chat` + `a2ui-container`；Compose：`ChatScreen` + A2UI renderer |
| 群管理（成员列表里的 bot） | Group 的成员管理 | 保留；bot 以群成员身份同列 | Rust `VirtualAgentMember` / `AgentSenderId`（单一来源） | Web：`relay-groups`（与安装插件同页动作）；Compose：群成员面板 |
| 插件（列表/启停/装 .ffp） | **无对应**（新增，桌面专属） | 阶段 2 新增；手机端无插件运行时 | Rust 插件运行时 manifest / Seam / slot；`cmd_plugin_*` → `/v1/plugin*` | Web：`relay-plugins`；Compose：无（有意能力不对称） |
| 设置（主题三态/语言/flavor/关于） | Settings | 保留 | `AppFlavor` + 主题 token（Color.kt 权威） | Web：CSS 变量 `--relay-*`；Compose：`SettingsScreen` + MaterialTheme |
| 传输（文件传输列表 + 选文件） | Cabinet（文件柜）+ 部分 Scan | 保留文件能力；传输入口独立 | Rust 传输通道 + 文件卡 `content_payload` | Web：`relay-transfers`；Compose：`CabinetScreen` |

**Compose 独有、Web 暂未提供（不是删除，是移动端保留 + 桌面尚未做）**：

| Compose 屏 | 状态 | 说明 |
|---|---|---|
| Nodes（设备发现/配对） | 移动端保留 | 桌面 Web 的「会话」空态按钮「发现附近设备」复用同一 Rust 发现能力，没有独立一级屏 |
| Scan（扫码配对） | 移动端保留 | Web 尚未做扫码 UI；配对协议在 Rust 核心，不依赖屏幕形态 |
| Search（全局搜索） | 移动端保留 | Web 尚未做搜索 UI；FTS 不变量在 Rust 存储层，与 UI 无关 |
| Agents / Automation | **按裁决删除专属控制台** | bot 降为插件：管理入口 = 群成员列表里的 bot + 插件页；不在 Web 九屏/六屏里复活控制台。platformBoundaryGate 守这条边界 |

## 3. 为什么这是"同源而非照搬"

- **领域模型同源**：两端都只消费 Rust 核心的同一套类型与帧——会话/消息、`VirtualAgentMember`
  身份、`bot-rpc`/`bot-stream`、文件卡、插件 manifest。桌面 Web 走 Tauri `invoke` 白名单
  （`cmd_plugin_*` / `cmd_transfers` / `cmd_flavor`），最终转发到 N1 真裁决的 `/v1/plugin*`
  与 `/v1/transfers`（N4b-3 证据 §1）；Compose 走 `:app` 领域层到同一控制面。
- **外壳各平台独立**：桌面用 Lit + CSS 变量，移动端用 Compose + MaterialTheme；同一语义
  不共享组件代码（跨栈共享组件不可行），共享的是**领域事实与色值权威源**。
- **色值单一来源**：`desktop-native/ui/src/theme.css` 文件头声明 Color.kt 为唯一权威源，
  每个变量注释对应一个 `Color(0xFF…)`；`check-design-palette.py --css-vars` 现在对拍
  声明集（本任务扩展），硬编码色值/死变量/深色漏覆盖即红。
- **能力不对称是有意的**：手机端无插件管理、无 slot，只看 A2UI 通用卡片；桌面做插件页
  与 slot。界面上要说明这一点，不靠"两端长得一样"来假装共享。

## 4. 反向验证（证明门禁真能扫到新 UI）

见 [2026-11-20-n4c-assets-alignment.md](2026-11-20-n4c-assets-alignment.md)：
- 往 `desktop-native/ui/src/theme.css` 注入 `#6B4EE6` → `--css-vars` 红；移除 → 绿；
- 往 `desktop-native/ui/src/relay-catalog.ts` 注入硬编码中文 → Web CJK 棘轮红；移除 → 绿。
