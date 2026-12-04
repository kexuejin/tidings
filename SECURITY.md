# Security Policy

## 1. Threat Model & Trust Boundaries

Tenon (`榫卯`) is a decentralized peer-to-peer messaging, file-transfer, screen-sharing and
agent protocol. It runs on a **local network** *and* **directly across the public internet**
(public IPv6), with two distinct transport-security tiers. There is still no centralized
authentication authority, directory server, or cloud signaling gateway.

### 1.1 Two transport tiers, one judgement

| Tier | When | Protection |
| :--- | :--- | :--- |
| **Plaintext** | peer is on the **LAN** | local network only — plaintext never leaves the LAN |
| **TLS + mutual pin** | peer is on the **public internet** | TLS with a pinned peer key (SPKI), **fail-closed** |

The LAN/public judgement has exactly **one** implementation:
`IpAddressUtils.isLanAddress(peer, localAddresses)` — private/loopback (RFC1918, `127/8`)
∨ link-local (`fe80::/10`) ∨ ULA (`fc00::/7`) ∨ **the peer IPv6 shares a /64 with one of our own
addresses**. It is shared by dialing, dial diagnostics, link acceptance and the post-change
re-check; see `docs/public-transport-security.md` §11 for the four call sites and why they must
not drift apart.

**Key fact: an IPv6 GUA is not the same thing as "reachable from the public internet".**
A typical Chinese home broadband LAN hands out global unicast addresses (measured on a real
device: `2001:db8:2020:cb44::/64`) — classified by address alone they "are public", yet they
are the same local segment as us. Judging by `isPrivateOrLocal` alone silently switched K1 off
in exactly those networks. The other half is **not** relaxed: a peer that is neither private nor
on our own /64 still **must** use TLS + mutual pin.

What enforces it (`core/.../transport/Link.kt`):
- the dialer only ever produces a **plaintext** target for an `isLanAddress` peer, otherwise only TLS;
- acceptance (`linkDenyDiagnostic`) answers `not-lan` to any plaintext link from a non-LAN peer (fail-closed);
- after a peer address change, the re-check (`enforcePlaintextPolicy`) only drops a connection that
  declares itself plaintext **and** is provably no longer on the LAN (fail-safe — never drops a TLS one).

**iOS has no TLS link transport yet**, so public long connections are refused by policy rather
than downgraded to plaintext (`LinkTransportFactory.ios.kt`; `docs/spike-kmp-tls.md`).

### 1.1.1 Frame budgets are part of the attack surface

The largest thing a peer can make us accept in one frame is a budget, and budgets are chosen,
not inherited. Three of them are worth stating explicitly:

| Frame | Budget | Why |
| :--- | :--- | :--- |
| `msg` / `group-text` text | UDP 800 B, **TCP 32 KiB** | 4096 B was a UDP-era number; agent replies routinely exceed it, and a rejected frame is silently lost. 32 KiB leaves room for the 24 KiB `card` field (`CARD_BYTES`) inside one 64 KiB frame. |
| `agent-event` body | TCP 64 KiB | code blocks, diffs, deep reasoning |
| `stream-chunk` text | TCP 32 KiB (`STREAM_CHUNK_BODY`) | batched quest terminal log; send side clamps twice (body cap + encoded frame length) because terminal output is quote/control-char dense — JSON escaping can double every byte (`NodeOutbound.clampStreamChunkText`). These frames ride the encrypted channel only and never enter the offline queue. |
| one-to-one `kind:"text"` | 4096 B (unchanged) | hand-typed text; no reason to widen the surface |

A sender that does not check the receiver's budget does not get an error — the receiver drops the
whole frame (`bad-payload`). So `NodeOutbound.clampGroupText` (and the host driver's hard refusal
of oversized `card` payloads, never truncation) exist to make
"we never emit a frame that is guaranteed to be rejected" an invariant rather than a hope.

**Do not fold the two budgets into one.** The numbers above bound an *application envelope* (how long
one message may be). A data-plane chunk frame carries raw file bytes and caps its payload at
**256 KiB** per chunk — a different quantity with a different purpose; neither number bounds or
widens the other (`PROTOCOL-EXTENSION.md` §15.3).

