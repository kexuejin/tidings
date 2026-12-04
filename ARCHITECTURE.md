<!-- SPDX-License-Identifier: GPL-3.0-only -->

# 榫卯（Tenon）系统架构设计

本文档定义 榫卯（Tenon）的实际系统架构：桌面以 desktopApp（KMP Compose Desktop）为形态，与移动端共用同一份 KMP 代码；Tauri 壳（desktop-native/）待退役、源码保留；核心 Rust crate 与移动端 KMP 保持现状，Kotlin 编排层已删除（历史见 b1-orchestration-removed.md），大脑归插件层。同时给出模块依赖边界、平台抽象契约与质量门禁规范。本文描述「现在是什么」，历史选型过程见工作材料，不在此复述。

---

## 1. 系统定位与设计原则

榫卯（Tenon）是一款开源、去中心化的点对点通信应用与 AI Agent 协作工作台：桌面与移动端同由 Kotlin Multiplatform / Compose 承载、共用同一份 KMP 代码；基础通信内核使用成熟库 luciola（Rust/UniFFI）。Tauri 壳（`desktop-native/`）为历史形态，待退役、源码保留。

### 1.1 核心原则

1. **协议兼容性与对称性**：在局域网内与上游 P2P 协议全互联（UDP 单播/广播 + TCP 字节流）。信封编解码严格遵循零冗余键（`hasOnlyKeys`）及白名单校验；Kotlin 与 Rust 两端的白名单、取值域、帧预算必须与单一源逐项对拍。
2. **桌面与移动共用 KMP 形态**：桌面由 Compose Desktop 壳（`desktopApp/`）承载，与移动端共用 `:core` / `:app` / `:composeApp` 同一份代码；Tauri 壳（`desktop-native/`）为历史形态，待退役、源码保留，不再发版。
3. **三端技术栈一致**：Android / iOS / Desktop 同用 KMP + Compose + Kotlin 内核与现成 luciola 绑定；超平台判据为少量 Rust oracle 经 JNI/cinterop 投影，不是独立 UI 栈。
4. **基础能力与大脑分离**：Rust 核心只做基础能力（IM 协议/传输/存储/会话消息流/插件运行时/驱动契约/bot 身份与消息通道）；工单编排、责任链、自愈循环、台账治理、规划推理等 super-agent 大脑归插件层。Kotlin `:orchestration` 已删除（历史见 b1-orchestration-removed.md），基础层不许重新引入其概念。
5. **Agent 与 IM 协议解耦**：Agent 通过本地回环 HTTP 控制面（`127.0.0.1:8788` / debug `18788`）接入，无需实现底层 P2P 发现、分片与网络协议。
6. **命令层单一写入口（收口目标）**：桌面所有「用户消息 / 任务卡」的写入必须落到同一个视图库（`ui-data` Store），inbox / messages 从同一库读出；进程内存队列只允许作传输中转，不得成为 UI 可见源。该不变量由命令层守卫保证，不靠调用方记得。
7. **看板即投影**：看板、会话卡、右栏活动都从同一份任务卡数据投影，视图不自存副本；跨端字段与取值域由 language-neutral 规格单一源约束。
8. **分表持久化与数据隔离**：人类聊天记录与 Agent 执行事件/任务队列分表隔离，保障聊天数据整洁与事件可追溯。

---

## 2. 模块拓扑与分层结构

```text
桌面 desktopApp/                             移动端 androidApp/ iosApp/
┌─────────────────────────────────┐    ┌─────────────────────────────────┐
│ desktopApp（Compose Desktop 壳） │    │ 原生壳（扫码 / 前台服务 / SAF） │
│   └ composeApp（Compose UI）     │    │   └ composeApp（Compose UI）    │
│      └ :app（领域层，零 Compose）│    │      └ :app（领域层，零 Compose）│
│         └ :core（Kotlin 内核）   │    │         └ :core（Kotlin 内核）  │
└───────────────┬─────────────────┘    └─────────────────────────────────┘
                │ 与移动端共用同一份 KMP 代码（:core / :app / :composeApp）
                ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ KMP 共享内核（Kotlin）                                                   │
│  :core  协议/传输/队列/会话/持久化  :app  控制器/UI 状态/存储/平台契约    │
│  :composeApp UI  :cli 无 UI 验收物  :agent-contract 契约  :agentNode 控制面│
│  :bot-im bot→IM 投影桥；大脑（原编排层）归插件层                            │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ 少量判据经 JNI/cinterop 投影 + 单一源对拍
┌───────────────▼──────────────────────────────────────────────────────────┐
│ Rust oracle / 成熟库（少量，非独立栈）                                   │
│  luciola（Rust/UniFFI，P2P 收发）  crypto/protocol oracle（对拍）         │
│  4 个函数级判据（transfer-speed / table-text / offer-retry / group-title）│
└──────────────────────────────────────────────────────────────────────────┘

待退役、源码保留（不再发版）：desktop-native/（Tauri 2 壳 + Web UI）与 crates/*
（control-plane / transport / plugins / ui-data 等历史 Rust 桌面栈）。
```

### 2.1 模块职责划分

**桌面（Compose Desktop，与移动共用 KMP）**

- **`desktopApp/`**：Compose Desktop 壳。托盘常驻、单实例锁、深链；同进程承载 `:agentNode` 本地控制面（`127.0.0.1:8788` / debug `18788`）；通过 `composeApp` 复用与移动端完全相同的 UI 与领域层。
- **`composeApp/`**：三端共用的 Compose UI（会话/聊天/节点/Agent 看板/设置/自适应布局）。桌面与移动是同一份代码，不是两套。
- **`:app` / `:core`**：三端共用的领域层与内核（控制器/UI 状态/存储/数据库；协议/传输/队列/会话/持久化）。

**待退役（源码保留，不发版）**：`desktop-native/`（历史 Tauri 壳 + Lit Web UI）与 `crates/*`（历史 Rust 桌面栈：control-plane / transport / plugins / ui-data 等）。新功能不加到这两处。

**Rust 核心（crates/，Cargo workspace）**

- **`crates/protocol`**：协议编解码、信封、白名单、取值域、帧预算；与 Kotlin `:core` 单一源逐项对拍（golden vectors 逐字节）。
- **`crates/transport`**：直链 luciola Rust crate，TOFU 安全会话真收发，不经 JVM/JNA。
- **`crates/session` / `crates/persist` / `crates/platform-io`**：会话纯函数端口、FTS 不变量守卫、平台网络枚举与周期监测。
- **`crates/control-plane`**：axum 基础路由真裁决（`/healthz`、`/v1/send`、`/v1/inbox`、`/v1/peers` 等），状态来自 Rust 侧；`/v1/agent/*` 编排路由已随 B1 删除（历史见 b1-orchestration-removed.md），当前 bot 派单入口是 `/v1/bot/hook/dispatch`。
- **`crates/plugins`**：插件运行时（manifest、QuickJS worker、Seam、slot、事件总线、`.ffp` 签名）；**`crates/drivers`**：`kind=driver` 插件通用引擎（加一家 CLI 写插件，不改宿主）。
- **`crates/front-door` / `core-api` / `jni` / `migration-coverage`**：机制验证、shadow 观测与迁移台账，不是产品运行时路径。

