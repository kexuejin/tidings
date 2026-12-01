// SPDX-License-Identifier: GPL-3.0-only

import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMcpHttpServer } from "./mcp-http.ts";
import { RunnerService, type TargetConfig } from "./runner-service.ts";
import { RealT3CliExecutor } from "./t3-cli.ts";

function loadTargets(configPath?: string): TargetConfig[] | undefined {
  if (!configPath || !existsSync(configPath)) return undefined;
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { targets?: TargetConfig[] };
  return Array.isArray(parsed.targets) ? parsed.targets : undefined;
}

const host = process.env.TENON_PLUGIN_HOST ?? process.env.T3CODE_MCP_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_MCP_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.T3CODE_MCP_PORT ?? "41201");
const token = process.env.TENON_MCP_TOKEN ?? process.env.T3CODE_MCP_TOKEN ?? "";
const uiToken = process.env.TENON_UI_TOKEN ?? "";
const dataDir = process.env.TENON_DATA_DIR ?? join(process.cwd(), ".data");
const dbPath = process.env.T3CODE_MCP_DB ?? join(dataDir, "t3code-mcp.sqlite");
const configPath = process.env.T3CODE_MCP_CONFIG_FILE ?? join(dataDir, "t3code-mcp-config.json");

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const executor = new RealT3CliExecutor(process.env.T3_BIN);
const service = new RunnerService(executor, {
  dbPath,
  configPath,
  defaultProject: process.env.T3CODE_DEFAULT_PROJECT,
  scratchProject: process.env.T3CODE_SCRATCH_PROJECT,
  targets: loadTargets(process.env.T3CODE_TARGETS_FILE),
});

const server = createMcpHttpServer(service, { host, port, token, uiToken });

server.listen(port, host, () => {
  console.log(`[t3code-mcp] listening on http://${host}:${port}/mcp (db=${dbPath})`);
});

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  console.error(`[t3code-mcp] unhandledRejection: ${detail}`);
});

process.on("uncaughtException", (err) => {
  console.error(`[t3code-mcp] uncaughtException: ${err.stack ?? err.message}`);
});

const shutdown = () => {
  server.close(() => {
    service.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