### 1.1.2 A third surface: the always-encrypted data plane

Besides the two tiers above there is a data plane that carries file bytes and screen frames
(`luciolaPort` / `screenPort` in the profile, caps `fch1` / `scr1`). It is encrypted **even on the
LAN**, so it is not governed by the LAN/public judgement at all, and its trust root is **separate**
from the TLS pin (see the last section of this file).

- It is **on by default**. The cost is a visibility one: a peer that has not upgraded becomes
  mutually *invisible* — legacy discovery stops, so there is no node to send to. That is not the same
  failure as a message that is silently dropped; do not document it as one.
- The only rollback is turning the switch off and **restarting the node**. There is no per-peer
  downgrade, and adding one would turn a security boundary into a toggle.

### 1.2 Trust roots: how a peer key becomes trusted

- A **pin** is `sha256:` + SHA-256 of the peer's SubjectPublicKeyInfo (DER), 64 hex chars.
  `TlsPin.parse` is strict; a malformed pin is *dropped* rather than failing the pairing.
- The pairing QR is **one-way**: it carries the host pin to the phone. When the host has never
  seen the phone's key it falls back to **TOFU** (trust-on-first-use), persists it to
  `stores/peer-pins.json`, and records its **source**. Once the phone also carries its pin in
  the pairing payload, new×new pairings are `pairing`-sourced and no longer TOFU.
- **TOFU is a documented downgrade path** (it has a first-use race: whoever answers first gets
  pinned). It must therefore stay diagnosable: `pinSource` (`pairing` / `tofu` / `unknown`) is
  reported by the host (`/v1/peers`) and by the phone (`files/relay/diag/link.json`). Pin files
  written before this key existed read back as `unknown` — never reported as `pairing`.
- **Verification is fail-closed** (`peerPinAccepted`): no peer certificate, no expected pin, or a
  mismatching pin all mean *reject*. A TLS failure never falls back to plaintext.
- **No forward secrecy, no rotation UI yet**: the pin is the SPKI of a long-lived self-signed
  identity. The private key stays stable and the certificate is re-issued automatically when it
  expires; key rotation / user-facing expiry prompts are still planned (P4).

### 1.3 Pairing from outside the app requires explicit confirmation

`relay://` and `relay-pair://` deep links (`exported=true` + BROWSABLE) and the debug
`app.relay.TEST_INJECT_QR` broadcast are **outside the app's own UI**. They no longer pair on
arrival: the payload is only *registered*, the user sees a confirmation dialog stating which
node it is and — only when the payload really carries one — that its key will be pinned.
**Declining has zero side effects** (no node, no candidate pool, no pin). Storing an externally
supplied key as a trust root is an irreversible trust decision, so it is treated as a
destructive action: conservative, never implicit.

### 1.4 Agent sandbox & grants

- External or local agent execution relies on host approvals; unapproved actions and unauthorized
  control frames are blocked at the capability layer (`CAP_AGENT_QUEUE`).
- Authorization is fine-grained per workspace and per access level (`agr1`). The host filters
  before delivery, so **silence means unauthorized** (no data, no request flow, no guessing).
- A button's wording caps what it can grant: "collaborate" is at most read/write, only
  "my devices" reaches owner.
- Workspace→group binding matches on three keys; an ambiguous match is dropped (fail-closed)
  rather than delivered to a guessed group.

### Known Protocol Scope & Non-Goals

