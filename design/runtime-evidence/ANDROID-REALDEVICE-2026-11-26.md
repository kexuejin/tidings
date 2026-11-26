# Android 真机验证（2026-11-26）

> 基线：main @ `5375cc2a`，工作树干净。**验证任务，未改生产代码；发现的可疑项只记不修。**
> 失败口径：每条判定给实际读数，取不到就写「没验到 / 取不到」，不假绿。
> 身份脱敏：序列号、LAN/GUA 地址、节点 UUID 一律以 `<...>` 占位（AGENTS §7.0）；其余为原始读数。
> 截图只记文件名，**不入库**（AGENTS §6）。

## 0. 装机（当前源码 debug，已核实是新代码）

- 构建：`./gradlew :androidApp:assembleDebug --no-daemon` → **BUILD SUCCESSFUL in 1m 16s**（84 tasks，54 executed）。
- 产物：`androidApp/build/outputs/apk/debug/androidApp-debug.apk`，58,784,712 B，mtime `2026-11-26 05:05:21 +0800`，
  sha256 `6884be97305a3f394a6bcdfb7254affc09ccd4d19e55659a06b1b55514e72b0c`。
  副本：`~/Downloads/relay-build-2026-11-26/androidApp-debug.apk`（sha256 同上）。
- 安装：`adb -s <serial> install -r -d ~/Downloads/relay-build-2026-11-26/androidApp-debug.apk` → `Success`。
  `-r` 保留数据（真机库里有老 `agent:` 数据，供 §3 核实）。
- **装的是新代码（不是只看「装上了」）**：
  - 装后拉取设备 `base.apk`，sha256 `6884be97…72b0c`，与构建产物**逐字节相同**。
  - `dumpsys package com.kapp.tenon.debug`：`versionName=0.1.0-debug`、`versionCode=1`、
    `lastUpdateTime=2026-11-26 05:05:51`（旧包是 `2026-11-19`，确认被覆盖）；`firstInstallTime` 未变 ⇒ 数据保留。
  - DEX 字符串对拍（新包 vs 装前从设备拉出的旧包）：`bot:` 新 **3** / 旧 **0**；`agent:` 新 **1** / 旧 **4**。
    `bot:` 前缀只存在于当前源码，证明装的是当前构建。
- 旧包 sha256（仅对拍用，未入库）：`e083d2bc…f22b`。
- **Flavor 隔离读数**：`settings.json` 里 `udpPort: 27878`、`tcpPort: 27879`；logcat
  `[MdnsAdvertiser] Adding service name …, type: _relay-debug._udp, … port: 27878`；
  mDNS 浏览器 `_relay-debug._udp`。未见 release 端口 17878/17879/8788。

## 1. 能启动 / 不崩

- 清 logcat 后：`adb shell monkey -p com.kapp.tenon.debug -c android.intent.category.LAUNCHER 1`
  → `Events injected: 1`。
- 等 6s：`adb shell ps -A | grep tenon` → `u0_a365 22783 … S com.kapp.tenon.debug`；`pidof` → `22783`。
- `ActivityTaskManager: Displayed com.kapp.tenon.debug/com.kapp.tenon.MainActivity for user 0: +1s235ms`。
- **崩溃判据：无**。全程 `adb logcat -d | grep -iE 'SIGABRT|UnsatisfiedLinkError|FATAL EXCEPTION|force finishing|Process … has died'`
  对应用进程 **0 命中**（仅 monkey 自身的 RuntimeInit 行）。
- 原生库：`nativeloader: Load …/libjnidispatch.so … ok`；`luciola-uniffi-` 线程正常出现。
  只有 `avc: denied { read } for name="version"`（读 `/proc/version`）的 SELinux warning，库仍加载成功、进程未退出。
- 链路抖动判据（AGENTS §5）：`files/relay/diag/link.json` 全程 `closeCount: 0`、`closeReason: null`。
- 截图（不入库）：`realdevice-step1-launch.png`。

## 2. 单设备本地基本能力（真跑 + 落库复核）

- `run-as` 可读三个探针：`files/relay/stores/messages.log`、`files/relay/diag/link.json`、`databases/relay.db`
  （WAL 模式，`relay.db-wal` / `relay.db-shm` 同在）。
