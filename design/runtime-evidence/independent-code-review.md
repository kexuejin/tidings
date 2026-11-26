# 独立代码审查：im-agent-decouple（74227b4b..HEAD，33 提交）

> 审查者：独立 code reviewer（`reviewer-code`）。**只读审查，未修改任何代码**。
> 范围：`git diff 74227b4b..HEAD`，251 文件 / +43,628 −1,216。
> 方法：逐段读 diff；重点文件完整读；每个可疑点追到 Kotlin 对端、JNI 桥、调用方或消费方确认；
> 对门禁工具做**反向注入实测**（在内存中注入坏输入，看量具是否真的报红）。
>
> **重要口径（避免夸大或低估）**：这 33 提交的主体是「Kotlin → Rust 渐进迁移 + 桌面 Web UI」。
> Codec / session 的 Rust 实现目前是 **shadow（只观测、不裁决）**——Kotlin 返回值永远是生产结果；
> Kotlin 控制面仍由自己的 `handle()` 路由。但 `crates/control-plane` 的 Rust 实现已被
> `desktop-native/src/main.rs` 通过 JNI-in-process **直接链接**，Tauri 桌面壳的 command 真走它。
> 下文对每条问题都标注它当前是否在活路径上，以及 Rust 被扶正后会怎样。

---

## 0. 总结与结论

| 级别 | 数量 | 一句话 |
|---|---|---|
| 阻断 | **0** | 没有发现"当前活路径上立刻静默丢帧/洗劫凭据"的阻断问题 |
| 高 | **5** | 其中 2 条是协议端口的**潜伏 P0**（Rust 被扶正当帧即丢），1 条门禁假绿，1 条活路径分页失效，1 条 UI 假成功 |
| 中 | **10** | 数据层竞态/语义缺口、暗色 WCAG 不合格、UI 数据丢失、量具声称与实现不符等 |
| 低 | **10** | i18n 残留、render 期改状态、postMessage 未验源、无界 body、JSON 拼接等 |

**总体判断：这轮代码质量"可作为迁移中的可评审增量，但不可按证据文档的口径直接宣布完成"。**
测试纪律与反向验证意识明显强于一般重构（golden vectors 逐字节、shadow 不裁决、棘轮门禁、反向自检、
FTS 活 SQL 守卫），这部分是可信的。真实问题集中在两个地方：

1. **Rust 协议端口与 Kotlin 单一源已经漂移**（topic 白名单、TCP 帧预算），却没有门禁覆盖 Rust 侧——
   这正是 AGENTS §3 第 1/2 种静默丢失的形状，只是当前被 shadow 挡住，没到用户侧。
2. **门禁自身仍有可假绿的口子**（platform-boundary 的生命周期解析、topic 量具只锚了半条判据、
   verify-luciola 不校验 checksum 条数）——量具是这批工作的可信基础，假绿的代价高于普通业务 bug。

建议：**高优先级 5 条全部修完再推进"Rust 扶正"**；中优先级至少把 M1/M2/M3/M4/M5/M7 修掉再发桌面版。

---

## 1. 阻断（Blocker）

无。完整读了重点 Rust 源文件（protocol / session / persist / transport / control-plane / ui-data / plugins 的
worker·seams·manifest·package 共 11 个 `.rs`）、6 个重点门禁 `.py`、前端全部 9 个 `.ts/.css`，
并对相关 Kotlin 对端与 JNI 桥逐条追调用方；其余 crate 通过调用关系与测试入口抽查，未逐行通读。
未发现"当前生产路径上立即造成数据丢失或安全破坏"的阻断问题。

需要强调两点"看起来像阻断、实际不是"的地方，避免误判也避免过度放心：

- Rust `decode_verdict` 的 `topic` 缺失与 4096 硬上限（见 H1/H2）**不会**在当前 JVM 路径丢帧，
  因为 `CodecShadowSupport.observeDecode` 只拿 Kotlin 结论作生产结果，Rust 差异只进台账。