**移动端（KMP/Compose，冻结不动）**

- **`:core`**：Kotlin 共享内核（协议、传输、会话、持久化），移动端与契约对拍的参照实现。
- **`:app`**：领域层（控制器、状态、SQLDelight、平台契约），**零 Compose 依赖**，由 `:domainComposeFreeGate` 与 `:cli` 共同守边界。
- **`:composeApp` / `:androidApp` / `:iosApp`**：Compose UI 与两个原生壳；移动端技术栈与发版保持现状。
- **`:cli`**：无 UI 的可执行验收物，只链接 `:app`，证明领域层脱离 UI 仍可运行。

**Kotlin 侧其余（纯契约 / 冻结 / 桌面壳）**

- **`:agent-contract`**：驱动层纯接口与驱动规格单一源（`driver-specs.json`），零 IO / 零 UI。
- **`:agentNode`**：JVM 侧控制面与插件/驱动装配；桌面由 `desktopApp` 同进程承载，移动端可独立起。IM 底座与 bot 插件双向桥（port-invoke / writeScope）在此落地。
- **`:orchestration`（已删除）**：工单编排、责任链、自愈循环、台账治理、卡片补丁随 B1 整批移除；历史见 b1-orchestration-removed.md。大脑归插件层，`platformBoundaryGate` 守着不让其概念进入基础层。
- **`:desktopApp`**：Compose Desktop 壳，**桌面正式形态**：与移动端共用 KMP 代码，产出 DMG/MSI/DEB。

---

## 3. 架构依赖与约束规则

系统架构中强制执行以下单向依赖与设计规则：

1. **`:core` 不得依赖任何 UI 框架**：严禁引入 Compose、Android SDK 或 UIKit。确保其可在无图形界面的 Headless JVM、测试夹具及命令行环境中独立运行。
2. **`protocol` 包零 IO 约束**：`core.protocol` 内严禁出现任何网络套接字（`Socket`）、文件读写、协程分发器（`Dispatchers.IO`）。该层必须是纯确定性函数（Pure Functions），保障与线上多端向量完全对拍。
3. **平台抽象单一出口**：`:app` 与 `:composeApp` 仅能通过 `PlatformContracts` 抽象向平台宿主索取原生能力，禁止在公共代码中穿透平台实现。
   - 反过来也成立：**契约里不许出现 UI 类型**。需要 `@Composable` 的能力（相机取景框、状态栏图标亮度、图片解码后的 `ImageBitmap`）拆成独立窄接口（`QrPreviewProvider`），由平台实现类额外实现；需要 `Context` 开库的能力同理（`AndroidDatabaseHost`）。把这类类型塞进 `PlatformContracts` 会让整个领域层被迫依赖 Compose。
   - 领域层要「一句用户可读的话」时走 `RelayUiTexts` 接口：措辞在 `strings.xml`（`ResourceUiTexts`），判定在领域侧。这是唯一允许领域层产出用户可见文案的通道。
4. **宿主层纯装配原则**：`androidApp`、`iosApp` 与 `desktopApp` 仅提供平台配置、契约实现与装配，严禁在宿主壳内编写业务流程或协议路由逻辑。历史 Tauri 壳 `desktop-native/` 待退役，不再新增逻辑。
5. **`:agentNode` 无 UI 污染**：`:agentNode` 严禁应用 Compose Multiplatform 插件；它是 JVM 侧控制面与插件装配面，由 `desktopApp` 同进程承载，移动端可独立起。
6. **命令层单一写入口（收口目标）**：写消息 / 任务卡必须落同一个视图库（SQLDelight `relay.db`），读侧（inbox / messages / 看板 / 右栏）从同一库投影；进程内存结构只作传输中转，不得作 UI 可见源。该不变量由命令层守卫保证，不靠调用方记得。
7. **控制面只有基础路由进底座**：`:agentNode` / 插件网关只裁决基础能力路由；`/v1/agent/*` 编排路由已删除，当前派单入口是 `/v1/bot/hook/dispatch`，由 `platformBoundaryGate` 守边界。历史 Rust axum 控制面随 Tauri 栈待退役。
8. **TaskCard 语义归属（插件数据，非基础能力）**：TaskCard 的 `status` / `actions` / `push_target` / `push_on` / `issue_key` / `attempt` 描述的是工单生命周期与推送策略，属插件层数据语义。基础层只提供通用存储与投影读取；简化的状态转移是历史下沉，属于待收口偏差，不应当作平台能力的既定边界。
9. **跨栈单一源**：协议白名单 / 取值域 / 帧预算、驱动规格、配色 token 与三栈实体规格各只有一个真源，消费方通过生成或 parity 守卫对拍；新增同类事实必须先登记真源再使用。

---

## 4. 源集结构与多平台组织

```
:core
├── commonMain     协议实体、编解码、状态机、SQLDelight 数据库定义、NodeRuntime
├── jvmMain        JVM 平台文件 IO、套接字与线程映射
├── androidMain    Android SAF 句柄转换、ConnectivityManager 网络探测
├── iosMain        iOS NSFileManager、NWPathMonitor、SecurityScoped 资源释放
└── commonTest     黄金测试向量、报文编解码对拍、重传与节点发现测试

:app
├── commonMain     控制器与状态机、设置/消息/Agent 存储、SQLDelight 库定义、平台契约
├── jvmMain        JVM 存储实现、SQLite 驱动、文件锁（另含 testsupport/ 的守卫读盘工具）
├── androidMain    Android 存储实现、框架 SQLite 驱动（走 AndroidDatabaseHost 窄契约）
├── iosMain        iOS 存储实现与 native SQLite 驱动
└── commonTest     控制器编排、状态转移、协议耦合与源码级守卫（647 条）
                   （零 Compose：本模块不应用 Compose 插件、不声明 Compose 依赖）

:composeApp
├── commonMain     多平台 Compose UI、自适应导航骨架、设计系统、文案（strings.xml）
└── commonTest     自适应布局断点、UI 状态派生与跨层守卫测试

:cli
└── main           无 UI 的 榫卯 (Tenon) 客户端（起控制器 / 发消息 / 读收件箱），零 Compose

:agentNode
├── jvmMain        ControlPlane 本地 HTTP 路由定义与 Token 鉴权
└── jvmTest        控制面 HTTP 契约测试与进程内对拍

:agent-contract
└── jvmMain        驱动层纯接口：会话制契约、事件七型、驱动键归一（零 IO / 零 UI）

:bot-im
└── main           bot→IM 投影桥：进程外 bot 插件的 DriverEvent → 一条 IM 文本消息

:androidApp
├── main           MainActivity、通知通道配置、前台生命周期托管
└── screenshotTest Compose 预览图逐像素截图回归测试集

:desktopApp（桌面正式形态，产出 DMG/MSI/DEB）
└── jvmMain        Compose Desktop 壳：托盘/通知/深链、按需窗口、内嵌 AgentNode

crates/（Cargo workspace，历史 Rust 桌面栈，待退役源码保留）
├── protocol/       纯 Rust 编解码与协议判定，golden vectors 逐字节对拍
├── transport/      luciola Rust crate 真收发（TOFU）
├── session/       会话纯函数端口
├── persist/        FTS 不变量与字段转义端口
├── platform-io/    网络枚举与周期监测（复用 luciola NetworkDetector）
├── control-plane/  axum 基础路由真裁决 + 命令层单一写入口（收口目标）
├── plugins/        manifest / worker / Seam / slot / events / signature
├── drivers/        kind=driver 插件引擎（driver-specs.json 为声明单一源）
├── ui-data/        桌面本地四实体存储与看板投影
├── front-door/core-api/jni  机制验证与 shadow 观测（非产品路径）
└── migration-coverage/      迁移覆盖率只读台账

desktop-native/（Tauri 独立 workspace）
├── src/main.rs     Tauri 装配 + command 白名单 + 同进程 axum 控制面
├── ui/src/         Web UI（Lit/TS）：会话/聊天/看板/Bot/插件/设置 + i18n
├── ui/dist/        构建产物（构建生成，不手改）
└── tauri.conf.json CSP / 深链 / 窗口与托盘配置
```

