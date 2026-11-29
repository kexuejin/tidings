# 原型 bot 化收口 · 批4 证据：73 屏覆盖对账 + 补门禁覆盖（2026-11-25）

> 工作树 `refactor/ra-orch`，起点 HEAD `dc96def8`（与 main 同步；**未新建 worktree、未合并 main**）。
> 本批改动仅三处：① gitignored 配对台账加 3 行（工作材料，不提交）；② `tools/design-screen-diff-baseline.json` 经 lead 明确授权、带 `--reason` 重投影（入库）；③ 本证据文档（入库）。
> 未改 Kotlin / Rust / 原型 HTML / 任何门禁工具；未刷其它基线；未 force-add 任何被忽略文件；未造绿。

## 0. 结论速览

| 项 | 读数 |
|---|---|
| bot 化后有效屏 | **73**（原型 `SCREENS` 数组 73 个唯一 id，派发表 73/73 有渲染函数） |
| 有实现 | **73 / 73**，每屏都给出 file:line（§2） |
| 无实现缺口 | **0** |
| 代码有、原型无 | **9**（按 §3 的计数约定） |
| 门禁覆盖 | 配对台账有效行 70 → **73**；`designScreenDiffGate` 差集键 372 → **387** |
| screen-diff 门禁 | **绿**：`[screen-diff] OK — 387 组差集无扩大（共 931 个对不上的值；基线 387 组，本轮改进 0 组）` |
| 基线重投影 | 带 reason；逐键 diff 证明**只新增 15 键（全属三屏），原 70 屏签名 0 改动、0 丢失**（§6） |
| 门禁全集 | 5 处红：3 处既有环境基线红 + 1 处既有「0 张参考图」+ **1 处本批新增真缺口**（preview 配对 3 条，§8） |

## 1. 基准为什么是 73 屏

- `prototype/relay.html` 的 `const SCREENS = [ … ];`（起 `:3225`）共 73 条屏定义；`FORMS` 的 10 条（`phone`/`tablet`/`tabland`/`full`/`compact`/`medium`/`expanded`/`wide`/`tabhost`/`settings`）是尺寸档，不是屏，不计入。
- 批1 已删 8 屏 agent 残留（`m-agents` / `m-agents-empty` / `m-agentdetail` / `d-agentdetail` / `m-workspacedetail` / `d-workspacedetail` / `m-session-detail` / `d-agents`）；这 8 个 id 在现原型全文 **0 命中**。
- 派发表 `SCREENFN` 73 键 / 73 个渲染函数全部有定义（批1 证据 §5.1）；移动端 `NAV` 4、桌面 `DVIEWS`/`DVIEW_SCREEN`/`TAB_SCREEN` 各 4，与代码 `AppNavigation.kt:76-97` / `DesktopShell.kt:105-110` 对齐。
- 因此批2+3 证据里的「78 有效行」是删屏**前**的口径；批4 一律以 73 为基准。

## 2. 73 屏逐屏覆盖清单（有实现 / 无实现 / 代码有原型无）

判定方法：用门禁自己的落点解析器（`tools/design-screen-diff.py` 的 `read_ledger` + `resolve_landing` + `_file_index`）把台账「代码落点」格解析成真实 `.kt` 文件，**73/73 全部解析成功**；下表给出每个文件里屏级 Composable 的 `file:line`。这是**实现存在性**的读数，不是像素等价的读数（像素差集见 §6，视觉帧覆盖见 §8）。

