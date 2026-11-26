# U4：移动端界面对齐（底导五项 / 看板 / Bot / 插件 / #主题）证据

> task-41，分支 `refactor/u4-mobile`（基于主线 `2bd1e7af`）。
> 依据 `MOBILE-UI-ALIGNMENT.md` / `2026-11-20-web-ui-redesign-final.md §8` /
> `WEB-UI-DESIGN-SEC1B-CHANNELS.md`（#主题增量）/ `WALKTHROUGH-GAPS.md`（P0 增量）。
> 口径：文字入库、截图不入库；**UI 已表达但域层未接线 = 未验到，不写成通过**。

---

## 1. 主体交付

| 项 | 实现 | 判据 |
|---|---|---|
| 底导 7→5 | 新增 `MobileTab`（会话/看板/Bot/插件/设置），`CompactNavigationBar` 只遍历 `MobileTab.entries`；旧 `DesktopView.Agents/Automation` 不在底导 | `MobileNavigationGuardTest.bottomBarIteratesOnlyTheFiveMobileTabs` 源码断言，注入旧入口即红 |
| Files/Cabinet/Nodes 降二级 | 设置页列出三个二级入口，点击写回 `view` 复用既定窗格（不重写、不删） | `SecondaryEntriesPane` + 回调 |
| 看板 = 投影 | `BoardProjection.projectBoard` 聚合消息流任务卡，直接产出既有 `AgentCardUi`（不另造模型）；同 cardId 只留最新 rev，点卡带 `conversationId + messageId` 跳回源会话 | `BoardProjectionTest`（折叠/跨会话不折叠/跳回 id） |
| Bot / 插件页 | 两个页面都有内容与空态出路；Bot 页带新人引导（能力/@示例/订阅主题说明） | `MobileTabScreen` + 空态面板 |
| 视觉 token 同源 | Compose 仍用 Color.kt / LocalAppSpacing；本次新增 UI 全部用 `LocalAppSpacing.current.*`，未写字面量 `.dp` | `designTokenUsageGate` 由红转绿（见 §4） |

## 2. #主题增量（不新增实体）

- `BoardEntry.topic` + `topicOf(message)`：优先读卡片 payload 的 `topic`，退回正文 `#tag`；主题取值从消息动态发现，**不另立枚举**。
- 群聊顶部 `GroupTopicBar`（#全部 + 动态主题），点选按主题过滤消息；看板有「按状态 / 按主题」两个分组维度（`boardEntriesForTopic`）。
- **协议白名单是另一个任务**：`GROUP_TEXT_KEYS` 目前没有 `topic` 键，移动端 UI 的 #主题只在本地表达；真要随帧外发必须协议任务同步加进白名单 + 两端同版本。**U4 没改协议，也没验到跨端 topic 传递。**

## 3. P0 增量的 UI 侧切分（按 lead 裁决）

| P0 项 | U4 做了什么 | 端到端状态 |
|---|---|---|
| ① @闲聊 vs @派活 | `DispatchBadge` + `dispatchKindOf(hasAgentIntent)`：看板卡标「派活」；普通 @ 无 intent 走聊天。守卫钉住 `questDispatchMode` 默认 `false`、只有 `intentSelection != null` 才走 `onSendWithIntent` | **UI 已表达**；域层 `shouldTriggerAgent`/`agentIntent` 装配未改、未验到，待独立任务 |
| ④ bot 消息 vs 人消息 | `SenderFilterChips`（全部/只看人/只看 bot）+ `filterBySender`，身份谓词复用既有 `ChatSenderAttribution.identityOf`（不另造） | UI 过滤已测；「独立 kind + 机器人标签 + 静音样式、带 topic+cardId 跳回源卡」未做，待域层 kind |
| ⑤ 新人引导 | Bot 页展示「本群 Bot 与用法」：@聊天不派活、派活示例、订阅主题说明；#主题栏随主题列表 | UI 已做；真实 bot 清单（名字/能力/订阅主题）依赖域层提供，当前空态 |
| ② 免打扰四档 | **未做**：`NotificationPolicy.shouldNotify` 的四档读写在 app/domain 设置层，不在 U4 写作用域 | **未验到**，明确不写成通过 |
| ③ 审批按权限可见 | **未做**：`canApproveAgentRequest` 的 UI 只读态与原因未接进卡片；回执校验在域层 | **未验到**，明确不写成通过 |
| ⑥ topic 协议白名单 | 证据中标注为另一个协议任务（见 §2） | 未验到 |

## 4. 五道闸自检

| 闸 | 落实 | 结果 |
|---|---|---|
| 闸1 量具自检 | 两个新守卫测试：底导五项/无旧入口、看板复用 AgentCardUi + 派活默认关 | ✅ 注入旧入口变红（反向验证） |
| 闸2 输入完备 | 看板空态、Bot/插件空态都有出路（不是空白）；消息解析失败跳过而非静默吞行 | ✅ |
| 闸3 过程审计 | 本证据 + 提交信息写为什么 + 未验到逐条列出 | ✅ |
| 闸4 输出判据 | `composeApp:jvmTest` 全绿；`domainComposeFreeGate`/`cjkLiteralGate`/`constructionTraceGate`/`staleCommentRefGate`/`designSpecDrift`/`designTokenUsageGate`/`designStateSlotGate`/`commonJvmApiGate`/`envDependentTestGate` 绿 | ✅（一个例外见下） |
| 闸5 反向验证 | 守卫注入旧入口红、移除绿；投影测试旧 rev 折叠、跨会话不折叠 | ✅ |

**门禁全集例外（非本改动）**：`designLocaleParityGate` 红——
`desktop-native/ui/src/main.ts` 中文 344→348、`plugin-page.ts` 在 HEAD 里但基线缺条目。
这两个文件不在 U4 写作用域、我也没碰（`git status desktop-native/` 为空）。
这是桌面线新增文件后没重记 Web CJK 棘轮基线的**既有缺口**；按纪律我**没有**替别人刷基线。
请桌面线/协议线补基线或重记；本任务不把红说成绿。

## 5. 复现命令

```bash
./gradlew :composeApp:jvmTest --console=plain
./gradlew :domainComposeFreeGate :cjkLiteralGate :constructionTraceGate :staleCommentRefGate \
  :designSpecDrift :designTokenUsageGate :designStateSlotGate :commonJvmApiGate \
  :envDependentTestGate --continue --console=plain
```

---

## 6. 诚实边界

- 未重画已做对的界面、未删任何 Compose 屏、未改桌面 Tauri、未换技术栈、未另造任务卡模型。
- 新桌面 Web UI 的 screenshotTest 夹具**没有新增**：截图按纪律不入库，本任务也不制造空过证据；底导/看板判据用源码守卫 + 纯函数测试，不是截图断言。
- P0 的 ②③⑥ 未实现（见 §3），明确列为未验到；lead 已确认域层/协议另派任务。
