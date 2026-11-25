// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpHttpServer } from "../../t3code-mcp/src/mcp-http.ts";
import { RunnerService } from "../../t3code-mcp/src/runner-service.ts";
import { RealT3CliExecutor, resolveT3Binary } from "../../t3code-mcp/src/t3-cli.ts";
import { createTeamBotServer, HttpBotSender } from "../../team-bot/src/bot-server.ts";
import { HttpMcpClient } from "../../team-bot/src/mcp-client.ts";
import { TeamOrchestrator, type TeamConfig } from "../../team-bot/src/orchestrator.ts";
import { TeamStateStore } from "../../team-bot/src/state-store.ts";
import { MockTenonHost } from "./host.ts";

const here = dirname(fileURLToPath(import.meta.url));
const pluginsRoot = resolve(here, "..", "..");
const teamBotDir = join(pluginsRoot, "team-bot");
const t3Bin = resolveT3Binary();

function runCmd(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
}

async function waitForCondition(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

async function main(): Promise<void> {
  const tempRoot = mkdtempSync(join(tmpdir(), "tenon-v1a-e2e-"));
  const repoDir = join(tempRoot, "sample-repo");
  const token = "e2e-plugin-token";
  const mcpToken = "e2e-mcp-token";
  const convId = "group:e2e-smoke";

  let runnerService: RunnerService | null = null;
  let mcpServer: ReturnType<typeof createMcpHttpServer> | null = null;
  let teamStore: TeamStateStore | null = null;
  let teamServer: ReturnType<typeof createTeamBotServer> | null = null;
  let mockHost: MockTenonHost | null = null;
  let addedProject = false;

  try {
    // 1. Create disposable git repository and register with T3 Code.
    runCmd("mkdir", ["-p", repoDir]);
    runCmd("git", ["init", "-b", "main"], repoDir);
    runCmd("git", ["config", "user.email", "e2e@tenon.local"], repoDir);
    runCmd("git", ["config", "user.name", "Tenon E2E"], repoDir);
    writeFileSync(
      join(repoDir, "calc.py"),
      "def add(a: int, b: int) -> int:\n    return a + b\n",
      "utf8",
    );
    runCmd("git", ["add", "calc.py"], repoDir);
    runCmd("git", ["commit", "-m", "init"], repoDir);
    runCmd(t3Bin, ["project", "add", "--title", "tenon-v1a-e2e", repoDir]);
    addedProject = true;
    console.log(`[e2e] temp repo registered: ${repoDir}`);

    // 2. Start real t3code-mcp HTTP MCP server.
    runnerService = new RunnerService(new RealT3CliExecutor(t3Bin), {
      dbPath: join(tempRoot, "t3code-mcp.sqlite"),
      defaultProject: repoDir,
    });
    mcpServer = createMcpHttpServer(runnerService, { token: mcpToken });
    await new Promise<void>((r) => mcpServer!.listen(0, "127.0.0.1", r));
    const mcpPort = (mcpServer.address() as AddressInfo).port;
    console.log(`[e2e] t3code-mcp listening on :${mcpPort}`);

    // 3. Start Mock Tenon Host + real team-bot wired over HTTP.
    let teamPort = 0;
    const hostPlaceholderUrl = () => `http://127.0.0.1:${teamPort}/bot/event`;
    // Bind team-bot first so MockTenonHost knows its port; bind MockTenonHost right after.
    const pendingHost = new MockTenonHost({
      pluginToken: token,
      allowedBotIds: ["chief", "coder", "reviewer"],
      pluginEventUrl: "http://127.0.0.1:0/placeholder",
      onMessage: (m) => {
        console.log(`[e2e][${m.senderId}] ${m.text.replace(/\n/g, " | ").slice(0, 180)}`);
      },
    });
    const hostPort = await pendingHost.listen(0);
    await pendingHost.close();

    teamStore = new TeamStateStore(join(tempRoot, "team-bot.sqlite"));
    const mcpClient = new HttpMcpClient({
      mcpServers: {
        t3code: {
          transport: "streamable-http",
          url: `http://127.0.0.1:${mcpPort}/mcp`,
          headers: { Authorization: `Bearer ${mcpToken}` },
          profile: "runner",
        },
      },
    });
    const config: TeamConfig = {
      maxHops: 4,
      pollIntervalMs: 300,
      turnTimeoutMs: 120_000,
      coordinatorBotId: "chief",
      roles: {
        chief: { displayName: "Chief", runner: "t3code", isolation: "none", skill: "skills/chief.md" },
        coder: { displayName: "Coder", runner: "t3code", isolation: "worktree", skill: "skills/coder.md" },
        reviewer: { displayName: "Reviewer", runner: "t3code", isolation: "none", skill: "skills/reviewer.md" },
      },
    };
    const chiefSchema = JSON.parse(
      readFileSync(join(teamBotDir, "schemas", "chief-route.schema.json"), "utf8"),
    ) as Record<string, unknown>;
    const reviewSchema = JSON.parse(
      readFileSync(join(teamBotDir, "schemas", "review-verdict.schema.json"), "utf8"),
    ) as Record<string, unknown>;

    const orchestrator = new TeamOrchestrator({
      config,
      baseDir: teamBotDir,
      runners: mcpClient,
      store: teamStore,
      sender: new HttpBotSender(`http://127.0.0.1:${hostPort}`, token),
      chiefSchema,
      reviewSchema,
    });
    teamServer = createTeamBotServer(orchestrator);
    await new Promise<void>((r) => teamServer!.listen(0, "127.0.0.1", r));
    teamPort = (teamServer.address() as AddressInfo).port;
    console.log(`[e2e] team-bot listening on :${teamPort}`);

    mockHost = new MockTenonHost({
      pluginToken: token,
      allowedBotIds: ["chief", "coder", "reviewer"],
      pluginEventUrl: hostPlaceholderUrl(),
      onMessage: (m) => {
        console.log(`[e2e][${m.senderId}] ${m.text.replace(/\n/g, " | ").slice(0, 200)}`);
      },
    });
    await mockHost.listen(hostPort);
    console.log(`[e2e] mock-tenon-host listening on :${hostPort}`);

    // 4. Reverse security assertions against MockTenonHost.
    const badAuth = await fetch(`http://127.0.0.1:${hostPort}/v1/bot/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
      body: JSON.stringify({ botId: "chief", conversationId: convId, text: "x", idempotencyKey: "k1" }),
    });
    assert.equal(badAuth.status, 401, "invalid token must be rejected");

    const badBot = await fetch(`http://127.0.0.1:${hostPort}/v1/bot/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ botId: "forged-bot", conversationId: convId, text: "x", idempotencyKey: "k2" }),
    });
    assert.equal(badBot.status, 403, "unowned botId must be rejected");

    const oversized = await fetch(`http://127.0.0.1:${hostPort}/v1/bot/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        botId: "chief",
        conversationId: convId,
        text: "a".repeat(35_000),
        idempotencyKey: "k3",
      }),
    });
    assert.equal(oversized.status, 400, "oversized >32KiB group message must be rejected");
    console.log("[e2e] reverse host security checks passed (401 / 403 / 400)");

    // 5. Drive real /bots -> /use -> @chief pipeline (chief -> coder [worktree] -> reviewer -> chief).
    const stBots = await mockHost.dispatchUserInput({
      conversationId: convId,
      senderId: "phone-user-1",
      rawLine: "/bots",
    });
    assert.equal(stBots, 202);
    await waitForCondition(() => mockHost!.messages.length >= 1, 15_000, "/bots reply");
    assert.match(mockHost.messages[0].text, /t3code.*online/);

    await mockHost.dispatchUserInput({
      conversationId: convId,
      senderId: "phone-user-1",
      rawLine: `/use ${repoDir}`,
    });
    await waitForCondition(() => mockHost!.messages.length >= 2, 10_000, "/use reply");

    const beforePipeline = mockHost.messages.length;
    await mockHost.dispatchUserInput({
      conversationId: convId,
      senderId: "phone-user-1",
      rawLine:
        "@chief Please run the full coder+reviewer pipeline: add multiply(a: int, b: int) -> int to calc.py, run python3 -c 'import calc; assert calc.multiply(3, 4) == 12', and have reviewer inspect and approve the worktree change.",
    });

    await waitForCondition(
      () =>
        mockHost!.messages
          .slice(beforePipeline)
          .some((m) => m.botId === "chief" && /协作结束|自动熔断/.test(m.text)),
      120_000,
      "chief pipeline completion",
    );

    const pipeMessages = mockHost.messages.slice(beforePipeline);
    const speakers = new Set(pipeMessages.map((m) => m.botId));
    assert.ok(speakers.has("chief"), "chief must speak");
    assert.ok(speakers.has("coder"), "coder must speak");
    assert.ok(speakers.has("reviewer"), "reviewer must speak");

    // Verify main repo stayed untouched while isolated worktree received multiply().
    assert.equal(runCmd("git", ["status", "--short"], repoDir), "", "main repo must remain clean");
    const wtList = runCmd("git", ["worktree", "list", "--porcelain"], repoDir);
    const wtPaths = wtList
      .split("\n")
      .filter((l) => l.startsWith("worktree "))
      .map((l) => l.slice("worktree ".length).trim())
      .filter((p) => !p.endsWith("sample-repo"));
    assert.ok(wtPaths.length >= 1, "isolated git worktree must have been created");
    const wtCalc = readFileSync(join(wtPaths[0], "calc.py"), "utf8");
    assert.match(wtCalc, /def multiply\(/, "worktree calc.py must contain multiply()");

    // Verify Echo Guard: outbound events sent to plugin must equal exactly our 3 user commands.
    assert.equal(mockHost.outboundEventsCount, 3, "zero echo loops allowed");

    console.log(
      `[e2e] PASS: speakers=${[...speakers].join(",")}, msgs=${pipeMessages.length}, worktree=${wtPaths[0]}`,
    );
  } finally {
    if (mockHost) await mockHost.close().catch(() => {});
    if (teamServer) await new Promise<void>((r) => teamServer!.close(() => r()));
    teamStore?.close();
    if (mcpServer) await new Promise<void>((r) => mcpServer!.close(() => r()));
    runnerService?.close();
    if (addedProject) {
      try {
        runCmd(t3Bin, ["project", "remove", "--force", repoDir]);
      } catch {
        // Best-effort cleanup of temp T3 project.
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
    console.log("[e2e] cleanup complete");
  }
}

main().catch((err) => {
  console.error("[e2e] FAILED:", err);
  process.exit(1);
});