| # | 屏 id | form | 标签 | 实现落点（file:line） | 判定 |
|---|---|---|---|---|---|
| 1 | `m-home-recent` | mobile | 消息 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationsScreen.kt:102 `ConversationsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationRow.kt:136 `ConversationListDivider` | 有实现 |
| 2 | `m-home-more` | mobile | 消息·更多菜单 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationsScreen.kt:102 `ConversationsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationRow.kt:136 `ConversationListDivider` | 有实现 |
| 3 | `m-home-unread` | mobile | 消息·按未读过滤 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationsScreen.kt:102 `ConversationsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationRow.kt:136 `ConversationListDivider` | 有实现 |
| 4 | `m-home-team-folder-open` | mobile | 消息·bot组折叠（展开） | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/TeamFolderRows.kt:67 `TeamBadge` | 有实现 |
| 5 | `m-gsearch` | mobile | 消息·全局搜索 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/search/GlobalSearchScreen.kt:86 `GlobalSearchScreen` | 有实现 |
| 6 | `m-gsearch-empty` | mobile | 消息·全局搜索·空态 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/search/GlobalSearchScreen.kt:86 `GlobalSearchScreen` | 有实现 |
| 7 | `m-sendfolder` | mobile | 发文件夹 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 8 | `m-folderin` | mobile | 收文件夹 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 9 | `m-histsearch` | mobile | 会话内历史搜索 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/HistorySearchOverlay.kt:115 `HistorySearchOverlay` | 有实现 |
| 10 | `m-histdate` | mobile | 会话内历史搜索·日期 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/HistorySearchOverlay.kt:115 `HistorySearchOverlay` | 有实现 |
| 11 | `m-screencard` | mobile | 屏幕协助历史卡 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 12 | `m-chat` | mobile | 聊天·私聊 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 13 | `m-chat-more` | mobile | 聊天·更多功能 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/MessageComposer.kt:293 `MentionDropdownItems` | 有实现 |
| 14 | `m-chat-solo` | mobile | 聊天·会话切换 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 15 | `m-chat-group` | mobile | 聊天·群聊 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 16 | `m-chat-group-more` | mobile | 聊天·群聊·更多功能 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/MessageComposer.kt:293 `MentionDropdownItems` | 有实现 |
| 17 | `m-groupcreate` | mobile | 建群对话框 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationsScreen.kt:102 `ConversationsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/conversations/ConversationRow.kt:136 `ConversationListDivider` | 有实现 |
| 18 | `m-createws` | mobile | 关联bot工作目录建群 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/WorkspaceGroupCreateDialog.kt:91 `WorkspaceGroupCreateDialog` | 有实现 |
| 19 | `m-chat-workspace` | mobile | bot协同群聊 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/GroupProgressBar.kt:37 `GroupProgressBar` | 有实现 |
| 20 | `m-msgmenu` | mobile | 长按消息菜单 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 21 | `m-groupinfo` | mobile | 群信息与成员 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/GroupInfoDialog.kt:102 `GroupInfoDialog` | 有实现 |
| 22 | `m-nodes` | mobile | 节点 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 23 | `m-addnode` | mobile | 添加节点·扫码 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 24 | `m-addnode-fill` | mobile | 添加节点·填地址 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 25 | `m-nodes-empty` | mobile | 节点·空态 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 26 | `m-myqr` | mobile | 节点·我的二维码 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 27 | `m-nodedetail` | mobile | 节点详情 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/nodes/NodesScreen.kt:103 `NodesScreen` | 有实现 |
| 28 | `m-cabinet` | mobile | 文件柜·我的 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/cabinet/CabinetScreen.kt:159 `CabinetScreen` | 有实现 |
| 29 | `m-cabinet-peer` | mobile | 文件柜·同事的 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/cabinet/CabinetScreen.kt:159 `CabinetScreen` | 有实现 |
| 30 | `m-settings` | mobile | 设置 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsScreen.kt:73 `SettingsScreen` | 有实现 |
| 31 | `m-set-profile` | mobile | 设置·编辑资料 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsScreen.kt:73 `SettingsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsProfileSubpage.kt:70 `ProfileFormCard` | 有实现 |
| 32 | `m-set-avatar` | mobile | 设置·上传头像 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SetAvatarPage.kt:101 `SetAvatarPage` | 有实现 |
| 33 | `m-set-conn` | mobile | 设置·连接 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsScreen.kt:73 `SettingsScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsConnectionSubpage.kt:105 `SettingsConnectionSubpage` | 有实现 |
| 34 | `m-set-notify` | mobile | 设置·通知 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsNotifySubpage.kt:36 `SettingsNotifySubpage` | 有实现 |
| 35 | `m-set-appear` | mobile | 设置·外观 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsAppearSubpage.kt:23 `SettingsAppearSubpage` | 有实现 |
| 36 | `m-set-caps` | mobile | 设置·bot能力声明 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsCapsSubpage.kt:39 `SettingsCapsSubpage` | 有实现 |
| 37 | `m-set-plugins` | mobile | 设置·插件管理 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsPluginsSubpage.kt:135 `SettingsPluginsSubpage` | 有实现 |
| 38 | `m-set-data` | mobile | 设置·数据与存储 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsDataSubpage.kt:117 `SettingsDataSubpage` | 有实现 |
| 39 | `m-set-diag` | mobile | 设置·诊断 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsDiagSubpage.kt:104 `SettingsDiagSubpage` | 有实现 |
| 40 | `m-insets` | mobile | 适配对照 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/AdaptiveDiagDialog.kt:69 `AdaptiveDiagDialog` | 有实现 |
| 41 | `d-chat` | desktop | 会话视图 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |
| 42 | `d-histsearch` | desktop | 会话内历史搜索（桌面·居中 dialog） | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopHistorySearch.kt:104 `DesktopHistorySearchDialog` | 有实现 |
| 43 | `d-home-more` | desktop | 平板宿主·工具栏更多菜单 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopShell.kt:208 `DesktopShell` | 有实现 |
| 44 | `d-chat-group` | desktop | 会话视图·群聊 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 45 | `d-groupcreate` | desktop | 建群对话框 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/GroupCreateDialog.kt:78 `GroupCreateDialog` | 有实现 |
| 46 | `d-createws` | desktop | 关联bot工作目录建群（桌面） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/WorkspaceGroupCreateDialog.kt:91 `WorkspaceGroupCreateDialog` | 有实现 |
| 47 | `d-wsgrant` | desktop | bot工作区权限与协同管理（桌面） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/SetGroupAgentWorkspacesDialog.kt:183 `SetGroupAgentWorkspacesDialog` | 有实现 |
| 48 | `d-grantqr` | desktop | bot配对码（桌面） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/WorkspaceQrDialog.kt:43 `WorkspaceQrDialog` | 有实现 |
| 49 | `d-files` | desktop | 文件视图 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopFilesPane.kt:135 `FilesPane` | 有实现 |
| 50 | `d-cabinet` | desktop | 文件柜视图 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/CabinetPane.kt:111 `CabinetPane` | 有实现 |
| 51 | `d-nodes` | desktop | 节点视图 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopNodesPane.kt:145 `NodesPane` | 有实现 |
| 52 | `d-empty` | desktop | 空态·首次打开 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 53 | `d-nosel` | desktop | 空态·未选会话 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 54 | `d-filesempty` | desktop | 空态·无文件 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopFilesPane.kt:135 `FilesPane` | 有实现 |
| 55 | `d-nomatch` | desktop | 空态·搜索无结果 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 56 | `d-folder` | desktop | 文件夹卡片 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopFilesPane.kt:135 `FilesPane` | 有实现 |
| 57 | `d-resume` | desktop | 断点续传（仅入站） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopFilesPane.kt:135 `FilesPane` | 有实现 |
| 58 | `d-transferlog` | desktop | 设置窗·传输记录 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopTransferLogPane.kt:76 `DesktopTransferLogPane` | 有实现 |
| 59 | `d-search` | desktop | 全局搜索 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 60 | `d-search-empty` | desktop | 全局搜索·无结果 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopConversationsPane.kt:121 `ConversationsPane` | 有实现 |
| 61 | `d-capture` | desktop | 截图·框选提示 | desktopApp/src/main/kotlin/com/kapp/tenon/desktop/capture/CaptureOverlayView.kt:106 `CaptureOverlayView` | 有实现（宿主轨） |
| 62 | `d-capture-tools` | desktop | 截图·工具条 | desktopApp/src/main/kotlin/com/kapp/tenon/desktop/capture/CaptureOverlayView.kt:106 `CaptureOverlayView` | 有实现（宿主轨） |
| 63 | `d-reqscreen` | desktop | 请求查看屏幕 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/RemoteViewSessionDialog.kt:150 `RemoteViewSessionDialog` | 有实现 |
| 64 | `d-sharescreen` | desktop | 同意并选屏（被看方） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/RemoteViewSessionDialog.kt:150 `RemoteViewSessionDialog` | 有实现 |
| 65 | `d-viewscreen` | desktop | 观看屏幕（查看方） | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/components/RemoteViewSessionDialog.kt:150 `RemoteViewSessionDialog` | 有实现 |
| 66 | `d-settings` | desktop | 设置窗·身份与连接 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopSettingsChrome.kt:207 `DesktopSettingsTitleBar`<br>composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsScreen.kt:73 `SettingsScreen` | 有实现 |
| 67 | `d-settings-plugins` | desktop | 设置窗·插件管理 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsPluginsSubpage.kt:135 `SettingsPluginsSubpage` | 有实现 |
| 68 | `d-settings-data` | desktop | 设置窗·数据与存储 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/settings/SettingsDataSubpage.kt:117 `SettingsDataSubpage` | 有实现 |
| 69 | `d-settings-desk` | desktop | 设置窗·桌面 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/DesktopSettingsChrome.kt:207 `DesktopSettingsTitleBar` | 有实现 |
| 70 | `d-settings-ime` | desktop | 设置窗·输入法自检 | composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/desktop/ImeSmokePane.kt:98 `ImeSmokePane` | 有实现 |
| 71 | `d-tray` | desktop | 托盘态 | desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopWindow.kt:525 `DesktopMainWindow` | 有实现（宿主轨） |
| 72 | `d-drop` | desktop | 拖放悬停 | desktopApp/src/main/kotlin/com/kapp/tenon/desktop/DesktopHosting.kt:997 `DesktopDropOverlay` | 有实现（宿主轨） |
| 73 | `d-emoji` | desktop | 表情面板 | composeApp/src/commonMain/kotlin/com/kapp/tenon/feature/chat/ChatScreen.kt:139 `ChatScreen` | 有实现 |