---

## 5. 核心协议与传输架构

### 5.1 信封模型与序列化

局域网内所有数据传输均封装为扁平 JSON 结构的 `Envelope`：

```kotlin
@Serializable
data class Envelope(
    val type: String,
    val from: String,
    val seq: Long,
    val to: String? = null,
    val payload: JsonElement? = null,
    val time: Long? = null,
    val groupRev: Long? = null,
    val targetId: String? = null,
    val adminSecretHash: String? = null,
)
```

- **序列化不变式**：开启 `encodeDefaults = false`，避免默认字段序列化导致对端因键白名单严格比对而丢弃报文。
- **协议帧长**：UDP 报文严格遵守限制（单包安全上限建议 ≤ 800 字节）。大于 1200 字节的载荷自动平滑切换至 TCP 字节流。
- **TCP 帧结构**：采用 4 字节大端网络序整数（Big-Endian Int32）标识 JSON 载荷长度，后接 UTF-8 编码的 JSON 字符流。

### 5.2 节点发现与在线状态管理

- **发现广播与单播**：节点通过 UDP 监听端口（默认 `17878`）接收 `entry`、`alive`、`exit` 与 `presence` 报文。
- **mDNS 自动辅助发现**：在支持 Bonjour / NSD 的平台上广播 `_relay._udp` / `_teahouse._udp` 服务，便于跨子网及未配置组播的局域网自动配对。
- **动态端口绑定保障**：若默认端口被占用，节点自动递退回系统动态分配端口，并将真实绑定的 `tcpPort` 广播于 Profile 报文内，防止同机多实例冲突。
- **发现引擎可整条替换**：给了额外发现引擎时，legacy `Discovery` 不启动（判据在 `NodeRuntime`，契约见 `PlatformContracts.luciolaHost`）。于是换的不只是「怎么发现」，还包括「谁还能被看见」—— 见 §5.6。
- **地址漂移防御**：`PeerRegistry` 记录各节点的验证地址与 `profileRev`。当节点 IP/端口发生漂移时，必须接收全量带有递增版本的 `profile` 报文才允许更新路由。

### 5.3 可靠传输与文件拉取机

1. **可靠 ACK 机制**：`Messenger` 为 `msg`、`file-ctl`、`group` 等可靠帧维护发送队列与超时指数退避（初始 500ms，最高 8s）。连续重发超限后尝试降级走 TCP 发送。
2. **文件传输状态机**：
   - 发送方发出 `file-ctl offer`。
   - 接收方确认接收后，通过 TCP 发起 `file-ctl pull` 请求并附带 `offset`（支持断点续传）。
   - 发送方回执 `pull-ok` 后无缝切换为原始二进制流直传。
   - 传输过程中未完成的文件暂存为 `.part` 文件，校验 SHA-256 完整通过后重命名为正式文件。

   > 这条链是**拉取**语义。双方都声明 `fch1` 时它不被使用：改成发送侧在加密信道上按窗口**推**字节（接收端不再拨 17879/17881 来拉），状态机的对外行为（`.part`、断点续传、SHA-256 校验后改名）不变。见 §5.6 与 `PROTOCOL-EXTENSION.md` §15。

### 5.4 长连接下行通道（K1 / K2）与传输安全两档

手机主动拨主机，建立一条 TCP 长连接（能力位 `lnk1`，由**主机**声明；手机据此决定要不要拨号 —— 不声明就按老端对待，一个拨号都不发）：

| 档 | 条件 | 承载 |
|---|---|---|
| **K1 明文** | 对端在局域网（`isLanAddress`） | 局域网内长连接；**默认关闭**（开关在发起侧的手机上） |
| **K2 TLS** | 公网对端 | TLS + 双向 SPKI pin，**fail-closed** |

- **「局域网」判据唯一**：`IpAddressUtils.isLanAddress(peer, localAddresses)` = 私网/回环 ∨ 链路本地（`fe80::/10`）∨ ULA ∨ **与本机某个地址同 /64**。拨号、拨号诊断、接受裁决、地址复查四处共用它（曾经不一致，后果是把 K1 静默关掉 —— 见 `docs/public-transport-security.md` §11）。**IPv6 的 GUA ≠ 公网可达**：家庭 LAN 常分配 `2408:...::/64` 这类全局地址，只认私网判据会让 K1 一个目标都不拨。
- **fail-closed**（`peerPinAccepted`）：对端没给证书 / 本机没有期望 pin / pin 不一致 ⇒ **拒**；TLS 验不过**不回退明文**。明文只允许局域网：接受侧对非局域网的明文连接回 `not-lan`；地址变化后的复查侧只摘「声明自己是明文**且**已不在局域网」的那条（fail-safe，不误摘 TLS 连接）。
- **身份与 pin**：EC P-256（secp256r1）自签证书，SAN 含本机地址；pin = `sha256:` + SHA-256(SPKI DER)。私钥不变，证书到期**自动续签**（轮换与到期提示仍在计划中，P4）。
- **建连即更新对端地址**；断线自恢复（退避 1s→60s，±20%）。`NetworkWatch`（Android `ConnectivityManager` 回调 / iOS `NWPathMonitor`）在换网时**立即重拨**（真机实测 ≈3s，要求 ≤10s）。
- **免心跳与省电**：有数据往来时不发心跳，保底 Ping 兜底（心跳 15s、45s 判死 ⇒ 判死阈值 > 2×心跳）；Doze（`PowerManager.isDeviceIdleMode`）时降频。**不用息屏作判据** —— 息屏时 NAT 映射往往还活着，拉长心跳反而更容易掉线。

### 5.5 跨网（公网 IPv6）直连与候选池