- `crates/persist` 的 FTS 不变量是**测试内内存库复现 + 源码守卫**，不写生产 `.sq/.sqm`；
  `strip_sql_comments` 剥注释后逐条断言真 trigger 存在，反向注入证明有效——这一条是干净的。

---

## 2. 高（High）

### H1｜Rust `/v1/inbox` 用 `seq` 过滤、却返回 `at` 作游标，第二页起永久空

- **位置**：`crates/control-plane/src/native.rs:187-195`
- **现象**：
  ```rust
  let since = ...parse::<u64>()...;
  let rows = state.messages.iter().filter(|m| m.seq > since)...
  let next = rows.last().and_then(|r| r["at"].as_u64()).unwrap_or(since);
  ```
  过滤按 `seq`（1,2,3…），返回的 `nextSince` 却是 `at`（进程启动以来毫秒，e.g. 1500）。
- **对端口径**：Kotlin `ControlPlaneInboxRoutes.kt:34-36,204` 的 `since` 是 epochMillis，
  `runtime.inbox(sinceAt)` → `messageStore.sinceAll(sinceAt)` → `Stores.kt:250` / `FileStores.kt:655`
  都是 `filter { it.at > sinceAt }`。**两端用同一 API 契约、不同判据。**
- **影响**：第一次拿全量，`nextSince=at`（大数）带回去，第二次 `seq > at` 恒假 ⇒ 从第二页起
  **永远取不到新消息**。这正是 AGENTS §3「发送侧正常、接收侧什么都没有」的同形缺陷，
  且没有任何报错。Rust 控制面已被 Tauri 壳直接链接；`crates/control-plane/tests/` 无任何
  `since` 分页测试，属于"测不到"。
- **建议**：`filter(|m| m.at > since)`；`at` 若沿用"启动以来毫秒"需在文档/契约里写清与 Kotlin
  epochMillis 的差异，或改成 epochMillis 以真正同契约；补一条两页连续拉取、第二页必须拿到新 seq 的反向测试。

### H2｜Rust `decode_verdict` 无条件 4096 字节上限，TCP 大帧全部误判为 oversize

- **位置**：`crates/protocol/src/lib.rs:543-545`
  ```rust
  pub fn decode_verdict(text: &str, text_limit: usize) -> String {
      if text.len() > UDP_MAX_INBOUND { return "reject:oversize"; }  // 4096，与 text_limit 无关
  ```
- **对端口径**：Kotlin `CodecWire.kt` 的 `decodeTcp(text)` 走 `parseAndDecode(text, TEXT_TCP_LIMIT=4096)`，
  **没有 4096 字节硬上限**；group-text 在 TCP 上放宽到 32 KiB（`CodecMsg.textLimitFor`），
  agent-event body 到 64 KiB。JNI `tenon-jni/src/protocol.rs:34` 把 `limit` 原样透传。
- **影响**：
  - 当前：任何 >4096 字节的合法 TCP 帧过 shadow 时都产生 `reject:oversize` vs `ok:known` 的**系统性假差异**，
    污染台账、掩盖真实差异。`CodecShadowTest.kt` 只用 UDP golden vectors（全 <4096），测不到。
  - Rust 一旦被扶正为裁决者：**群文本 >4096、agent-event >4096 整帧拒收**——AGENTS §3 第 2 种静默丢失，
    与 §2.2 帧预算表直接冲突。
- **建议**：删掉这行无条件检查，让 `text_limit` 成为唯一预算来源（UDP 调用方传 800/4096，
  TCP 调用方传 4096 并由 `validate_msg` 的 `textLimitFor` 放大到 32KiB）；补一条 "decodeTcp 下
  20 KiB group-text 必须 ok:known" 的对拍测试（Rust + Kotlin shadow 双向）。

### H3｜Rust `GROUP_TEXT_KEYS` 漏 `"topic"`；门禁只扫 Kotlin，漂移无人拦

- **位置**：`crates/protocol/src/lib.rs:53-57`（Rust 白名单 14 键，无 `topic`）vs
  `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/CodecMsg.kt:30-50`（15 键，含 `topic`）。
