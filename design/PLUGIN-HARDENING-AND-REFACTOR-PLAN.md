# Tenon 插件体系安全加固、隔离自愈与架构重构方案

> **文档定位**：针对 Tenon 现有 5 个运行态插件（`team-bot`、`agent-cli-mcp`、`t3code-mcp`、`llm-api-mcp`、`rss-bot`）、公共 SDK（`packages/agent-cli-sdk`）及宿主进程监管层（`:bot-host`）开展逐行代码审计后形成的分阶段工程优化方案。
>
> **日期**：2026-12-01  
> **关联架构文档**：[`design/BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md`](./BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md)、[`design/PLUGIN-WRITE-SCOPE-SPEC.md`](./PLUGIN-WRITE-SCOPE-SPEC.md)

---

## 1. 背景与现状诊断

Tenon 插件体系已采用**独立子进程 + 本机回环 HTTP（`127.0.0.1`）**的进程隔离模型，由 `:bot-host` 的 `ManagedPluginSupervisor` 与 `PluginCatalogManager` 负责拉起、日志轮转（2 MiB）、孤儿进程清理（`cleanupOrphans`）及崩溃自愈（1s 延迟，60s 内最多重启 5 次后熔断），因此**单插件崩溃不会直接导致主 App 进程退出**。

但逐行审查源码后，仍发现以下四类亟待治理的系统性问题：

1. **P0 安全与崩溃风险**：多个插件的 `/bot/event`、`/ui/*` 缺少鉴权与 Origin 校验；`agent-cli-mcp` Web 配置页存在内联 JS 注入（XSS）与危险协议链接；4 个插件缺少 HTTP 顶层异常捕获且 `decodeURIComponent` 可直接抛 `URIError`；`rss-bot` 存在 SSRF 与无上限响应体 OOM；`agent-cli-sdk` 缺少子进程 `stdin` `EPIPE` 监听。
2. **P1 稳定性与内存/性能隐患**：`t3code-mcp` 与 `llm-api-mcp` 的内存 `jobs` Map 永不回收；`agent-cli-sdk` `stdout` 缓冲无上限；`llm-api-mcp` 推理请求无超时且 `llm_messages` 缺索引；多处配置写盘使用固定 `.tmp` 且损坏时静默回退清空密钥；`team-bot` 同步 `git merge` 阻塞事件循环、`saveMessageAnchor` 每次写入全表修剪、`findNeedBy*` 超过 200 条静默漏查。
3. **P1 宿主监管盲区**：`ManagedPluginSupervisor` 仅在启动期探测 `/healthz`，运行期无法检测「进程存活但事件循环假死」；无 Node 内存上限约束；MCP Server 崩溃重启后会强制级联重启绑定它的消费插件（导致 `team-bot` 在途任务中断）；重启 1 秒窗口期的 Webhook 消息会直接失败。
4. **P2 架构耦合与契约漂移**：4 个插件各自维护重复的 HTTP/MCP/鉴权/配置存储代码；3 家 Runner MCP 在 JSON-RPC 与 A2UI v0.9 契约上出现漂移；`team-bot/src/orchestrator.ts` 膨胀至 251 KB；文档与遗留 `driver-plugins/` 存在漂移。

---

## 2. 问题分级总表