- **Direct public IPv6 path (opt-in default).** By default public reachability still uses direct
  IPv6: the peer's router must allow inbound IPv6 — that is the user's network to configure, not
  ours. **On top of that, an opt-in engine-relay WAN path now exists**: luciola's
  `connectWanStream` performs rendezvous-assisted NAT traversal / hole punching (or an
  end-to-end-encrypted relay fallback) to reach one already-paired peer. It is **off unless the
  host supplies a signaling/rendezvous endpoint in configuration** (never hardcoded); with no
  endpoint the LAN/direct-IPv6 behaviour is unchanged (fail-closed). Design and rule text is
  inlined below; the working note (`docs/plans/…`, gitignored by repo rule) is not shipped.
  - **This needs a rendezvous/signaling service.** The default is luciola's publicly deployed
    Worker (upstream's own endpoint, the same one Firefly ships); `-Ptenon.wan.signaling=` points a
    build at a different deployment and `-Ptenon.wan.offline=true` removes WAN entirely. We do not
    operate the default service and guarantee nothing about its availability — if it is unreachable
    (e.g. a hijacked `*.workers.dev` resolver), WAN silently stays unusable while the LAN path is
    untouched.
  - **The endpoint travels with the pairing code.** The machine showing the code writes its own
    current signaling endpoint into the QR payload (`w`, host form only — `wss://` and `/ws` are by
    convention), and the scanning side prefers it over its own build default. That keeps
    re-deployments and self-hosted relays working without shipping a new client, and avoids the
    "client dials the default while the host waits on another domain" mismatch. The code-carried
    value is validated like any other endpoint; if it is present but unparseable the setup is
    **not** written (never silently fall back to a different endpoint). The QR payload is capped at
    153 bytes, so a code that carries the endpoint carries no nickname at all (the nickname only
    shows `node-xxxx` before pairing; the peer's real name replaces it once paired), and a nickname
    in a code without the endpoint is truncated at 32 bytes on character boundaries. A hostname too
    long to fit degrades to a code without the endpoint — a scannable code beats a field that does
    not fit. Concretely, a code-carried hostname is limited to **20 ASCII characters** including
    `:port` and `/path`; the long default (`…workers.dev`, 37 characters) therefore never travels
    with a code, and a self-hosted deployment needs a shorter name (e.g. `sig.example.com`) for
    scanning peers to adopt it.
    Older peers ignore the unknown key and pair by address exactly as before.
  - **Where the setup lives, and how it gets there.** Nothing is typed by the user: the screen is
    read-only. Infrastructure defaults (signaling endpoint, relay endpoints, STUN, punch budget)
    come from the publisher through `WanHostDefaults` at host construction; the per-peer half is
    derived automatically on a successful QR pairing — the peer's public key comes from the code,
    and the shared key is `HMAC-SHA256("tenon-wan-psk-v1", pairing secret)`. That derivation is
    domain separation on purpose: the pairing secret is shown on screen, photographed and copied,
    so it must not double as a long-lived data-plane key. The result is stored in each host's own
    secure storage (Android app-private `luciola/wan.json`, desktop data-dir `wan.json` best-effort
    0600, iOS keychain under a dedicated account, never the plaintext NSUserDefaults fallback) and
    never goes into the exportable `settings.json`. With no pairing, no setup exists,
    `wanConfig()` stays null and the LAN/direct-IPv6 path is unchanged. A complete
    setup still promises no NAT traversal success; the card says only what actually happened.
  - **No implicit router changes**: hole punching is best-effort; we never alter the user's
    router/NAT settings, and a relay may be used when policy permits (declared honestly via the
    engine's channel type).
  - **Trust never comes from the network**: the engine only pins the peer's Ed25519 identity.
    A WAN peer must already be in the local pairing/trust store; a peer's claim or a
    `PairingResponse` never writes local trust. WAN frames are delivered only while local trust
    holds, and every frame is re-checked.
  - **Verification caveat**: local verification used an **unpublished luciola 0.13.0 from
    mavenLocal**; that is not a publishable/reproducible state (AGENTS §2.7-1) until 0.13.0 is
    published to a public repository and the temporary `mavenLocal()` entry is removed.
- **Cloud push is designed, not implemented** (`docs/cloud-push-design.md`).
- **Cross-network screen sharing is not implemented** — screen assistance still requires the same
  LAN. Cross-network *file* transfer is implemented (second TCP connection, reusing `file-ctl` /
  raw stream / resume); the end-to-end send on a real device is still pending acceptance.
- **Opening an attachment by tapping it is not implemented** (we carry `attachmentId` but no
  `fileId`/path yet).
- **No forward secrecy / asymmetric message signing**; key rotation is planned (P4).

---

## 2. Supported Versions

| Version | Supported |
| :--- | :--- |
| `main` branch (latest commit) | :white_check_mark: |
| Historical releases | :x: |

---

## 3. Reporting a Vulnerability

We take the security of Tenon seriously. If you discover a security vulnerability, please do **NOT** open a public issue.

Instead, please report the vulnerability privately:
1. **GitHub Private Vulnerability Reporting**: Use the "Report a vulnerability" button in the **Security** tab of the GitHub repository.
2. **Email Disclosure**: If GitHub Private Vulnerability Reporting is unavailable, send an encrypted email with detailed reproduction steps to the repository maintainers.

### What to Include
- Detailed description of the vulnerability and attack vector.
- Minimum reproducible example (PoC script, Wireshark packet capture, or test case).
- Potential impact on local network nodes (e.g. DoS, path traversal, sandbox breakout, unauthorized approvals).

We will acknowledge receipt within 48 hours and work with you on validation and coordinated disclosure.


---

## 身份恢复的安全边界（2026-10-25）

- **恢复包永远口令加密**（L1 强制口令；Android L0 的 `KDF(ANDROID_ID)` 定性为防误触
  混淆——ANDROID_ID 任何应用可读，不构成安全边界，强安全由 L1 承担）。
- **身份与库不进云备份、不进 OEM 迁移通道**：`dataExtractionRules` 显式排除
  （Q12）。恢复包私钥等价物只存在于：本机沙箱、平台存活存储（钥匙串/公共 Downloads）、
  用户自己保存的口令加密文件。
- **L2 拉回的信任根**：恢复方持有旧 link 私钥，对端用 `peer-pins[旧 nodeId]` 验
  TLS 证书通过 ⇒ 密码学证明「这就是原来那台」，无需人工确认框（§5.5）。
  局域网明文档与聊天同等级（能发起拉取的攻击者本来就能嗅探同样的明文流）；
  公网档 fail-closed 不变。
- 恢复包导出/导入的失败一律 fail-closed：成套校验（manifest 与载荷咬合）、
  半截包（缺钥匙）在解码层拒收。

---

## 加密数据面（luciola）的信任根与准入

文件字节与投屏画面走的是**始终加密**的数据面（局域网里也不降明文）。它是与 §1.2 的 TLS pin **并行**的第二套信任根，两者不要互相替代：

| | TLS pin（K1/K2 长连接、跨网文件与投屏） | 加密数据面（luciola） |
|---|---|---|
| 身份 | EC P-256 自签证书；pin = SPKI DER 的 SHA-256 | Ed25519 身份；指纹 = 公钥指纹 |
| 落盘 | `stores/peer-pins.json`（`pairing` / `tofu` / `unknown` 记来源） | 地址→公钥表 + 指纹账本（同一份 JSON） |
| 回答什么问题 | 这条 TLS 连接是不是那台设备 | 该往哪个地址发、这条入站会话是不是已受信 |

**deny-by-default 是双侧的**：

- **出站**：目标地址在地址→公钥表里查不到 ⇒ **不拨**（查不到就是对端未配对）。出站方向没有「谁先连进来就信谁」这种入口。
- **入站**：握手出来的指纹不在信任账本里 ⇒ 直接断开；若本机开着配对准入，则给它一个**自证窗口**（默认 30 秒），窗口内**一帧业务数据都不进应用层**，超时断开。
- **准入三关**（传输层控制帧，`TLPAIR1`）：① 帧里公钥的指纹必须**等于**这条会话握手出来的指纹（防冒名：不能拿别人的公钥来配对）；② 帧里的配对密钥与本机二维码里那段做**常量时间**相等比较（证明确实扫过码，不是撞上来的；换成普通比较会让人按响应时间逐字节猜）；③ **落信任成功**才算通过，落盘失败按拒绝处理。任一条不过：先回拒绝帧（带原因）**再**断开 —— 顺序反了，对端只看到「超时」，而超时不可诊断。
- **pin/指纹与配对密钥的分工**：指纹回答「这是不是那台设备」（长期、可入账本、重启后仍在）；配对密钥回答「它是不是从我的二维码里拿到地址的」（一次性、**不进发现广播**、换掉即等于强制所有已扫码设备重新配对）。两者缺一不可 —— 只有指纹，首次使用存在 TOFU 竞态；只有密钥，任何拿到二维码的人都能冒充。
- **控制帧不进 `Messenger`**：它在传输层被分流。`Envelope` 解码会把它整条判成坏帧，所以它既不进消息流，也不需要任何白名单。

**信任材料的落盘位置与保护强度（三端不同，如实写在这里）**：

| 端 | 位置 | 形态与强度 |
|---|---|---|
| Android | 应用私有 `filesDir/luciola/`（`ed25519-seed.hex` + `state.json`） | 明文 hex seed + 明文 JSON；边界是应用沙箱（root / 设备备份可读），卸载即清 |
| 桌面 | 数据目录下的 `luciola/`（同样两个文件） | 同上；seed 文件尽力收成 0600，但仍是明文 |
| iOS | 钥匙串（独立 service / account，两条条目） | 由系统密钥链保护；**不做 iCloud 同步** —— 跨设备同步身份是恢复身份包那条通道的职责，这里越权会让两台设备争同一份 seed；卸载后仍在 |

所以「同一套判据、不同强度的落盘」是**事实**，不是遗漏：指纹绑定、常量时间比较、落盘失败即拒绝这三条三端共用一份实现；只有「存哪、被谁能读」因平台而异。威胁模型上这意味着：**能读应用私有目录的攻击者可以直接换掉 seed 冒充本机**，而 iOS 上同样的攻击需要先突破钥匙串。

---

## 插件注册的威胁模型（M2 · 进程外插件宿主网关）

插件是**宿主进程外的独立进程**，通过回环 HTTP 向控制面 `POST /v1/plugin/register`
入驻。注册是一道**能力门**：入驻意味着领到任务（派单路由会打到插件）、能向会话
台账回写事件与卡片、能被宿主点查进度 —— 所以注册**强制**校验 token，这不是可选项：

- **token 来源两处**（方案 §2.3）：托管模式由宿主经环境变量 `TENON_PLUGIN_TOKEN`
  注入子进程；守护进程模式读宿主数据目录下 `plugins/plugin-token`（桌面端启动时
  保证存在，缺失即生成 64 位十六进制并收紧到 **0600**）或插件自身配置。两处都没有
  ⇒ 注册端点整体关闸（**503 fail-closed**），不存在「没配 token 就放行」的降级路径。
- **比较是常量时间**（`MessageDigest.isEqual`）：不让人按响应时间逐字节猜 token。
- **负路径有测试钉着**（`PluginRegistrationTest`）：无 token 401、错 token 401、
  宿主未配 token 503、无 token 注销 401 —— 短路门闸会让这四条全红。

### 这道门**诚实的边界**（不要往大了说）

- 它拦的是「本机**任意**进程不能**无 token** 自我入驻」—— 误入（扫端口的脚本、
  陌生工具的自动探测）与**其他用户**的进程进不来。能读用户数据目录的进程
  （同用户 / root）**仍然读得到 0600 的 token 文件** —— 那本来就在既有信任域里
  （与 §1.4 的控制面同一立场：回环上的进程与你有同等权限）。这道门是**能力门**
  （把「入驻」从无门槛变成需刻意配置），不是加密边界。
- 插件 IPC 服务器与控制面都只绑回环；跨机调用不经过这条路。

### 入驻之后插件能做什么、不能做什么

| | 边界 |
|---|---|
| 能 | 收到宿主派发的 prompt（`/v1/plugin/task`）；按事件契约回写思考/正文/工具/卡片事件进**本机**会话台账；被点查进度 |
| 不能 | 自己发群帧（群投递全部由宿主中介，插件碰不到传输层）；读消息库；触达任何对端节点；把 agentId 拼成 `bot:` 前缀（发送者标签唯一来源是注册时算好的 `BotSenderId`） |

注册时的清单校验同时是攻击面收口：`pluginId` 只许目录安全字符集（它同时是数据
目录下的目录名 —— 路径穿越进不来）；`agentId` 必须过 slug 字符集与 23 字符长度预算
（超预算的 senderId 会被接收端整帧拒收，在入驻这一刻拒绝掉）；同一回环端口不许
两个插件认领（409）。卡片进台账受 `Limits.CARD_BYTES` 预算约束，与群帧预算同源。

---

## 跨端派单的授权面（M4 · Agent-IM）

群里的 `@agent` 意图与跨端 `agent-invoke` 帧都会让宿主**真的跑东西**（本机插件执行）。
可达性不是授权 —— 「谁的话可以让本机 agent 真的执行」的判据只有一份：core 的
`AgentExecAuthorizer`：

- **默认放行只有两类**：agent 宿主节点的机主本人（那台机器的主人，不必再问一次）；
  **可信设备台账**里批过的设备（§1.4 的 grants，按 `agentKey` 逐 agent 判执行权，
  「我的设备」/ `OWNER` / `RW`）。
- **群主与管理员不默认放行**（口径用户明确定过）：建了这个群不等于能命令我的机器；
  群角色不许直接换到执行权。出口是可信设备面板 —— 「有资格申请，但仍需我点头」。
- **未授权的执行请求不静默**：写入宿主的申请台账（面板待批列表可见），而不是
  悄悄丢弃；跨端派单对被拒请求应答一帧 `denied` 结果（`PROTOCOL-EXTENSION.md` §6.13）。
- 每 agent 的执行范围由执行档（数据目录 `agent-exec-policies.json`）约束；判据桥由
  desktopApp 装配层注入，域层在派发与承接两侧过同一份判据。
- **已知边界（如实）**：`@agent` 群文本意图被宿主拒绝时，宿主只落本机台账，发起端
  目前**没有拒绝回执** —— 那条「为什么没执行」要等跨端拒绝回执补上
  （见 `PROTOCOL-COVERAGE.md` §五）。

### 审批面：谁能批、批一次管多久（M3–M5）

「能执行」与「能替别人批准」是**两条独立的判据**，不要混着读：

| 问题 | 唯一判据 | 在哪 |
|---|---|---|
| 这个请求**能不能执行** | `AgentExecAuthorizer` | `core` · `AgentExecAuthorizer.kt` |
| 这个人**能不能处置**这条待批 | `canApproveAgentRequest(isLocalHost, isMyDevice, access, delegatedApproval)` | `core` · `AgentApprovalAuthority.kt` |

- **放行名单只有四类**：本机宿主（它就在自己机器上）、`isMyDevice` 标过的设备、
  `access == owner`、`access == admin` **且**开了委托审批。其余一律 false。
- **`rw` 不在审批名单里**：能对话、能派活不等于能替宿主批准高危操作 —— 这正是
  这条判据存在的理由。`admin` 没开委托审批时同样拒绝。
- **fail-closed**：四项入参都是"已确认的事实"，任何一项拿不到就必须传最保守取值
  （`null` / `false`），判据对未知一律返回 false。函数体把每一档 `access` 显式列出来，
  就是为了"以后加了新档不会自动放行"。
- **有效期是另一条判据**：`isAgentApprovalExpired(expiresAt, now)`（`expiresAt == 0`
  表示对端没声明，按永不过期处理）。处置时必须"有权"**且**"还来得及"同时成立，
  合成判据是 `mayDecideAgentApproval` —— 客户端画按钮、宿主应用回执，都用它。

**回执的取值域只有一份**（`core` · `AgentAckKinds`，8 个值）：`queued` / `approved` /
`denied` / `cancelled` / `received`，加上本端增补的 `allow_session`（本会话免审）/
`revoke_session`（撤销本会话免审）/ `always`（**这个 tool 以后免审**）。增补值复用
`kind` 一个键，不新增帧、不新增键。

> **这里踩过一次**：`CodecAgent` 曾经用一份写死的五值白名单校验 `kind`，而
> `allow_session` / `revoke_session` 早就在用 —— 于是「本次免审」的回执**过不了线**：
> 发送侧构造合法、`sendAgentAck` 不校验，拒收只发生在对端解码时，两端都不报错。
> 现在取值域只有一个 `AgentAckKinds.VALUES`，编解码与面板共用它。

**`always` 的粒度是 `(设备, agent, tool)`，不是 agent**（`agentNode` ·
`AgentToolApprovalStore`）：

- **必须带 tool 名**：「允许它跑 `git status`」与「允许它跑 `rm -rf`」是同一个 agent 的
  两个动作，风险差着量级。按 agent 免批 = 用户为了少点一次"同意看目录"，把整个 agent
  的高危动作一并放行。`tool` 为空时 `remember` 直接拒绝写入、`isAlwaysApproved`
  永不命中 —— 不静默写成"通配"。
- **必须带 nodeId**：只按 (agent, tool) 记，等于 A 按过一次、B 的设备从此也不用问，
  而 B 从没同意过。授权的单位是**设备**（与 `AgentGrantStore` 同一立场）。
- **只在回执真的生效时记**：挂在 `AgentSessionRegistry` 的单一应用点上，被拒的
  `always`（无权/过期/重复）不留规则 —— 否则一条被拒的放宽会静默变成永久放宽。
- **读不回来时是"要问"**：文件缺失 / 读不出 / 解析不了 ⇒ 空表。丢一条免批只会让
  用户多点一次；反方向则是替用户批准。上限 500 条（防坏文件撑爆控制面），落盘走
  临时文件 + rename，临时文件与目标文件都设 0600 —— 这份文件是**安全策略**，
  同机其它用户能写它，就等于能给自己免批。
- 命中规则时宿主的处置是 `status=auto-approved` 且**不向对端发 `sent`**：
  「已送达」与「对方知道了」是两件事，本地免批不代表对端收到过任何东西。

**已知边界（如实）**：

1. 「始终允许」的入口与可达性都已闭环：入口在审批行第二行（与「本会话免审」并排，
   首行只留拒绝/批准）；宿主在插件没声明 `choices` 时补
   `approved,denied,allow_session,always`，对端才看得见这一档。插件显式声明时以插件为准。
2. 免批表有了回收口：桌面「设置 → 可信设备」最下方的「免批规则」列出本机全部规则，
   每条一个「撤销」。三条如实说明：
   - **回收口在宿主侧**（跑 agent 的那台机器），不在手机。表本来就只在宿主进程里：
     手机按「始终允许」只是把决定送过来，规则不存在手机上。跨端撤销要新开一条控制面
     路由，属协议面，未做。
   - 撤销走 `revokeExactly`（三元逐字相等），**不是** `revoke(nodeId, agentKey, tool)`：
     后者的 `agentKey = null` 意思是「不按 agent 过滤」，会把同设备同工具的其它 agent
     规则一起删掉 —— 撤一行、少几行，而界面只消失一行。
   - 撤销只影响**之后**的请求：正在等批准的那一条仍在等，已执行的不会回滚。
3. 「过期」的边界在仓里有**两种口径**：审批用开区间 `now > expiresAt`
   （`isAgentApprovalExpired`），会话卡片用闭区间 `now >= expiresAt`
   （`AgentCards.isCardExpired`）。同一秒的行为因此不同；未统一，先记在这里。

### 冒烟配置的回收提示（2026-10-30）

M4 真机冒烟为打通 `@agent` 回路做过三处**产品配置**（非代码，逐项留了备份与读数）：
手机加入桌面自有群（群主权限内，停机注入 settings，备份在构建目录）；插件目录新增
`dsh-echo-bridge`（echo 参考插件的副本，给既有 DSH 席位一个真实执行器）；执行授权
台账新增一条手机对 `DSH` 的执行权（与可信设备面板同一条 HTTP）。验收已过，
**这些授权应当回收**：机主在可信设备面板撤销那条执行授权、从插件目录移除 echo
副本即可；群成员按需处理。授权台账里的条目不会自动过期 —— 面板是唯一的回收口。