**数字**：73 屏中 **73 有实现、0 无实现缺口**；其中 mobile 40 / desktop 33；4 屏（`d-capture` / `d-capture-tools` / `d-tray` / `d-drop`）是宿主轨实现（AWT / 全屏覆盖窗 / DnD 遮罩），只有代码落点、没有 Layoutlib 可拍的视觉帧，这是**视觉证据**缺口，不是实现缺口。

## 3. 「代码有原型无」清单（Z = 9）

计数约定：同一页的手机/桌面共享实现算 1；侧栏里指向**已有原型屏**的新入口不算新屏，单列说明。逐条都有源码键/符号佐证，原型侧对应用词全文 0 命中（已逐词 `grep`）。

| # | 代码里的页 / 层 | 源码佐证 | 原型侧 |
|---|---|---|---|
| 1 | 设置·接入与通道 | `SettingsPageChrome.kt:461 SETTINGS_PAGE_ACCESS`、`DesktopSettingsChrome.kt:152 AccessChannel` | 「接入与通道」0 命中 |
| 2 | 设置·自动化任务控制台 | `SettingsPageChrome.kt:466 SETTINGS_PAGE_AUTOMATION` | 「自动化任务」0 命中 |
| 3 | 设置·宿主授权 | `SettingsPageChrome.kt:475 SETTINGS_PAGE_HOST_AUTH` | 「宿主授权」0 命中 |
| 4 | 设置·版本与更新 | `SettingsPageChrome.kt:488 SETTINGS_PAGE_UPDATE`、`DesktopSettingsChrome.kt:189 Update` | 「版本与更新」0 命中 |
| 5 | 设置·输入法自检（手机整页） | `SettingsPageChrome.kt:498 SETTINGS_PAGE_IME` | 原型只有 `d-settings-ime`，无 `m-set-ime` |
| 6 | 设置·信任的设备（桌面） | `DesktopSettingsChrome.kt:140 TrustedDevices` | 「信任的设备」0 命中 |
| 7 | 主支线（Quest） | `AppNavState.kt:155 openQuestChat`、`App.kt:562-576`、`QuestDiffReviewPanel.kt:49`、`QuestTerminalLogPanel.kt:53` | 无 quest 屏（`grep quest` 只命中 request 一词） |
| 8 | 作战室（干预与 diff 复核层） | `QuestInterventionDialog.kt:34`、`App.kt:568-576` | 「作战室」0 命中 |
| 9 | Subagent 白盒 | `SubagentWhiteboxView.kt:50`、`App.kt:565-568`、`DesktopShell.kt:869-871` | `subagent` 0 命中 |