- **候选池**：配对码可携带 `lan_v4` / `lan_v6` / `public_v6` 三类候选；按本机地址表决定先打哪个（同网段优先 lan，跨网才用 public_v6）。
- **地址漂移重学**：对端地址变化后按新地址重建拨号目标，并复查明文策略（§5.4 的复查侧）。
- **离线积压补发**：出站可靠帧进持久队列；对端上线握手后按序补发。
- **跨网文件传输**：公网场景**另开第二条 TCP**，复用 `file-ctl` / 裸流 / 断点续传；公网必须 TLS + 双向 pin。**屏幕投屏仍仅局域网**（跨网屏幕未实现）。
- **前提**：直连路径需要对端路由器放行 IPv6 入站；本应用**不代改网络设置**。
- **引擎级 WAN 承载（可选，opt-in）**：除上面的直连外，新增一条基于 luciola 0.13.0
  `connectWanStream` 的认证加密 WAN 字节流，走 rendezvous 辅助打洞（或策略允许时的端到端加密中继）。
  判据与信任规则见设计工作材料 `docs/plans/2026-11-30-tenon-wan-design.md`
  （按仓规 `docs/plans/` 不入库，条款已在本节与 `SECURITY.md` 内联）：
  - 默认关闭。宿主未配置信令/rendezvous 端点时 `wanConfig()` 返回 null，WAN 不装配，直连行为逐字不变（fail-closed）。
  - 端点来自宿主配置，绝不硬编码；需要外部信令服务，服务不可用则 WAN 不可用，不影响 LAN。
  - **用户不填任何一格。** 「设置 → 连接 → 跨网承载」是一张**只读**卡：它报告「现在有没有条件、
    条件是什么、这次到底通没通」，没有输入框也没有保存按钮。两层条件各自有来源：
    **基础设施**（信令端点、中继端点、STUN、打洞预算）由发行方在 `WanHostDefaults` 里定下，
    宿主构造时注入；**每台对端**的条件在扫码配对成功时自动派生 —— 对端公钥取自二维码，
    共享密钥是 `HMAC-SHA256("tenon-wan-psk-v1", 配对密钥)`（域分离：配对密钥进过剪贴板与照片，
    不能直接当数据面的长期密钥）。
  - 一次都没配对 ⇒ `wanConfig()` 返回 null，WAN 不装配（不广播 `wan1`），直连行为逐字不变；
    发行方用 `-Ptenon.wan.offline=true` 构建时整张卡不画。
    配对成功后卡片当场刷新为「条件齐备」；承载本身在下一次 `start()` 装配（`wanConfig()` 只在那问一次）。
  - 基础设施的三个地址在**构建期注入**，生成 `WanPublisherDefaults` 常量进 `:core`，三端宿主统一取
    `WanHostDefaults.publisher`。缺省信令端点是 luciola 官方部署的公共 Worker（上游对外的服务质量，
    与 Firefly 同址）；`-Ptenon.wan.signaling=` / `-Ptenon.wan.relay=` / `-Ptenon.wan.stun=` 换部署，
    `-Ptenon.wan.offline=true` 整段关闭。换了只换构建参数，各端一致。
    后配对的对端会覆盖前一条绑定（WAN 同时只服务一个对端），卡片如实显示当前绑定的对端指纹。
  - **端点随码走**，不只靠构建常量：出码的机器把自己当前用的信令端点写进二维码的 `w` 键
    （主机形态 `<host>[:port][/path]`，`wss://` 与 `/ws` 是两端约定，不进码），扫码方拿它当端点，
    优先于自己的构建缺省。这样换部署/自建中继不必发版，也不会出现「客户端照缺省连、主机在
    另一个域上等」。码里的端点同样过格式校验；解不出就用本机缺省，码里写了却解析失败则**不写**
    配置（不许「码说 A、实际连 B」）。二维码只有 153 字节，所以**带端点的码一律不带昵称**（昵称只在配对前显示
    `node-xxxx`，配对成功后对端资料里的真名会顶掉它）；不带端点的码照旧带昵称，并按 32 字节
    （码点边界）截断，避免一个超长名字把地址候选挤光。主机名长到连端点都放不下时，退化成
    不带端点的码 —— 一张能扫的码优先于一个塞不进去的字段。
    实际容量：码内主机名**最多 20 个 ASCII 字符**（含 `:port` 与 `/path` 的整段）。所以
    `luciola-signaling.kexuejin.workers.dev`（37 字符）这类缺省地址不会随码下发，自建部署
    要能被扫码方用上，主机名得短于这条线（如 `sig.example.com`）。
  - 老端读到不认识的 `w` 键会忽略它，照旧按地址配对，行为不变。
  - 条件齐备**不承诺**打通：界面只在本次真的建起流时说「已建起跨网流」，否则说「等待与对端会合」，
    条件有问题时说具体问题（端点格式 / 对端未 Full 信任 / 配对材料不全）。
  - 落点是各宿主自己的安全存储，不进可导出的 `settings.json`：Android 应用私有目录 `luciola/wan.json`、
    桌面数据目录 `wan.json`（尽力 0600）、iOS 钥匙串独立 account（不落 NSUserDefaults 明文回退）。
    对端指纹由本端按公钥算出后一起落盘，拨号前比对，不信对端自述。
  - 引擎只钉对端 Ed25519 身份；WAN 对端必须已在本地配对/信任库，且每帧投递前复查信任，
    对端声明 / `PairingResponse` 永不写本机信任。
  - 打洞是尽力而为：不保证穿过所有 NAT，不修改用户路由器；实际数据面（直连/打洞/中继）
    由引擎如实上报。拨号在后台进行（握手最长是 `punchTimeout`），启动不等它，界面订阅实时可达性：
    断链会按退避重拨，状态行据此在「已建起跨网流 / 等待与对端会合 / 条件不全」之间如实切换。
  - 能力位 `wan1` 声明的是「本端配置齐备、且已在本地信任对端，这条承载已装配」——**不是**「此刻已连通」；
    连通状态由状态行单独显示。桌面 16/16 满额档按 D-018 腾位让出 `rv1`。

### 5.6 加密数据面（luciola）：分层与注入缝

文件字节与投屏画面不再复用「信封 + 明文 TCP」那条路，而是另开一条**始终加密、双向认证**的数据面（局域网里也不降明文）。它分三层，接缝只有一处：

| 层 | 位置 | 它决定什么 |
|---|---|---|
| 平台壳 | `PlatformContracts.luciolaHost` | 提供加密信道宿主；**没接 = 通信不可用**（不再是"一切走 legacy"），界面显示「加密信道未能启动」 |
| 领域层 `:app` | `RelayController` 的启动段 | 档案里的 `luciolaPort`、两个能力位、画面端口 `udpPort + 10`；装配失败时给 `UnavailableTransport`（发不出收不到，但 App 起得来） |
| 运行时 `:core` | `NodeRuntime` 的注入点 | `messengerTransportFactory`（**必需**）/ `extraDiscoveryFactory` / `fileChannelEnabled` / `screenChannelHostFactory` + `screenChannelPort` |

