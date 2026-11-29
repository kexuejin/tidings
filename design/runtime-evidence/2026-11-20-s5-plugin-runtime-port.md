# S5 · 移植 luciola-relay Rust 插件系统 + MessageSeam · 2026-11-20

> 分支 `refactor/s5-plugins`，基于含 S0/S8/S-base/S1/S2/S3/S4 的主线 `00757822`。
> 参考（只读）：luciola-relay 仓库的 `apps/desktop/src-tauri/src/plugins/`
> `{mod,worker,seams,package}.rs` 与 `docs/specs/v0.4-upgrade-spec.md §4`；
> 核查证据 `docs/plans/2026-11-20-desktop-plugin-reuse.md` /
> `2026-11-20-plugin-capability-assessment.md`。task-18 rev2。证据口径：文字入库、截图不入库。

## 0. 结论

- 移植完成 6 个机制：PluginManifest 校验、QuickJS worker、Seam 逐调用校验、slot/Disposer、
  事件总线、.ffp 签名与 TOFU；补了 **MessageSeam**（bot 发消息 / 产 A2UI card）。
- **cargo test 20/20 绿**（插件 crate 17 单测 + 3 端到端；控制面 4 项绿），门禁 16 项全绿，
  `platformBoundaryGate` 通过（插件运行时是基础能力，没有把编排逻辑塞进宿主实现）。
- 端到端样板插件（非智能体）`note-card`：**加载 → 事件 → A2UI card → 停用 → 原因可查** 全跑通。
- 安全前提反向验证全部有效：越权 Seam 调用被拒、坏 manifest 加载期拒绝、
  信任类宿主能力永不进 Seam、worker 看不到 `__TAURI__`/DOM、签名篡改与 key-change 被拒、
  Disposer 逆序幂等、秒退有原因。
- 控制面插件路由已接管（S4 留位）：`/v1/plugin*`、`/v1/plugins` 进入 Rust 路由表，
  webhook 前缀路由仍留 Kotlin。

## 1. 移植忠实度（对照 luciola 源码逐项）

| luciola-relay 源码 | 本仓落点 | 关键忠实点 |
|---|---|---|
| `mod.rs` KNOWN_PERMISSIONS / KNOWN_EVENTS / KNOWN_SLOTS + `parse/validate` | `crates/plugins/src/manifest.rs` | 未知 permission/event/slot **加载期拒绝**；id 限 `[a-z0-9-]`；`mime:<type>/<subtype|*>` 通配；Tool/Processor/page 一致性 |
| `worker.rs` Limits / interrupt / boot | `crates/plugins/src/worker.rs` | 32 MB 内存、512 KB 栈、deadline 中断（单调时钟 + QuickJS interrupt handler）；`host.seam/emit/log`；启动即断言 `window`/`document`/`__TAURI__` 全 absent |
| `seams.rs` `execute` + `need(permission)` | `crates/plugins/src/seams.rs` | 按名代理 + **逐调用**权限校验；`approve_pairing`/`revoke_trust` 永不进 Seam；权限不足零副作用 |
| 插槽 + Disposer | `crates/plugins/src/slots.rs` | 逆序释放、二次 dispose 幂等（防 document 监听器累积，luciola 踩过） |
| 事件总线 + `topic_matches` | `crates/plugins/src/events.rs` | 只投给声明订阅的插件；mime 通配 |
| `package.rs` ed25519 + fingerprint + TrustStore | `crates/plugins/src/package.rs` | 规范摘要 `name\n sha256\n`；签名覆盖文件清单逐项一致；TOFU FirstUse/Pinned/KeyChanged；pin 不可读时 Unknown（fail-closed，不冒充首次使用） |

**新增 MessageSeam**：`message.send` / `message.card` 两个 seam，权限分别是
`message:send` / `message:card`；card 产出落到 `MessageSink` 供宿主投递 A2UI。
这是本仓对 luciola 的**扩展**而非替换（evidence doc 里已记明这种扩展的边界）。

## 2. 安全前提与反向验证

