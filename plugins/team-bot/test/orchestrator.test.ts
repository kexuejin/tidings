// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerClient } from "../src/mcp-client.ts";
import {
  chunkTextByBytes,
  TeamOrchestrator,
  type BotInboundEvent,
  type BotOutboundMessage,
  type BotSender,
  type TeamConfig,
} from "../src/orchestrator.ts";
import { TeamStateStore } from "../src/state-store.ts";
import { renderTeamWebConsoleHtml } from "../src/web-console.ts";

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, "..");
const chiefSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "chief-route.schema.json"), "utf8"),
) as Record<string, unknown>;
const reviewSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "review-verdict.schema.json"), "utf8"),
) as Record<string, unknown>;

class RecordingSender implements BotSender {
  public messages: BotOutboundMessage[] = [];
  async send(message: BotOutboundMessage): Promise<void> {
    this.messages.push(message);
  }
}

class FakeMultiRunnerClient implements RunnerClient {
  private readonly servers: string[];
  public offlineServers = new Set<string>();
  public calls: Array<{ serverId: string; toolName: string; args: Record<string, unknown> }> = [];
  private seq = 1;
  private jobs = new Map<string, Record<string, unknown>>();
  public turnHandler: (
    serverId: string,
    sessionId: string,
    args: Record<string, unknown>,
  ) => Record<string, unknown> = () => ({ status: "done", text: "ok" });

  constructor(servers: string[]) {
    this.servers = servers;
  }

  listServerIds(): string[] {
    return this.servers;
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.calls.push({ serverId, toolName, args });
    if (this.offlineServers.has(serverId)) {
      throw new Error(`connect ECONNREFUSED ${serverId}`);
    }
    if (toolName === "runner_list_targets") {
      return {
        healthy: true,
        detail: "ok",
        targets: [
          { id: "antigravity::gemini-4-neon", label: "★ Antigravity · Gemini 4 Neon", provider: "antigravity", model: "gemini-4-neon" },
        ],
      };
    }
    if (toolName === "runner_open_session") {
      return { sessionId: `${serverId}_sess_${this.seq++}` };
    }
    if (toolName === "runner_start_turn") {
      const jobId = `${serverId}_job_${this.seq++}`;
      const outcome = this.turnHandler(serverId, String(args.sessionId), args);
      this.jobs.set(jobId, outcome);
      return { jobId, status: "running" };
    }
    if (toolName === "runner_poll_job") {
      return this.jobs.get(String(args.jobId)) ?? { status: "failed", error: "missing job" };
    }
    if (toolName === "runner_cancel_job") {
      return { cancelled: true, backendStopGuaranteed: false };
    }
    throw new Error(`unexpected tool ${toolName}`);
  }
}

function makeConfig(overrides: Partial<TeamConfig> = {}): TeamConfig {
  return {
    maxHops: 4,
    pollIntervalMs: 5,
    turnTimeoutMs: 5000,
    coordinatorBotId: "chief",
    roles: {
      chief: { displayName: "Chief", runner: "fast-llm", isolation: "none" },
      coder: { displayName: "Coder", runner: "t3code", isolation: "worktree" },
      reviewer: { displayName: "Reviewer", runner: "t3code", isolation: "none" },
    },
    ...overrides,
  };
}

function msgEvent(overrides: Partial<BotInboundEvent>): BotInboundEvent {
  return {
    schemaVersion: 1,
    eventId: `evt-${Math.random().toString(36).slice(2, 8)}`,
    type: "message",
    botId: "chief",
    conversationId: "group:dev",
    messageId: "m1",
    senderId: "phone-user-1",
    text: "hello",
    ts: Date.now(),
    ...overrides,
  };
}

test("multi-runner coexistence & pipeline rework bounded by MAX_HOPS fuse", async () => {
  const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
  const sender = new RecordingSender();
  const store = new TeamStateStore(":memory:");

  let reviewCount = 0;
  runners.turnHandler = (serverId, _sessionId, args) => {
    if (serverId === "fast-llm") {
      return {
        status: "done",
        text: "Routing to coder+reviewer",
        structuredOutput: {
          action: "pipeline",
          reply: "已受理，开始开发与审查。",
          task_prompt: "Implement subtract()",
        },
      };
    }
    if (args.outputSchema) {
      reviewCount += 1;
      // Always REJECT to verify MAX_HOPS=4 strictly halts rework instead of looping forever.
      return {
        status: "done",
        text: "Rejected",
        structuredOutput: {
          verdict: "REJECT",
          summary: `Reject round ${reviewCount}`,
          issues: ["missing edge case"],
        },
      };
    }
    return {
      status: "done",
      text: "Updated calc.py",
      worktreePath: "/tmp/wt/demo",
      branch: "feat-demo",
    };
  };

  const orch = new TeamOrchestrator({
    config: makeConfig({ maxHops: 4 }),
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
  });

  await orch.handleEvent(msgEvent({ type: "command", command: "use", args: ["/repo/demo"] }));
  await orch.handleEvent(msgEvent({ botId: "chief", text: "Add subtract()" }));

  // Verify fast-llm handled chief while t3code handled coder & reviewer without conflict.
  const openServers = runners.calls
    .filter((c) => c.toolName === "runner_open_session")
    .map((c) => c.serverId);
  assert.deepEqual(openServers, ["fast-llm", "t3code", "t3code"]);

  // Verify MAX_HOPS=4 stopped after 2 coder turns + 2 reviewer turns and emitted fuse message.
  assert.equal(reviewCount, 2);
  const last = sender.messages.at(-1)!;
  assert.equal(last.botId, "chief");
  assert.match(last.text, /自动熔断/);
  store.close();
});

test("echo guard ignores bot-authored senderId", async () => {
  const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
  const sender = new RecordingSender();
  const store = new TeamStateStore(":memory:");
  const orch = new TeamOrchestrator({
    config: makeConfig(),
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
  });

  await orch.handleEvent(msgEvent({ senderId: "bot:desktop-1:coder", text: "@chief loop" }));
  assert.equal(sender.messages.length, 0);
  assert.equal(runners.calls.length, 0);
  store.close();
});

