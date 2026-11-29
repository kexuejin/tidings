# Agent / TeamBot 群消息真机验收（2026-11-29）

## 结论

本轮在 **Pixel 6（Android 15）+ Mac Debug 宿主** 上完成群消息、TeamBot 路由、插件崩溃自愈、超长转义帧和 Agent 会话/事件帧的真机验证。

**主链路可用，但发现 4 个真实问题：**

1. **P1：受信任设备 @TeamBot 角色时，仍会出现假的“没有权限驱动”提示。**
2. **P2：32 KiB 超长群文本在桌面本地保留全文，手机收到收敛后的截断版，跨端内容不一致。**
3. **P2：T3 Runner 冷启动探活最长约 21 秒，TeamBot 只用 4/6 秒等待，会把慢启动误判为离线并留下后台 CLI 探针。**
4. **P2：自动化规则把“webhook 已接单”记为成功，实际 TeamBot 任务失败时面板仍显示 ok。**

另有 1 条**已知产品限制**：Agent 会话/事件/审批状态按 bot 化设计只保存在内存，手机重启后不恢复；这不是本轮新增回归。

---

## 1. 环境与产物

| 项 | 实测 |
|---|---|
| 手机 | Pixel 6，Android 15 / SDK 35 |
| 宿主 | `/Applications/Tenon-Debug.app`，Debug 数据目录 |
| 被测 Android 包 | 本仓当前源码 + 当前未提交改动，`:androidApp:assembleDebug` |
| APK SHA-256 | `31539ea78ba652d3a4d60489d8eae6ced980e44304bfa51bcf2582cf3b3fc4b6` |
| 手机已安装 base.apk SHA-256 | 与本地 APK 完全一致 |
| 新代码核验 | APK dex 中含 `clampGroupTextToFrame`、`groupTextVariants$frameBytes` |
| TeamBot 源码一致性 | 仓库与 Debug 宿主安装目录的 `roles.json`、`main.ts`、`orchestrator.ts`、`state-store.ts`、`web-console.ts`、`bot-server.ts` 逐文件 SHA-256 一致 |
| TeamBot 单测 | `npm test`：26/26 通过 |
| 定向回归 | `AgentNotAuthorizedNoticeTest` / `SenderSideUnauthorizedNoticeTest` / `RealDeviceUnauthorizedMentionTest`、`BotRouterAndNonAgentTouchstoneTest` / `BotGatewayProtocolTest` 全部通过；说明现有单测未覆盖“bot-host 已消费 + 通用 Agent 授权继续处理”的交叉路径 |
| 链路 | 手机 ↔ Mac Debug 已配对，`linkConnected=true`，验证全程 `closeCount=0` |
| 测试群 | `e2e-dispatch`，手机与 Mac 为成员，chief/coder/reviewer 已入驻 |
| 信任 | 手机在 bot-host grants 中为 `access=owner`、`isMyDevice=true` |

首次构建在 DEX 合并阶段把另一项目的旧 class 输出混入本仓中间产物，失败后只清理本仓 `:androidApp/:app/:core/:composeApp` 的 build 输出重建，第二次构建成功。这是构建环境污染，不计入产品缺陷。

---

## 2. 判据与方法

- 群消息以两端 `MessageEntity` 同 id 对拍为准。
- 落库时刻以手机 `files/relay/stores/messages.log` 的 `at` 列为准，不只看信封 `ts`。
- TeamBot 是否回复以宿主库和手机库的新 `bot-msg-*` 行为准，不只看界面。
- 链路是否断开以两端 `link.json` / `/v1/peers` 的 `closeCount` 为准。
- 截图只留本地，不入库；本报告只记录文字读数。

---

## 3. 已通过的真机项

