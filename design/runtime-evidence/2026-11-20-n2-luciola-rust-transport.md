# N2 · 传输层接 luciola Rust crate（真实两进程流量）· 2026-11-20

> 分支 `refactor/n2-transport`，基于含 N1 的主线 `98bf4de4`。task-30 rev2。
> 依据 `DESKTOP-NATIVE-PLAN.md v2` N2、审查"传输 stub"发现、S3 的 luciola 版本边界。
> 证据口径：文字入库、截图不入库；读数见 `design/runtime-evidence/n2-e2e-readings.txt`。

## 0. 结论

- **真流量已实测**：两个独立 Rust 进程经 luciola 0.11.0 建立 TOFU 会话、发消息、对端收到；
  随后用学到的公钥再建一条**钉住连接**并再次真收发。**全程无 JVM、无 Kotlin transport、无 mock**。
- **luciola 已是生产依赖**：`crates/session` 里把它从 dev-dependencies 移到 dependencies，
  删除"不承载流量"的 stub 断言，改成"必须已进入生产依赖表"的判据。
- **业务逻辑层只迁了可 record 的纯函数**：文件分块/确认帧 `encode/decode` 4 个函数，
  rust-anything **666/666 diff + gate 13/13**；13115 行有状态/协程逻辑**没有**硬迁。
- **N1→N2 衔接**：`/v1/send` 挂上 Rust 传输会话后返回 `status=sent, via=rust-transport`，
  服务端真收到该帧（集成测试）；未挂会话时退回 N1 本地队列（诚实降级）。
- footprint：纯 Rust 传输进程 **1,456K footprint / 2,432K RSS**；N1 控制面 1,648K。
  **JVM 仍不能退场**：agent 编排路由（N1 未迁）、发现/平台 IO（N3）、桌面壳（N4）仍依赖 Kotlin。
- cargo workspace **77 passed / 0 failed**；门禁 24 项全绿（checksum 85 checked / 0 mismatch）。

## 1. 两层切开，没走错方向

| 层 | 本轮做法 |
|---|---|
| 传输管道（连接/握手/加密/发现） | **直接用 luciola 0.11.0 Rust crate**，生产依赖；调 `connect_secure_tofu` / `connect_secure` / `accept_secure` / `SecureStream::send/recv`。没有从零重写 |
| 业务逻辑（分块/断点/位图/归档 ~13115 行） | 只迁可 record 的纯帧格式函数（4 个，666 用例）；有状态/协程部分**如实标注未迁**，没硬凑 |

## 2. 两进程 TOFU 真流量（硬判据）

采集命令与完整输出见 `n2-e2e-readings.txt`。关键读数：

```
[SERVER-TOFU-LEARNED] fingerprint=ba7382… keybytes=32
[SERVER-TOFU-RECV] {"v":1,"type":"msg",...,"payload":{"kind":"text","text":"hello-from-rust-transport"}}
[SERVER-PINNED-RECV] {"v":1,"type":"msg",...,"payload":{"kind":"text","text":"hello-with-pinned-key"}}
[CLIENT-TOFU-LEARNED] fingerprint=ab95fd…
```

两条连接分别是：① TOFU 首连（服务端从握手学习对端公钥）；② 用学到的公钥做钉住连接
（deny-by-default）。两轮都真收到消息，且消息体经 `tenon-protocol::decode_verdict` 校验为 `ok:known`。

**反向验证**：第一轮实现时客户端错用服务端写入 keyfile 的"客户端公钥"去钉连接，
握手当场报 `Error: UntrustedPeer`；修正键方向后通过，并固化为
`wrong_pinned_key_is_refused` 测试——钉错 key 必须失败，不能"先连上再说"。

## 3. 业务逻辑 unit 对拍

- 来源：`core/transport/FileChunkFrame.kt` / `FileChunkAck.kt` 的 `encode/decode`（object 方法，
  按 B0 地图抽成 top-level 纯函数），输入输出用 hex/byte-list wire 类型绕过工具 String 输入 bug。
- 判据：bridge → record（666 cases，自动 + 域内 inputs）→ port.rs → diff **666/666** → gate **13/13**。
- 产品落点：`crates/transport/src/lib.rs` 的 `encode_chunk/decode_chunk/encode_ack/decode_ack`，
  `crates/transport/cases/chunk.jsonl` 入库回放，`cargo test -p tenon-transport` 绿。

## 4. N1 控制面衔接

- `RuntimeState` 增加可选 `transport: AsyncMutex<Option<SecureStream>>` 与 `attach_transport()`。
- `/v1/send`：挂了传输会话就 `transport_send` 真发，返回 `{"ok":true,"status":"sent","via":"rust-transport"}`；
  没挂则保留 N1 的本地队列路径（不谎称全量切换）。
- 集成测试 `n1_n2_send.rs`：真 TOFU server task + 真客户端流挂到控制面 + POST `/v1/send` →
  断言 `via=rust-transport` 且 server 收到含 `n1-to-n2-real-delivery` 的 `msg` 帧。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 两进程真收发的显式读数 + 666/666 对拍 + 钉错 key 必须失败 | ✅ |
| 闸2 输入完备 | 采集命令/端口交换方式/指纹/footprint 入库；未迁的 13115 行如实标注 | ✅ |
| 闸3 过程审计 | 键方向错误与修正、`String` 输入工具 bug 与 byte wire 绕过记于本文 | ✅ |
| 闸4 输出判据 | §1–§4：真流量 / 生产依赖 / unit diff / N1 衔接 | ✅ |
| 闸5 反向验证 | 错 pin → `UntrustedPeer`；旧 stub 断言改成生产依赖判据 | ✅ |

门禁 24 项全绿（platformBoundaryGate 绿；verifyLuciolaNative 用 N0 已验同版 dylib，
85 checked / 0 mismatch）；cargo 77/0。

## 6. 诚实边界（没验到 ≠ 通过）

- **没有**重写 luciola 已有的连接/加密/发现能力；`DiscoveryEngine`/`PeerRegistry` 在本轮未接入
  Rust 控制面（N3 范围），因此"局域网发现"仍由 Kotlin/平台层承担。
- **没有**迁 13115 行业务逻辑；只迁了 4 个纯帧函数。断点续传/位图/归档仍是 Kotlin。
- 端到端是本机两进程回环，**没有**跑真机双端、跨网/打洞/丢包场景；TOFU 首连的中间人风险
  按定义存在，落盘钉存由调用方负责（本轮只验证握手与钉住机制）。
- footprint 是分别测的进程，不能相减当"已省"；N1/N2 后 JVM 仍因 agent 路由、平台 IO、
  桌面 UI 而必需。
- 本机缺 luciola native 导致的既有环境性测试失败照旧标注，未拿未校验 dylib 补绿。