test("restart persistence & runner hot-swap with zero code changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-test-"));
  const dbPath = join(dir, "team.sqlite");
  try {
    const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
    const sender = new RecordingSender();
    const store1 = new TeamStateStore(dbPath);
    const orch1 = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      runners,
      store: store1,
      sender,
      chiefSchema,
      reviewSchema,
    });

    await orch1.handleEvent(msgEvent({ type: "command", command: "use", args: ["/repo/demo"] }));
    await orch1.handleEvent(msgEvent({ botId: "coder", text: "turn 1" }));
    store1.close();

    // Reopen after simulated restart: coder continues same session on t3code.
    const store2 = new TeamStateStore(dbPath);
    const orch2 = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      runners,
      store: store2,
      sender,
      chiefSchema,
      reviewSchema,
    });
    await orch2.handleEvent(msgEvent({ botId: "coder", text: "turn 2" }));
    const coderStarts = runners.calls.filter(
      (c) => c.serverId === "t3code" && c.toolName === "runner_start_turn",
    );
    assert.equal(coderStarts.length, 2);
    assert.equal(coderStarts[0].args.sessionId, coderStarts[1].args.sessionId);

    // Hot-swap coder in roles config from t3code -> fast-llm without touching code.
    const swappedConfig = makeConfig();
    swappedConfig.roles.coder.runner = "fast-llm";
    const orch3 = new TeamOrchestrator({
      config: swappedConfig,
      baseDir,
      runners,
      store: store2,
      sender,
      chiefSchema,
      reviewSchema,
    });
    await orch3.handleEvent(msgEvent({ botId: "coder", text: "turn 3 on new runner" }));
    const swappedStarts = runners.calls.filter(
      (c) => c.serverId === "fast-llm" && c.toolName === "runner_start_turn",
    );
    assert.equal(swappedStarts.length, 1);
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fault isolation: t3code offline does not break chief on fast-llm", async () => {
  const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
  runners.offlineServers.add("t3code");
  runners.turnHandler = (serverId) => {
    if (serverId === "fast-llm") {
      return {
        status: "done",
        text: "Chief still works",
        structuredOutput: { action: "direct_reply", reply: "Chief 在线，正常回复。" },
      };
    }
    throw new Error("should not reach");
  };

  const sender = new RecordingSender();
  const store = new TeamStateStore(":memory:");
  const orch = new TeamOrchestrator({
    config: makeConfig(),
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
  });

  await orch.handleEvent(msgEvent({ type: "command", command: "use", args: ["/repo/demo"] }));
  await orch.handleEvent(msgEvent({ botId: "chief", text: "are you alive?" }));
  assert.match(sender.messages.at(-1)!.text, /Chief 在线/);

  await orch.handleEvent(msgEvent({ botId: "coder", text: "edit code" }));
  assert.match(sender.messages.at(-1)!.text, /执行失败.*t3code/);
  store.close();
});

test("chunkTextByBytes respects UTF-8 byte budget without splitting multibyte chars", () => {
  const big = "你好世界".repeat(500); // 6000 UTF-8 bytes
  const chunks = chunkTextByBytes(big, 1000);
  assert.ok(chunks.length >= 6);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(c, "utf8") <= 1000);
  }
  assert.equal(chunks.join(""), big);
});

test("chatting works immediately in scratch mode without /use, and /use off unbinds cleanly", async () => {
  const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
  runners.turnHandler = (serverId) => {
    if (serverId === "fast-llm") {
      return {
        status: "done",
        text: "Direct answer",
        structuredOutput: { action: "direct_reply", reply: "不用绑目录，直接聊！" },
      };
    }
    return { status: "done", text: "coder scratch reply" };
  };
  const sender = new RecordingSender();
  const store = new TeamStateStore(":memory:");
  const orch = new TeamOrchestrator({
    config: makeConfig(),
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
  });

  // 1:1 DM to coder without calling /use first: opens scratch session with isolation=none.
  await orch.handleEvent(
    msgEvent({
      botId: "coder",
      conversationId: "bot:desktop-1:coder",
      text: "帮我解释一下 Raft 选主",
    }),
  );
  assert.equal(sender.messages.at(-1)!.text, "coder scratch reply");
  const coderOpen = runners.calls.find(
    (c) => c.serverId === "t3code" && c.toolName === "runner_open_session",
  )!;
  assert.equal(coderOpen.args.project, undefined);
  assert.deepEqual(coderOpen.args.isolation, { mode: "none" });

  // Chief chat without calling /use first: replies directly.
  await orch.handleEvent(msgEvent({ botId: "chief", conversationId: "bot:desktop-1:chief", text: "你好" }));
  assert.equal(sender.messages.at(-1)!.text, "不用绑目录，直接聊！");

  // Explicitly bind a directory only when needed, then unbind back to scratch mode.
  await orch.handleEvent(
    msgEvent({
      type: "command",
      command: "use",
      args: ["/repo/demo"],
      conversationId: "bot:desktop-1:coder",
    }),
  );
  assert.equal(store.getConversationSettings("bot:desktop-1:coder").projectPath, "/repo/demo");
  await orch.handleEvent(
    msgEvent({
      botId: "coder",
      conversationId: "bot:desktop-1:coder",
      text: "改下 repo 文件",
    }),
  );
  const boundOpen = runners.calls
    .filter((c) => c.serverId === "t3code" && c.toolName === "runner_open_session")
    .at(-1)!;
  assert.equal(boundOpen.args.project, "/repo/demo");
  assert.deepEqual(boundOpen.args.isolation, { mode: "worktree", baseRef: "main" });

  await orch.handleEvent(
    msgEvent({
      type: "command",
      command: "use",
      args: ["off"],
      conversationId: "bot:desktop-1:coder",
    }),
  );
  assert.equal(store.getConversationSettings("bot:desktop-1:coder").projectPath, null);
  assert.equal(store.listRoleSessions("bot:desktop-1:coder").length, 0);
  store.close();
});