- **发前基线**：`messages.log` 185 行（日志内单调 seq 已到 586）；`MessageEntity` **411** 行；`PRAGMA user_version` = **25**。
- UI 操作坐标**现取现用**（`uiautomator dump`）：会话列表「私人助理」行 `[42,489][1038,679]` → 点 `(540,584)`；
  聊天输入框 `EditText [53,2128][643,2254]` → 点 `(348,2191)`；发送按钮 `[922,2127][1048,2253]` → 点 `(985,2190)`。
- 输入用 `adb shell input text RVDEVICE1126ALPHA`（纯 ASCII，避免 `input text` 丢字符/不支持中文）；
  dump 回读 `text="RVDEVICE1126ALPHA"` 确认输入完整，再点发送。截图见绿色气泡、时间 05:07。
- **发后读数（双源一致）**：
  - `messages.log` **185 → 186** 行，新增第 186 行：
    `587 | 1795640862155 | assistant | out | {"type":"msg","id":"6975066e-…","from":"<self-nodeId>","ts":1795640862152,"payload":{"kind":"text","text":"RVDEVICE1126ALPHA"}}`
    —— **落库时刻在 `at` 列 = 1795640862155（2026-11-26 05:07:42）**，信封 `ts`=1795640862152，二者相差 3ms。
  - `relay.db` `MessageEntity` **411 → 412** 行；`SELECT … WHERE text LIKE '%RVDEVICE1126ALPHA%'`
    → `id=6975066e-2201-44f5-b034-e9c8ef693789`、`mine=1`、`seq=1`、时间戳 `2026-11-26 05:07:42`，
    **与 `messages.log` 的 id 双向命中**。
- 截图（不入库）：`realdevice-step2-chat.png`、`realdevice-step2-sent.png`。

## 3. bot 身份 / 协议帧 `bot:` 前缀

### 3a. `bot:` 三段式 senderId —— **没验到（真机取不到 bot 消息）**

- 发后全量扫描：`messages.log` 中 `bot:` **0** 命中、`bot-msg-` **0** 命中；
  `MessageEntity` 的 `sender_id` 前缀分布：`agent:` **134** / `bot:` **0** / 其他或空 **278**。
- 逐个文件查身份串：`settings.json`、`stores/known-peers.json`、`stores/peer-pins.json`、`diag/pairing.json`
  中 `bot:` 均 **0** 命中。
- 为什么拿不到（如实记录，不补造）：
  - 「设置 → 插件管理」显示「此设备读不到插件列表（本地控制面仅桌面可用）。」
  - 「设置 → 定时任务」显示「定时任务由本机控制面承载，手机端只读。」（见 §4）
  - 「私人助理」本地 bot 席位显示在线，但发了文本后等待数分钟**未回消息**，因此没有bot 落库帧可读。
- 旁证（**不是真机消息读数**，只作装包佐证）：新 APK DEX 里 `bot:` 字面量 3 处、旧包 0 处（见 §0）。
- 结论：真机上**无法读一条 bot 消息核对 `bot:<peer-nodeId>:<id>` 三段式**；JVM 级证据见
  `LOCAL-VERIFICATION-2026-11-26.md` §4（bot 桥真链路），两者不可互相替代。

### 3b. 老 `agent:` 数据按旧端显示 —— **有老数据，已核实**

- 老数据确实存在：`MessageEntity` 中 `agent:` 发送者 **134** 行，全部在群 `e2e-dispatch`；
  去重形态为 `agent:<peer-nodeId>:{emp-e2e-01,dsh,codex,tenon-chain,agent,codex-cli}`（host UUID 已脱敏）。
- 真机 UI 读数：
  - 群聊「只看 bot」过滤：**只有日期分隔（2026-11-19 各时刻），0 条 bot 气泡** —— 老 `agent:` 消息不再被识别为 bot。
  - 群聊「全部消息」上翻到老消息：一条原文 `[编码] 已完成实现，请 @审查 交叉审查。`
    的发送者标签显示为 **`agent:2e`**（裸 id 截断兜底）+ 通用字母头像 `A`，**不是** bot 身份。
  - 与批 A「无兼容层、老 `agent:` 按旧端处理」的裁决一致。
- 截图（不入库）：`realdevice-step3-onlybot.png`、`realdevice-step3-onlyperson.png`、`realdevice-step3-scrolled.png`。

## 4. 定时自动化「立即运行一次」—— **取不到**

- 按任务要求进「设置 → 定时任务」（点按 `(300,1857)`），真机界面原文：
  - 标题「需要在宿主电脑上配置」
  - 正文「定时任务由本机控制面承载，手机端只读。请到电脑端设置里的「定时任务」新建和管理。」