- **影响**：带 `topic` 的群文本帧过 Rust `validate_msg` → `has_only_keys` 判 extra-field →
  `reject:bad-payload:msg`。当前是 shadow 假差异；Rust 扶正后是 AGENTS §3 第 1 种整帧拒收
  （`senderId` 事故同形），且 `tools/topic-wire-gate.py:17-19` 只扫 `CodecMsg.kt` / `Codec.kt` /
  `CodecTest.kt` 三个 Kotlin 文件，**根本不知道 Rust 也有一份白名单**。
- **建议**：Rust 白名单加 `"topic"`（并补同 Kotlin 的值校验：`isBlank` / `startsWith('#')` /
  `Limits.AGENT_CHANNEL_TAG` 长度）；把 `topicWireGate` 扩成 Kotlin + Rust 双端对拍，
  加反向用例"删 Rust 侧 topic 必须红"，与 S2 已有的 `frame_budgets_match_kotlin_single_source` 同类。

### H4｜platformBoundaryGate 把 Rust 生命周期 `'a` 当字符字面量，吞掉活代码 → 真假绿

- **位置**：`tools/platform-boundary-gate.py:98-104`
  ```python
  if c == "r" and text[i+1] == '"': ...
  if c in ('"', "'"):        # ← 把 Rust 生命周期 'a / 'b 当字符串起点
  ```
- **实测**（在内存中调用 `scan_text`，未改任何文件）：注入
  ```rust
  pub fn f<'a>(x: &'a str) -> &'a str {
      use com::kapp::tenon::orchestration::TeamPlanCompiler;
      let g: fn(&'a str) -> &'a str = h; x
  }
  ```
  `strip_code` 把从第一个 `'` 到下一个 `'` 之间的**整段活代码抹掉**，`HITS: []`——门禁全绿。
- **影响**：这道门存在的唯一目的就是"核心层出现 orchestration 依赖即红"。带生命周期的函数是
  Rust 常态（`crates/protocol/src/lib.rs` 的 `str_or_null<'a>` 等），攻击者/下一个 agent 只要把
  越界 import 放进两个生命周期之间，门禁就**静默放行**。这比业务 bug 更危险：它是可信基线的一部分。
- **建议**：Rust 的 `'` 只作字符字面量处理且必须匹配 `'x'` / `'\n'` / `'\u{...}'` 的短形态；
  遇到 `&'ident` / `<'ident` / `, 'ident` 应判为生命周期并原样保留。补反向自检：
  "带两个生命周期的函数体内注入 orchestration import 必须红"（现有 `self_test` 的 4 个用例都不带生命周期，
  所以没抓到）。

### H5｜桌面壳插件"启用/安装"是真假成功：命令返回 ok，状态从未改变

- **位置**：`desktop-native/src/main.rs:135-145`（注释写"真改 S5 插件宿主状态"）→
  `crates/control-plane/src/native.rs:228-236`：
  ```rust
  ("POST", "/v1/plugin/toggle") | ... => {
      if field(body, "pluginId").is_none() { return bad_request(...); }
      (200, json!({"ok": true}).to_string())     // 只检查参数存在，什么都没做
  }
  ("POST", "/v1/plugin/install") => { if path 存在 { (200, {"ok":true}) } }
  ```
- **消费方**：`desktop-native/ui/src/main.ts:362-378` 拿到 `ok` 后显示
  `"插件 X 已启用/已停用"` / `"已安装插件：…"`。
- **影响**：用户操作**假成功**——重启后状态回到原样，安装的插件不存在。注释与实现不符，
  与 AGENTS §10「测试绿 ≠ 测到了」同类的"ok ≠ 做到了"。这是 Tauri 壳直接链接的活路径。
- **建议**：要么真的接 `PluginHost` 的启用/安装状态（`native.rs` 已有 `plugin_host` 字段却没用），
  要么返回 `501 not-implemented` 并让 UI 如实显示"尚未支持"，禁止返回 `{"ok":true}`。
  同理 `GET /v1/plugins` 恒空、`/v1/plugin/action|task|settings` 恒 ok 也是同一类桩，需统一口径。

---