另：`DesktopSettingsChrome.kt:178 Transfers` 是桌面侧栏**多出来的一条入口**，它落到的 `d-transferlog` 本身在原型里有屏，故不计入 Z=9；它只是侧栏结构差异。

## 4. 桌面屏重新对账（旧 Tauri 时代结论作废）

旧结论基于 Tauri WebView 时代的桌面形态，本批按当前树重新读数：

- 33 个 `d-*` 屏的落点分布在 `composeApp/.../ui/desktop/*`（`DesktopShell` / `ConversationsPane` / `FilesPane` / `NodesPane` / `DesktopSettingsChrome` 等）、`composeApp/.../feature/*`（与手机共用的 `ChatScreen` / 各设置子页 / `RemoteViewSessionDialog`）、`composeApp/.../ui/components/*`（各对话框），以及 `desktopApp/.../desktop/*`（4 个宿主轨：`CaptureOverlayView` / `DesktopWindow` / `DesktopHosting`）。逐屏 file:line 见 §2 第 41–73 行。
- 桌面左栏 4 项（`chat` / `files` / `cabinet` / `nodes`）与原型 `DVIEWS` 4 项一致；批2 已把 `DesktopShell.kt:98` KDoc 从「五视图」改为「四视图」，`DesktopNavigation.kt:58-74` 改「两个视图」徽标。
- 桌面设置窗 13 项 vs 原型 5 项（多 `TrustedDevices` / `AccessChannel` / `Transfers` / `Update`，以及原型没有的入口结构），细节见 §3 与 `DesktopSettingsChrome.kt:131-201`。
- 这不是「桌面缺 36 屏」：那 36 是旧口径里按 Web UI 帧数算的差，本次逐屏核实为 33 屏全部有当前实现落点。