test("A2UI board/settings pages and save_settings action persist role runner/model config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-ui-"));
  const rolesFile = join(dir, "roles.json");
  try {
    const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const cfg = makeConfig({ maxHops: 4 });
    const orch = new TeamOrchestrator({
      config: cfg,
      baseDir,
      rolesFilePath: rolesFile,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    const boardSurface = orch.getUiSurface("board");
    assert.ok(Array.isArray(boardSurface) && boardSurface.length === 3);

    const settingsSurface = await orch.getUiSurfaceAsync("settings");
    assert.ok(Array.isArray(settingsSurface) && settingsSurface.length === 3);
    assert.ok(JSON.stringify(settingsSurface).includes("antigravity::gemini-4-neon"));

    const saved = await orch.handleUiAction({
      surfaceId: "team-bot-settings",
      actionId: "save_settings",
      dataModel: {
        maxHops: "6",
        role_coder_runner: "fast-llm",
        role_coder_model: "antigravity::gemini-4-neon",
        role_coder_isolation: "none",
      },
    });
    assert.equal(saved.ok, true);
    assert.equal(cfg.maxHops, 6);
    assert.equal(cfg.roles.coder.runner, "fast-llm");
    assert.equal(cfg.roles.coder.provider, "antigravity");
    assert.equal(cfg.roles.coder.model, "gemini-4-neon");
    assert.equal(cfg.roles.coder.isolation, "none");

    const onDisk = JSON.parse(readFileSync(rolesFile, "utf8")) as TeamConfig;
    assert.equal(onDisk.maxHops, 6);
    assert.equal(onDisk.roles.coder.provider, "antigravity");
    assert.equal(onDisk.roles.coder.model, "gemini-4-neon");

    const snapshot = (await orch.getConsoleSnapshotAsync()) as {
      maxHops: number;
      runners: string[];
      roles: Array<{ roleId: string; model: string }>;
    };
    assert.equal(snapshot.maxHops, 6);
    assert.deepEqual(snapshot.runners, ["fast-llm", "t3code"]);
    assert.equal(snapshot.roles.find((r) => r.roleId === "coder")?.model, "gemini-4-neon");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kanban task_runs lifecycle, prompt/skill persistence, AGENTS.md injection, and A2UI 24 KiB budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-v2-"));
  const promptsFile = join(dir, "team-prompts.json");
  const repoDir = join(dir, "sample-repo");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, "AGENTS.md"), "# Repo Rules\nAlways run node --test before finishing.\n", "utf8");

  try {
    const runners = new FakeMultiRunnerClient(["t3code"]);
    const capturedPrompts: string[] = [];
    runners.turnHandler = (_serverId, _sessionId, args) => {
      capturedPrompts.push(String(args.prompt ?? ""));
      return { status: "done", text: "Implemented cleanly and tests passed." };
    };
    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const cfg = makeConfig({
      roles: {
        chief: { displayName: "Chief", runner: "", isolation: "none", skill: "skills/chief.md" },
        coder: { displayName: "Coder", runner: "", isolation: "worktree", skill: "skills/coder.md" },
        reviewer: { displayName: "Reviewer", runner: "", isolation: "none", skill: "skills/reviewer.md" },
      },
    });
    const orch = new TeamOrchestrator({
      config: cfg,
      baseDir,
      promptsFilePath: promptsFile,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // 1. Bind repo and verify Prompt/Custom Skill persistence + AGENTS.md injection
    await orch.handleEvent(msgEvent({ type: "command", command: "use", args: [repoDir] }));
    const addSkill = await orch.handleUiAction({
      surfaceId: "team-bot-prompts",
      actionId: "add_custom_skill",
      dataModel: {
        new_skill_name: "严禁动表结构",
        new_skill_content: "不要修改 SQLite schema 文件。",
        new_skill_role: "coder",
      },
    });
    assert.equal(addSkill.ok, true);

    const savePrompts = await orch.handleUiAction({
      surfaceId: "team-bot-prompts",
      actionId: "save_prompts",
      dataModel: {
        autoReadRepoAgentsMd: true,
        prompt_coder: "Custom Coder System Prompt",
      },
    });
    assert.equal(savePrompts.ok, true);

    // 2. Create backlog task from Kanban and dispatch it to @coder
    const created = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: "create_task",
      dataModel: {
        new_task_title: "补齐导出单测",
        new_task_prompt: "给 markdown 导出函数加 3 个边界测试",
        new_task_role: "coder",
        new_task_conversation: "group:dev",
      },
    });
    assert.equal(created.ok, true);
    const backlogTasks = store.listTaskRuns(10);
    assert.equal(backlogTasks.length, 1);
    assert.equal(backlogTasks[0].lane, "backlog");

    const dispatched = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: `dispatch_task:${backlogTasks[0].runId}`,
      dataModel: {},
    });
    assert.equal(dispatched.ok, true);

    // Wait briefly for background kanban dispatch to finish against FakeMultiRunnerClient
    for (let i = 0; i < 40; i++) {
      if (store.getTaskRun(backlogTasks[0].runId)?.lane === "done") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const doneTask = store.getTaskRun(backlogTasks[0].runId)!;
    assert.equal(doneTask.lane, "done");
    assert.equal(doneTask.verdict, "DONE");
    assert.ok(doneTask.timeline.length >= 3);

    // Verify custom prompt, custom skill, and AGENTS.md were injected into @coder prompt
    assert.ok(capturedPrompts.some((p) => p.includes("Custom Coder System Prompt")));
    assert.ok(capturedPrompts.some((p) => p.includes("严禁动表结构")));
    assert.ok(capturedPrompts.some((p) => p.includes("Always run node --test before finishing.")));

    // 3. Verify 2-level cascaded agent -> model save_settings
    const savedCascade = await orch.handleUiAction({
      surfaceId: "team-bot-settings",
      actionId: "save_settings",
      dataModel: {
        maxHops: "4",
        role_coder_agent: "t3code::antigravity",
        role_coder_model: "antigravity::gemini-4-neon",
      },
    });
    assert.equal(savedCascade.ok, true);
    assert.equal(cfg.roles.coder.runner, "t3code");
    assert.equal(cfg.roles.coder.provider, "antigravity");
    assert.equal(cfg.roles.coder.model, "gemini-4-neon");

    // 4. Verify all 4 A2UI pages stay strictly under Tenon's 24 KiB wire budget
    for (const page of ["board", "projects", "prompts", "settings"] as const) {
      const surface = await orch.getUiSurfaceAsync(page);
      const bytes = Buffer.byteLength(JSON.stringify(surface), "utf8");
      assert.ok(bytes < 24_576, `A2UI page '${page}' exceeded 24 KiB (${bytes} B)`);
    }

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("first-class projects with aliases, multi-project session isolation, and human review-to-merge gate", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "teambot-proj-"));
  const repoA = join(dir, "repo-alpha");
  const repoB = join(dir, "repo-beta");
  const projectsFile = join(dir, "team-projects.json");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });

  try {
    // Initialize a real Git repo for repoA with a feature branch to test real Diff + Merge!
    execFileSync("git", ["init", "-b", "main"], { cwd: repoA });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoA });
    execFileSync("git", ["config", "user.email", "test@local"], { cwd: repoA });
    writeFileSync(join(repoA, "hello.txt"), "v1\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoA });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoA });
    execFileSync("git", ["checkout", "-b", "feat/demo-change"], { cwd: repoA });
    writeFileSync(join(repoA, "hello.txt"), "v1\nv2\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoA });
    execFileSync("git", ["commit", "-m", "add v2"], { cwd: repoA });
    execFileSync("git", ["checkout", "main"], { cwd: repoA });

    const runners = new FakeMultiRunnerClient(["t3code"]);
    runners.turnHandler = (_serverId, _sessionId, args) => {
      const prompt = String(args.prompt ?? "");
      if (args.outputSchema && prompt.includes("Available specialist roles")) {
        return {
          status: "done",
          text: "Routing to alpha",
          structuredOutput: {
            action: "pipeline",
            project: "alpha",
            reply: "已识别项目 Alpha，启动开发与审查。",
            task_prompt: "Add v2 line",
          },
        };
      }
      if (args.outputSchema) {
        return {
          status: "done",
          text: "PASS",
          structuredOutput: {
            verdict: "PASS",
            summary: "Diff looks clean and minimal.",
            issues: [],
          },
        };
      }
      return {
        status: "done",
        text: "Updated hello.txt on feat/demo-change",
        worktreePath: repoA,
        branch: "feat/demo-change",
      };
    };

    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig({
        roles: {
          chief: { displayName: "统筹路由", runner: "t3code", isolation: "none", skill: "skills/chief.md" },
          coder: { displayName: "开发实现", runner: "t3code", isolation: "worktree", skill: "skills/coder.md" },
          reviewer: { displayName: "独立审查", runner: "t3code", isolation: "none", skill: "skills/reviewer.md" },
        },
      }),
      baseDir,
      projectsFilePath: projectsFile,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // 1. Register two projects with Chinese aliases (no conversation /use binding!)
    const addA = await orch.handleUiAction({
      surfaceId: "team-bot-projects",
      actionId: "add_project",
      dataModel: {
        new_project_path: repoA,
        new_project_name: "Alpha",
        new_project_aliases: "阿尔法, alpha",
        new_project_branch: "main",
      },
    });
    assert.equal(addA.ok, true);
    const addB = await orch.handleUiAction({
      surfaceId: "team-bot-projects",
      actionId: "add_project",
      dataModel: {
        new_project_path: repoB,
        new_project_name: "Beta",
        new_project_aliases: "贝塔",
        new_project_branch: "main",
      },
    });
    assert.equal(addB.ok, true);

    // 2. Direct @coder with #alias in SAME conversation opens isolated per-project sessions
    await orch.handleEvent(msgEvent({ botId: "coder", conversationId: "group:multi", text: "#阿尔法 检查状态" }));
    await orch.handleEvent(msgEvent({ botId: "coder", conversationId: "group:multi", text: "#贝塔 检查状态" }));
    const coderOpens = runners.calls.filter((c) => c.toolName === "runner_open_session");
    assert.equal(coderOpens.length, 2);
    assert.equal(coderOpens[0].args.project, repoA);
    assert.equal(coderOpens[1].args.project, repoB);

    // 3. Natural language to @chief without /use -> resolves Alpha, runs coder+reviewer, stops at READY_TO_MERGE with real diff
    await orch.handleEvent(msgEvent({ botId: "chief", conversationId: "group:multi", text: "帮我在 阿尔法 里加一行 v2" }));
    const readyTask = store.listTaskRuns(10).find((t) => t.verdict === "READY_TO_MERGE");
    assert.ok(readyTask, "expected task to stop in review lane with READY_TO_MERGE");
    assert.equal(readyTask.lane, "review");
    assert.equal(readyTask.projectName, "Alpha");
    assert.ok(readyTask.diffSummary?.includes("+v2"), `expected real git diff in task, got: ${readyTask.diffSummary}`);

    // 4. Human clicks merge_task -> real git merge into main -> lane becomes done / MERGED
    const merged = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: `merge_task:${readyTask.runId}`,
      dataModel: {},
    });
    assert.equal(merged.ok, true, merged.notice);
    const afterMerge = store.getTaskRun(readyTask.runId)!;
    assert.equal(afterMerge.lane, "done");
    assert.equal(afterMerge.verdict, "MERGED");
    assert.equal(readFileSync(join(repoA, "hello.txt"), "utf8"), "v1\nv2\n");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("zero-role cold start, @guide chat team proposal confirmation, dynamic bot sync, avatars, and multi-team routing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tenon-team-studio-"));
  const rosterFile = join(dir, "team-roster.json");
  const avatarsDir = join(dir, "avatars");
  try {
    const runners = new FakeMultiRunnerClient(["t3code"]);
    const syncedSnapshots: Array<Array<{ botId: string; displayName: string; avatar: number; avatarFilePath?: string | null }>> = [];
    const sender = new RecordingSender();
    (sender as unknown as { syncBots: (bots: Array<{ botId: string; displayName: string; avatar: number; avatarFilePath?: string | null }>) => Promise<void> }).syncBots =
      async (bots) => {
        syncedSnapshots.push(bots);
      };

    runners.turnHandler = (_serverId, _sessionId, args) => {
      const prompt = String(args.prompt ?? "");
      if (args.outputSchema && prompt.includes("Mode: Built-in Onboarding Guide")) {
        return {
          status: "done",
          text: "Proposing product team",
          structuredOutput: {
            action: "propose_team",
            reply: "为你设计了「产品创新队」，请确认上线：",
            proposed_team: {
              team_id: "product-lab",
              name: "产品创新队",
              description: "负责产品策划与体验设计",
              avatar: 128,
              workflow_mode: "leader_auto",
              leader: {
                role_id: "pm",
                display_name: "产品负责人",
                title: "产品 Leader",
                description: "统筹需求并协调调研与设计",
                avatar: 128,
                base_prompt: "你是产品负责人 @pm。",
              },
              members: [
                {
                  role_id: "researcher",
                  display_name: "用户研究员",
                  title: "用户洞察",
                  description: "整理竞品与用户痛点",
                  avatar: 196,
                  isolation: "none",
                  base_prompt: "你是研究员 @researcher。",
                },
                {
                  role_id: "designer",
                  display_name: "交互设计师",
                  title: "体验方案",
                  description: "输出信息架构与交互方案",
                  avatar: 83,
                  isolation: "none",
                  base_prompt: "你是设计师 @designer。",
                },
              ],
              pipeline_order: ["researcher", "designer"],
            },
          },
        };
      }
      if (args.outputSchema && prompt.includes('Current Team: "产品创新队"')) {
        return {
          status: "done",
          text: "Dispatching pipeline",
          structuredOutput: {
            action: "pipeline",
            project: null,
            pipeline_roles: ["researcher", "designer"],
            reply: "已安排调研与交互设计接力完成。",
            task_prompt: "设计一个简洁的智能体团队引导页",
          },
        };
      }
      return { status: "done", text: `Stage output for: ${prompt.slice(0, 40)}` };
    };

    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig({ coordinatorBotId: "guide", roles: {} }),
      baseDir,
      rosterFilePath: rosterFile,
      avatarsDir,
      startEmptyIfMissing: true,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // 1. Cold start has 0 custom roles and renders zero-role onboarding board under 24 KiB
    assert.equal(orch.getRosterStore().isZeroRoleMode(), true);
    const emptyBoard = orch.getUiSurface("board");
    assert.ok(JSON.stringify(emptyBoard).includes("零角色引导"));
    assert.ok(Buffer.byteLength(JSON.stringify(emptyBoard), "utf8") < 24 * 1024);

    // 2. Chat with @guide -> emits proposal confirmation card (not yet live until user confirms)
    await orch.handleEvent(msgEvent({ botId: "guide", conversationId: "bot:h:guide", text: "帮我建一个产品创新团队" }));
    assert.equal(orch.getRosterStore().isZeroRoleMode(), true);
    const pending = orch.getRosterStore().listPendingProposals();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].kind, "team");
    const propMsg = sender.messages.find((m) => Array.isArray(m.a2ui) && JSON.stringify(m.a2ui).includes("confirm_proposal:"));
    assert.ok(propMsg, "expected A2UI confirmation card in chat");

    // 3. User clicks confirm_proposal -> team & roles created and synced to host with avatars
    await orch.handleEvent({
      schemaVersion: 1,
      eventId: "cb-confirm-1",
      type: "callback",
      botId: "guide",
      conversationId: "bot:h:guide",
      messageId: "m-cb-1",
      senderId: "human-1",
      surfaceId: pending[0].surfaceId,
      actionId: `confirm_proposal:${pending[0].proposalId}`,
      ts: Date.now(),
    });
    assert.equal(orch.getRosterStore().isZeroRoleMode(), false);
    assert.equal(orch.getRosterStore().listTeams().length, 1);
    const lastSync = syncedSnapshots[syncedSnapshots.length - 1];
    assert.ok(lastSync.some((b) => b.botId === "pm" && b.avatar === 128));
    assert.ok(lastSync.some((b) => b.botId === "designer" && b.avatar === 83));

    // 4. Upload custom PNG avatar bytes for @pm -> persisted & re-synced to host
    const tinyPng = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
    const updatedPm = await orch.uploadRoleAvatarBytes("pm", tinyPng);
    assert.ok(updatedPm.avatarFilePath?.endsWith("pm.png"));
    assert.ok(syncedSnapshots[syncedSnapshots.length - 1].some((b) => b.botId === "pm" && b.avatarFilePath === updatedPm.avatarFilePath));

    // 5. Chat with newly created Team Leader @pm -> dynamically executes researcher -> designer pipeline!
    await orch.handleEvent(msgEvent({ botId: "pm", conversationId: "group:product", text: "帮我设计引导页" }));
    assert.ok(sender.messages.some((m) => m.botId === "researcher"));
    assert.ok(sender.messages.some((m) => m.botId === "designer"));

    // 6. All 3 redesigned A2UI pages stay strictly below Tenon's 24 KiB frame limit
    for (const page of ["board", "studio", "projects"]) {
      const a2ui = orch.getUiSurface(page);
      const bytes = Buffer.byteLength(JSON.stringify(a2ui), "utf8");
      assert.ok(bytes < 24 * 1024, `A2UI page '${page}' exceeded 24 KiB: ${bytes} bytes`);
    }

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("autonomous closed-loop Supervisor: parallel_delegate, reviewGate rework without human pause, auto Git diff gate, and team group onboarding", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "tenon-sup-loop-"));
  const repoDir = join(dir, "repo-sup");
  mkdirSync(repoDir, { recursive: true });

  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@local"], { cwd: repoDir });
    writeFileSync(join(repoDir, "app.txt"), "base\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feat/sup-loop"], { cwd: repoDir });
    writeFileSync(join(repoDir, "app.txt"), "base\nautonomous-feature\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "add autonomous feature"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });

    const runners = new FakeMultiRunnerClient(["t3code"]);
    const sender = new RecordingSender();
    const createdGroups: Array<{ name: string; botIds: string[] }> = [];
    const seatedCalls: Array<{ groupId: string; botIds: string[] }> = [];
    sender.listGroups = async () => [{ groupId: "g-existing", name: "产品研发大群", seatedBotIds: ["guide"] }];
    sender.createGroupWithBots = async (name, _desc, botIds) => {
      createdGroups.push({ name, botIds });
      return { groupId: "g-new-team", name, seatedBotIds: botIds };
    };
    sender.seatBotsInGroup = async (groupId, botIds) => {
      seatedCalls.push({ groupId, botIds });
      return { ok: true, count: botIds.length };
    };

    let leaderStepCalls = 0;
    let reviewerCalls = 0;
    const seenLeaderPrompts: string[] = [];
    runners.turnHandler = (_serverId, _sessionId, args) => {
      const prompt = String(args.prompt ?? "");
      // Leader Supervisor turns
      if (args.outputSchema && prompt.includes("RUNTIME AUTONOMOUS SUPERVISOR PROTOCOL")) {
        leaderStepCalls += 1;
        seenLeaderPrompts.push(prompt);
        if (leaderStepCalls === 1) {
          return {
            status: "done",
            text: "Step 1 parallel",
            structuredOutput: {
              action: "parallel_delegate",
              project: "sup-repo",
              assumption: "默认兼容桌面与移动端配色",
              reply: "先并行安排研发与调研摸底。",
              parallel_tasks: [
                { role: "researcher", task_prompt: "梳理竞品引导流程" },
                { role: "coder", task_prompt: "实现 autonomous-feature 并跑单测" },
              ],
            },
          };
        }
        if (leaderStepCalls === 2) {
          assert.ok(prompt.includes("researcher") && prompt.includes("coder"), "Leader must observe BOTH parallel worker outputs in Step Ledger");
          return {
            status: "done",
            text: "Step 2 review",
            structuredOutput: {
              action: "delegate",
              target_role: "reviewer",
              reply: "代码已完成，自动交由审查员检查。",
              task_prompt: "独立审查 feat/sup-loop 分支改动",
            },
          };
        }
        if (leaderStepCalls === 3) {
          assert.ok(prompt.includes("verdict=REJECT"), "Leader must observe REJECT verdict and autonomously dispatch rework");
          return {
            status: "done",
            text: "Step 3 rework",
            structuredOutput: {
              action: "delegate",
              target_role: "coder",
              reply: "审查发现 1 项遗漏，自动退回开发修复。",
              task_prompt: "补齐边界单测并复跑测试",
            },
          };
        }
        if (leaderStepCalls === 4) {
          return {
            status: "done",
            text: "Step 4 re-review",
            structuredOutput: {
              action: "delegate",
              target_role: "reviewer",
              reply: "修复完成，重新审查。",
              task_prompt: "复核修复后的改动",
            },
          };
        }
        assert.ok(prompt.includes("verdict=PASS"), "Leader must observe PASS verdict before finish");
        return {
          status: "done",
          text: "All done",
          structuredOutput: {
            action: "finish",
            reply: "已完成竞品梳理、功能实现、内部返工修复与审查 PASS，准备合并。",
          },
        };
      }

      // Reviewer structured reviewGate turns
      if (args.outputSchema && prompt.includes("Review gate mode")) {
        reviewerCalls += 1;
        if (reviewerCalls === 1) {
          return {
            status: "done",
            text: "REJECT",
            structuredOutput: { verdict: "REJECT", summary: "缺少边界单测", issues: ["补齐空输入测试"] },
          };
        }
        return {
          status: "done",
          text: "PASS",
          structuredOutput: { verdict: "PASS", summary: "代码与单测全部通过", issues: [] },
        };
      }

      // Worker turns
      if (prompt.includes("梳理竞品")) {
        return { status: "done", text: "调研结论：3 步引导转化率最高。" };
      }
      return {
        status: "done",
        text: "已在 feat/sup-loop 完成实现与测试。",
        worktreePath: repoDir,
        branch: "feat/sup-loop",
      };
    };

    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig({ coordinatorBotId: "guide", roles: {} }),
      baseDir,
      rosterFilePath: join(dir, "team-roster.json"),
      projectsFilePath: join(dir, "team-projects.json"),
      startEmptyIfMissing: true,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // 1. Starter chip in zero-role mode produces an AI team draft directly
    const starterRes = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: "ai_starter_team:fullstack",
      dataModel: {},
    });
    assert.equal(starterRes.ok, true);
    const starterProp = orch.getRosterStore().listPendingProposals()[0];
    assert.ok(starterProp && starterProp.kind === "team");

    // 2. Confirming a proposal inside a group chat automatically seats all created roles into that group!
    await orch.handleEvent({
      schemaVersion: 1,
      eventId: "cb-auto-seat",
      type: "callback",
      botId: "guide",
      conversationId: "group:g-existing",
      messageId: "m-auto-seat",
      senderId: "human-1",
      surfaceId: "prop-starter",
      actionId: `confirm_proposal:${starterProp.proposalId}`,
      ts: Date.now(),
    });
    assert.equal(seatedCalls.length, 1);
    assert.equal(seatedCalls[0].groupId, "group:g-existing");
    assert.ok(seatedCalls[0].botIds.length >= 3);

    // 3. Build a custom 4-role autonomous team (lead + researcher + coder + reviewer) & test 1-click create team group
    const lead = orch.getRosterStore().upsertRole({ roleId: "sup-lead", displayName: "总控", title: "Leader", isLeader: true });
    orch.getRosterStore().upsertRole({ roleId: "researcher", displayName: "调研员", title: "调研" });
    orch.getRosterStore().upsertRole({ roleId: "coder", displayName: "开发", title: "开发", isolation: "worktree" });
    orch.getRosterStore().upsertRole({ roleId: "reviewer", displayName: "审查", title: "审查", reviewGate: true });
    const team = orch.getRosterStore().upsertTeam({
      teamId: "sup-squad",
      name: "自治研发战队",
      leaderRoleId: lead.roleId,
      memberRoleIds: ["researcher", "coder", "reviewer"],
      maxSteps: 8,
    });
    const grpRes = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: `create_team_group:${team.teamId}`,
      dataModel: {},
    });
    assert.equal(grpRes.ok, true, grpRes.notice);
    assert.equal(createdGroups.length, 1);
    assert.deepEqual(createdGroups[0].botIds, ["sup-lead", "researcher", "coder", "reviewer"]);

    // Register real git repo project
    orch.getProjectStore().addOrUpdateProject({ id: "sup-repo", name: "SupRepo", path: repoDir, baseBranch: "main" });

    // 4. Trigger closed-loop autonomous run: parallel -> review REJECT -> rework -> review PASS -> finish -> READY_TO_MERGE!
    await orch.handleEvent(msgEvent({ botId: "sup-lead", conversationId: "group:g-new-team", text: "#sup-repo 自动完成新功能" }));
    assert.equal(leaderStepCalls, 5);
    assert.equal(reviewerCalls, 2);
    const ready = store.listTaskRuns(10).find((t) => t.verdict === "READY_TO_MERGE");
    assert.ok(ready, "closed-loop Supervisor must auto-trigger READY_TO_MERGE when worktree branch has real git diff");
    assert.ok(ready.diffSummary?.includes("+autonomous-feature"));
    assert.ok(sender.messages.some((m) => m.text.includes("默认假设：默认兼容桌面与移动端配色")));

    // 5. Studio page with host groups stays under 24 KiB, AND all single-focus views (create / templates / edit) work & stay under 24 KiB
    const studioA2ui = await orch.getUiSurfaceAsync("studio");
    assert.ok(JSON.stringify(studioA2ui).includes("一键建团队专属群"));
    assert.ok(JSON.stringify(studioA2ui).includes("拉整队进该群"));
    assert.ok(Buffer.byteLength(JSON.stringify(studioA2ui), "utf8") < 24 * 1024);

    // 6. Test Orca-style single-focus create view + instant 1-step role creation + split-pane 14-item template gallery
    const openCreate = await orch.handleUiAction({ surfaceId: "team-bot-studio", actionId: "open_create_role" });
    assert.equal(openCreate.ok, true);
    assert.ok(Buffer.byteLength(JSON.stringify(openCreate.a2ui), "utf8") < 24 * 1024);

    const instantRole = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: "quick_create_instant",
      dataModel: {
        createKind: "role",
        quickAvatar: 66,
        quickName: "界面专家",
        quickBrief: "专注 Android Compose 体验减负与动画优化",
        quickModelKey: "t3code::antigravity::gemini-4-neon",
      },
    });
    assert.equal(instantRole.ok, true, instantRole.notice);
    const createdUiDev = orch.getRosterStore().listCustomRoles().find((r) => r.displayName === "界面专家");
    assert.ok(createdUiDev && createdUiDev.avatar === 66 && createdUiDev.model === "gemini-4-neon");

    const openTpls = await orch.handleUiAction({ surfaceId: "team-bot-studio", actionId: "open_templates" });
    assert.equal(openTpls.ok, true);
    assert.ok(JSON.stringify(openTpls.a2ui).includes("使用该团队模板并上线"));
    assert.ok(Buffer.byteLength(JSON.stringify(openTpls.a2ui), "utf8") < 24 * 1024);

    const applyRoleTpl = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: "apply_role_template:role-translator",
    });
    assert.equal(applyRoleTpl.ok, true, applyRoleTpl.notice);
    assert.ok(orch.getRosterStore().getRole("translator"));

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("automation audit-first loop: initial reviewer REJECT does not burn rework budget and isolates sessions per auto run", async () => {
  const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
  let leaderStep = 0;
  let reviewerStep = 0;
  let coderSessions: string[] = [];

  let runNumber = 1;
  runners.turnHandler = (serverId, sessionId, args) => {
    const prompt = String(args.prompt ?? "");
    if (serverId === "fast-llm" && args.outputSchema) {
      leaderStep += 1;
      if (runNumber === 2) {
        if (leaderStep === 1) {
          return {
            status: "done",
            text: "second run coder",
            structuredOutput: { action: "delegate", target_role: "coder", task_prompt: "第二轮修复", reply: "第二轮派 @coder" },
          };
        }
        return {
          status: "done",
          text: "second run finish",
          structuredOutput: { action: "finish", reply: "第二轮完成" },
        };
      }
      if (leaderStep === 1) {
        return {
          status: "done",
          text: "audit first",
          structuredOutput: { action: "delegate", target_role: "reviewer", task_prompt: "先只读排查项目缺陷", reply: "先派 @reviewer 排查" },
        };
      }
      if (leaderStep === 2) {
        return {
          status: "done",
          text: "fix issue",
          structuredOutput: { action: "delegate", target_role: "coder", task_prompt: "在 worktree 修复已确认问题", reply: "派 @coder 修复" },
        };
      }
      if (leaderStep === 3) {
        return {
          status: "done",
          text: "review fix",
          structuredOutput: { action: "delegate", target_role: "reviewer", task_prompt: "审查 @coder 的修复", reply: "派 @reviewer 复核" },
        };
      }
      if (leaderStep === 4) {
        return {
          status: "done",
          text: "rework fix",
          structuredOutput: { action: "delegate", target_role: "coder", task_prompt: "按审查意见返工修复", reply: "退回 @coder 返工" },
        };
      }
      if (leaderStep === 5) {
        return {
          status: "done",
          text: "re-review",
          structuredOutput: { action: "delegate", target_role: "reviewer", task_prompt: "二次复核修复结果", reply: "派 @reviewer 再次审查" },
        };
      }
      return {
        status: "done",
        text: "all passed",
        structuredOutput: { action: "finish", reply: "排查->修复->返工->复核全部 PASS，已汇总发群。" },
      };
    }
    if (prompt.includes("Review gate mode")) {
      reviewerStep += 1;
      if (reviewerStep === 1) {
        return {
          status: "done",
          text: "found real bug",
          structuredOutput: { verdict: "REJECT", summary: "确认存在空指针缺陷", issues: ["foo.kt:42 缺少空校验"] },
        };
      }
      if (reviewerStep === 2) {
        return {
          status: "done",
          text: "missing test",
          structuredOutput: { verdict: "REJECT", summary: "缺少边界单测", issues: ["补齐 null 输入单测"] },
        };
      }
      return {
        status: "done",
        text: "all good",
        branch: "main",
        structuredOutput: { verdict: "PASS", summary: "修复与单测均已通过审查", issues: [] },
      };
    }
    coderSessions.push(sessionId);
    return { status: "done", text: "coder fix done", branch: "t3/auto-fix", worktreePath: "/tmp/wt-auto" };
  };

  const sender = new RecordingSender();
  const store = new TeamStateStore(":memory:");
  const cfg = makeConfig({ maxHops: 4 });
  const orch = new TeamOrchestrator({
    config: cfg,
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
  });
  // Tight maxRework = 1: would prematurely abort if initial audit REJECT counted as rework!
  orch.getRosterStore().upsertTeam({
    teamId: "dev-delivery",
    name: "研发交付团队",
    leaderRoleId: "chief",
    memberRoleIds: ["coder", "reviewer"],
    maxSteps: 6,
    maxRework: 1,
  });

  await orch.handleEvent(
    msgEvent({
      eventId: "auto-rule1-1000",
      botId: "chief",
      conversationId: "group:e2e-dispatch",
      text: "定时排查并闭环修复",
    }),
  );

  assert.equal(leaderStep, 6);
  assert.equal(reviewerStep, 3);
  assert.equal(coderSessions.length, 2);
  // Within the same automation run, coder reuses its worktree session for rework!
  assert.equal(coderSessions[0], coderSessions[1]);
  const task = store.listTaskRuns(5)[0];
  assert.equal(task.verdict, "PASS");
  // Read-only reviewer running on "main" must NOT clobber coder's isolated worktree branch!
  assert.equal(task.branch, "t3/auto-fix");
  assert.equal(task.worktreePath, "/tmp/wt-auto");
  assert.ok(sender.messages.some((m) => m.text.includes("全部 PASS")));

  // A second scheduled run in the same group gets a fresh coder session (does not reuse stale run 1 session).
  runNumber = 2;
  leaderStep = 0;
  await orch.handleEvent(
    msgEvent({
      eventId: "auto-rule1-2000",
      botId: "chief",
      conversationId: "group:e2e-dispatch",
      text: "第二轮定时排查",
    }),
  );
  assert.ok(coderSessions.length >= 3);
  assert.notEqual(coderSessions[2], coderSessions[0]);
  store.close();
});