- **传输**：只有一条路。`messengerTransportFactory` 是必需参数，没有 `?: UdpTransport(...)` 回退 —— 曾经那个回退就是「手机跑安全信道、桌面跑 legacy」的入口（两端各自有开关，谁也不知道对方跑的是哪条）。
- **发现**：luciola 发现引擎负责信标；`NodeRuntime` 自己的 `SweepOnlyDiscoveryEngine` 只做两件事 —— 按 `offlineAfter` 翻离线、给已知对端发定向 ENTRY 心跳。链路在册（`carrierOf`）时 sweep 不翻面：链路的断开由链路层负责。
- **监听**：不再创建 17879 明文监听、17881 跨网文件监听与 17882 跨网投屏监听。消息与文件统一走加密信道；画面另开一条独立会话（领域层取 `udpPort + 10`）。
- **归属**：二进制数据帧没有 `Envelope`，所以对端身份靠握手指纹反查端点，而不是帧里的 `from`。新增一条数据面时，这一点最容易漏。
- **协商**：两个能力位都由壳按「数据面真的起来了」声明（只有信道可用才声明 `fch1`、只有画面监听真的绑上才声明 `scr1`）。
- **配对与信任**：配对靠二维码里的一次性密钥 + 一条传输层控制帧自证（`PROTOCOL-EXTENSION.md` §15.4）；身份 seed 与信任账本落在平台侧，三端的保护强度不同（`SECURITY.md` 末节）。
- **开关**：**没有**。`RelaySettings.experimentalLuciola` 与桌面的 `TENON_LUCIOLA` 都已删除，字段名只为不丢已落盘的设置而保留，改它不改变任何行为。

---

## 6. 平台契约设计 (`PlatformContracts`)

系统通过接口抽象消解移动端与桌面端的系统级差异：

| 契约接口 | 功能定义 | Android 实现 | iOS 实现 | 桌面 JVM 实现 |
|---|---|---|---|---|
| `FilePicker` | 选择外部文件并获取抽象句柄 | `ACTION_OPEN_DOCUMENT`（保留 URI Grant） | `UIDocumentPickerViewController` | `JFileChooser` / 本地原生面板 |
| `SaveDirectoryPicker` | 选择存储目录并持久化访问授权 | `ACTION_OPEN_DOCUMENT_TREE` | Security-scoped 目录访问 | 本地目录文件路径 |
| `QrScanner` | 相机扫描二维码并返回内容 | CameraX + ML Kit 离线分析 | AVFoundation 视频流捕捉 | 不提供（桌面端展示二维码供扫） |
| `CameraGate` | 相机硬件访问权限状态与申请 | `Manifest.permission.CAMERA` | `AVCaptureDevice.requestAccess` | 恒为 `Granted` |
| `NetworkMonitor` | 实时监测 Wi-Fi/蜂窝/VPN 网络状态 | `ConnectivityManager.NetworkCallback` | `NWPathMonitor` | 本地网卡轮询与状态判定 |
| `MdnsAdvertiser` | mDNS 节点服务发现与注册 | Android `NsdManager` | iOS Bonjour (`NWListener`) | JmDNS 或系统服务 |
| `PushNotificationHandler` | 本地消息与前台提示通知 | `NotificationManager` 渠道管理 | `UNUserNotificationCenter` | 桌面托盘气泡通知 |

所有文件句柄均抽象为 `FileHandle`，不暴露原始文件路径字符串，由各平台独立维护生命周期，避免移动端沙盒权限过期导致的读取失败。

---

## 7. AI Agent 控制面集成

### 7.1 拓扑关系与三个控制面

当前存在三个控制面角色，职责必须分清：

| 角色 | 位置 | 职责 | 是否 UI 可见源 |
|---|---|---|---|
| 桌面命令层 | `desktop-native/src/main.rs` 的 `cmd_*` 白名单 | Web UI 的唯一数据入口：会话 / 消息 / 看板 / 卡动作 / 插件 / 健康 | **是**，读写都经 `ui-data` Store |
| Rust axum 控制面（历史，随 Tauri 待退役） | `crates/control-plane`，Tauri 同进程起服 | 基础路由真裁决；`/v1/agent/*` 编排路由已删除，bot 派单入口为 `/v1/bot/hook/dispatch` | 命令层可读其健康/收件状态，但消息事实以视图库为准 |
| JVM 控制面 | `:agentNode`（Kotlin HttpServer） | 基础路由与插件/驱动装配；bot 派单入口 `/v1/bot/hook/dispatch`，由 `desktopApp` 同进程承载 | 否（不参与 UI 数据投影） |

- **HTTP 监听**：Rust 控制面默认绑定 `127.0.0.1:8788`，debug `18788`；flavor 双轨 fail-closed（端口、mDNS、Scheme、数据目录各自隔离）。
- **安全认证**：本地随机生成的 Bearer Token 存于 0600 受限文件；插件注册另用 `TENON_PLUGIN_TOKEN`，两把锁不混用。
- **RESTful 基础端点**：`POST /v1/send`、`GET /v1/peers`、`GET /v1/inbox`（按写入时刻 `at` 游标）、`GET /v1/healthz`、bot 派单 `POST /v1/bot/hook/dispatch`。`/v1/agent/*` 编排端点已删除（历史见 b1-orchestration-removed.md），大脑一律做插件。
- **命令层单一写入口（收口目标）**：所有用户消息与任务卡的写入必须落 `ui-data` Store，`/v1/inbox` 与 `cmd_messages` 从同一库读；内存 `Vec` 只允许作为传输中转。发送已接通写库与「发送落同一库」的测试，覆盖所有 command 的不变量守卫仍在收口中。

### 7.2 协议扩展支持 (PPE-1)

通过 `agent-*` 系列协议帧扩展，支持结构化智能代理通信：
- **`agent-session`**：代理会话的创建与状态同步，关联特定的工作区路径与代理 ID。
- **`agent-event`**：增量事件流推送（支持增量 cursor 与幂等去重）。
- **`agent-queue` / `agent-run`**：代理任务队列与执行状态机流转。
- **`agent-approval` / `agent-ack`**：需要人类介入确认的高风险动作审批（未确认 ≠ 已执行）。
- **`agent-artifact`**：任务产物文件元数据交换（M7-T3 起 `sha256`/`summary` 两键走 `agf1` 门控——发送方实测哈希随元数据走，接收方按需校验；对不声明 `agf1` 的对端不带新键）。

---

### 7.3 进程外插件宿主（M2 起）

插件是**独立进程**（Python / Node / 任意可执行），主包内不含任何具体 Agent 的业务代码：

- **目录约定**：`<数据目录>/plugins/<pluginId>/`（目录名必须等于 `pluginId`，对不上账不拉起）；清单 `manifest.json` 声明身份、leader、组员、能力与授权工作区（`allowedWorkspaces` / `defaultWsId`；**本机绝对路径不进协议**，只广播 wsId 与标题）。
- **两种接入**：托管子进程（`PluginHost` 扫描目录并拉起，注入 `TENON_PLUGIN_TOKEN`）；独立守护进程自注册（token 来自插件自身配置或宿主数据目录 0600 受控文件）。两种都必须持 token——`PluginTokenGate` 在两处来源皆缺时 503 整体关闸，防本机任意进程自我入驻。
- **端点**：`POST /v1/plugin/register` / `unregister`、`POST /v1/plugin/task`（派单事件流）、`POST /v1/plugin/action`（卡片动作回传）。派单/操作路由按**回环信任**（与 `/v1/send` 同一模型）；设备侧授权仍走 `/v1/agent/*` 的 grants 判据。
- **`ExternalPluginDriver`**：主包内唯一的通用插件驱动（`AgentDriver` 的实现之一），只经回环 HTTP 转发 `openSession` / `executeTask`（流式）/ `handleAction` / `queryProgress`，零业务代码；能力清单读 manifest，能力 ACL 由宿主在驱动外层把关、不透传给插件。
- **参考插件**：`examples/plugins/echo-team-plugin/`（Python 标准库，零第三方依赖）。

