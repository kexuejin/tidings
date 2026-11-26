# 域 E 独立验收：原生化真机读数 · 2026-11-21

> 独立验收者：`verifier-native`（非实现者）。原则：每条判据自己重新取证、真起进程 / 真跑测试，
> 不引用"某 agent 说跑了"。判定为 PASS / FAIL / 未验到 三元；环境性缺件如实标注为未验到。
> 依据：`docs/plans/FULL-REVERIFICATION-PLAN.md` §1 域 E（E1–E4）。证据口径：文字入库、截图不入库。
> 工作目录：`/Volumes/Work/source/teahouse-mobile/.agents/worktrees/refactor/im-agent-decouple`（主线）

## 0. 结论表

| # | 判据 | 判定 | 真实读数（本轮独立取得） |
|---|---|---|---|
| E1 | JVM 退场（带 UI 进程 0 java；jcmd 报 HotSpot not loaded） | **PASS**（jcmd 读数形态有环境差异，见 §1 注） | 自起 Tauri app：app 关联 java 进程 **0**；直接子进程 **0**；`jcmd <pid> JFR.check` 无法附着（报 `java.io.IOException: No such process`，SIGQUIT 直接终止非 JVM 进程）；窗口 `Tenon Native` + WebKit 映射证明带 UI |
| E2 | 内存 footprint 63.6M 量级（非 4MB、非 190M） | **PASS** | Release 实例 vmmap：footprint `50.7M → 64.5M → 64.2M`，peak `64.6M`，RSS `140448 → 158400K`；Debug 实例：`39.6M`（5 次稳态采样）,peak `65.6M`。大头 WebKit/MALLOC_SMALL，**非 JVM 190M，也非错误 4MB** |
| E3 | TOFU 两进程真收发 + 公钥钉存 + 钉错 key 拒 | **PASS** | 真起两个 OS 进程（server=47956 / client=47957），6 个 marker 全 =1，两轮消息真收到，32B 公钥钉存；反向 `wrong_pinned_key_is_refused` ok |
| E4 | 控制面真裁决：Kotlin 死端口下 28 基础路由仍应答、agent 路由诚实 502 | **PASS** | 真起 control-plane（`TENON_BACKEND=http://127.0.0.1:1`）：28/28 基础路由非 502（状态码与 Kotlin 录制逐项一致）；24 method+path（=21 唯一路径）agent 路由 **24/24 = 502**；未知路由 404 |

**FAIL 项：无。** 环境性未验到项：见 §5（均不影响四条 PASS 判据）。

---

## 1. E1 — JVM 退场（PASS）

### 起进程（自己起，非复用他进程）

机器上原本有两个游离实例（PID 29574 from `/private/tmp/tenon-native-target/...`、PID 32022 from `/private/tmp/n4a-target/...`，均 PPID=1），**均非本轮所起，未用于取证、未改动**。为避免抢占 8788 与单实例锁，本轮自起两个实例，全部来自判据指定二进制：

- 二进制：`/private/tmp/tenon-native-target/debug/tenon-desktop-native`
- sha256：`5b39bde9a6812c394d7eb63b1124df96e321de485f971115c99d62fd91c8c1fb`（44,054,264 B）
- 启动前清理自身 flavor 的陈旧锁：`rm -f /Volumes/Work/tmp/tenon-native-{debug,release}/instance.lock`
- Debug 实例：`PID=42247`，`TENON_FLAVOR=debug`，日志 `[N4A] control bound 18788 (flavor debug, no JVM)`
- Release 实例：`PID=47539`，日志 `[N4A] control bound 8788 (flavor release, no JVM)`

### ps：app 关联 java = 0

```
$ ps -p 42247 -o pid,ppid,rss,command
  PID  PPID    RSS COMMAND
42247 10688 155168 /private/tmp/tenon-native-target/debug/tenon-desktop-native
$ pgrep -P 42247            # 直接子进程 → 空
$ ps -eo pid,ppid,command | awk '$2==42247 || $1==42247'
41397 10688 /private/tmp/.../tenon-desktop-native   # 只有 app 自己
$ ps -eo pid,ppid,command | grep -i '[j]ava' | wc -l
12                                                   # 全机 java 数
$ ps -eo pid,ppid,command | grep -i '[j]ava' | grep -iE 'tenon|native-target|42247'
（无真实 java 命中；唯一 grep 命中是本条 ps 命令自身的 bash 字符串，假阳性）
```

