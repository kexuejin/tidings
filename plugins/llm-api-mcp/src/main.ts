// SPDX-License-Identifier: GPL-3.0-only

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { LlmConfigStore } from "./config-store.ts";
import { createLlmMcpServer } from "./http-server.ts";
import { LlmRunnerService } from "./llm-runner.ts";

const host = process.env.TENON_PLUGIN_HOST ?? process.env.LLM_API_MCP_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_MCP_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.LLM_API_MCP_PORT ?? "41202");
const token = process.env.TENON_MCP_TOKEN ?? process.env.LLM_API_MCP_TOKEN ?? "";
const uiToken = process.env.TENON_UI_TOKEN ?? "";
const dataDir = process.env.TENON_DATA_DIR ?? join(process.cwd(), ".data");
const dbPath = process.env.LLM_API_MCP_DB ?? join(dataDir, "llm-api-mcp.sqlite");
const configPath = process.env.LLM_API_CONFIG_FILE ?? join(dataDir, "llm-api-config.json");

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const configStore = new LlmConfigStore(configPath);
const service = new LlmRunnerService(configStore, dbPath);
const server = createLlmMcpServer(service, { token, uiToken });

server.listen(port, host, () => {
  console.log(`[llm-api-mcp] listening on http://${host}:${port}/mcp (db=${dbPath})`);
});

const shutdown = () => {
  server.close(() => {
    service.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