## 3. 中（Medium）

### M1｜`/v1/send` 降级路径只转义 `"`，不转义 `\`，含反斜杠正文被误拒 / 变形
- `crates/control-plane/src/native.rs:172-175`：`text.replace('"', "\\\"")`，而
  `crates/transport/src/lib.rs:56` 的正确写法是 `replace('\\',"\\\\").replace('"',"\\\"")`。
  含 `\` 的正文（CLI 日志、正则、Windows 路径）拼出的 JSON 非法或被转义成别的字符 →
  `reencode` 返回空 → `bad_request("bad payload")`。另外 `to` 只校验不参与发送（line 165-169），
  `via:"rust-transport"` 却声称发给 `to`。建议：复用 `Codec` 的 JSON 构造器而不是手拼字符串。

### M2｜`screens.ts` 传输列表的 `.map(t => …)` 遮蔽翻译函数 `t`，有数据时运行时崩
- `desktop-native/ui/src/screens.ts:145-149`：回调参数命名为 `t`，模板里 `t('进度')` 实际是
  `TransferRow` 对象被当函数调用 → `TypeError`。当前 `this.transfers` 恒空所以没暴露。
  建议：参数改名 `x`/`row`。

### M3｜切换会话不重新拉消息，聊天窗口显示空/旧内容
- `desktop-native/ui/src/main.ts:300-301`：`@select-conversation` 只改 `selected` + `refreshCards()`，
  没有 `refresh()`；而 `refresh()`（line 215-225）只对**当前 selected 一个会话**调 `cmd_messages`，
  其余会话被写回 `messages: []`。结果：点开另一个会话永远是空列表。
  建议：handler 改 `this.selected = e.detail; await this.refresh();`，或让 refresh 拉全部会话。

### M4｜`#主题` 在发送链路上被丢弃
- `desktop-native/ui/src/chat-stream.ts:200-202` 发出 `send-chat`/`create-task` 时带
  `topic: '#' + this.topic`；`desktop-native/ui/src/main.ts:386-393` 的 `onWorkspaceSend` 只取
  `detail.text`，`cmd_send_message` 的 Rust command（`desktop-native/src/main.rs`）也只有 `to/text`。
  用户在主题 A 下发的一条消息，落库/上线都没有 topic。建议：把 topic 透传进 command 与
  `ui-data::Message`/协议 `groupTextPayload`。

### M5｜`task_action` 未实现自己文档承诺的 retry/attempt/takeover 语义
- `crates/ui-data/src/lib.rs:78` 注释"修好又坏 → 同一 issueKey、attempt+1"，但 `task_action`
  （line 250-262）的 match 只处理 start/done/escalate；`retry`/`delegate`/`takeover` 不改状态，
  `attempt` **全文件只在 create_task 里赋 1**，从不 +1。UI 的"本次免审"/"重试"只是 rev+1 的空动作。
  建议：按 ACTIONS 取值域补全转移表，retry 时 `attempt += 1`，takeover 接真实权限门
  （呼应 P0-4 `CardActionAuthorization.mayDecide`）。

### M6｜`task_action` 读-改-写非原子，并发命令可丢更新
- `crates/ui-data/src/lib.rs:251-260`：`card()` 读 → 改字段 → `put_card()` 写，`Mutex<Connection>`
  只保护单条语句，不保护整个事务；Tauri `#[tauri::command] async fn` 可并发调用。
  两次并发 start/done 会双双基于同一 rev 写回，后写覆盖先写。建议：用单个
  `UPDATE ... RETURNING` 或把整段包进 `unchecked_transaction()` 持锁完成。

### M7｜暗色主题下状态色对比度不合格（1.05:1 / 2.61:1），且无任何门禁覆盖
- `desktop-native/ui/src/theme.css:33-35,52`：`--relay-success-ink: var(--relay-primary-dark)`（#1B4332）
  在 dark 块未覆盖；`--relay-info-ink: var(--relay-info)`（#457B9D）同样未覆盖。
- 消费：`desktop-native/ui/src/chat-stream.ts:31-33,38-39,66-67` 的 `.banner.ok`（12px）、
  `.badge.running`（11px）。