12 个系统 java 是 Gradle / Kotlin daemon、reposilite、以及 `verifier-mobile` 的 Gradle test worker
（PID 49364，cwd 在 composeApp/build/tmp）——**与本 app 无关**，按判据要求未混入。
判据用的是"app 关联 java 进程 = 0"，不是"系统无 java 进程"。

### jcmd：无法附着（真实输出，不美化）

```
$ jcmd 42247 JFR.check
42247:
java.io.IOException: No such process
	at jdk.attach/sun.tools.attach.VirtualMachineImpl.sendQuitTo(Native Method)
	at jdk.attach/sun.tools.attach.VirtualMachineImpl.<init>(VirtualMachineImpl.java:90)
	...
exit=1
$ ps -p 42247   # → process gone；后台 job 状态：killed, signal: SIGQUIT
```

**注（诚实差异）**：判据的参考表述是 `jcmd JFR.check 报 HotSpot VM not loaded`；本机
（JDK 21 + macOS 26.7.2）实测报的是 `java.io.IOException: No such process`。
原因：macOS 的 jcmd attach 通过 `sendQuitTo`(SIGQUIT) 触发目标建立 attach listener——真 HotSpot JVM
装有 SIGQUIT handler（会 dump 线程并起 listener），而**非 JVM 进程在默认 SIGQUIT 动作下直接退出**，
于是 jcmd 后续 attach 报 `No such process`，本进程也因此被 SIGQUIT 终止。
两种读数都证明"该进程没有可附着的 HotSpot VM"；本条如实记录真实输出，**未声称出现字面
`HotSpot VM not loaded`**。判定 PASS 的依据是"jcmd 无法附着 + ps 关联 java=0 + SIGQUIT 未被 JVM
处理器接管"三者合一。

### 带 UI（非 headless）

```
$ osascript -e 'tell application "System Events" to get name of every window of process "tenon-desktop-native"'
Tenon Native
$ vmmap -summary 42247 | grep -iE 'WebKit|JS VM|IOSurface|CoreAnimation'
JS VM Gigacage (reserved) 4.0G ...   WebKit Malloc 64.0M ...
IOSurface 8144K ...                  CoreAnimation 592K ...
```
满足"带 WebView 窗口进程"，不是用 headless 帧归零冒充。

---

## 2. E2 — 内存 footprint（PASS）

量具：`vmmap -summary <pid>`，同一把、只读附着、多点采样；jcmd 放在所有 vmmap 之后执行
（因本机 jcmd 会 SIGQUIT 杀死非 JVM 进程，见 §1）。

### Release 实例（PID 47539，判据指定二进制，release flavor）

```
$ for i in 1 2 3; do vmmap -summary 47539 | grep -i 'Physical footprint'; done
s1 01:05:14 | Physical footprint: 50.7M  (peak) 50.7M | RSS=140448
s2 01:05:17 | Physical footprint: 64.5M  (peak) 64.6M | RSS=158400
s3 01:05:19 | Physical footprint: 64.2M  (peak) 64.6M | RSS=158144
```
WebView 预热后稳态 footprint **64.2–64.5M**、peak **64.6M** —— 与参考 63.6M 同一量级（方差内）。

### Debug 实例（PID 42247）

```
s1..s5 01:03:20–01:03:31 | Physical footprint: 39.6M (peak) 65.6M | RSS≈150,672–155,168K
```
5 次稳态采样恒 39.6M，peak 65.6M。

### 判定

- 不是 **4MB**：两个实例的稳态与 peak 都在数十 MB。
- 不是 **JVM 190M**：vmmap 分区大头是 `MALLOC_SMALL`（virtual 76.4M / resident 45.1M / dirty 22.7M）、
  `WebKit Malloc 64.0M`、`JS VM Gigacage 4.0G reserved`、`__LINKEDIT 599.5M`——全是 WebView/WebKit
  与系统库映射，没有 JVM heap/metaspace 特征。对照参考语境中 Kotlin 后端 footprint ≈190M，本进程没有该量级常驻。