**CLI 驱动与 Git Worktree 沙箱（升级轮 T-3a/T-3b，D-024）**：装了 Claude Code / Codex /
`agy` CLI 的宿主经 `DriverRegistry.withCliDrivers` 自动获得 CLI 驱动（凭证继承
`HOME`/`XDG_*` 与宿主登录态（凭证不落配置文件，绝不进子进程日志/台账/报文）。
带工作区的任务默认进 **Git Worktree 沙箱**（`WorktreeSandboxExecutor`）：每任务在宿主仓的
独立 worktree（分支 `task-<taskId>`）里执行，宿主工作树零变化；结束后提取 `git diff`
**提纯**为产物 —— `report.json` 只装结构化事实（终态 / 文件数 / +A −D / SHA256 指针），
全量 patch 与原始输出各落 `patch.diff` / `task.log`，绝不内联进信令；diff-review 卡只带
统计摘要（预算永不触碰 `CARD_BYTES`）。中止（外部 abort 或租约超时的协程取消）= 进程树
SIGTERM → 3s → SIGKILL + worktree/分支**无痕清理**；产物目录在沙箱外存活。非 git 的工作区
**大声失败**（无静默降级到裸跑的档位）；沙箱根 = `TENON_SANDBOX_ROOT` env 覆盖 →
`/tmp/tenon-ws` 公共约定。

---

### 7.4 跨端派单网道（M4 起）

> **状态说明（历史）**：本节描述的 `:orchestration` 编排装配已随 B1 **删除**，历史见 `b1-orchestration-removed.md`；下文的 `invokeDispatcher` 与 `POST /v1/agent/*` 入口均已不存在，`desktopApp 装配` 不再是当前桌面形态。`ChannelOrchestrator` 类仍留在 `:agentNode`，但桌面壳不再装配该条编排通路。当前唯一派单入口是 `POST /v1/bot/hook/dispatch`（`:agentNode` 的 `ControlPlaneHookRoutes`），编排/治理由插件承担。协议帧与协议事实仍然有效。

`agentIntent`（§7.3 的插件宿主收到后派单）只覆盖「本群宿主本机执行」；跨端派单让
A 宿主把子任务派到 B 宿主的插件上执行、结果回传，由发起方 Leader 拼看板卡上群 ——
**主群聊里一条跨设备交接文本都不产生**（P2P 点对点网道，群流零刷屏）。

- **协议**：`agent-invoke` / `agent-invoke-result` 两帧（cap `agi1`；键表、op 互斥与
  结果状态机见 `PROTOCOL-EXTENSION.md` §6.13）。历史 HTTP 入口 `POST /v1/agent/invoke`
  **已删除**（见本节状态说明）；当前唯一派单入口是 `POST /v1/bot/hook/dispatch`。
- **域层网道**（`:app` 的 `RelayControllerAgentInvokeComponent`，控制器字段 `invokeCtl`）：
  - **租约表**（`AgentInvokeLeaseTable`）：每条派单登记 `deadlineMs`；先记账再发帧
    （发送失败也有一条可超时的租约，而不是无声消失）；终态翻转是**原子的** —— 结果帧
    与超时巡检并发竞争同一条租约时恰好一次生效；巡检协程把过期 RUNNING 租约翻
    Timeout 并发超时卡（[重试] / [降级为本地执行]）。
  - **审批防重台账**（`AgentCardActionLedger`）：卡片动作首个判定生效（rev+1 广播全群），
    晚到的并发点击幂等丢弃；两壳的 `onCardAction` 槽都接到这份原子台账（M3 槽位的真通路）。
- **desktopApp 装配**（把协议、域层、控制面三段接成通路的唯一一处，源码级守卫
  `DesktopInvokeWiringGuardTest`）：`invokeDispatcher`（HTTP → 域层派发）、
  `invokeExecutor`（本机承接 = `pluginForAgent` → `executePluginTask`）、
  `invokeGrantAllows` / `invokeExecPolicyOf` / `invokeRecordGrantRequest`（授权三桥，
  威胁模型见 `SECURITY.md`）、`onHostCardAction`（宿主侧卡片动作出口）；detach 全清，
  留着野通路会把派单交给已停止的控制面。
- **本机派单唯一实现**：`executePluginTask` 与 `pluginAction` 都住在 `:agentNode` 的
  `ControlPlane` —— HTTP 的 `/v1/plugin/task`、`/v1/plugin/action`（面板路径）与 M4
  执行桥（跨端路径）走**同一份**实现，台账同源；两处各写一份迟早漂成「面板派单有
  台账、执行桥派单没台账」。卡片过桥用 JSON **文本**（desktopApp 类路径无
  serialization，解析在域层的 done 工厂）。
- **授权**：跨端派单必须过目标节点的 `AgentExecAuthorizer`（core）：可信设备
  （`OWNER` / `RW` / 面板批准）自动放行，群主与管理员不默认放行，未授权请求进
  宿主申请台账待机主点头。
- **Channel 委派编排器（M7-T2）**：`ChannelOrchestrator` 住在 `:agentNode`（接收宿主
  侧），desktopApp 装配时把「解析 + 执行」接到与 `/v1/plugin/task` 同源的
  `executePluginTask`；幂等（channelId）、声明式资源互斥（每资源一把锁、多资源原子
  获取）与租约（deadlineMs 含排队全程）都在编排器内。域层桥（`channelOrchestrator`）
  负责授权与分流：未授权回 `denied` 并记 grant 申请，`targetTag` 寻址（T4）如实答
  `no-plugin`。历史发起入口 `POST /v1/agent/channel` 已删除（见本节状态说明；
  键表与语义见 `PROTOCOL-EXTENSION.md` §6.14）。
- **支线日志流（Phase 1，`stream-sub` / `stream-chunk` / `stream-cancel`）**：作战室
  的实时终端输出。三段分工：行源头在 `:agentNode`（`executeCliTask` 的 `onLogLine`
  原始行出口，stderr 已并入、事件映射器认不出的行也在内）；枢纽在 `:app`
  （`QuestStreamHub` 一类双角色 —— 宿主侧 100ms 合批 + 每任务 2000 行环形缓冲 +
  多订阅者注册表，订阅侧「期望集 vs 已订阅集」对账与 seq 去重）；出口在 `:core`
  （`NodeRuntime.sendStreamFrame` 唯一出站口：LinkServer 下行 / LinkClient 上行 /
  luciola 信道，三路全 fail-closed，**绝不入离线队列**、绝不走 UDP）。日志帧不入
  messageStore（`stream-` 前缀豁免，与 token.delta 同一条 T-G3 纪律）。
  键表与投递语义见 `PROTOCOL-EXTENSION.md` §6.15。

