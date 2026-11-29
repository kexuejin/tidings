# bot 化减法落地：Agent 表全删 + agent 状态改内存态

> 工作树：`refactor/ra-orch`，起点 HEAD `4564f69f`。性质：**生产代码真删**，不是方案。
> 用户口径：全新项目不考虑迁移兼容；bot 化后 agent 大脑表不需要；按判断执行。
> 判断依据：[bot-era-sqldelight-schema-trim.md](bot-era-sqldelight-schema-trim.md)（逐表裁定、
> bot 身份在 `GroupMeta.virtualAgents` 的核实、存活依赖清单）。

---

## 1. 改了什么（真读数）

| 动作 | 落点 | 读数 |
|---|---|---|
| 8 张 Agent 表从 `.sq` 删除 | `app/src/commonMain/sqldelight/com/kapp/tenon/db/RelayDatabase.sq` | 删 317 行（1-based 421–737）；`grep -c "CREATE TABLE Agent"` = **0** |
| 三端工厂换 store | `MessageStore.jvm.kt:54` / `MessageStore.android.kt:54` / `MessageStore.ios.kt:154` | `SqlDelightAgentStore(driver)` → `InMemoryAgentStore()`，各 1 处，`createDatabaseDriver` 在这条函数里不再调用 |
| 删持久化实现 | `SqlDelightMessageStore.kt` | 删 330 行（KDoc + `class SqlDelightAgentStore` 全部 18 个 override）；`MessageStore` 主体（消息 + FTS + Quest + 卡片）逐字未动 |
| 内存 store 并发加固 | `AgentStore.kt` 的 `InMemoryAgentStore` | 8 个内部 map 的读写统一进 commonMain 既有 `StateLock.withLock`；原来裸 `mutableMapOf` 在控制器多线程写时会 `ConcurrentModificationException`（本仓真机崩过同类） |
| agent 测试换内存态 | `AgentStorePersistenceTest.kt`（696 行，11 个跨重启/迁移用例）删除 → 新增 `InMemoryAgentStoreTest.kt`（231 行，8 个契约用例）；`AgentEventLoadCapTest`、`RelayControllerAgentSessionTest` 的 4 处 store 构造改内存态 | 全仓 `.kt` 源码 `grep SqlDelightAgentStore` = **0**（仅历史证据 doc 与测试 KDoc 提到旧名） |

**删掉的 8 张表**（连 `CREATE TABLE` + 索引 + `insert*/selectAll*/delete*` 查询定义 + `clearAllAgentData` /
`cleanupDirtyDshSessions` / `deleteProbeSessions` / `deleteProbeWorkspaces`，后三条的 SQL 只引用被删表）：

`AgentSessionEntity` / `AgentEventEntity` / `AgentApprovalEntity` / `AgentTaskEntity` /
`AgentRunEntity` / `AgentWorkspaceEntity` / `AgentGrantEntity` / `AgentArtifactEntity`

**没有删**：`MessageEntity`（含 `agent_session_id` / `card_payload` / `agent_state` / quest 三列）、
`MessageFts` + 三条触发器 + `SchemaSelfHeal`、`ConversationSummary`、`BoardCardRev`、
`SchedulerTaskState`、`TriggerEvent`、`QuestSuspendedState`、`QuestLedger`、全部 24 个 `.sqm`。

---

## 2. 为什么这样删是安全的

1. **bot 底座不在这 8 张表里**。bot 身份与入驻群是 `GroupMeta.virtualAgents` 的协议事实
   （`core/.../GroupMeta.kt:60,198-199`），会话归属是 `MessageEntity.agent_session_id`，
   授权是 `VirtualAgentMember.allowedWorkspaces`，消息通道是 `bot-rpc` / `bot-stream`。
   删表不动任何一条协议事实，协议/对拍门禁全集保持绿。
2. **IM 路由读内存态，不读表**。`AgentEventForwarder` 的 `handleRecordEvent` / 两条补发只读
   `controller.state.value.agentSessions` / `agentWorkspaces` / `messages`；这些状态由收帧路径
   与 `InMemoryAgentStore` 供数。新增测试 `空内存store启动恢复不crash且状态保持空` 用
   `RecordingAgentStore` 计数证明 `handleRestoreAgentData` 的 `launch` 真跑过，且空 store 下
   三类状态都保持空、无 NPE、无 crash。