## 5. 三屏补进配对台账（gitignored 工作材料）

台账路径 `docs/plans/2026-10-10-relay-screen-pairing-ledger.md`（`.gitignore:3 /docs/plans/`），按现有 8 列表格格式在表尾追加 3 行，**末列不以「已撤」开头**，因此进入 `read_ledger()` 的有效集；landing 一律指向真实实现：

| 屏 id | 落点格（本批新增） | 真实实现 |
|---|---|---|
| `m-set-plugins` | `feature/settings/SettingsPluginsSubpage.kt` | `SettingsPluginsSubpage.kt:135`，手机路由 `App.kt:714` |
| `d-settings-plugins` | `feature/settings/SettingsPluginsSubpage.kt` | 与手机共用同一二级屏，桌面入口 `DesktopSettingsChrome.kt:168-171`（注释逐字写「原型 m-set-plugins / d-settings-plugins」） |
| `m-home-team-folder-open` | `feature/conversations/TeamFolderRows.kt` | `TeamFolderRows.kt:67 TeamBadge` / `:121 TeamLabelRow` / `:152 TeamMemberRow` |

台账**不提交**（AGENTS §7：工作材料不入库，也不为绿而 force-add）。

## 6. screen-diff 基线重投影与逐键保证（lead 明确授权）

补台账后直接跑 `--check` 曾报 **15 组新红**：三屏共 42 个差集值。根因不是代码退化，而是基线 `rowCount=70`（73−3）、signature 里完全没有这三屏的键，`ratchet()` 把新键的空旧值当基线，全部算「新增」。

- 授权：lead 明确授权「带 `--reason` 重投影，把三屏纳入」，并要求逐键证明只有这三屏的键被加入、原 70 屏签名一字不变。
- **动手前的等价比对**（用 `/tmp` 临时台账，仓内台账当时未动）：`collect()` 得到 387 组键，与旧基线 372 组相比 **ADDED 15 / LOST 0 / CHANGED 0**，15 键全属三屏。这同时证明新落点进入 `exclude` 集合后**没有**改变任何已有屏的切片。
- 执行的命令（不是裸刷，带 reason）：
  ```
  python3 tools/design-screen-diff.py --root . --all --baseline \
    --reason "补门禁覆盖：m-set-plugins/d-settings-plugins/m-home-team-folder-open 三屏新纳入 gitignored 配对台账，新键无基线故按授权重投影；逐键 diff 证明仅新增这 15 组键，原 70 屏签名一字不变；未改任何已有屏判据，未改门禁工具"
  ```
