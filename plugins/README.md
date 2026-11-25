# Tenon V1-A 可替换插件套件（`t3code-mcp` + `team-bot` + `mock-tenon-host`）

> 零外部 npm 依赖，直接使用 Node.js（>= 22.13，含内置 `node:sqlite` 与原生 TS 支持）。
> 设计与边界详见 [BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md](../design/BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md)。

## 目录结构

- `t3code-mcp/`：厂商中立的执行插件（标准 MCP JSON-RPC 2.0 Streamable HTTP），封装官方 `t3` CLI 暴露 5 个异步 `runner_*` 工具。
- `team-bot/`：多角色群聊编排 Bot 插件（GrokBot / DS-Bot 形态），读取 `roles.json`、`mcp.json` 与 `skills/*.md`，按 `(serverId, toolName)` 路由调用一个或多个 Runner MCP。
- `mock-tenon-host/`：本地 Mock Tenon 纯 Bot 宿主（含鉴权、`botId` 归属、32 KiB 帧预算与防回声），用于在不改动主线 Kotlin 代码的前提下独立调试和端到端验收。

## 单元测试

```bash
cd plugins/t3code-mcp && node --test test/*.test.ts
cd plugins/team-bot   && node --test test/*.test.ts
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