test("web console polish: valid JS, zero window.confirm, D10 palette, and edit role/team actions persist cleanly", async () => {
  const html = renderTeamWebConsoleHtml();
  // 1. No native browser confirm() (silently returns false in macOS WKWebView)
  assert.equal(/\bconfirm\s*\(/.test(html), false, "web-console must use custom in-page confirm dialog, never window.confirm()");
  // 2. Uses real r.activeJob instead of undefined r.busy, and aligns dark surface to Tenon D10 #232625
  assert.ok(html.includes("r.activeJob"));
  assert.equal(html.includes("r.busy"), false);
  assert.ok(html.includes("--card:#232625"));
  // 3. Verify embedded inline <script> parses cleanly as valid JavaScript
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2);
  for (const src of scripts) {
    assert.doesNotThrow(() => new Function(src));
  }

  // 4. Verify backend save_role_profile (isolation bool/string + clearAvatarImage + skills) & save_team (memberIds + maxRework + avatar)
  const dir = mkdtempSync(join(tmpdir(), "teambot-polish-"));
  try {
    const runners = new FakeMultiRunnerClient(["fast-llm", "t3code"]);
    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      rosterFilePath: join(dir, "roster.json"),
      avatarsDir: join(dir, "avatars"),
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // Upload a tiny PNG avatar then verify clearAvatarImage restores cartoon avatar
    const tinyPng = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex",
    );
    await orch.uploadRoleAvatarBytes("coder", tinyPng);
    assert.ok(orch.getRosterStore().getRole("coder")?.avatarFilePath);

    const roleSave = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: "save_role_profile:coder",
      dataModel: {
        roleDisplayName: "核心研发",
        roleIsolation: "none",
        roleReviewGate: false,
        roleAvatar: 45,
        clearAvatarImage: true,
        enabledSkills: ["minimal-diff", "run-tests"],
      },
    });
    assert.equal(roleSave.ok, true, roleSave.notice);
    const updatedCoder = orch.getRosterStore().getRole("coder")!;
    assert.equal(updatedCoder.displayName, "核心研发");
    assert.equal(updatedCoder.isolation, "none");
    assert.equal(updatedCoder.avatarFilePath, null);
    assert.deepEqual(updatedCoder.enabledSkills, ["minimal-diff", "run-tests"]);

    orch.getRosterStore().upsertTeam({
      teamId: "dev-delivery",
      name: "研发交付团队",
      leaderRoleId: "chief",
      memberRoleIds: ["coder"],
      maxSteps: 6,
      maxRework: 1,
    });
    const teamSave = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: "save_team:dev-delivery",
      dataModel: {
        editTeamName: "核心研发战队",
        editTeamDesc: "端到端闭环交付",
        editTeamAvatar: 26,
        editTeamLeaderId: "chief",
        editTeamMemberIds: ["coder", "reviewer"],
        editTeamMaxSteps: 10,
        editTeamMaxRework: 3,
      },
    });
    assert.equal(teamSave.ok, true, teamSave.notice);
    const updatedTeam = orch.getRosterStore().getTeam("dev-delivery")!;
    assert.equal(updatedTeam.name, "核心研发战队");
    assert.equal(updatedTeam.avatar, 26);
    assert.deepEqual(updatedTeam.memberRoleIds, ["coder", "reviewer"]);
    assert.equal(updatedTeam.maxSteps, 10);
    assert.equal(updatedTeam.maxRework, 3);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host sovereignty: @guide is 1:1 DM owner-only, non-owner blocked on proposals & /use, and bot-server enforces uiToken + Origin", async () => {
  const { createTeamBotServer } = await import("../src/bot-server.ts");
  const dir = mkdtempSync(join(tmpdir(), "tenon-team-sovereignty-"));
  try {
    const runners = new FakeMultiRunnerClient(["t3code"]);
    let turnCalls = 0;
    runners.turnHandler = () => {
      turnCalls += 1;
      return {
        status: "done",
        text: "proposing",
        structuredOutput: {
          action: "propose_role",
          reply: "为你设计了新角色",
          proposed_role: {
            role_id: "qa",
            display_name: "测试专家",
            title: "QA",
            description: "自动化测试",
            avatar: 20,
            isolation: "none",
            base_prompt: "你是 QA。",
          },
        },
      };
    };

    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig({ coordinatorBotId: "guide", roles: {} }),
      baseDir,
      rosterFilePath: join(dir, "roster.json"),
      startEmptyIfMissing: true,
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    // 1. @guide in group chat is blocked even for owner (1:1 DM only).
    await orch.handleEvent({
      ...msgEvent({ botId: "guide", conversationId: "group:eng", text: "帮我建一个 QA 角色" }),
      senderIsOwner: true,
      hostNodeId: "mac-studio-01",
    });
    assert.equal(turnCalls, 0);
    assert.ok(sender.messages.at(-1)?.text.includes("1:1 私聊"));

    // 2. @guide in 1:1 DM is blocked for non-owner (senderIsOwner: false).
    await orch.handleEvent({
      ...msgEvent({ botId: "guide", conversationId: "bot:mac-studio-01:guide", text: "帮我建一个 QA 角色" }),
      senderIsOwner: false,
      hostNodeId: "mac-studio-01",
    });
    assert.equal(turnCalls, 0);
    assert.ok(sender.messages.at(-1)?.text.includes("拥有者"));

    // 3. @guide in 1:1 DM as owner creates a pending proposal.
    await orch.handleEvent({
      ...msgEvent({ botId: "guide", conversationId: "bot:mac-studio-01:guide", text: "帮我建一个 QA 角色" }),
      senderIsOwner: true,
      hostNodeId: "mac-studio-01",
    });
    assert.equal(turnCalls, 1);
    const pending = orch.getRosterStore().listPendingProposals();
    assert.equal(pending.length, 1);

    // 4. Non-owner clicking confirm_proposal or dismiss_proposal is rejected and proposal stays pending.
    await orch.handleEvent({
      schemaVersion: 1,
      eventId: "cb-non-owner-confirm",
      type: "callback",
      botId: "guide",
      conversationId: "bot:mac-studio-01:guide",
      messageId: "m-cb-1",
      senderId: "teammate-bob",
      senderIsOwner: false,
      hostNodeId: "mac-studio-01",
      surfaceId: pending[0].surfaceId,
      actionId: `confirm_proposal:${pending[0].proposalId}`,
      ts: Date.now(),
    });
    assert.equal(orch.getRosterStore().listCustomRoles().length, 0);
    assert.equal(orch.getRosterStore().listPendingProposals().length, 1);

    // 5. Owner clicking confirm_proposal succeeds and stamps host tag.
    await orch.handleEvent({
      schemaVersion: 1,
      eventId: "cb-owner-confirm",
      type: "callback",
      botId: "guide",
      conversationId: "bot:mac-studio-01:guide",
      messageId: "m-cb-2",
      senderId: "owner-phone",
      senderIsOwner: true,
      hostNodeId: "mac-studio-01",
      surfaceId: pending[0].surfaceId,
      actionId: `confirm_proposal:${pending[0].proposalId}`,
      ts: Date.now(),
    });
    assert.equal(orch.getRosterStore().listCustomRoles().length, 1);
    assert.ok(sender.messages.at(-1)?.text.includes("mac-stud"));

    // 6. Non-owner /use workspace mutation is rejected.
    await orch.handleEvent({
      schemaVersion: 1,
      eventId: "cmd-non-owner-use",
      type: "command",
      botId: "guide",
      conversationId: "group:eng",
      messageId: "m-use-1",
      senderId: "teammate-bob",
      senderIsOwner: false,
      command: "use",
      args: ["/tmp/should-not-bind"],
      ts: Date.now(),
    });
    assert.equal(store.getConversationSettings("group:eng").projectPath, null);
    assert.ok(sender.messages.at(-1)?.text.includes("拥有者"));

    // 7. team-bot HTTP server enforces uiToken and loopback Origin.
    const server = createTeamBotServer(orch, { uiToken: "tui_team_secret_99" });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      assert.equal((await fetch(`${base}/healthz`)).status, 200);
      assert.equal((await fetch(`${base}/ui/api/state`)).status, 401);
      const htmlRes = await fetch(`${base}/ui?uiToken=tui_team_secret_99`);
      assert.equal(htmlRes.status, 200);
      const setCookie = htmlRes.headers.get("set-cookie") ?? "";
      assert.ok(setCookie.includes("tenon_ui_token=tui_team_secret_99"));
      assert.ok(setCookie.includes("HttpOnly"));
      const stateRes = await fetch(`${base}/ui/api/state`, {
        headers: { Cookie: "tenon_ui_token=tui_team_secret_99" },
      });
      assert.equal(stateRes.status, 200);
      const evilOrigin = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenon-UI-Token": "tui_team_secret_99",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ actionId: "refresh" }),
      });
      assert.equal(evilOrigin.status, 403);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }

    // 8. apply_role_template supports model override & returns createdRoleId for cross-device studio RPC.
    const { ROLE_TEMPLATES } = await import("../src/team-store.ts");
    const tplOut = await orch.handleUiAction({
      surfaceId: "team-bot-studio",
      actionId: `apply_role_template:${ROLE_TEMPLATES[0].templateId}`,
      dataModel: { quickModelKey: "agent-cli::codex::gpt-5.4" },
    });
    assert.equal(tplOut.ok, true, tplOut.notice);
    const createdId = (tplOut as { createdRoleId?: string }).createdRoleId;
    assert.ok(createdId, "expected createdRoleId from apply_role_template");
    const createdRole = orch.getRosterStore().getRole(createdId!);
    assert.equal(createdRole?.runner, "agent-cli");
    assert.equal(createdRole?.provider, "codex");
    assert.equal(createdRole?.model, "gpt-5.4");

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