### 7.5 审批面与免批表（M5 起）

派单网道（§7.4）解决「请求能不能到达」，审批面解决「到了之后谁点头、点一次管多久」。
两条判据分开，都在 `:core`，客户端与宿主共用同一份实现：

- **谁能处置**：`canApproveAgentRequest`（`AgentApprovalAuthority.kt`）—— 本机宿主 /
  `isMyDevice` / `owner` / 开了委托审批的 `admin`；`rw` 与群角色都不在里面。
  画不画按钮与认不认回执都走它，两边各写一份的结果是「手机上只读、看板上能点」。
- **还来不来得及**：`isAgentApprovalExpired`；处置要求两条同时成立
  （`mayDecideAgentApproval`）。
- **回执取值域**：`AgentAckKinds`（8 值，含本端增补的 `allow_session` /
  `revoke_session` / `always`），编解码与面板共用这一个集合。
- **免批表**（`:agentNode` 的 `AgentToolApprovalStore`，数据目录
  `agent-tool-approvals.json`）：键是 `(设备 nodeId, agentKey?, tool)`，只在回执真的
  生效时写入，读不回来就是空表（退回"要问"）。命中时不打扰对端，本地记
  `auto-approved`。
- **这一档得先能被点到**：客户端只在审批请求的 `choices` 含 `always` 时画那颗按钮，
  而 `choices` 是插件填的字段。宿主在插件**没声明**时补
  `approved,denied,allow_session,always`（`PROTOCOL-EXTENSION` §6.5），插件显式声明时
  以插件为准 —— 入口画了却没人能点到，等于没做（`70acda4f`）。
- **免批表有回收口**：桌面「设置 → 可信设备」最下方一块「免批规则」列出本机全部规则，
  每条一个「撤销」。它握的是**控制面上的同一个实例**（`ControlPlane.toolApprovalStore`），
  不是另开一个 store 指同一文件 —— 两个实例各有各的内存与锁，面板撤掉的规则要等下一次
  落盘才被入口看见，那段时间里的「已撤销」是假账。逐条撤销走 `revokeExactly`
  （三元逐字相等），**不是** `revoke(nodeId, agentKey, tool)`：后者的 `agentKey = null`
  意思是「不按 agent 过滤」，会把同设备同工具的其它 agent 规则一起删掉。控制面没起时
  面板显示「暂时读不到」，不画空表。
- 威胁模型、fail-closed 方向与三条已知边界见 `SECURITY.md`「审批面」一节。

---

## 8. 持久化存储设计

持久化分两套，按端区分：移动端与冻结的 Kotlin 领域层用 SQLDelight（`relay.db`），桌面 Tauri 栈用 `crates/ui-data` 的 rusqlite 视图库（`ui.db`，按 flavor 隔离）。两者各自是所在端的读源；跨端字段与取值域由实体规格单一源约束。

### 8.1 聊天消息表 (`relay.db`，移动端 / Kotlin 领域层)

- **`messages`**：存储人类聊天记录（单聊、群聊），自增 `seq` 作为单调排序键。agent 相关列：`agent_session_id` / `agent_session_title`（会话分段）与 `card_json` / `agent_state` / `card_payload`（声明式卡片与执行状态）；卡片是**单卡槽**：同 `cardId` 的 rev 推进 = 同一行原位替换（`card_json` 首帧原文、`card_payload` 最新载荷），表行数不涨；这些列**不进 FTS**（`MessageFts_docsize ≡ MessageEntity` 行数的不变量因此保持）。
- **`conversations`**：会话元数据（会话 ID、未读数、最后消息摘要、置顶与静音标记）。
- **`peers`**：节点 Profile 缓存（NodeId、名称、IP、端口、caps、更新版本）。
- **`send_queue`**：离线暂存队列，存储尚未完成 ACK 确认的报文。
- **`dedup`**：基于 `(msg_id, peer_id)` 的滑动窗口去重表。

### 8.1.1 桌面视图库（`relay.db`，KMP 共享）

- **位置**：桌面由 `desktopApp` 打开 SQLDelight `relay.db`，按 flavor 隔离（Release / Debug 数据目录分开）；与移动端是同一份存储与同一套实体。
- **单一读写源**：消息 / 卡片 / 看板从同一库投影，进程内存只作传输中转（命令层单一写入口）。
- **历史 `ui.db`（待退役）**：Tauri 栈曾有独立 `crates/ui-data::Store`（rusqlite，`conversations`/`messages`/`task_cards`/`bot_plugins` 四表），随 Tauri 壳退役，不再是桌面读写源；其"看板从 task_cards 单表投影"的思路已由 KMP 侧实体规格对拍继承。
- **取值域归属**：`status` / `actions` / `source` / `push_target` / `push_on` 在 `ui-data` 中有集中定义，但语义属插件层工单数据（§3.8），基础层只负责存取与投影。

### 8.3 TLS pin 存储（`stores/peer-pins.json`）

每个 `nodeId` 一条 pin，**并记录它的来源**（`pairing` / `tofu`）。旧文件没有 sources 键 ⇒ 一律读成 `unknown`，**绝不假装 `pairing`**。诊断出口两处：宿主 `/v1/peers` 与手机 `files/relay/diag/link.json` 的 `pinSource`。TOFU 是**降级路径**（首次使用竞态），所以它必须可诊断 —— 这是它留在实现里的唯一前提。

### 8.2 Agent 独立分表

严格遵循数据隔离规范，防止高频 Agent 流水日志污染日常聊天会话：
- **`agent_sessions`**：Agent 会话记录，主键为 `sessionId`，包含所属工作区 `wsId`、工作区目录 `wsPath` 等属性。
- **`agent_events`**：Agent 执行流水线增量事件，支持按 `(sessionId, cursor)` 快速续读与分页。
- **`agent_tasks`**：任务执行单元表，维护队列调度与终态记录。

### 8.4 `stores/` 下的旁路存档（JSON / 追加日志）

不是所有状态都值得进 SQLite。这几份是**旁路存档**，各有自己的失效语义：

| 文件 | 内容 | 失效/上限 |
|---|---|---|
| `stores/peer-pins.json` | 每个 `nodeId` 的 TLS SPKI pin 与来源（`pairing` / `tofu`） | 见 §8.3 |
| `stores/peer-endpoints.json` | 配对码带来的候选端点池（换网后按序兜底） | 对端每次宣告会覆盖 |
| `stores/known-peers.json` | **曾经见过**的对端档案（nodeId / 昵称 / 最后地址 / 最后露面） | 90 天 TTL |
| `stores/messages.log` | 信封追加日志，供 `/v1/inbox?since=` 续读 | 7 天 / 2 万条（`Timings.messageLogTtl` / `messageLogMaxRows`，见下） |
| `stores/queue.log` | 离线补发队列 | 7 天 TTL / 每对端 200 条 |

`known-peers.json` 存在的理由只有一条：**重启后、对端还没被发现在线时，节点列表也要显示真名**。
没有它时，冷启动会先按 nodeId 前 8 位造一个合成名（`node-a1b2c3d4`），用户看到的是一台
自己明明配对过的设备变成了陌生人。`PeerRegistry.restoreOffline` 只**想起它是谁**：
`online = false`、不刷新 `lastSeen`、不产生事件、不覆盖已存在的实时记录。

