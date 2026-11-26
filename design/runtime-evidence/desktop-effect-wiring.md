# 桌面最小接通：发消息 → reducer → effect → ui.db 卡（本地确定性回复）

## 范围（只做这一件）

把已有的 Rust 执行层接进 Tauri command 的第一步：**UI 发一条消息 → ticket-reducer 决策 →
effect-executor 执行 → ui.db 多一张可见的 agent 卡**。不改 UI，不放宽门禁，不碰 Codec /
控制面 / 既有 reducer 分支的行为。

触碰的文件：

- `crates/ticket-reducer/src/branches.rs`、`port_state.rs`：新增一个**由宿主 fact 门控**的
  `local_deterministic_ack` 分支（单个 `PublishCard`，不 StartWorker）。fact 缺席时
  既有 prompt 决策逐字节不变；新增两条单测（正向 + fact 缺席反向注入）。
- `desktop-native/Cargo.toml`：直链 `ticket-reducer` / `effect-executor` / `effect-store`
  三个 rlib（不经 JNI），加 `sha2` 与测试用 `rusqlite`。
- `desktop-native/src/effect_wiring.rs`（新）：构造 Event → `decide_state_json` → 解析 Decision
  → `EffectRunner(ExecutionPolicy::Serial)` + `UiDataHandler`（复用 AppState 已有 Store）+
  `EffectStore`（根目录宿主给）→ 产出 `LocalAckOutcome`（ receipts / 状态 / error）。
- `desktop-native/src/main.rs`：AppState 增加 `EffectWiring`；setup 里按 flavor 数据目录建
  `effect-ledger`；`cmd_send_message` 落库后跑一遍 effect 链路，把 `agentReply` 一起返回。
  命令体抽成 `send_message_with_effects`，唯一视图写入口作为函数项显式注入，源码级守卫
  `view_store_invariant_tests` 未改一行且仍通过（含两条反向自检）。

## 真跑读数

命令层单测 `desktop_effect_wiring_tests::send_command_writes_card_readable_by_board_and_side_panel`
在**真实 ControlPlaneState + 真实 ui.db + 真实 FileStore ledger** 上跑完整命令体，
`cargo test -- --nocapture` 原样输出：

```
WIRE cmd first: agentReply={"reply_kind":"local-deterministic-not-llm","status":"delivered","event_id":"la-561da973a9496954b852fbd9","cards_created":1,"receipts":[{"effect_id":"fx:la-561da973a9496954b852fbd9:0","idempotency_key":"idem:la-561da973a9496954b852fbd9:0:PublishCard:eaf4c0c6bb1e33e6803114bd92638d2b356423da8163f6ada1746f28430f6585","kind":"PublishCard","status":"success","detail":"card:card-1795273920561549000:created"}],"error":null}
WIRE sqlite: count=1 card_id=card-1795273920561549000 title=[local deterministic / NOT an LLM reply] fix login now status=open issue_key=idem:la-561da973a9496954b852fbd9:0:PublishCard:eaf4c0c6bb1e33e6803114bd92638d2b356423da8163f6ada1746f28430f6585 conv=c-cmd
WIRE replay: agentReply={"reply_kind":"local-deterministic-not-llm","status":"replay","event_id":"la-561da973a9496954b852fbd9","cards_created":0,"receipts":[{"effect_id":"fx:la-561da973a9496954b852fbd9:0","idempotency_key":"idem:la-561da973a9496954b852fbd9:0:PublishCard:eaf4c0c6bb1e33e6803114bd92638d2b356423da8163f6ada1746f28430f6585","kind":"PublishCard","status":"skipped","detail":"not-pending"}],"error":null} sqlite_cards=1 decisions=1
```

同一份 ui.db 另用 `sqlite3` CLI（独立于应用代码的连接）直读：

```
$ sqlite3 <isolated test dir>/ui.db "SELECT COUNT(*) FROM task_cards;"
1
$ sqlite3 -header -column <isolated test dir>/ui.db "SELECT card_id,title,status,issue_key,source_conversation_id FROM task_cards;"
card_id                   title                                                   status  issue_key                                                                                                        source_conversation_id
card-1795273948368538000  [local deterministic / NOT an LLM reply] fix login now  open    idem:la-561da973a9496954b852fbd9:0:PublishCard:eaf4c0c6bb1e33e6803114bd92638d2b356423da8163f6ada1746f28430f6585  c-cmd
$ sqlite3 <isolated test dir>/ui.db "SELECT COUNT(*) FROM messages;"
3
```

（`messages=3` = 两次用户消息 + 建卡时 ui-data 写的一张卡源消息，符合单一写入口设计。）

