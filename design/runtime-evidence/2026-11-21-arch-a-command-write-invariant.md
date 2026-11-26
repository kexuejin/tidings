# ARCH-A：命令层单一写入口不变量 · 2026-11-21

> 分支 `refactor/arch-a-send`。task-54 rev2。基于 `ARCH-CLOSEOUT-PLAN.md §1②`。
> 写作用域：`crates/control-plane/src/`、`desktop-native/src/`、`desktop-native/ui/src/`（仅回执文案）、本证据。

## 0. 写/读源对照表（审计结果）

### Tauri command（desktop-native/src/main.rs）

| command | 写/读 | 源 | 归类 |
|---|---|---|---|
| cmd_conversations | 读 | `state.store`（ui-data） | 视图源 |
| cmd_messages | 读 | `state.store`（ui-data） | 视图源 |
| cmd_taskcards / cmd_taskcards_for_conversation | 读 | `state.store`（同一 task_cards 表） | 视图源 |
| cmd_create_task | 写 | `store_create_task(&state.store, …)` | 视图源 |
| cmd_task_action | 写 | `store_task_action(&state.store, …)` | 视图源 |
| **cmd_send_message** | 写 | **`store_send_message(&state.store, …)`**；控制面只做传输裁决（`viewPersisted=true` 防重复写） | 视图源 |
| cmd_healthz / cmd_transfers / cmd_plugin_list / cmd_plugin_set_enabled / cmd_plugin_install / cmd_flavor / cmd_bot_card | 读/插件运行时状态 | 控制面或插件宿主，不是消息/任务卡视图源 | 允许（不参与消息/卡写入） |
| cmd_inbox | 读 | 控制面 `/v1/inbox`（传输中转） | 允许（UI 不调用；UI 消息只走 cmd_messages） |

### 控制面路由（crates/control-plane/src/native.rs）

| 路由 | 写/读 | 源 |
|---|---|---|
| POST /v1/send | 写 | 直接 HTTP 调用方：`ui_store.append_message`；命令层已落库时凭 `viewPersisted` 跳过，避免双写 |
| GET /v1/inbox | 读 | `RuntimeState.messages` 内存 Vec —— **仅传输中转，UI 不读**（UI 读 cmd_messages→ui.db） |
| 其余 /v1/* | 读/插件状态 | 非消息/任务卡视图源 |

**结论**：用户消息与任务卡只有一个 UI 可见写入口 = `ui-data::Store`（ui.db）；内存 Vec 不再冒充 UI 源。

## 1. 不变量守卫

`desktop-native/src/main.rs` 新增 `view_store_invariant_tests`：

- `command_layer_sources_match_view_store`：静态扫 `src/main.rs` 的全部 `#[tauri::command]`，
  凡是写视图（名字含 send/create_task/task_action 或 body 含 `/v1/send`）必须调用
  `store_send_message` / `store_create_task` / `store_task_action` 且引用 `state.store`；
  读视图命令必须引用 `state.store`；任何 command 直接碰内存 `state.messages` 即红。
  同时扫 native.rs 的 `/v1/send` 分支必须包含 `ui_store` + `append_message`。
- `invariant_self_test_rejects_memory_only_command`：在源码里注入一个**只写内存、转发
  /v1/send 但不写 Store** 的假 `cmd_fake_send`，断言守卫报红；原始源码必须绿。

**反向注入读数（隔离 worktree，恢复后验净）**：见提交信息与下方记录。

## 2. 假回执清理

- `main.ts` 发送成功不再显示"消息已写入本机队列（回环）"，改为 `t('消息已保存')`；
  真传输送达才显示 `t('消息已送达')`，失败继续在错误位显示原因。
- 两个 key 同步进 `i18n.ts` 的 ZH/EN；Web CJK 0 硬编码中文（基线 0）。

## 3. 验证读数

- cargo：crates `95 passed / 0 failed`（跳过本机网卡快照依赖用例）；
  desktop-native `3 passed / 0 failed`（含两条不变量守卫 + task-51 真实落库用例未回退）。
- 26 项门禁 `BUILD SUCCESSFUL`；checksum 85/0 mismatch；Web CJK 0 硬编码中文。

## 4. 隔离 worktree 反向注入（判红 + 恢复验净）

从本任务提交建独立 worktree `arch-reverse`，逐条注入旧/坏行为：

| 注入 | 判据 | 读数 |
|---|---|---|
| `cmd_send_message` 去掉 `store_send_message`，只 `Ok({"ok":true})` | `command_layer_sources_match_view_store` | `FAILED 0 passed; 1 failed` |
| 恢复该文件后，`/v1/send` 分支去掉 ui-store 写入（字符串级 self-test） | `invariant_self_test_rejects_route_without_store_write` | 守卫判红；原始源码绿 |

恢复两文件后 `git status` 空、守卫重跑绿；隔离 worktree 已移除。假 command 与假路由都**不可能**假绿。

## 5. 诚实边界

- 守卫是源码级静态判据，覆盖"新增 command 忘记写 Store"这一类；不能证明运行时每个
  分支都真写成功——落库失败由 `store_send_message` 返回 Err 并由 command 透出。
- `cmd_inbox` / 内存 Vec 仍存在，但 UI 不消费；保留给传输中转，不是第二套视图源。
- 机器人演示卡 `cmd_bot_card` 不进 ui.db（不是 TaskCard 视图源），未扩功能。
- 未跑真 WebView 发送回放（本轮是架构收口，task-51 已独立做过并如实标注争用）。