**`messages.log` 的上限与队列分开取值**：队列是「必须送达的待发」（7 天 / 每对端 200 条），
日志是「供只读回放的增量拉取」，没有理由留全量历史，但没有它就无法增量拉取。
上限由 `NodeRuntime.prune`（每 10 分钟一次）施加，任一条件触发就丢**最旧的**。

> 这条上限曾经是缺的：`FileMessageStore.trim` 早就实现并单测，但**生产路径一次都没调用过** ——
> 真机桌面端一天就长到 **12.9 万行 / 72 MB**，而同一时刻消息表只有 1235 条（多出来的是
> `agent-event` 信封，body 可以到 64 KiB）。功能写了不等于功能生效，所以现在有一条
> **接线测试**（`NodeRuntimeMessageLogTrimTest`）钉住这根线。

**`seq` 是稳定游标，不是行号。** `load()` 与 `rewrite()` 都写/读行自己的 `seq`，
不按行号重排 —— 否则裁剪之后剩余行的序号整体前移，调用方手里的游标会指向错的行
（重复或漏读）。

`/v1/inbox?since=<epochMillis>` 按**写入时刻**裁剪，与 `seq` 无关：一个太旧的 `since`
在裁剪后只会少读到东西，不会读到错的；`nextSince` 始终等于本批最后一行的 `at`。

### 8.5 全文检索索引（FTS5）的维护纪律

`MessageFts` 是**外部内容表**（`content='MessageEntity'` + `tokenize='trigram'`），
索引**不是**自己维护的，靠三条触发器。它们守的是一条不变量：

> `MessageFts_docsize` 的行数必须**恒等于** `MessageEntity` 的行数。

两条真机上翻过车的坑，都写在触发器旁边：

1. `INSERT OR REPLACE` 走的是「隐式删除 + 插入」，而**隐式删除不激活 `AFTER DELETE`** ⇒
   旧行的索引条目留下来、新行又插一条，每条被重复写入的消息留一个孤儿。
   修法：写消息前**显式**执行 `insertMessageDropStaleIndex`（FTS5 的 `'delete'` 命令）。
2. `AFTER UPDATE` 必须**只**在 `text` 真的变了时才动索引（`WHEN old.text IS NOT new.text`）。
   交付状态/回执/文件卡片这些与检索无关的更新，原来每次都会重建一遍索引。

这两条叠加时索引长到 **4,554,999 行 / 21 GB**（真实消息 941 条）。
排查与修复过程见 [`design/runtime-evidence/relay-db-bloat-20261019.md`](design/runtime-evidence/relay-db-bloat-20261019.md)。

**改触发器时要留意**：`.sq` 里的 `CREATE TRIGGER` 只在**新建库**时执行；已存在的库不会
因为装了新版本就换掉旧触发器 —— 修完代码还要对存量库做一次替换 + 重建索引。

---

## 9. 响应式 UI 与自适应布局

`composeApp` 根据设备屏幕可用宽度与形态自动切换四种布局模式（`AppLayoutMode`）：

```mermaid
flowchart TD
    W[窗口宽度 / 形态] -->|宽度 < 600dp 竖屏| M1[CompactSinglePane 手机竖屏]
    W -->|宽度 < 600dp 横屏| M2[CompactLandscape 手机横屏]
    W -->|600dp <= 宽度 < 840dp| M3[MediumTwoPane 平板双栏]
    W -->|宽度 >= 840dp 桌面/宽屏| M4[ExpandedListDetail 桌面三栏展开]
```

- **CompactSinglePane**：单栏导航，底部 NavigationBar，页面间采用栈式跳转。
- **MediumTwoPane**：会话列表与聊天视窗并列呈现，导航收缩为侧边 NavigationRail。
- **ExpandedListDetail**：三栏式桌面视图（导航栏 + 会话树/节点树 + 内容主视窗），充分利用宽屏空间。

---

## 10. 构建、测试与质量门禁

为保障跨平台代码质量与协议实现的长期稳定，构建流程强制执行如下门禁：

1. **协议黄金向量对拍**：`core/commonTest` 包含上游标准实现的全量向量序列化测试用例，确保双向编解码逐字节对称。
2. **多平台单元测试**：
   ```sh
   ./gradlew :core:jvmTest :app:jvmTest :cli:test :agent-contract:test \
             :composeApp:jvmTest :composeApp:testAndroidHostTest :agentNode:test \
             :desktopApp:test --continue --max-workers=1
   ```
   覆盖核心协议、节点状态机、离线队列退避、自适应断点与七个模块的既有判据（八条测试任务）；完整清单以 `AGENTS.md` §1 为准。
3. **Compose Preview 截图比对**：
   ```sh
   ./gradlew :androidApp:validateDebugScreenshotTest
   ```
   对 6 屏主要交互界面在深浅色、不同字号及四种自适应形态下进行全量回归渲染比对。
4. **Rust 核心与桌面栈验证**：
   ```sh
   cd crates && cargo test --workspace
   cd desktop-native/ui && npm ci && npm run build
   cd desktop-native && cargo build
   ```
   Rust 侧 golden vectors 逐字节对拍、取值域/白名单与 Kotlin 单一源对拍；桌面 Web UI 的色值与文案分别对拍配色 token 与 i18n 字典。
5. **代码整洁与门禁扫描**：
   运行静态检查工具，确保生产代码中无内部调试痕迹、无未授权的绝对路径依赖，所有公共依赖均来自标准公共仓（Maven / crates.io / npm）。门禁清单三处同源见 `AGENTS.md` §1、`README.md`「质量门禁与验证」与 `.github/workflows/ci.yml`。


---

## 身份与数据恢复（2026-10-25）

恢复按「身份 / 数据」两个维度分三层（方案 §6）：

- **L0 平台存活存储**：iOS 钥匙串身份包（本地 + iCloud 同步层，收养规则 Q10）；
  Android 公共 Downloads 里的 `KDF(ANDROID_ID)` 混淆包（读取失败走 SAF 导入，A6/Q6）。
- **L1 口令加密导出/导入**：设置页「备份与恢复」卡；**全量快照**（身份 + 设置 + 会话历史，
  `kind="full"`；老的身份包 `kind="identity"` 仍可导入）。容器格式与成套校验见
  `core/.../persist/RecoveryBundle`，载荷编解码见 `:app` 的 `RecoveryDataCodec`，
  批量合入见 `mergeRecoveredThreads`（按消息 id 幂等、`mine` 不翻转）。
- **L2 对端拉回**：`recovery-req` / `recovery-data` 两张帧，fire-and-forget + 全量重发 +
  消息 id 幂等合并（`PROTOCOL-EXTENSION.md` §14）。数据只走应用层消息实体，
  不存在裸库替换——SQLDelight 不降级、FTS 索引必须走触发器维护（§2.3 不变量）。

领域层入口：`RelayController.recovery`（`RecoveryService`）、
`recovery/RecoveryActions.kt`（L1 动作）、`RelayControllerRecoveryComponent.kt`（L2 分派）。