| 场景 | 实际读数 | 结论 |
|---|---|---|
| 普通群消息，不 @ bot | 手机发出 `tbverify-plain-0831`，宿主与手机同 id 落库；没有 bot 回复 | 通过 |
| `@chief /status` | chief 在正确群回复“Team Bot 状态”，两端同 id 落库 | 通过，但伴随假拒绝提示，见问题 1 |
| 裸 `/status` | 只产生一条 chief 状态回复，没有重复路由 | 通过 |
| `@chief /bots` | 手机收到角色清单；T3 预热后 3 次探活分别为 0.48s/0.47s/0.31s，均 healthy | 通过 |
| Bot 出站幂等 | 同 idempotency key 连发两次，第二次 `duplicate=true`；两端各只有 1 行 | 通过 |
| TeamBot 崩溃自愈 | SIGKILL 后约 1 秒自动重启；webhook 从旧端口更新到新端口；随后手机 `@chief /status` 仍收到回复 | 通过 |
| 32 KiB 全转义群文本 | bot-host 接受 32768 B 原文；手机收到 32599 B，后缀为 `…`；`closeCount=0` | 传输通过，内容一致性见问题 2 |
| Agent session/event 帧 | 控制面 3 帧均返回“对方已 ACK”；手机聊天页显示会话和 2 条事件；宿主台账有 1 会话/2 事件 | 实时链路通过 |
| Agent 状态重启恢复 | force-stop 后会话标题和事件消失，聊天对象恢复为宿主昵称 | 符合当前内存态设计，见已知限制 |

关键消息证据：

- 普通消息：`41f82b58-2422-4723-8c1a-70dcba39132d`
- `@chief /status`：`4f4b8faf-1199-4929-b3f6-079748b51d1b`
- TeamBot 状态回复：`bot-msg-3af4d3949c0998733d042970`
- 假拒绝提示：`57cb0bbc-2f9d-4c40-8168-e4df09f3ca5f`
- 超长帧：`bot-msg-85bc5e902f0e1f634ce57761`

手机 `messages.log` 中，超长帧信封 `ts=1795912583963`，实际落库 `at=1795912586805`；链路未断。

---

## 4. 发现的问题

### 4.1 P1：受信任设备仍出现假“没有权限驱动 chief”

**复现**

1. 手机在 bot-host grants 中已是 owner。
2. 在群里发送 `@chief /status` 或 `@chief /bots`。
3. TeamBot 正常回复，但同一时刻群内出现：

   「Pixel 6」没有权限驱动「chief」，这个动作没有生效

**证据**

- `/v1/bot/grants`：手机 `access=owner`、`isMyDevice=true`。
- TeamBot webhook 已投递并执行命令，状态回复正常落库。
- 假拒绝提示作为 `senderId=bot:<host>:chief`、`agentState=failed` 的普通群文本广播到手机，不是本地 notice。

**根因**

同一条入站群消息被两个子系统连续处理：

1. `DesktopBotHostBridge.attachToController` 先调用 bot-host 路由；
2. `RelayControllerMessagesComponent` 随后继续走通用 Agent mention 授权检查；
3. 通用授权使用 `AgentExecAuthorizer` / `invokeGrantAllows`，没有消费 bot-host 的 `BotGrantPolicy` 信任结论，也没有“bot 已消费此消息”的返回信号。

因此出现“执行成功 + 提示失败”的自相矛盾。

**修复建议**

- 让 bot 路由返回是否已消费，通用 Agent 路径对被本机 bot 消费的 mention 直接跳过；或
- 把 `BotGrantPolicy.isTrustedOwner` 与 Agent 执行授权统一到同一信任事实源。
- 补一条真机/集成回归：owner 设备 `@chief /status` 只能有 TeamBot 回复，不能有 `AgentNotAuthorized`。

---

### 4.2 P2：超长群文本跨端内容不一致

**复现**

通过 bot-host 向群发送 32768 B 原文，内容为标记 + 32734 个双引号。

**读数**

| 端 | 文本字节数 | 尾部 |
|---|---:|---|
| Mac 本地 `MessageEntity` | 32768 | 完整引号 |
| Pixel 6 `MessageEntity` | 32599 | `…` |

**根因**

`RelayController.publishBotMessage` 先把原始全文写入本地 `MessageEntity`，再调用 `NodeRuntime.sendGroupText`。发送侧帧收敛发生在后，线上报文安全了，但本地行没有回写成实际发出的截断文本。

**影响**

桌面看到全文、手机看到截断版；用户会误以为两端消息内容不同，且本地搜索/复制包含从未实际发出的尾部。

**修复建议**

- 在本地持久化之前完成发送侧收敛；或
- 让发送结果返回实际 wire 文本并原位更新本地行。
- 回归断言两端落库文本一致，而不只是“手机收到 + closeCount=0”。

---

### 4.3 P2：Runner 冷启动探活超时口径不一致

**实测**

