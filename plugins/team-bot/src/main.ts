// SPDX-License-Identifier: GPL-3.0-only

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTeamBotServer, HttpBotSender } from "./bot-server.ts";
import { HttpMcpClient, type McpConfigFile } from "./mcp-client.ts";
import { TeamOrchestrator, type TeamConfig } from "./orchestrator.ts";
import { TeamStateStore } from "./state-store.ts";
import { DEFAULT_RETRY_DELAYS_MS, DEFAULT_STALL_MINUTES, DEFAULT_SWEEP_INTERVAL_MS } from "./watchdog.ts";

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, "..");

const rolesPath = process.env.TEAM_BOT_ROLES_FILE ?? join(baseDir, "roles.json");
const mcpPath = process.env.TENON_MCP_CONFIG_FILE ?? process.env.TEAM_BOT_MCP_FILE ?? join(baseDir, "mcp.json");
const dataDir = process.env.TENON_DATA_DIR ?? join(baseDir, ".data");
const dbPath = process.env.TEAM_BOT_DB ?? join(dataDir, "team-bot.sqlite");
const promptsPath = process.env.TEAM_BOT_PROMPTS_FILE ?? join(dataDir, "team-prompts.json");
const projectsPath = process.env.TEAM_BOT_PROJECTS_FILE ?? join(dataDir, "team-projects.json");
const rosterPath = process.env.TEAM_BOT_ROSTER_FILE ?? join(dataDir, "team-roster.json");
const avatarsDir = join(dataDir, "avatars");
const memoryDir = process.env.TEAM_BOT_MEMORY_DIR ?? join(dataDir, "memory");
const host = process.env.TENON_PLUGIN_HOST ?? process.env.TEAM_BOT_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_BOT_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.TEAM_BOT_PORT ?? "41301");
const tenonControlUrl = process.env.TENON_CONTROL_URL ?? "http://127.0.0.1:41100";
const tenonPluginToken = process.env.TENON_PLUGIN_TOKEN ?? "";
const tenonUiToken = process.env.TENON_UI_TOKEN ?? "";
const tenonWebhookSecret = process.env.TENON_WEBHOOK_SECRET ?? "";

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const config: TeamConfig = existsSync(rolesPath)
  ? (JSON.parse(readFileSync(rolesPath, "utf8")) as TeamConfig)
  : { maxHops: 4, pollIntervalMs: 500, turnTimeoutMs: 900000, coordinatorBotId: "guide", roles: {} };
const envTurnTimeoutMs = Number(process.env.TEAM_BOT_TURN_TIMEOUT_MS);
if (Number.isFinite(envTurnTimeoutMs) && envTurnTimeoutMs >= 60_000 && envTurnTimeoutMs <= 7_200_000) {
  config.turnTimeoutMs = Math.round(envTurnTimeoutMs);
}
const mcpConfig = JSON.parse(readFileSync(mcpPath, "utf8")) as McpConfigFile;
const chiefSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "chief-route.schema.json"), "utf8"),
) as Record<string, unknown>;
const reviewSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "review-verdict.schema.json"), "utf8"),
) as Record<string, unknown>;
const generateRoleSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "generate-role.schema.json"), "utf8"),
) as Record<string, unknown>;
const generateTeamSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "generate-team.schema.json"), "utf8"),
) as Record<string, unknown>;

const store = new TeamStateStore(dbPath);
const runners = new HttpMcpClient(mcpConfig, mcpPath);
const sender = new HttpBotSender(tenonControlUrl, tenonPluginToken);
const orchestrator = new TeamOrchestrator({
  config,
  baseDir,
  rolesFilePath: rolesPath,
  rosterFilePath: rosterPath,
  avatarsDir,
  startEmptyIfMissing: !process.env.TEAM_BOT_ROLES_FILE,
  promptsFilePath: promptsPath,
  projectsFilePath: projectsPath,
  memoryDir,
  runners,
  store,
  sender,
  chiefSchema,
  reviewSchema,
  generateRoleSchema,
  generateTeamSchema,
  asyncDispatch: process.env.TEAM_BOT_ASYNC_DISPATCH !== "0",
  maxConcurrentTickets: Math.max(1, Number(process.env.TEAM_BOT_MAX_CONCURRENT ?? "4") || 4),
  watchdog: {
    retryDelaysMs: DEFAULT_RETRY_DELAYS_MS,
    stallMinutes: DEFAULT_STALL_MINUTES,
    sweepIntervalMs: DEFAULT_SWEEP_INTERVAL_MS,
  },
});

const server = createTeamBotServer(orchestrator, { uiToken: tenonUiToken, webhookSecret: tenonWebhookSecret });
server.listen(port, host, () => {
  console.log(
    `[team-bot] listening on http://${host}:${port}/bot/event -> Tenon ${tenonControlUrl} (runners=${runners.listServerIds().join(",")}, roles=${orchestrator.getRosterStore().listCustomRoles().length}, asyncDispatch=${process.env.TEAM_BOT_ASYNC_DISPATCH !== "0"})`,
  );
  orchestrator.startWatchdog();
  void orchestrator.refreshRunnerCatalog(true);
  void orchestrator.syncBotsToHost();
  void orchestrator.recoverOnStartup();
});

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  console.error(`[team-bot] unhandledRejection: ${detail}`);
});

process.on("uncaughtException", (err) => {
  console.error(`[team-bot] uncaughtException: ${err.stack ?? err.message}`);
});

const shutdown = () => {
  orchestrator.stopWatchdog();
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
