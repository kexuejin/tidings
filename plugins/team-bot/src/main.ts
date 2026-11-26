// SPDX-License-Identifier: GPL-3.0-only

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTeamBotServer, HttpBotSender } from "./bot-server.ts";
import { HttpMcpClient, type McpConfigFile } from "./mcp-client.ts";
import { TeamOrchestrator, type TeamConfig } from "./orchestrator.ts";
import { TeamStateStore } from "./state-store.ts";

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, "..");

const rolesPath = process.env.TEAM_BOT_ROLES_FILE ?? join(baseDir, "roles.json");
const mcpPath = process.env.TENON_MCP_CONFIG_FILE ?? process.env.TEAM_BOT_MCP_FILE ?? join(baseDir, "mcp.json");
const dataDir = process.env.TENON_DATA_DIR ?? join(baseDir, ".data");
const dbPath = process.env.TEAM_BOT_DB ?? join(dataDir, "team-bot.sqlite");
const promptsPath = process.env.TEAM_BOT_PROMPTS_FILE ?? join(dataDir, "team-prompts.json");
const projectsPath = process.env.TEAM_BOT_PROJECTS_FILE ?? join(dataDir, "team-projects.json");
const host = process.env.TENON_PLUGIN_HOST ?? process.env.TEAM_BOT_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_BOT_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.TEAM_BOT_PORT ?? "41301");
const tenonControlUrl = process.env.TENON_CONTROL_URL ?? "http://127.0.0.1:41100";
const tenonPluginToken = process.env.TENON_PLUGIN_TOKEN ?? "";

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const config = JSON.parse(readFileSync(rolesPath, "utf8")) as TeamConfig;
const mcpConfig = JSON.parse(readFileSync(mcpPath, "utf8")) as McpConfigFile;
const chiefSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "chief-route.schema.json"), "utf8"),
) as Record<string, unknown>;
const reviewSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "review-verdict.schema.json"), "utf8"),
) as Record<string, unknown>;

const store = new TeamStateStore(dbPath);
const runners = new HttpMcpClient(mcpConfig);
const sender = new HttpBotSender(tenonControlUrl, tenonPluginToken);
const orchestrator = new TeamOrchestrator({
  config,
  baseDir,
  rolesFilePath: rolesPath,
  promptsFilePath: promptsPath,
  projectsFilePath: projectsPath,
  runners,
  store,
  sender,
  chiefSchema,
  reviewSchema,
});

const server = createTeamBotServer(orchestrator);
server.listen(port, host, () => {
  console.log(
    `[team-bot] listening on http://${host}:${port}/bot/event -> Tenon ${tenonControlUrl} (runners=${runners.listServerIds().join(",")})`,
  );
  void orchestrator.refreshRunnerCatalog(true);
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