| 模块 | P0（安全 / 崩溃 / 数据风险） | P1（稳定性 / 内存 / 性能） | P2（耦合 / 重复 / 漂移） |
|---|---|---|---|
| **`team-bot`** | `bot-server.ts` `/bot/event` 无鉴权，可伪造 `senderIsOwner: true`；HTTP handler 缺顶层异常捕获与 `decodeURIComponent` 保护 | `orchestrator.ts` 同步 `mergeGitBranchIntoBase` / `registerProjectInT3BestEffort` 阻塞事件循环；`state-store.ts` `saveMessageAnchor` 写放大、`findNeedBy*` 200 行截断 | `orchestrator.ts` 251 KB 单文件巨石；`rolesFilePath` 非原子写 |
| **`agent-cli-mcp` & `agent-cli-sdk`** | `web-config.ts` `esc()` 漏转义 `'`/`\` 导致内联 `onclick` XSS、`verificationUrl` 未校验协议；`mcp-http.ts` `readCookie` 未捕 `URIError` 且缺顶层 `try/catch`；SDK `process.ts` 缺 `stdin` `EPIPE` 监听 | SDK `deltaChunks`/`plainStdoutLines` 无上限；`config-store.ts` 损坏静默覆盖清空密钥、固定 `.tmp` 竞态；`extraArgsText` 空格拆分破坏引号参数 | `getSettingsSurface()` A2UI 漂移（缺 `rootId`、错用 `action.name`、写死 `\|\| 6`）；`drivers.json` 中 `iflow` 仍为 `unverified-argv` |
| **`llm-api-mcp`** | `http-server.ts` `/ui/surface` 与 `/ui/action` 零鉴权零 Origin 校验，可篡改 `baseUrl` 窃取 `apiKey`；Bearer 比较未用 `timingSafeEqual`；缺顶层 `try/catch` | `llm-runner.ts` `executeCompletion` 无请求超时；`jobs` Map 永不回收；`llm_messages` 缺 `(session_id, id)` 索引；固定 `.tmp` 竞态 | 漏实现 JSON-RPC `ping`；与另 2 家 MCP 壳代码重复 |
| **`t3code-mcp`** | `mcp-http.ts` `/ui/surface` 与 `/ui/action` 零鉴权零 Origin 校验；Bearer 比较未用 `timingSafeEqual` | `runner-service.ts` `jobs` Map 永不回收；`t3-cli.ts` `execSimple` 超时仅 `SIGTERM` 无 `SIGKILL` 兜底；固定 `.tmp` 竞态 | 与另 2 家 MCP 壳代码重复 |
| **`rss-bot`** | `rss-bot.ts` `/bot/event` 与 `/ui/*` 零鉴权零 Origin 校验；`feed-store.ts` 未防 SSRF（内网/回环/元数据 IP）；抓取响应体无大小上限；缺顶层 `try/catch` | `fetchAllLatest` 串行抓取（10 个坏源拖满 50s） | 与 `team-bot` HTTP 服务壳重复 |
| **`:bot-host`** | `BotDeliveryBus` 投递 Webhook 未附带宿主共享密钥 | 无运行期 `/healthz` 假死检测；无 Node 内存限额；MCP 重启导致消费插件级联重启；重启窗口 Webhook 无短重试 | `ManagedPluginSupervisor.writeOwnerOnlyFile` 固定 `.tmp` 文件名 |

---

## 3. 分阶段实施路线

坚持**小步可验证、每阶段独立合入、严格 fail-closed** 原则，分 4 个阶段推进：

### Phase 1：安全与崩溃止血（P0）

**目标**：优先修复越权、凭据泄漏、XSS/SSRF 与进程崩溃隐患，不改动业务架构。

1. **统一 Webhook 与 UI 鉴权（Fail-Closed）**
   - **`:bot-host`**：
     - 在 `ManagedPluginSupervisor.startPlugin` 为声明 `bots[]` 的插件生成独立 `TENON_WEBHOOK_SECRET`（`mintSecret("twh")`）并注入进程环境，同时存入 `BotRegistry` 对应 webhook 记录。
     - 在 `BotDeliveryBus.kt` 的 `LoopbackHttpWebhookDispatcher.deliver` 请求头中附带 `X-Tenon-Webhook-Token`。
   - **插件侧**：
     - `plugins/team-bot/src/bot-server.ts` 与 `plugins/rss-bot/src/rss-bot.ts` 的 `POST /bot/event` 强制使用 `timingSafeEqual` 校验 `X-Tenon-Webhook-Token`（配置了密钥却缺失/不匹配一律 `401`），封堵伪造 `senderIsOwner: true` 入口。
     - `plugins/llm-api-mcp/src/http-server.ts`、`plugins/t3code-mcp/src/mcp-http.ts`、`plugins/rss-bot/src/rss-bot.ts` 的 `/ui/surface` 与 `/ui/action` 补齐 `Sec-Fetch-Site` + Loopback `Origin` + `TENON_UI_TOKEN` 校验。
     - `t3code-mcp`、`llm-api-mcp` 的 `/mcp` Bearer Token 比较统一改用 `timingSafeEqual`。
2. **修复 `agent-cli-mcp` Web 配置页 XSS 与危险链接**
   - 修改 `plugins/agent-cli-mcp/src/web-config.ts`：
     - `esc()` 补齐 `'`（`&#39;`）与 `\`（`&#92;`）转义；
     - 将 `delete_driver_env`、`copyText`、`loginModal.methodId` 等带动态参数的 `onclick` 改为 `data-*` 属性 + 容器事件委托；
     - 对 `sess.verificationUrl` 强制校验 `/^https?:\/\//i`，非 HTTP(S) 链接仅渲染纯文本不可点击。
3. **HTTP 顶层异常兜底与安全 URI 解码**
   - 为 `agent-cli-mcp/src/mcp-http.ts`、`team-bot/src/bot-server.ts`、`llm-api-mcp/src/http-server.ts`、`rss-bot/src/rss-bot.ts` 的 `createServer` 统一增加顶层 `handleRequest(req, res).catch(...)` 返回 `500 JSON`，杜绝未捕获 Promise rejection 打挂 Node 进程。
   - 封装 `safeDecodeURIComponent()`，应用于 `readCookie` 及所有路径参数（`/avatars/:roleId`、`/ui/api/roles/:roleId/avatar`），畸形编码返回 `400`。
4. **修复 `rss-bot` SSRF 与无上限响应体**
   - 在 `plugins/rss-bot/src/feed-store.ts` 与 `rss-bot.ts` 增加 `assertPublicHttpUrl(url)`：解析 DNS（IPv4/IPv6），拒绝回环（`127.0.0.0/8`、`::1`）、私网（`10/8`、`172.16/12`、`192.168/16`、`fc00::/7`）、链路本地与云元数据（`169.254/16`、`fe80::/10`）；抓取时设置 `redirect: "manual"` 并对最多 3 跳 `Location` 逐跳复验。
   - 使用流式读取响应体，设置硬上限 `2 MiB`，超限立即中止并丢弃。
5. **修复 `agent-cli-sdk` 子进程 `EPIPE`**
   - 在 `packages/agent-cli-sdk/src/process.ts` 的 `spawnDriverCommand` 中，在 `child.stdin.write(...)` 前注册 `child.stdin.on("error", () => {})`。

---

### Phase 2：抽离 `packages/plugin-core` 与稳定性治理（P1）

**目标**：消除跨插件重复基础设施，统一 Runner MCP / A2UI 契约，根治内存泄漏与配置覆盖。

1. **新建零依赖共享包 `packages/plugin-core`**
   - `src/http-guard.ts`：提供 `createSafeHttpServer`、`readBoundedBody`（超限时触发 `req.resume()` 并设置 `Connection: close`）、`tokensMatch`、`safeDecodeURIComponent`、`authorizeUiRequest`、`authorizeWebhookRequest`。
   - `src/mcp-router.ts`：提供统一的 Streamable HTTP JSON-RPC 2.0 路由工厂，完整实现 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`，统一返回 `{ content, structuredContent, isError: false }` 与标准错误结构 `{ content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true }`。
   - `src/config-store.ts`：提供 `atomicWriteJson0600(filePath, data)`（使用 `.tmp.${process.pid}.${Date.now()}` 避免并发覆盖）与 `loadJsonWithCorruptBackup(filePath, fallback)`（JSON 损坏时自动重命名为 `.corrupt.<ts>` 备份并暴露告警状态，绝不静默清空密钥）。
   - `src/job-registry.ts`：提供带 TTL（默认终态保留 1 小时）与容量上限（默认 500 条）的 `BoundedJobRegistry`，在写入与轮询时自动淘汰过期终态记录。
2. **迁移与单项加固**
   - **`t3code-mcp`、`llm-api-mcp`、`agent-cli-mcp`**：迁移至 `packages/plugin-core` 的 HTTP/MCP 路由、原子配置落盘与 `BoundedJobRegistry`。
   - **`llm-api-mcp`**：
     - `llm-runner.ts` 为 `executeCompletion` 增加可配置请求超时（默认 `300_000 ms`，超时通过 `AbortController.abort()` 释放）；
     - 建表与迁移补齐 `CREATE INDEX IF NOT EXISTS idx_llm_messages_session_id ON llm_messages(session_id, id DESC)`。
   - **`t3code-mcp`**：`t3-cli.ts` 的 `execSimple` 超时发送 `SIGTERM` 后增加 2.5s `SIGKILL` 兜底定时器（`unref()`）。
   - **`agent-cli-sdk` & `agent-cli-mcp`**：
     - `packages/agent-cli-sdk/src/process.ts` 为 `deltaChunks` 与 `plainStdoutLines` 增加总字节上限（默认 `2 MiB`，超限保留尾部并附加截断提示）；
     - `plugins/agent-cli-mcp/src/runner-service.ts` 将 `extraArgsText` 改为支持单/双引号的参数分词器；修复 `getSettingsSurface()` 的 A2UI v0.9 字段漂移（补 `rootId: "root"`、按钮改用 `actionId: "rescan_drivers"`、移除写死的 `|| 6`）。
   - **`rss-bot`**：`fetchAllLatest` 改为并发度为 4 的受控并发抓取。

---

### Phase 3：宿主防假死与防级联中断（P1）

**目标**：补齐运行期假死检测与内存保护，并通过 MCP 配置热重载避免单个执行插件崩溃波及 `team-bot` 在途任务。

1. **运行期定期 `/healthz` 心跳探活**
   - 在 `bot-host/src/main/kotlin/com/kapp/tenon/bothost/ManagedPluginSupervisor.kt` 新增单线程守护调度器：
     - 每 15 秒对所有 `RUNNING` 插件发起 `GET /healthz`（超时 2 秒）；
     - 连续失败 3 次（45 秒无响应）判定为假死，记录日志后调用 `terminateProcessTree` 终止进程树并触发既有 `unexpectedExitListeners` 走熔断重启。
2. **Node 插件内存上限保护**
   - 在 `ManagedPluginSupervisor.startPlugin` 启动 `node` 入口时，若 `NODE_OPTIONS` 未包含 `--max-old-space-size`，默认附加 `--max-old-space-size=512`（允许通过 `extraEnv` 或未来 manifest 字段覆盖），避免单插件泄漏引发整机内存压力。
   - 同步将 `ManagedPluginSupervisor.writeOwnerOnlyFile` 与 `PluginCatalogManager.persistStateLocked` 的临时文件名改为 `.tmp.${ProcessHandle.current().pid()}.${System.nanoTime()}`。
3. **MCP 配置热重载（消除下游级联重启）**
   - **插件侧（`plugins/team-bot/src/mcp-client.ts`）**：
     - `HttpMcpClient` 接受 `mcpConfigPath`；
     - 每次 `callTool` 前低成本检查文件 `mtimeMs` 变化则热重载 `mcpServers`；若请求遇到 `ECONNREFUSED` 或 `HTTP 401`，主动重读一次配置文件并重试 1 次。
   - **宿主侧（`bot-host/src/main/kotlin/com/kapp/tenon/bothost/PluginCatalogManager.kt`）**：
     - `recoverCrashedPlugin` 在 MCP Server 重启后，先通过 `mcpHost.writeInjectedConfig(...)` 原子更新所有绑定消费方的 `mcp-servers.json`；
     - 对于支持热重载的插件（可通过 manifest 声明或默认热写不强制重启），不再调用 `supervisor.stopPlugin(consumerId)`，保住 `team-bot` 其他无关在途任务。
4. **重启窗口期 Webhook 短退避重试**
   - 在 `BotDeliveryBus.kt` 的 `LoopbackHttpWebhookDispatcher.deliver` 对 `ConnectException` 执行最多 2 次短退避重试（300ms、900ms），平滑覆盖 1 秒崩溃拉起窗口。

---

### Phase 4：`team-bot` 模块解耦、存储性能与文档收口（P2）

**目标**：拆解大文件降低回归风险，消除阻塞与 SQLite 隐性上限，清理遗留目录与文档漂移。

1. **拆分 `plugins/team-bot/src/orchestrator.ts`（251 KB）**
   - 保持 `TeamOrchestrator` 对外公开 API 与导出符号 100% 兼容，内部拆分为：
     - `src/git-ops.ts`：将 `mergeGitBranchIntoBase`、`registerProjectInT3BestEffort` 全部改为异步 `execFile`，彻底消除事件循环阻塞；
     - `src/ui-actions.ts`：抽离 `handleUiAction` 页面与配置动作分发；
     - `src/commands.ts`：抽离 `/teams`、`/bots`、`/projects`、`/status`、`/need`、`/memory`、`/use`、`/new`、`/stop` 命令处理；
     - `src/supervisor.ts`：抽离 Supervisor 闭环调度与终态收口；
     - `src/pipeline.ts`：抽离 `runUnifiedStagePipeline` 多阶段流水线逻辑。
   - 将 `rolesFilePath` 写入统一迁移至 `atomicWriteJson0600`。
2. **优化 `plugins/team-bot/src/state-store.ts`**
   - `saveMessageAnchor` 引入内存写入计数器，每 100 次写入执行一次批量修剪（保留最近 4000 条），消除每条消息的全表修剪写放大。
   - `findNeedByTicketId` 与 `findNeedByRunId` 改用 SQLite 原生 `json_each` 查询（或新增 `need_links(need_id, ref_type, ref_id)` 索引表），移除 200 条硬截断限制。
3. **文档与遗留目录收口**
   - 更新 `plugins/README.md`：在目录结构与单元测试清单中补全 `agent-cli-mcp` 及 `packages/plugin-core`。
   - 对 `packages/agent-cli-sdk/specs/drivers.json` 中的 `iflow` 执行一次 `scripts/smoke-driver.ts` 实测校验，或保留 `unverified-argv` 并在文档中明确状态。
   - 确认根目录 `driver-plugins/` 无构建门禁或外部脚本引用后退役归档。

---

## 4. 关键不变量与诚实边界

1. **Fail-Closed 鉴权原则**：生产运行态下，`/mcp`、`/bot/event`、`/ui/*` 均需持对应令牌；仅单测显式传入空 token 时允许无鉴权直连。
2. **配置只备不丢**：任何插件配置文件解析失败时，严禁静默覆盖原文件，必须保留 `.corrupt.<ts>` 副本并回传可见告警。
3. **跨插件零外部 npm 依赖**：`packages/plugin-core` 延续现有约束，仅使用 Node.js >= 22.13 内置模块（`node:http`、`node:crypto`、`node:fs`、`node:dns`、`node:sqlite`）。
4. **写权限边界说明**：本方案聚焦运行态安全、稳定性与进程监管；OS 级文件路径写隔离（macOS seatbelt 真机强制、Linux 路径隔离及 `HostEffectProxy` 真 DB 写端口）仍按 [`PLUGIN-WRITE-SCOPE-SPEC.md`](./PLUGIN-WRITE-SCOPE-SPEC.md) 独立灰度推进。
5. **RSS SSRF 校验边界**：`assertPublicHttpUrl` 执行每跳 DNS 解析校验（阻断私网/回环/链路本地/云元数据及非 HTTP(S) 协议）与最多 3 跳手工重定向复验，未覆盖 TOCTOU DNS Rebinding。
6. **`driver-plugins/` 保留说明**：经核实 `tools/plugin-write-scope-gate.py` 与 `crates/drivers/tests/shipped_plugins.rs` 仍直接依赖 `driver-plugins/`，故暂不退役归档，待 Rust 驱动插件体系单独评估后再处理。

---

## 5. 验证与回归门禁

每个阶段合入前均须跑通以下测试，并补充对应反向用例（401 拒收、XSS 转义、SSRF 拦截、TTL 回收、假死自愈、MCP 热重载）：

```bash
# 插件与 SDK 单测
cd packages/plugin-core    && node --test test/*.test.ts   # Phase 2 起
cd packages/agent-cli-sdk  && node --test test/*.test.ts
cd plugins/agent-cli-mcp   && node --test test/*.test.ts
cd plugins/t3code-mcp      && node --test test/*.test.ts
cd plugins/llm-api-mcp     && node --test test/*.test.ts
cd plugins/rss-bot         && node --test test/*.test.ts
cd plugins/team-bot        && node --test test/*.test.ts

# 宿主进程监管与协议单测
./gradlew :bot-host:test
```
