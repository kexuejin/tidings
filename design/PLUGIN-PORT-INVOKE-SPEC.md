# Plugin Port-Invoke 往返协议（P3-FOUNDATION 第一步契约）

> 目标：为 spike 的 blocker #1（现有 NDJSON 是单向事件流、插件无法调宿主有返回值的端口）提供解法。
> 这是**通用底座**——任何进程外插件都可用，不是只服务 quest。做成"共享协议 + 每插件声明端口"形态（用户"完整可复制"纪律）。
> 全部基于磁盘真实代码核实（工作线 @ 22923933），未写生产代码。

## 0. 上游调研结论（动手前硬纪律，已完成）

- **kapp-lib**：CAPABILITY-MAP 无 IPC/RPC/JSON-RPC 模块，目录无 rpc/ipc 包 → 无现成可复用。
- **klibs.io（官方 skill 驱动 MCP 实查）**：kotlinx-rpc（org.jetbrains.kotlinx）transport 是 **ktor HTTP/WebSocket**，无 stdio/子进程 NDJSON 传输；kmp-process 只是进程启动库（本仓已用 ProcessBuilder）。→ **没有能直接复用的现成库**，按纪律可自建轻量契约。
- 结论：不引入外部依赖，在**现有已鉴权 HTTP 回环**上定义 port-invoke 契约（下节），复用现有基建，最小化新生产面。

## 1. 现有可复用基建（已核实，file:line）

| 能力 | 现状 | 佐证 |
|---|---|---|
| 插件→宿主回环 | 插件持 `TENON_CONTROL_URL` + `TENON_PLUGIN_TOKEN`（Bearer），POST `/v1/plugin/*` | `PluginHost.kt:372-373`、`:140-141`；`ping-bot/main.py:448-460` |
| 宿主鉴权 | `PluginTokenGate` 管 token 文件，注册/调用都验 Bearer | `PluginHost.kt:72-74,254` |
| 插件→宿主事件 | 现有 NDJSON 单向事件 thought/token/tool/card/finished/error | `ExternalPluginDriver.kt:199-218` |
| 宿主→插件回环 | 插件注册时提供自己的 `httpPort`（回环 IPC 基座） | `PluginRegistry.kt:42-44`；`ping-bot/main.py:448` |
| 插件能力声明 | manifest `capabilities` 数组（如 bot-contract/command/callback） | `ping-bot/manifest.json:13` |

**关键洞察**：传输层（双向 HTTP 回环 + token）已经存在。缺的只是**"插件调宿主端口并等结果"的请求/响应语义**——这是协议层，不是传输层。所以新工程主要产协议契约 + 宿主端口注册表 + 代理面，不是造 IPC。

## 2. port-invoke 契约（language-无关单一真源）

### 2.1 复用现有回环，新增一个路由
- 新增 `POST /v1/plugin/port-invoke`（宿主侧），仍走 `TENON_PLUGIN_TOKEN` Bearer 鉴权，不需新通道。
- 插件在任务中途（NDJSON 任务流保持不动）可发一个 port-invoke HTTP 请求，**同步等响应**，再继续吐事件。

### 2.2 请求信封（plugin → host）
```
{
  "schemaVersion": 1,
  "callId": "<插件生成的唯一 id，用于幂等与取消关联>",
  "port": "<端口名，必须在插件 manifest 声明的 ports 白名单内>",
  "args": { ... },              // 端口入参，JSON
  "timeoutMs": <正整数上限>     // 防挂死；宿主有硬上限，超限 fail-closed
}
```

### 2.3 响应信封（host → plugin）
```
{
  "schemaVersion": 1,
  "callId": "<与请求同>",
  "ok": true,
  "result": { ... }             // 端口返回值，JSON
}
// 或失败：
{ "schemaVersion": 1, "callId": "...", "ok": false, "error": { "code": "...", "message": "..." } }
```