- **PASS**：63.6M 量级成立（release 稳态 64.2–64.5M 直接对上）。4MB 目标未达成——这不是本域 FAIL，
  是判据本身明确"非 4MB"，参考证据 N4a 亦如实在案。

---

## 3. E3 — TOFU 两进程 e2e（PASS）

### 构建（纯 Rust，无 native dylib 依赖）

```
$ cd crates && CARGO_TARGET_DIR=/private/tmp/tenon-native-target cargo build -p tenon-transport --bin e2e
   Compiling luciola v0.11.0 / tenon-transport ...
   Finished `dev` profile in 9.67s
$ otool -L /private/tmp/tenon-native-target/debug/e2e | grep -iE 'luciola|uniffi'
（无 luciola/uniffi dylib 依赖）
```
本机确有 `libluciola_uniffi.dylib`（`/private/tmp/n4a-target/release/...`），但本 e2e 用纯 Rust
`luciola::link::secure`，**不需要它**——因此本条不存在"缺 dylib 未验到"。

### 两进程真跑（server + client 各自独立 OS 进程）

```
$ e2e server port key p2port p2key > server.out  &   # pid=47956
$ e2e client port key p2port p2key > client.out  &   # pid=47957
```

```
server.out:
[SERVER-TOFU-LEARNED] fingerprint=ba7382696e953e7ccd58928e5c90d0c829c3fe13ae8fbf0fa7bd13fe6bdaa54d keybytes=32
[SERVER-TOFU-RECV]    {"v":1,"type":"msg",...,"payload":{"kind":"text","text":"hello-from-rust-transport"}}
[SERVER-PINNED-RECV]  {"v":1,"type":"msg",...,"payload":{"kind":"text","text":"hello-with-pinned-key"}}
client.out:
[CLIENT-TOFU-LEARNED] fingerprint=ab95fd8a7a7e17d0abbbc7f99dca3ef6467d0456bdaa95d3dae48ebed61c85da
[CLIENT-TOFU-SENT]    hello-from-rust-transport
[CLIENT-PINNED-SENT]  hello-with-pinned-key
server_exit=0  client_exit=0
port=65217  key=bcb5f7f0cfa31221cbd24e985f03b9bb2376c1734999d53cc487f7938db8f066 (32B)
p2port=65219 p2key=91cce7a3e84bcf863b7da6f89bf71ed501ac6af9735c7541be60bbb37b3a720f
marker 计数：SERVER-TOFU-LEARNED=1  SERVER-TOFU-RECV=1  SERVER-PINNED-RECV=1
            CLIENT-TOFU-LEARNED=1  CLIENT-TOFU-SENT=1  CLIENT-PINNED-SENT=1
```

- **真建 TOFU 会话**：两端各学到对端签名公钥（两个不同 fingerprint），非预置/非 mock。
- **真收发**：两轮各一条 text 帧过线（TOFU 轮 + 钉存轮），经 `decode_verdict==ok:known` 校验。
- **公钥钉存**：server 把学到的 peer key 写盘再用于第二轮 `accept_secure(Some(&peer_key))`；
  client 把学到的 server key 写盘再用于 `connect_pinned`。

### 钉错 key 拒（反向验证，PASS）

```
$ cargo test -p tenon-transport pinned_reverse_tests -- --nocapture
running 1 test
test pinned_reverse_tests::wrong_pinned_key_is_refused ... ok
test result: ok. 1 passed; 0 failed
```
该用例是真 TCP 握手（server 钉 `[1u8;32]`、client 拿 `[2u8;32]`），握手在建立前被拒——
"不是先连上再慢慢发现"。与两进程 e2e 共用同一 `luciola::link::secure` 代码路径。

---

## 4. E4 — 控制面真裁决（PASS）

### 起真进程 + 死端口后端

```
$ TENON_FLAVOR=debug TENON_BACKEND=http://127.0.0.1:1 \
    /private/tmp/tenon-native-target/debug/tenon-control-plane
[N1-CONTROL] debug bound 18788 (native base routes, no Kotlin)
```
（8788 当时被另一 agent 的实例占用，故用同契约的 debug 轨 18788，未抢占他人服务。）

### 28 基础路由：全部非 502，状态码逐项对上 Kotlin 录制

