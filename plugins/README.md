# Tenon V1-A 可替换插件套件（`t3code-mcp` + `team-bot` + `mock-tenon-host`）

> 零外部 npm 依赖，直接使用 Node.js（>= 22.13，含内置 `node:sqlite` 与原生 TS 支持）。
> 设计与边界详见 [BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md](../design/BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md)。

## 目录结构

- `../packages/plugin-core/`：零外部依赖共享底座（fail-closed HTTP/UI/Webhook/Bearer 鉴权、Streamable HTTP MCP JSON-RPC 2.0 路由、`0600` 原子配置落盘 + 损坏备份、`BoundedJobRegistry` TTL/容量淘汰）。
- `../packages/agent-cli-sdk/`：零外部依赖本地智能体 CLI 编排 SDK（6 家手写驱动 + `specs/drivers.json` 声明式驱动，含 ACP/CLI 传输、stdout 2 MiB 有界缓冲、进程组取消）。
- `agent-cli-mcp/`：统一本地智能体 CLI 执行插件（Runner MCP + Web 配置页 + A2UI 回退页），封装 `@tenon/agent-cli-sdk`。
- `t3code-mcp/`：厂商中立的执行插件（标准 MCP JSON-RPC 2.0 Streamable HTTP），封装官方 `t3` CLI 暴露 5 个异步 `runner_*` 工具，默认支持无目录 Scratch 对话。
- `llm-api-mcp/`：第二个独立执行插件（兼容 OpenAI / DeepSeek / OpenRouter / 本地 Ollama `/v1/chat/completions`），同样暴露 5 个异步 `runner_*` 工具，并自带 A2UI `settings` 独立配置页（配置 Base URL / `0600` API Key / Model / Temperature / 测试连通性）。
- `team-bot/`：多角色群聊/私聊编排 Bot 插件（GrokBot / DS-Bot 形态），读取 `roles.json`、`mcp.json`（支持 `mtimeMs` 热重载）与 `skills/*.md`，按 `(serverId, toolName)` 同时路由调用多个 Runner MCP，自带 A2UI `board` 看板页与 `settings` 角色热切配置页。
- `rss-bot/`：非 Agent 试金石 Bot 插件（零 LLM、零 MCP 依赖），内置 SQLite 订阅存储、SSRF 防护、2 MiB 有界响应流与 RSS 2.0 / Atom 解析器，提供 `/feeds` `/add` `/remove` `/latest` 命令、A2UI `digest` 看板页、`settings` 订阅配置页及群聊 A2UI 摘要卡片，验证 Tenon `:bot-host` 底座与 Agent 完全解耦。
- `examples/long-poll-echo-bot.ts`：极简外部长轮询 Bot 示例（无需打包插件目录、无需监听端口），演示本地 BotFather 手工建号后仅凭 `TENON_BOT_TOKEN` 拉取 `GET /v1/bot/updates` 接入 Tenon。
- `mock-tenon-host/`：本地 Mock Tenon 纯 Bot 宿主（含鉴权、`botId` 归属、32 KiB 帧预算与防回声），用于独立调试和真 T3 冒烟。

## 单元测试

```bash
cd packages/plugin-core    && node --test test/*.test.ts
cd packages/agent-cli-sdk  && node --test test/*.test.ts
cd plugins/agent-cli-mcp   && node --test test/*.test.ts
cd plugins/t3code-mcp      && node --test test/*.test.ts
cd plugins/llm-api-mcp     && node --test test/*.test.ts
cd plugins/team-bot        && node --test test/*.test.ts
cd plugins/rss-bot         && node --test test/*.test.ts
```

## 真 T3 Code 端到端冒烟（自动建临时仓、跑 Chief → Coder(worktree) → Reviewer、自动清理）

```bash
cd plugins/mock-tenon-host && node src/e2e-smoke.ts
```

## 本地交互式群聊体验（三终端）

```bash
# 终端 1：启动 T3 Code Runner MCP
cd plugins/t3code-mcp && node src/main.ts

# 终端 2：启动 Team Bot
cd plugins/team-bot && node src/main.ts

# 终端 3：启动本地 Mock Tenon 宿主 REPL
cd plugins/mock-tenon-host && node src/host.ts --repl
```

## 给 `agent-cli-mcp` 加一家 CLI（只改 JSON）

`agent-cli-mcp` 的驱动全部来自 `packages/agent-cli-sdk`。其中 6 家（`dsh` / `claude` /
`codex` / `opencode` / `agy` / `gemini`）是手写类，因为带声明表达不了的行为（codex 的临时
schema 文件与 resume 子命令、dsh 的 patch 文件）；**其余厂商一律由
`packages/agent-cli-sdk/specs/drivers.json` 声明**，加一家不改任何 `.ts`。

1. 在 `specs/drivers.json` 的 `drivers` 里加一条：`id` / `displayName` / `vendor` / `bin` /
   `envVar` / `envKeys` / `parser` / `argv` / `auth`。`argv.plain` 必须含 `${prompt}`；
   `${model}` 由 `modelFlag` 展开，`${session}` 由 resume 模板展开。
2. 选 `parser`：`claude-stream-json`（claude / codebuddy 同族）、`gemini-stream-json`
   （gemini-cli 同族）、`codex-jsonl`、`plain-text`；**没实测过行格式就选 `json-or-text`**，
   它认不出结构时把整行当 text，不会静默丢回执。
3. 跑一次真实冒烟，把 `verified` 从 `unverified-argv` 改成对应证据：

```bash
node packages/agent-cli-sdk/scripts/smoke-driver.ts <driverId> "说一句话"
```

4. 加单测：`packages/agent-cli-sdk/test/spec-driver.test.ts` 里的清单守卫会强制
   每一条 spec 都写 `verified`；与宿主 `agent-contract/driver-specs.json` 同名的驱动还会
   逐字对拍 `bin` / `envVar` / `argv.plain` / `modelFlag`，漂移即红。

声明 `acp: { "args": ["agent", "stdio"] }` 的驱动自动获得 ACP 传输（`transport=auto` 时优先走
ACP）；不声明则 `buildAcpCommand` 明确抛错，不会静默退回 CLI。

**不要再新增手写驱动类。** 现有 6 家（`dsh` / `claude` / `codex` / `opencode` / `agy` / `gemini`）
登记在 `packages/agent-cli-sdk/src/drivers/index.ts` 的 `HAND_WRITTEN_DRIVERS` 里，每条都写了
「为什么声明表达不了」。守卫会钉住三件事：白名单不许悄悄增删、手写与 spec 不许同名（同名直接抛错）、
宿主 `driver-specs.json` 里的每一家都必须在注册表里。