### 2.4 端口白名单与代理边界（blocker #3/#5 的解法）
- 插件 manifest 新增 `ports` 声明（如 `["runTask", "gate", "autoMergeDecider"]`），**未声明的端口调用=宿主拒收**（fail-closed）。
- **只读/计算型端口**（runTask 结果查询/gate 结果/autoMerge 判定）可经 port-invoke 代理。
- **高危副作用端口**（主仓 ff-only 合流、SQLDelight 写、跨端通知、取消/恢复）**不开放给插件直调**——留宿主编排体自己执行（这正是 A 口径"调用者一起搬"时的可信边界：插件只碰 quest worktree，宿主保留主仓写）。
- dedup 双权威（blocker #5）：port-invoke 结果由宿主端口**单一权威**产出，插件只消费、不写 dedup 状态。

### 2.5 取消关联（blocker #4 的协议层准备）
- 每个 port-invoke 带 `callId`，取消时宿主可按 callId 使在途请求 fail-closed 返回（`error.code = CANCELLED`）。
- 协程原语不可序列化的问题仍在（属"调用者整体外移"的实现层），本契约只提供关联 id，不声称解决。

### 2.6 调用方身份来源（per-plugin token，不改信封）

- 共享 `TENON_PLUGIN_TOKEN` 只回答「是不是插件」，不回答「是哪个插件」；而 §2.4 的端口白名单和
  受控写 `writeScope` 都需要**真实调用方 id**。
- 请求信封字段集是封闭的（`schemaVersion / callId / port / args / timeoutMs`），**不往信封加
  `pluginId`**（多一个键就是第二处定义协议、破坏三栈 parity）；`args` 可伪造，也不能当身份。
- 最小解：注册成功的回执里一次性签发 opaque per-plugin token（同一 Bearer 槽），宿主在内存里
  维护 `token → pluginId`；port-invoke 鉴权后从该映射解析调用方，再按它的 manifest `ports`
  执行白名单、按它的 `writeScope` 执行受控写。token 不写盘/不入库/不进日志，重启即失效。
- 兼容：只持共享 token 的既有插件仍可调用，明确降级为「无身份」（不享受 per-plugin 白名单 /
  受控写身份）；无 token / 无效 token / 已注销插件的 token 一律 `UNAUTHORIZED`。
- typed 语义见 `agent-contract/plugin-port-invoke-types.md §8`；机器字段集与取值域仍只在
  `agent-contract/plugin-port-invoke-spec.json`（本轮只补身份来源说明，字段集不变）。

## 3. 与"完整可复制"纪律的对齐

- **共享协议**：`agent-contract/plugin-port-invoke-spec.json`（单一机器真源）+ typed 文档 + gate/self-test。
- **每插件配置**：manifest 的 `ports` 白名单——接新插件/新端口只改 manifest，不改宿主协议代码。
- **sidecar SDK**：提供语言无关的 adapter 模板（Python 版先行，仿 P1 的 adapter-template），封装"发 port-invoke + 等响应 + 超时"的样板，插件作者只调 `host.call_port("gate", args)`。
- **流程沉淀 skill**：`plugin-port-invoke`（配协议 → 声明端口 → 接 SDK → gate 验证），符合"流程→skill"。

## 4. 分步实施（每步可判定，后续轮次执行）

1. **契约层（本步产出）**：spec json + typed 文档 + gate/self-test（反向注入：野端口/缺 callId/超 timeout/未声明端口/坏信封逐条红）。
2. **宿主端口注册表 + 代理面**：实现 `/v1/plugin/port-invoke` 路由 + 端口白名单校验 + token 鉴权 + 超时 fail-closed + 取消关联。默认只注册测试端口，生产端口（runTask 等）不注册直到灰度。
3. **sidecar SDK**：Python adapter（发请求/等响应/超时/取消），附最小示例插件跑通一次真实往返。
4. **端到端对拍**：插件经 port-invoke 调一个宿主测试端口拿结果，与本地直调逐字节对拍；反向注入逐条红。
5. **skill 沉淀**。

## 5. 诚实边界

- 本步只产契约文档，不改生产代码、不开端口、不下线原路径、不合并 main。
- blocker #2（状态恢复靠宿主台账）、#4（协程取消实现层）在契约层只做关联 id 准备，真正解决需后续实现层工作，本文不声称解决。
- "可复制"是设计目标，是否达成以第 3/4 步的"接第二个插件只改配置"验证为准。