| 安全前提 | 判据 | 反向验证结果 |
|---|---|---|
| permissions 不是安全边界 | Seam 每次调用查权限，不信任 manifest 声明 | 去掉权限门 → `unauthorized_seam_call_is_refused` **FAILED**，恢复复绿 |
| 坏 manifest 加载期拒绝 | 未知 permission/event/slot 全拒 | 去掉未知权限检查 → `unknown_permission_event_slot_are_rejected_at_load` **FAILED**，恢复复绿 |
| 信任动作永不进 Seam | `NEVER_IN_SEAM` + manifest 层也拒声明 | manifest 声明 `approve_pairing` / `revoke_trust` 均拒绝；经 Seam 调用均 `ForbiddenCall` |
| 插件拿不到 `__TAURI__` | worker 启动断言 DOM/Tauri 全局 absent | 注入 `typeof __TAURI__` 检查的 JS，emit 为空（未泄漏） |
| 秒退有原因显示 | `ExitReason::{Manifest, Worker, Disabled}` + `exit_reason()` | 禁用后 `Some(Disabled)`；worker 报错记入运行态 |
| 签名/TOFU | 篡改文件验签失败；key-change 拒 | `signature_roundtrip_and_tamper_detection`、`tofu_pin_and_key_changed`、`unreadable_pin_file_fails_closed` 全绿 |

## 3. 端到端读数

```
running 3 tests (sample_plugin_e2e.rs)
test sample_plugin_load_event_card_disable ... ok
test bad_manifest_never_enters_runtime ... ok
test package_signature_and_tofu_are_enforced ... ok
```

样板插件 `note-card`（Processor、非智能体）：manifest 校验通过 → 订阅 `content:text` →
`host.emit` 事件经总线投递 → `host.seam("message.card", …)` 产出
`Card{to:"peer-1", card:{"type":"note","title":"Hello"}}` → `disable()` 后 `ExitReason::Disabled`、
Disposer 待释放数 0 且二次 dispose 幂等。

cargo test 汇总：plugins crate **17 单测 + 3 e2e = 20 passed / 0 failed**；control-plane crate 4 passed。

## 4. platformBoundaryGate 的边界（按 lead 交代）

插件运行时属于**基础能力层**，允许存在 `agent` / `team` 类插件——插件里写什么 agent 逻辑
是插件的事；本轮**没有为了让守卫绿而阉割插件类型**（`PluginType::AgentProvider` 仍在词表里）。
同时**没有把任何编排/责任链/自愈逻辑放进 crates/plugins 或 crates/control-plane 的宿主实现**，
宿主只有加载、权限门、事件路由、生命周期。`platformBoundaryGate` 与
`platformBoundaryGateSelfTest` 实测绿。

## 5. 五道闸自检

| 闸 | 落实 | 结论 |
|---|---|---|
| 闸1 量具自检 | 20 项测试含反向用例；权限门/清单门反向注入均红 | ✅ |
| 闸2 输入完备 | 参考源码只读核对；缺 Tauri 宿主的部分如实标注（见 §6） | ✅ |
| 闸3 过程审计 | 移植映射表、反向读数、e2e 输出记于本文 | ✅ |
| 闸4 输出判据 | §1–§3 | ✅ |
| 闸5 反向验证 | 权限门、清单门、签名篡改、key-change、Disposer 幂等 | ✅ |

## 6. 诚实边界（没验到 ≠ 通过）

1. **没有 Tauri 宿主**：本仓桌面壳仍是 Compose/JVM，S5 只交付 Rust 侧运行时与
   `firefly-plugin://` 等价的沙箱断言；iframe 客户端 UI、CSP/withGlobalTauri 的宿主配置
   **没验到**（那需要真实 Tauri 装配，属后续阶段）。
2. **只有 MessageSeam 落到真实副作用**：其它 seam（net.fetch / ai.complete / storage 等）
   只保留声明面与权限门，返回 `stub:true`，没有接真实 IO；不算"能力已迁移"。
3. **.ffp 签名是库级验证**：TOFU 的 pin 存储是内存结构，没有真实 pin 文件读写与安装 UI；
   篡改验签与 key-change 逻辑已验，磁盘持久化的原子写没验到。
4. **QuickJS worker 在进程内线程运行**（与 luciola 的"每 worker 一 OS 线程"同类机制），
   但没有跑过真实恶意插件的长时间压力；32 MB / deadline 只在测试炸弹下验到。
5. `AgentProvider` 只是词表保留，没有实现 external command 启动（那是 agent 插件自己的事，
   且要单独做威胁模型复核）。
6. 全量八模块测试读数：`:core:jvmTest` **1101 完成 / 10 failed / 34 skipped**
   （全部是缺 luciola native 库的 `UnsatisfiedLinkError`；LinkK1 真链路超时在其它轮次轮换命中）；
   `:agentNode:test` **783 完成 / 1 failed**（本机有 `agy`）。这些既有环境性失败非 S5 引入，
   也不冒充通过。