- 重投影后逐键 diff（`/tmp/screen-diff-baseline-before-batch4.json` vs 现基线）：

  | 项 | 读数 |
  |---|---|
  | signature 键数 | 372 → **387** |
  | rowCount | 70 → **73** |
  | generatedAt | `1ffaacbb0b7b` **未变**（原型未改） |
  | ADDED | **15**，全部属于 `m-set-plugins` / `d-settings-plugins` / `m-home-team-folder-open` |
  | LOST | **0** |
  | CHANGED（已有键的值变化） | **0** |

  15 个新增键：`m-set-plugins` 5（font-size proto/code、spacing proto/code、radius proto）、`d-settings-plugins` 5、`m-home-team-folder-open` 5（含 font-weight proto）。
- 重投影后 `--check`：**OK — 387 组差集无扩大（共 931 个对不上的值；基线 387 组，本轮改进 0 组）**；`./gradlew :designScreenDiffGate` **BUILD SUCCESSFUL**。

## 7. 台账机制问题（需人裁决，本批不改）

**现象**：配对台账被 `.gitignore:3 /docs/plans/` 排除，而 `tools/design-screen-diff.py:1384-1414` 的 `read_ledger()` / `withdrawn()`、`tools/design-preview-pairing.py:360` 的 `read_ledger()`、`tools/design-form-pairing.py` 读的**正是这个文件**。于是：

1. 本机绿：本地台账已标 8 个 agent 残留屏「已撤」、并已补三屏；
2. 别人 clone 后**没有该台账**：`design-screen-diff.py:2036-2050` 默认打印 `SKIP — 配对台账不存在…缺输入 = 没验到，这不是通过` 并**退出 0**（`--require-artifact` 才会硬失败）——按 AGENTS §2.7-3 这是诚实的，但门禁被静默降级成「没验到」，CI 上看起来还是绿的；
3. 对方若持一份**旧台账**（8 屏未标 withdrawn）：8 条 `|__error__` 会重新判红（`原型派发表里没有这一屏`），与批2 证据 §5 反向读数一致。

这正是 AGENTS §2.7-3「门禁必须只依赖仓库内容」的判定：门禁的判据落在被忽略的工作材料上，同一份代码在不同机器上有三种不同结论。**本批不 force-add 台账、不改门禁工具**，只把它作为需人裁决项记录。两种解法：

- **解法 A：台账入库为真源。** 把配对台账从 `docs/plans/` 移出、纳入版本控制（例如 `design/screen-pairing-ledger.md`），同步改三个工具的 `LEDGER_REL` 与三处门禁清单（AGENTS §1 末：AGENTS / README / CI 同源）。优点：判据可复现，`withdrawn` 与三屏覆盖跟着代码走；代价：台账是人工签字的工作材料，入库后每次配对变动都要走评审，且历史签收栏会进入公开仓。
- **解法 B：`withdrawn` 从原型 + 基线自动推导。** 不再把「已撤」写在台账末列，而由工具判定：原型派发表里没有的 id = 已撤（对应 `read_ledger()` 现在跳过 `__error__` 的机制），三屏这类「原型有、台账无」的行由门禁自动纳入并从基线推导新键。优点：判据只剩仓库内容；代价：要把「已撤」的语义、签收状态与新键重投影的授权逻辑写进工具（属于改门禁工具），且会改变现有 70 屏的差集口径，需要一次有评审的重投影。

两解法的共同前提：都需要人拍板「台账到底是工作材料还是产品契约」，本批不替产品决定。

## 8. 验证读数