读回可见性走的就是 UI 自己用的两条命令：`store_taskcards(None)` 与
`store_taskcards_for("c-cmd")` 各返回 1 张卡且 `board[0] == side[0]`。
UI 侧确认：`ui/src/main.ts` 的 `onWorkspaceSend` → `refresh()` → `refreshCards()`
（`cmd_taskcards_for_conversation`），看板导航 → `refreshBoard()`（`cmd_taskcards`）。
因此**未改 UI 一行**；发消息后右栏自动刷新、看板点开即可见。

幂等：`event_id` 是 (conv_id, text) 的确定性摘要（取 24 hex / 96 bit），`now_ms` 不参与。
重放同一条消息 → 同一 idempotency key → effect-store `AlreadyCommitted` + 无 pending 行
（`Skipped`），再叠一层 `UiDataHandler` 按 `issue_key` 查已存在卡直接回 success receipt。
读数：`decision_count=1`、`sqlite_cards=1`、`cards_created=0`。

反向注入（effect 执行失败，处理器被换成注入的 `BrokenHandler`）：

```
WIRE fail-closed: status=failed error=Some("injected failure: ui.db unavailable") receipt=Some("injected failure: ui.db unavailable") outbox_status=failed sqlite_cards=1
```

`agentReply.status=failed` + `error` + outbox `failed` + `receipt=None`（失败不写成功回执），
且**没有**任何 `success` 字段；ui.db 里的卡数没有增加。空正文同样 fail-closed
（`status=failed`、`cards_created=0`）。

## 门禁

- `crates/`：改前后 `cargo test --workspace` 全绿（含 `effect-executor` 的 `closed_loop.rs`
  真链路与 `ticket-reducer` 新增 2 例）。
- `desktop-native/`：`cargo test` 7 passed / 0 failed；其中 3 条是新增（命令层真链路、
  幂等 + 反向注入、确定性标题/event_id），4 条既有守卫全绿。
- `cargo clippy`：改动面 0 新 warning。仓库既有的 warning（Tauri 命令参数 camelCase、
  `create_task` 12 参数、其它 crate 的 C-ABI 转换等）与本改动无关，未新增也未屏蔽。
- 未刷任何基线、未放宽任何断言，源码级视图写入守卫原样通过（含其两条自检）。

## 诚实边界（很重要）

1. **这是本地确定性回复，不是 LLM agent。**
   - `agentReply.reply_kind` 恒为 `local-deterministic-not-llm`；
   - 卡标题以 `[local deterministic / NOT an LLM reply] ` 开头，标题本体是
     `sessionTitleFor` 同形状的确定性投影（首个非空行 → 剥行首 @token → 截 80 字符），
     看板/右栏读到的就是这段文本，不需要 UI 适配就能看出它不是智能回复。
   - 生产代码没有新增硬编码中文；标识用 ASCII 常量，不改 i18n 文案体系。
2. **只接通了「发消息 → 建卡」这一条链。** 控制面 agent 编排路由仍是插件层的事，
   桌面壳构造 ControlPlaneState 时后端仍是占位 `http://127.0.0.1:1`，其它 agent 路由
   仍返回 502；这里的 reducer 分支是宿主算好的 fact 驱动的确定性确认，不是派单/执行/回收。
3. **桌面 UI 显示验证口径**：本轮是命令层功能级验证——用 UI 真正调用的
   `cmd_taskcards` / `cmd_taskcards_for_conversation` 读回并比对同一张卡，同时核对 UI 源码
   的刷新路径；**没有**启动带真实前端的桌面进程做像素级截图确认。结论限定为「UI 的数据源
   已有该卡且刷新路径会拉到它」，不冒充视觉验收。
4. **幂等键是内容摘要**：同一 (conv_id, text) 只会建一张卡。两条正文完全相同的不同消息
   在最小闭环里会被当成重放；这是确定性的代价，后续接入客户端消息 id 后再细化。
5. **event_id 摘要取 96 bit**：不是加密级抗碰撞；之所以不取全长，是因为 effect-store 会把
   outbox key 再 hex 编码成文件名，过长会撞 macOS 255 字节文件名上限而写入失败（本轮实测
   触发过，已缩短并注明）。
6. **路径全部宿主给**：ui.db 复用 AppState 的 Store，ledger 根目录由 `platform_data_dir(f,
   "effect-ledger")` 按 flavor 给出；Rust 侧不拼个人绝对路径、不读 home。
7. 本工作区 `desktop-native/ui/dist` 是 gitignore 的构建产物；`cargo test` 用本地 stub 目录
   满足 `tauri::generate_context!` 的 `frontendDist`，stub 未入库。
