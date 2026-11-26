# 原型稿 → 实现对账（收口第二步）

> 界面是硬需求（用户既定纪律）。以 prototype/relay.html 三端合一原型为准，核对 Compose UI + 桌面 Web UI 覆盖缺口。
> 全部只读核实、未跑编译，主线 186 提交。这是停 Rust 后 UI 工作的输入清单。

## 0. 口径纠正：原型的真实规模

之前 README 写的"73 屏 / 116 帧"是**过时产品口径**，不能当基准。以源码为准：

| 来源 | 真实数字 |
|---|---|
| `relay.html:3245-3344` SCREENS 数组 | **81 个定义屏**（移动 45 + 桌面 36）—— 这是"定义了哪些屏"的基准 |
| `relay.html:3363-3375` FORMS | **10 档外壳形态**（移动 phone/tablet/tabland/full + 桌面 compact/medium/expanded/wide/tabhost/settings） |
| `shots-manifest.json` | **117 帧**覆盖 74 屏（帧=屏×形态/主题/字号/瞬态；7 屏有定义但未截图） |
| `README.md` | "73 屏 / 116 帧" 是陈旧约数（分项 39+32=71 都凑不到 73） |

⚠️ 清单 `source.sha256=d337d299…` 与当前 HTML 实测 `f7b00d70…` 不符——**截图清单比当前原型旧**，帧数需重拍对齐（非阻断，但要记）。

屏（81）⊃ 已截屏（74）⊃ 帧（117 的覆盖）；屏与形态是两个正交维度。

## 1. 移动端 Compose UI 覆盖：45 屏中 43 有实现

- **已覆盖 43 屏**：5 底栏页（消息/文件柜/节点/Agent 看板/设置）+ 聊天（私聊/群聊/工作区协同共一份 ChatScreen）+ 全局搜索 + 历史搜索 + 扫码 + 节点详情 + Agent/工作区/会话详情 + 8 个设置二级页 + 建群/工作区弹层等。佐证：`App.kt` when 路由、`design-screen-diff-baseline.json`（恰好 43 id）。
- **明确缺口 1 个**：`m-set-plugins`「设置·插件管理」——composeApp 内无插件管理 UI，只有未落地规范 `plugin-management-ui-prototype-spec.md`。
- **形态差 1 个**：`m-home-team-folder-open` 行为已覆盖（expandedTeamConvs 状态）但无独立可导航屏 id。
- **额外（代码走在原型前）**：自动化控制台、宿主授权、更新、输入法自检、团队详情、支线作战室等；平台壳特屏（外链配对确认、平板两栏外壳）。

**移动端口径**：把"独立屏"与"同屏状态/弹层"分开算；真正要补画的只有**插件管理页**。

## 2. 桌面 Web UI 覆盖：36 屏中仅 5 全覆盖、6 部分、25 缺口

技术栈：Lit 3.3.3 + @a2ui/lit + Tauri invoke，单文件 `desktop-native/ui/index.html` → `main.ts`。已实现视图：会话列表、聊天工作区（消息流+主题过滤+任务/审批卡+A2UI卡）、看板、群管理、插件列表、插件自带页(iframe)、设置、传输空壳、A2UI 渲染器、i18n。

**全覆盖（5）**：`d-chat`、`d-nosel`、`d-filesempty`、`d-settings-plugins`、`d-tray`（Rust 原生托盘）
**部分覆盖（6）**：`d-chat-group`、`d-files`（传输页空壳）、`d-agents`（看板≠四层工作区视图）、`d-empty`、`d-transferlog`、`d-settings`（无身份与连接）
**缺口（25）**，按优先级分组：
- 会话/搜索：`d-histsearch`、`d-nomatch`、`d-search`、`d-search-empty`、`d-home-more`
- 建群与工作区协同：`d-groupcreate`、`d-createws`、`d-wsgrant`、`d-grantqr`、`d-agentdetail`、`d-workspacedetail`
- 节点/文件柜：`d-nodes`（无节点屏/命令）、`d-cabinet`、`d-folder`、`d-resume`
- 屏幕共享全套：`d-capture`、`d-capture-tools`、`d-reqscreen`、`d-sharescreen`、`d-viewscreen`
- 设置子系统：`d-settings-data`、`d-settings-desk`、`d-settings-ime`
- 交互态：`d-drop`、`d-emoji`

**"界面存在 ≠ 真接通"区域**（对账要分开记）：
- `relay-transfers` 传输页数组恒空，`cmd_transfers` 从未被调用（后端 `/v1/transfers` 本身就是空壳，见能力矩阵）
- `relay-chat`/`onSend`/`onBotCard` 是死代码（renderScreen 从不渲染），`cmd_bot_card` 不可达
- 群管理"邀请/移除"只写状态文案，未落命令

## 3. 门禁与约束（界面硬需求的守门）

- `check-design-palette.py --css-vars` 扫**两处**：原型 relay.html + 桌面 theme.css；theme.css 色值不许另立、变量要有 fallback、深色必须覆盖；缺文件=FAIL。
- `designScreenDiffGate` 用 `design-screen-diff-baseline.json` 守 43 个配对屏 id；移动新增屏要同步基线（经评审、不裸刷）。
- `designLocaleParityGate` Web 侧：新 UI 已有 i18n.ts/t()（AGENTS 里"新 UI 无 i18n 层"是旧描述），新增文案走 t()。
- 截图清单哈希已旧：重拍 117 帧并更新 shots-manifest 是对账后续项。

## 4. 结论与后续 UI 工作方向

停 Rust 后，界面侧的真实待办（按价值排序）：
1. **移动端**：补插件管理页 `m-set-plugins`（唯一明确缺屏，规范已有）
2. **桌面端**：补 25 个缺口屏，优先节点/文件柜（`d-nodes`/`d-cabinet`）、建群协同、屏幕共享——这几块与 IM 核心能力相关，不是纯展示
3. **接通**：传输页接真命令（但后端 `/v1/transfers` 空壳，需先定桌面 A/B 定位才知要不要补）、清死代码
4. **收尾**：重拍截图清单对齐 117 帧、README 口径改 81 屏/117 帧

## 5. 诚实边界

- 未跑 gradle/截图/门禁（磁盘 1.4Gi）；覆盖判断基于源码静态核对，`designScreenDiffGate` 等是否真绿未实测
- 桌面 25 缺口是"原型定义了 Web UI 没画"，其中不少（屏幕共享、建群协同）依赖后端能力，后端本身在能力矩阵里是🟡/⬛——**画 UI 不等于功能可用**
- "全覆盖 5/部分 6/缺 25"是行为级粗分，部分屏（如 d-agents 用看板代替）属"形似神不似"，逐像素对账未做