| 项 | 结果 |
|---|---|
| `python3 tools/design-screen-diff.py --root . --all --check` | **OK** — 387 组差集无扩大（931 个对不上的值，改进 0 组） |
| `./gradlew :designScreenDiffGate` | **BUILD SUCCESSFUL**（13s） |
| 三屏覆盖差集测试（旧台账 vs 现台账） | 旧台账 `--screen m-set-plugins` / `--screen d-settings-plugins` / `--screen m-home-team-folder-open` 全部输出 `共 0 屏`（管不到）；现台账分别输出 14 / 12 / 16 处差集，**证明三屏已被门禁实际测量** |
| `./gradlew :composeApp:jvmTest :composeApp:testAndroidHostTest --rerun-tasks --max-workers=1` | **BUILD SUCCESSFUL**；XML 计数 `jvmTest 824 tests / 0 failures / 0 errors`、`testAndroidHostTest 415 tests / 0 failures / 0 errors`，**无回退** |
| AGENTS §1 门禁全集 + 七个设计门（`--continue --max-workers=1`，134 tasks） | **BUILD FAILED in 6m 11s**，55 executed / 79 up-to-date；5 处红逐条见下 |

**5 处红逐条分类**（不掩盖、不刷基线）：

1. `:core:jvmTest` **红**（1143 tests / 10 failed / 34 skipped）——`DeviceTrustPolicyStoreTest` 4 条 + `SecretlessPairingAdmissionTest` 6 条，`UnsatisfiedLinkError` / `NoClassDefFoundError`；本机缺 luciola 原生库（配置期已打印 `TENON_LUCIOLA_NATIVE=…`）。**既有环境基线红，与本批无关**（批2 证据 §6 已记）。
2. `:agentNode:test` **红**（719 tests / 1 failed / 1 skipped）——`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`。**既有基线红**。
3. `:desktopApp:test` **红**（194 tests / 1 failed）——`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`。**既有基线红**。
4. `:designDupFrameGate` **红**——`0 张参考图`（`androidApp/src/screenshotTestDebug/reference` 下无 PNG），诚实的空集拒绝，未用 `--allow-empty` 掩盖。**既有环境红**。
5. `:designPreviewPairingGate` **红（本批新增，真实缺口，按 lead 裁决保留）**——3 条新判定：
   - `m-set-plugins|(未列帧)：声明无帧`
   - `d-settings-plugins|(未列帧)：声明无帧`
   - `m-home-team-folder-open|ChatHomeTeamFolderExpandedPhonePreview：跨域`

   前两条的根因是全仓**没有任何 `@Preview` 渲染 `SettingsPluginsSubpage`**（已逐文件 grep 确认），台账只能诚实写「无本屏预览」，量具把新出现的「声明无帧」判成新坏；后一条的根因是那帧（`ScreenshotPreviewsChat.kt:291`）实际渲染 `ConversationsScreen`，而本行落点按要求写 `TeamFolderRows.kt`，量具按函数体判「跨域」。**这 3 条不是环境债、不是量具误报，是「补 preview 帧 / 修正落点标注」的后续工作**。按 lead 裁决**不重投影 `tools/design-preview-pairing-baseline.json`**，因为把「没验到」记进基线等于把没验到当通过（AGENTS §2.7-3）。

其余设计门状态：`:designIconGate` OK（有设计源 sha 警示）、`:designConvergeGate` OK（有 sha 警示）、`:designFormPairingGate` OK（基线 4 条形态债，当前 4 条，无退化）、`:designDpDebtGate` 诚实 SKIP（产物不存在）、`:orchestratorCutoverGate` 诚实 SKIP（守卫对象已消失，不是通过）。

## 9. 诚实边界

- 实现覆盖是「落点解析成功 + 文件里有屏级 Composable」的读数，**不是像素等价**：§6 里 931 个对不上的值是已知差集存量（含量具盲区），本批只把它们中属于三屏的 15 组按授权纳入基线，未改任何代码像素。
- 未做浏览器真机截图目视；4 个宿主轨屏没有 Layoutlib 帧；三屏的像素级一致性未经真机确认。
- 三屏的 preview 缺口（§8 第 5 条）**未修**，按裁决保留为真实欠债；后续要么补 `SettingsPluginsSubpage` 的 `@Preview`，要么为 `m-home-team-folder-open` 写直接渲染 `TeamFolderRows` 的帧/修正落点标注。
- 配对台账是 gitignored 工作材料，未提交；`design-screen-diff-baseline.json` 的重投影经 lead 明确授权且做了逐键反向证明；preview 配对基线未动。
- 未改 Kotlin / Rust / 原型 HTML / 门禁工具 / 其它基线；未 force-add；未合并 main；未以 SKIP 冒充通过。