- T3 `runner_list_targets` 一次冷启动探活耗时 **21.07s**，返回 `healthy=false, detail="t3 CLI unavailable"`。
- 预热后 3 次分别 0.48s / 0.47s / 0.31s，均 `healthy=true`。
- TeamBot `refreshRunnerCatalog` 对每个 Runner 只等 **4000ms**，`/bots` 只等 **6000ms**。
- T3 `probeHealth` 自身预算为 8s + 8s + 5s，最长约 21s。

**历史现场**

宿主群消息中连续出现多条 `执行失败：runner "t3code" error: fetch failed`，时间覆盖 11 月 28 日晚至 11 月 29 日 07:59。

**根因**

- 客户端 4/6s 就 abort，服务端 21s 探活仍继续，产生“客户端报 fetch failed、后台 T3 CLI 进程还在跑”的分裂。
- bot-host 的 bot `online=true` 只代表插件进程健康，不代表 Runner 后端健康。
- TeamBot 缓存刷新失败时保留旧缓存，可能继续显示 online，直到真正调用才暴露失败。

**修复建议**

- 把 TeamBot 等待上限对齐到 Runner 探活预算，并让 Runner 支持取消/单飞探活。
- 区分 `pluginProcessOnline` 与 `runnerBackendHealthy`，UI 明确显示 degraded。
- 冷启动期对自动化任务做 ready gate 或退避，不要立刻派单。

---

### 4.4 P2：自动化把“已接单”误报为任务成功

**证据**

- 自动化规则 `auto-888ea868` 的 `lastStatus="ok"`、`lastSummary="统筹路由 (manual)"`。
- 对应群消息在 07:59 是 `执行失败：runner "t3code" error: fetch failed`。

**根因**

`BotAutomationScheduler.runNow` 在 `BotDeliveryBus.dispatchInbound` 返回 `DeliveredWebhook` 时立即 `markFinished(ok=true)`。TeamBot `/bot/event` 先返回 202，再异步执行，因此调度器只知道“webhook 接收成功”，不知道任务终态。

**影响**

自动化面板显示成功，实际任务失败；排障时容易误判为模型/代码问题而不是 Runner 不可用。

**修复建议**

- 为自动化事件增加 correlationId，并由 TeamBot 回传 started/completed/failed 终态。
- 在终态未到前显示 running/dispatching，不显示 ok。
- 超时未回终态显示 unknown/timeout，不伪造成功。

---

## 5. 已知限制：Agent 状态不跨重启

真机控制面返回 ACK 后，手机聊天页能显示 Agent 会话和事件，但手机 SQLite 的 `AgentSessionEntity` / `AgentEventEntity` 无新行；force-stop 后状态消失。

这与仓库既有设计一致：

- `MessageStore.android.kt`、`MessageStore.jvm.kt`、`MessageStore.ios.kt` 的 `createAgentStore` 都返回 `InMemoryAgentStore`。
- `PROTOCOL-COVERAGE.md` 已明确“bot 化后为内存态，状态不跨重启持久化”。
- 旧库里的 Agent 表是历史迁移保留的孤儿表，不代表当前 store 仍写它。

因此本轮把它记为**产品限制**，不记为新增缺陷。若产品要求“重启后继续查看 Agent 会话”，需要重新引入持久层，而不是只改 UI。

---

## 6. 未覆盖

- 第二台真实手机（当前只有一台 Android 真机，Mac 作为第二节点）。
- TeamBot 真实 LLM 长任务、reviewer REJECT 返工、合并按钮回调。
- 手机断网后群消息离线补发。
- iOS 真机。
- Release 包与 Release 数据目录。

---

## 7. 建议优先级

1. **先修假拒绝提示**：它直接破坏用户对权限系统的信任，且每条 @chief 命令都会出现。
2. **统一超长文本的本地与 wire 文本**：避免跨端内容不一致。
3. **修 Runner 探活超时/取消**：消除冷启动 fetch failed 和后台探针堆积。
4. **自动化改为终态回报**：面板不能再把 webhook 202 当任务成功。
5. 新增一条真机夹具，固定覆盖“owner @chief 命令 + 无假拒绝 + 两端文本一致 + closeCount=0”。

---

## 8. 本地证据

截图和数据库快照保存在本机 Downloads 的 `relay-build-2026-11-29/`，未入库。主要文件：

- `teambot-plain-sent.png`
- `teambot-chief-status-real.png`
- `teambot-bare-status.png`
- `teambot-chief-bots.png`
- `teambot-after-restart.png`
- `agent-probe-phone.png`
- `agent-probe-after-restart.png`
- `frame-probe-ack.json`
- `phone-final-snapshot/`