| method path → status | method path → status | method path → status |
|---|---|---|
| GET / → 200 | GET /healthz → 200 | OPTIONS /healthz → 204 |
| GET /v1/pairing-qr → 400 | GET /v1/peers → 200 | POST /v1/send → 400 |
| POST /v1/send-file → 400 | GET /v1/transfers → 200 | GET /v1/inbox → 200 |
| GET /v1/messages → 200 | POST /v1/nudge → 400 | POST /v1/dev/pair → 404 |
| GET /v1/dev/pairing → 404 | POST /v1/dev/pairing/decision → 404 | GET /v1/host/directories → 200 |
| POST /v1/host/directories → 400 | POST /v1/host/group-directory → 400 | POST /v1/host/whitelist → 400 |
| POST /v1/plugin/register → 401 | POST /v1/plugin/unregister → 401 | GET /v1/plugins → 200 |
| POST /v1/plugin/toggle → 400 | GET /v1/plugin/states → 200 | POST /v1/plugin/install → 400 |
| POST /v1/plugin/uninstall → 400 | POST /v1/plugin/settings → 400 | POST /v1/plugin/task → 400 |
| POST /v1/plugin/action → 400 | | |

`BASE total=28 non502=28 count502=0`。与 `design/runtime-evidence/n1-record/kotlin-base-routes.txt`
逐项一致（无一个 502 = 没在 proxy 死掉的 Kotlin）。

### 21 agent 路由：诚实 502（真发请求，非只看源码表）

逐一 curl 全部 24 个 method+path（=21 唯一路径，session-pages/grants/tools 各有两 method）：

```
POST /v1/agent/session        -> 502      POST /v1/agent/event        -> 502
POST /v1/agent/approval       -> 502      POST /v1/agent/hook/session -> 502
... (24 条全 502，见下方汇总) ...
AGENT combos=24 unique_paths=21 count502=24 non502=0
$ curl -X POST --data '{}' http://127.0.0.1:18788/v1/agent/session
{"error":"kotlin backend unavailable","detail":"error sending request for url (http://127.0.0.1:1/v1/agent/session)"}
```
502 的 detail 指向死端口 `127.0.0.1:1`，证明是真 proxy 失败、不是假裁决也不是缓存的 502。

### 反向：未知路由 404

```
GET /v1/does-not-exist -> 404   （未登记路由不被误判为 200 / 502）
```

### cargo 判据（独立重跑）

```
$ cargo test -p tenon-control-plane
lib 3 passed | flavor_e2e 1 passed | n1_n2_send 1 passed
n1_native_decision 3 passed (base_routes_are_answered_without_kotlin_backend /
   healthz_dynamic_values_come_from_rust_state / agent_routes_still_proxy_and_are_not_in_native_table)
n3_platform_io 1 passed  — 全绿 0 failed
```
注：`flavor_e2e` 打印 `port 8788 in use: 没验到（不抢占本机服务）`，但 debug 轨 18788 绑定与
契约字节一致、异轨 403 实测通过——该条环境性跳过不影响 E4 判据。

---

## 5. 诚实边界 / 未验到（不冒充 PASS，也不算 FAIL）

1. **jcmd 字面读数差异**：本机得 `No such process`（且进程被 SIGQUIT 终止），不是参考表述的
   `HotSpot VM not loaded`。已在 §1 解释机制，真实输出原样在案；未美化成目标字符串。
2. **未验到：CSP 响应头**（N4a 参考证据同类边界）——本域判据不含此项，未做。
3. **未验到：深链真唤醒 / 崩溃后锁清理**——不属域 E 四条判据，未做。
4. **本轮未触碰其他 agent 的进程**：验收前后存在 `PID 47803`（cwd `/private/tmp/tenon-verify-final/debug`，
   占 8788）与其他 Gradle/Kotlin/java 进程，均非本轮所起，未 kill、未抢占。
5. **进程清理**：本轮自起的 6 个 PID（41397/42247/46640/47539/48813/49174）全部已停；
   因 SIGQUIT/SIGTERM 非正常退出残留的 debug 锁已清理（release 锁归属仍在运行的 47803，未动）。
6. **4MB 未达成**是判据明确排除项（"非 4MB"），不是本域 FAIL；本轮实测 64M 量级，与参考一致。