- 实测对比度（按 CSS `color-mix` 口径计算）：
  - 暗色 success：ink #1B4332 on wash #253E30 = **1.05:1**（几乎不可读，要求 4.5:1）
  - 暗色 info：#457B9D on #2A393F = **2.61:1**（要求 4.5:1）
  - 顺带：亮色 info #457B9D on #F0F4F7 = **4.15:1**，也低于 4.5:1。
- `tools/wcag-contrast-gate.py` 只读 `tools/wcag-text-usage.json` 的 6 条手工账本，
  其中没有任何 Web UI/派生 `color-mix` 条目；`check-design-palette.py` 只查色值来源与深色是否覆盖，
  且 `CSS_COLOR_VALUE` 不认 `var(...)`，所以 `--relay-success-ink` 这类派生变量根本不进深色漏覆盖检查。
- 建议：为 dark 块补 `--relay-success-ink: #A7F3D0` 一类亮值、为 info 换更亮 ink；
  把这三条 usage 加进 wcag 账本（含 dark theme），并让门具备账本无覆盖时的报错能力。

### M8｜verify-luciola-native 不校验 checksum 条数，部分解析成功即可全绿
- `tools/verify-luciola-native.py:98-103` 只在 `expected` 为空时报错，不断言应为 71 项；
  contract version 读不到时 `contract=None`（line 80,94-97）也跳过比对。
- 影响：bindings 生成方式一变、正则只匹配到少数几项，而这几项恰好与 dylib 一致 ⇒
  "校验通过"，其余未比对的项可能正是启动即崩的那几个。文档自己写"71 项里有 10 项对不上"，
  量具却不钉 71。建议：从 whitelist/常量钉期望项数（或至少设下限），少于即 FAIL；
  contract 读不到也 FAIL。

### M9｜topicWireGate 声称校验"空值/长度"，实际只锚了 `#` 前缀
- `tools/topic-wire-gate.py:69-73` 的判据只有 `'o["topic"]' in inbound` 与
  `'startsWith("#")' in inbound`；`CodecMsg.kt` 的 `topic.isBlank()` 与
  `topic.length > Limits.AGENT_CHANNEL_TAG` 两处删掉后量具仍绿，而报错文本（line 70）
  明写"缺 topic 的 # 前缀/**空值/长度**判定"。建议：分别锚定 `isBlank()` 与长度表达式，
  并在 self_test 加两条反向注入（正是文档要求"量具只说它测到的"）。

### M10｜未实现 Seam 返回 `ok:true, stub:true`，是 fail-open 式的假成功
- `crates/plugins/src/seams.rs:111-113`：`net.fetch` / `storage.read|write` / `ai.complete` 等
  只过权限门后返回成功占位。manifest 声明了 `network:fetch` 的插件以为真的抓到了网页，
  实际什么都没发生。建议：未接入的 seam 返回明确的 `Err(NotImplemented)`，
  而不是 `Ok({"ok":true})`；文档里也别写"权限门已生效"就当做完了。

---

## 4. 低（Low）

- **L1** `desktop-native/ui/src/i18n.ts:10,31`：`'主题：'` 重复键（值相同，无害但说明字典未去重）；
  `setLocale` 不通知订阅者，`main.ts:466-477` 靠手动 `requestUpdate()` 只刷新直接子组件，
  `relay-task-card` 等深层组件的动态文案切语言后仍残留旧语言。
- **L2** `desktop-native/ui/src/board.ts:44`：`t('待办')` 在 ZH/EN 两份字典都不存在，
  `t()` 回退 key ⇒ 英文界面 "open" 列标题显示中文"待办"。建议改用已有 `'待处理'` 或补字典。
- **L3** `desktop-native/ui/src/main.ts:322`：`case 'pluginPage'` 在 render 期写 `@state pluginsTab`，
  Lit 中属于 render 副作用，可能触发额外更新周期。建议在事件处理里改状态。
