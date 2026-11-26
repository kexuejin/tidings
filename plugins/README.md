# Tenon V1-A 可替换插件套件（`t3code-mcp` + `team-bot` + `mock-tenon-host`）

> 零外部 npm 依赖，直接使用 Node.js（>= 22.13，含内置 `node:sqlite` 与原生 TS 支持）。
> 设计与边界详见 [BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md](../design/BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md)。

## 目录结构

- `t3code-mcp/`：厂商中立的执行插件（标准 MCP JSON-RPC 2.0 Streamable HTTP），封装官方 `t3` CLI 暴露 5 个异步 `runner_*` 工具，默认支持无目录 Scratch 对话。
- `llm-api-mcp/`：第二个独立执行插件（兼容 OpenAI / DeepSeek / OpenRouter / 本地 Ollama `/v1/chat/completions`），同样暴露 5 个异步 `runner_*` 工具，并自带 A2UI `settings` 独立配置页（配置 Base URL / `0600` API Key / Model / Temperature / 测试连通性）。
- `team-bot/`：多角色群聊/私聊编排 Bot 插件（GrokBot / DS-Bot 形态），读取 `roles.json`、`mcp.json` 与 `skills/*.md`，按 `(serverId, toolName)` 同时路由调用多个 Runner MCP，自带 A2UI `board` 看板页与 `settings` 角色热切配置页。
- `rss-bot/`：非 Agent 试金石 Bot 插件（零 LLM、零 MCP 依赖），内置 SQLite 订阅存储与 RSS 2.0 / Atom 解析器，提供 `/feeds` `/add` `/remove` `/latest` 命令、A2UI `digest` 看板页、`settings` 订阅配置页及群聊 A2UI 摘要卡片，验证 Tenon `:bot-host` 底座与 Agent 完全解耦。
- `examples/long-poll-echo-bot.ts`：极简外部长轮询 Bot 示例（无需打包插件目录、无需监听端口），演示本地 BotFather 手工建号后仅凭 `TENON_BOT_TOKEN` 拉取 `GET /v1/bot/updates` 接入 Tenon。
- `mock-tenon-host/`：本地 Mock Tenon 纯 Bot 宿主（含鉴权、`botId` 归属、32 KiB 帧预算与防回声），用于独立调试和真 T3 冒烟。

## 单元测试

```bash
cd plugins/t3code-mcp  && node --test test/*.test.ts
cd plugins/llm-api-mcp && node --test test/*.test.ts
cd plugins/team-bot    && node --test test/*.test.ts
cd plugins/rss-bot     && node --test test/*.test.ts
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