3. **启动恢复的空状态早就有兜底**。`RelayControllerAgentComponent.handleRestoreAgentData`
   的 8 个 `load*` 全是 `runCatching{}.getOrNull().orEmpty()`，全空时 `return@launch`——
   所以换内存态后不需要改这一段的控制流；这是 bot 化预期（会话从协议重建），不是回退。
4. **发现并消掉一处实现分叉**。旧 SQL store 的 `saveEvent` 用 `INSERT OR REPLACE`，同 cursor 的
   重传会**覆盖**旧行（`at` 被换成重传那个）；而收帧唯一权威 `mergeAgentEvent` 对重复 cursor
   返回 null（整条丢弃）。内存态实现与收帧口径一致（首个赢），并据此重写了
   `乱序到达时重复cursor按收帧语义丢弃`：重传那个"很新的 at"不进台账，会话最后活动时刻仍由
   收帧时同步写过的 `AgentSessionUi.updatedAt` 承担。

---

## 3. 验证（真跑，读数）

| 项 | 结果 |
|---|---|
| `:app:jvmTest --max-workers=1` | **1307 tests / 0 failures / 0 errors / 0 skipped**（含 FTS、Quest、消息 store、卡片原位刷新的全量回归；`SqlDelightMessageStoreFtsTest` / `FtsTolerantSchemaTest` / 7 个 Quest*Test / 4 个 SqlDelightMessageStore*Test 均在结果集里） |
| `:app:compileKotlinJvm`、`:app:compileAndroidMain` | **通过** |
| `:core:jvmTest` | 1233 tests / **11 failures** / 34 skipped —— 全部是 `UnsatisfiedLinkError: libluciola_uniffi` / `LinkK1Test` 60s 超时（见 §4 边界），无一条在本轮改动范围 |
| `:app:compileKotlinIosArm64` | **环境阻塞**：`rust-interop` cinterop 报 `Could not find 'libabort_signals.a' …/aarch64-apple-ios/release`；非本改动（iOS 工厂只改 3 行，返回 `InMemoryAgentStore()`） |
| 全量门禁（AGENTS §1 的 46 项，`--continue`） | **BUILD SUCCESSFUL in 3m 5s**；缺 native 的 parity 门按规矩 SKIP 并打印「这不是通过」，selftest 逐条验证 SKIP 不是 PASS |
| `python3 tools/unused-imports.py --check` | OK：没有未使用的 import |
| `python3 tools/check-design-palette.py --css-vars` | OK：原型与桌面 Web UI 的 CSS 变量/色值语义均通过 |
| `:testStabilityGate` | 3 轮全 FAIL，但失败全在 `:core:jvmTest` 的同一批 luciola 原生库用例（见 §4），`:app` 侧无新增抖动 |

---

## 4. 诚实边界

- **agent 状态不再跨重启持久化**。这是 bot 化预期：bot 身份/会话绑定/工作区绑定从群元数据协议事实重建，
  不再依赖本地大脑表；进程内 agent 会话与事件随进程结束而消失。**编排/看板未下线**
  （`orchestration`、UI 看板照读内存态工作），下线的判据与插件接管是后续增量，本轮不下线、不夹带。
- **`:core:jvmTest` 与 iOS 编译的非绿不属于本改动**：本机没有 `libluciola_uniffi.dylib`，
  iOS 也没有预编译的 `aarch64-apple-ios/release/*.a`；`TENON_LUCIOLA_NATIVE` / cargo 均未在
  本轮引入（用户口径：不需 cargo）。改动只触及 `:app`，`:core` 源码零改动。
- **迁移兼容不在目标态**：没有新增 `.sqm`，`RelayDatabase.Schema.version` 保持 25，
  `ScreenHistoryRecordTest` 那条故意写死的版本断言**未动且通过**。老库升级时历史迁移仍可能
  在盘上留下这 8 张孤儿表（2.sqm 等用 `IF NOT EXISTS` 建），但没有任何生成查询再读写它们，
  属于无害残留；全新库从 `.sq` 建出来就没有这些表。
- **未刷任何基线、未放宽任何断言、未删无关测试**：FTS / Quest / 消息 store 的回归测试逐条保留；
  删掉的 11 个 `AgentStorePersistenceTest` 用例全是"跨重启/老库迁移/列存活"的持久化判据，
  其语义随持久化一起消失；其中唯一与持久化无关的纯函数判据
  （收尾帧不抹 wsPath）已原样搬进 `InMemoryAgentStoreTest`。