- 同页「插件管理」原文：「此设备读不到插件列表（本地控制面仅桌面可用）。」
- dump 结果：该页**没有任何可点击控件**（`clickable="true"` 0 个），没有新建/编辑/「立即运行一次」入口。
- 因此**没有**建 cron 任务、**没有**点「立即运行一次」；复核 `messages.log` 的 `bot-msg-` 计数仍为 **0**，
  `relay.db` 也没有新增 bot 派单消息。UI 成功/失败一致性在真机上**无法判定**。
- 旁证（**非真机**）：批1「桥拒收不冒充派发成功」的 JVM 级对拍在
  `LOCAL-VERIFICATION-2026-11-26.md` §4 已绿（`BotImProductionSeamTest` + Automation 定向）；
  真机这一格仍记「取不到」，不借 JVM 绿冒充真机绿。
- 截图（不入库）：`realdevice-step4-schedule.png`。

## 5. 跨设备 —— **没验到**

- 网络事实：Android `wlan0` = `<LAN-IP>/24`（DHCP，网关 `<GW>`）；Mac 同网段有 `<MAC-LAN-IP>`，
  **物理同 LAN 成立**。Android 设置里也存着指向 `<MAC-LAN-IP>:27878` 的手动节点。
- 但对端不具备收发条件（逐项读数）：
  - Mac 上 `ps aux | grep -iE 'Tenon|relay|agentNode|desktopApp'` → **无进程**；
    `lsof -iUDP:27878 -iTCP:27879 -iTCP:18788` 与 release 端口 17878/17879/8788 → **均无监听**。
  - iOS 模拟器（iPhone 17 Pro / wan-shot / JSMAP-iPad 均 Booted）里安装的应用标识是
    `app.firefly.relay`（**非 debug flavor**）；按 AGENTS §2.9 与 Android debug 的 `_relay-debug._udp`/27878 异轨隔离，
    即使同网也应在入口丢弃，不拿它冒充可配对对端。
  - Android「节点」页读数：**「2 个节点 · 0 在线」**；两条 kedeMac-mini-156.local 分别标「离线」
    （`<GUA>:27878`）与「没有回应」（`<MAC-LAN-IP>:27878`）。
  - `link.json`：该 peer `online=false`、`linkConnected=false`、`dialAttempts=11`、`dialFailures=11`、
    `lastError=connect-failed`，但 `closeCount=0`（没有链路抖动，是根本连不上）。
- 配对需要配对码/凭据（人工口径）与一个真正在跑的 debug 对端；本轮两者都不具备，**停下未做**，
  没有双向消息、没有假绿。
- 截图（不入库）：`realdevice-step5-nodes.png`。

## 6. 可疑项（如实报，未修，待人工判定）

1. **身份备份落盘异常（非致命）**：启动 logcat 出现
   `E DatabaseUtils: java.lang.IllegalStateException: Failed to build unique file: /storage/emulated/0/Download/relay-identity-backup.bin …`（来自 MediaProvider）。
   应用未崩、进程仍在；不知是否有用户可见后果，**不擅自修**，单独报给人工判定。
2. **「只看 bot」残留空日期分隔**：过滤后只剩 2026-11-19 的日期条、无消息气泡（§3b）。
   属于显示粗糙度还是缺陷需人裁决，未改代码。

## 7. 判定汇总

| 项 | 结论 | 真机读数 |
|---|---|---|
| 0 装机 | ✅ 已验 | 装后 base.apk sha256 == 构建产物；`bot:` DEX 3 vs 0 |
| 1 启动不崩 | ✅ 已验 | PID 22783 存活、Activity +1.2s、崩溃签名 0、`closeCount=0` |
| 2 本地发送落库 | ✅ 已验 | log 185→186（`at`=1795640862155）、DB 411→412、id 双向命中 |
| 3a `bot:` 三段式 | ⚠️ 没验到 | 真机 0 条 bot 消息、0 处 `bot:` 身份串 |
| 3b 老 `agent:` 显示 | ✅ 已验 | 134 行老数据；UI 显示 `agent:2e` 裸 id，「只看 bot」0 气泡 |
| 4 立即运行一次 | ⚠️ 取不到 | 手机端只读页，无控件；`bot-msg-` 仍 0 |
| 5 跨设备双向 | ⚠️ 没验到 | 0 在线节点、Mac 无监听、iOS 非 debug、异轨隔离 |

**没改生产代码；没 force-add 任何被忽略文件；历史证据未改写。**
