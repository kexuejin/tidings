# Agent 真实交互端到端验证（2026-11-29 11:00–11:15）

## 结论

在**当前已提交代码**（`ae0a6afd`）重建装机的桌面宿主上，跑了 4 条真实交互路径：

| 场景 | 结果 |
|---|---|
| `@chief /status`（owner 设备） | ✅ 状态回复正常，且**没有**假"没有权限驱动 chief" |
| `/bots` 风格状态读数 | ✅ 拆行格式生效（`普通槽位：0/4` / `追问专槽：0/1`），数字与标签不再被气泡宽度拆散 |
| `@coder #tenon <只读任务>` | ✅ Runner 真实执行，20 秒内回群带工单号 `#T-2`、项目、分支、thread 链接；tickets 表 `T-2 done` |
| 普通群消息不 @ 任何人 | ✅ 落库且零 bot 回执（no-wake） |

全程 `closeCount=0`、`linkConnected=true`、`lastError=null`。

## 环境（产物可追溯）

| 项 | 读数 |
|---|---|
| 桌面宿主 | 重建自 `:desktopApp:createDistributable -Ptenon.flavor=debug`，binary sha256 `16c18a474e12…` |
| native 校验 | `verifyLuciolaNative` / `verifyPackagedLuciolaNative` 各 85 checksum 全匹配，contract version 29 |
| TeamBot 运行源码 | 同步仓库 `bfdd16e3753a…` 到宿主数据目录后 SIGKILL 自愈重启（pid 72964 → 79744，webhook 49232 → 51803） |
| Android Debug APK | sha256 `1f904ceefa6e…`，本地与 Redmi `base.apk` 一致；新符号 `effectiveText` / `GroupTextSendResult` / `localTimezoneOffset` 命中 7 处 |
| 桌面回环 | 控制面 18788，bot 网关 49201（重启后端口变化，旧 50875 已失效） |
| 对端 | Pixel 6 `0f915cac…`，192.168.2.22，`linkConnected=true`、`closeCount=0` |

## 交互明细

### 1. `@chief /status`（触发点：宿主 webhook，等效群里 owner @chief）

- 事件 `evt-e2e-status-1795921783656`，`senderIsOwner=true`
- HTTP 202 接单；群流新增 `bot-msg-d9b53896035f05fbf11af2bd`
- 回执文本：

  ```
  **Team Bot 状态**
  - 团队数：1 · 自定义角色数：3
  - 普通槽位：0/4（排队 0）
  - 追问专槽：0/1（排队 0）
  - 运行中任务：无
  ```

- 假拒绝计数（近窗 `text LIKE '%没有权限驱动%'`）= **0**；对照上一轮同场景为 1。

### 2. 状态读数格式

旧构建回复（重建前，11:08:44）仍是一整行：

```
- 并发槽位：普通 0/4（排队 0）· 人类追问专槽 0/1（排队 0）
```

新构建回复（11:09:44）已拆成两行。说明修复确实来自本次提交，不是缓存。

### 3. `@coder #tenon` 真实执行

- 事件 `evt-e2e-coder-1795921838095`，正文：`#tenon 只读回答，不要修改任何文件：当前仓库根目录下有几个以 .kt 结尾的文件？只回答数字和一句话。`
- Runner 探活：t3code 0.48s healthy (`t3 server reachable via thread list RPC`)，agent-cli 0.01s healthy（6/6 providers）
- ~20 秒后回群 `bot-msg-51579f6b0f577e5329baacfd`：

  ```
  [#T-2] 0 个——仓库根目录下没有任何以 .kt 结尾的文件（Kotlin 源码都在各模块子目录里）。
  project: tenon · branch: t3/9a5d78ec · thread: https://app.t3.codes/threads/…
  ```

- `team-bot.sqlite` tickets：`T-2 / done / coder / tenon`，summary 与上一致。
- 这是真执行（有项目、分支、thread 链接、工单落库），不是界面文案或单测推断。

### 4. 普通群消息 no-wake

- 通过桌面 UI 真实输入并点击发送（发送按钮 AX 定位：`static text 发送 of group 3 …`）
- 落库 `40ad8221-61b9-43dd-9843-eea6e1575306`，sender = 宿主 nodeId，正文为普通文本
- 同窗 bot 回复数 = 0

## 发现的问题（本轮新增）

### P2 · 桌面输入框 Cmd+A 不清空（AppleScript 实测）

在群输入框内用 `keystroke "a" using command down` 全选后键入，文本**追加**在旧草稿后而非替换：

```
PING-SMOKE-1PLAIN-GROUP-NOWAKE-1aPLAIN-GROUP-NOWAKE-2
```

草稿计数 `53 / 800 B`。可能是 Compose `TextField` 对 macOS Cmd+A 的按键映射未接（Enter/点击发送正常）。影响：用户想改写整句时必须手动连续退格，长文本尤其痛苦。**待独立验证与修复**（本轮未改）。

### P2 · 重建宿主后 TeamBot 运行的是数据目录旧副本

桌面宿主重建并重启后，bot-host 从数据目录 `plugins/team-bot/` 拉起插件，那份脚本是 08:37 的旧副本——仓库里已修的分行与探活超时都没生效。必须**显式同步仓库源码到数据目录并重启插件**才行。这是装机流程缺口：AGENTS §1b 只讲了 app 重注册，没讲"插件脚本也要按产物清单同步"。本次已手工同步并验证 hash 一致。

### 说明：未覆盖

- **手机侧群交互未跑**：当前 USB 真机是 Redmi K80（`bd3c1d93…`），未配对、没有群（`settings.json` 里 `groups` 为空），桌面 peer 列表里的 `0f915cac…` 是另一台设备。所以群交互全在桌面侧完成；手机只验证了 APK hash/符号。要在手机上做群 @ 交互，需先配对并建群。
- iOS 未覆盖。

## 证据路径

截图与快照在本机 `~/Downloads/relay-build-2026-11-29-agent-e2e/`（未入库），包括：
`desktop-after-rebuild.png`、`group-open.png`、`assistant-dm-sent.png`、`assistant-typed2.png`、`plain-typed.png`、`plain-typed2.png`、`group-plain-sent.png`、`current-debug.apk`、`installed-base.apk`、`team-bot-plugin.before/`、旧 app 备份 `Tenon-Debug.app.before/`。