- **L4** `desktop-native/ui/src/plugin-page.ts:35-47`：`onMessage` 只验 `pluginId`，
  不验 `ev.source === this.frame?.contentWindow` / `ev.origin`，任何窗口都能伪造 ready/action。
  本地桌面应用风险有限，但沙箱通道的正确姿势是验源。
- **L5** `crates/control-plane/src/lib.rs:234`：`to_bytes(req.into_body(), usize::MAX)` 无上限读 body，
  控制面虽只 bind 127.0.0.1，仍应设与 64 KiB 帧预算一致的上限（探针路径已用 1024）。
- **L6** `crates/plugins/src/worker.rs:100-101`：Seam 错误串用 `format!` 直接拼进 JSON 字符串，
  错误内容含 `"` / `\`（例如 JS 传入的 seam 名 `foo"bar`）会产生非法 JSON，插件侧解析失败。
  用 `serde_json::to_string` 构造。
- **L7** `crates/control-plane/src/lib.rs:180-181`：UDP/TCP 端口用 `match flavor { 27878/17878… }`
  硬编码，未复用同文件 `Flavor::udp_port()/tcp_port()`；当前数值相等，但违反 §2.9「端口收敛于 AppFlavor」。
- **L8** 路由数量口径散落且互相矛盾：`native.rs:3` 写"25 条"、`lib.rs:187` 写"24 条"、
  提交信息/N1 证据写"28 条"（实际 `base_route_strings()` 为 28）。建议都改成引用
  `base_route_strings().len()` 或统一 28。
- **L9** `crates/ui-data/src/lib.rs:221-224`：`create_task` 用两次 `now_nanos()` 分别生成 card/msg id，
  粗时钟平台可能撞号（现行 UNIQUE 冲突会报错，不静默，风险低）；改用同一个时间戳 + 前缀。
- **L10** `crates/control-plane/src/native.rs:83` 等处 `Mutex::lock().unwrap()`，
  poison 后 panic 由 axum 按 task 兜住，但诊断信息差；可改 `unwrap_or_else(|e| e.into_inner())`。

---

## 5. 做得好的部分（如实记录，不为凑数而忽略）

- **FTS 不变量守卫** `crates/persist/src/lib.rs:207-229` 剥注释后逐条断言真 trigger，
  并用内存库实测 INSERT/REPLACE/UPDATE 后 docsize ≡ entity —— 反向注入有效，是干净的量具。
- **shadow 设计**（`CodecShadowSupport` / `ControlPlaneRustBridge`）确实是"只观测不裁决"，
  native 失败静默回退且有 fallback 率/差异台账，符合 fail-safe 方向。
- **golden vectors 逐字节对拍** + 取值域单一源守卫（`ack_kind_domain_matches_kotlin_single_source`
  等 3 条）能真正抓到漏值/漂移，是本仓最贵几类事故的正确防线。
- **棘轮门禁普遍带 self-test 与缺输入判红**（CJK、topic、platform-boundary、wcag），
  方向正确；H4/M8/M9 是具体实现没做到位，不是设计错。
- **协议文档把"两端必须同版本发布"写清了**（P0 证据 §1），1:1 卡片不进白名单的理由也论证充分。

---

## 6. 交付建议（按优先级）

1. **发版/扶正 Rust 之前必须解决**：H1、H2、H3（协议与消费者的真分歧），H4（门禁假绿）。
2. **桌面壳发布前必须解决**：H5、M1、M2、M3、M4、M7（用户可见假成功 / 数据丢失 / 低对比度）。
3. **下一轮迭代**：M5、M6、M8、M9、M10，以及全部 Low。
4. **流程建议**：把"Rust 侧常量/白名单必须与 Kotlin 单一源对拍"扩展到 topic 与 TCP 帧预算；
   本轮 H2/H3 能存在，就是因为对拍守卫只覆盖 `ack.kind` / `invoke.status` / 800-4096-24K，
   没覆盖白名单集合与 `decode_verdict` 的硬上限。

> 审查文件路径基準：`design/runtime-evidence/independent-code-review.md`。
> 所有行号对应 `74227b4b..HEAD` 的工作树快照；未修改任何文件。
