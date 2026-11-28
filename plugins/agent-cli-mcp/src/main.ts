// SPDX-License-Identifier: GPL-3.0-only

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createAgentCliMcpServer } from "./mcp-http.ts";
import { AgentCliRunnerService } from "./runner-service.ts";

const host = process.env.TENON_PLUGIN_HOST ?? process.env.AGENT_CLI_MCP_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_MCP_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.AGENT_CLI_MCP_PORT ?? "41203");
const token = process.env.TENON_MCP_TOKEN ?? process.env.AGENT_CLI_MCP_TOKEN ?? "";
const uiToken = process.env.TENON_UI_TOKEN ?? "";
const dataDir = process.env.TENON_DATA_DIR ?? join(process.cwd(), ".data");
const dbPath = process.env.AGENT_CLI_MCP_DB ?? join(dataDir, "agent-cli-mcp.sqlite");
const configPath = process.env.AGENT_CLI_MCP_CONFIG_FILE ?? join(dataDir, "agent-cli-config.json");

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const service = new AgentCliRunnerService({ dbPath, configPath });
const server = createAgentCliMcpServer(service, { token, uiToken });

server.listen(port, host, () => {
  console.log(`[agent-cli-mcp] listening on http://${host}:${port}/mcp (db=${dbPath})`);
  void service.refreshCatalog(true);
});

const shutdown = () => {
  server.close(() => {
    service.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
