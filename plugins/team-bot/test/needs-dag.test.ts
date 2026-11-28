// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerClient } from "../src/mcp-client.ts";
import {
  deriveNeedStatus,
  findReadyDependentNeeds,
  formatNeedCardKey,
  parseAfterRefs,
  wouldCreateNeedCycle,
  type NeedRecord,
} from "../src/needs.ts";
import {
  TeamOrchestrator,
  type BotInboundEvent,
  type BotOutboundMessage,
  type BotSender,
  type TeamConfig,
} from "../src/orchestrator.ts";
import { TeamStateStore, type TicketRecord } from "../src/state-store.ts";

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
  async send(message: BotOutboundMessage): Promise<{ messageId: string }> {
    this.messages.push(message);
    return { messageId: `m-${this.messages.length}` };
  }
}

class GatedRunnerClient implements RunnerClient {
  public prompts: Array<{ roleHint: string; prompt: string }> = [];
  private seq = 1;
  private jobs = new Map<string, () => Record<string, unknown>>();
  public gates = new Map<string, (res: Record<string, unknown>) => void>();
  public autoComplete = false;

  listServerIds(): string[] {
    return ["fast-llm", "t3code"];
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (toolName === "runner_list_targets") {
      return {
        healthy: true,
        detail: "ok",
        targets: [{ id: "default", label: "Default", provider: "codex", model: "gpt-5" }],
      };
    }
    if (toolName === "runner_open_session") {
      return { sessionId: `${serverId}_s_${this.seq++}` };
    }
    if (toolName === "runner_start_turn") {
      const prompt = String(args.prompt ?? "");
      const jobId = `${serverId}_j_${this.seq++}`;
      const tag = prompt.includes("联调发布")
        ? "deploy"
        : prompt.includes("后端接口")
          ? "api"
          : prompt.includes("前端页面")
            ? "ui"
            : `job_${this.seq}`;
      this.prompts.push({ roleHint: tag, prompt });

      if (this.autoComplete || tag === "deploy") {
        this.jobs.set(jobId, () => ({ status: "done", text: `${tag} 已完成` }));
      } else {
        let done: Record<string, unknown> | null = null;
        this.gates.set(tag, (val) => {
          done = val;
        });
        this.jobs.set(jobId, () => done ?? { status: "running" });
      }
      return { jobId, status: "running" };
    }
    if (toolName === "runner_poll_job") {
      const fn = this.jobs.get(String(args.jobId));
      return fn ? fn() : { status: "failed", error: "missing" };
    }
    if (toolName === "runner_cancel_job") {
      return { cancelled: true };
    }
    throw new Error(`unexpected tool ${toolName}`);
  }
}

function makeConfig(): TeamConfig {
  return {
    maxHops: 4,
    pollIntervalMs: 5,
    turnTimeoutMs: 5000,
    coordinatorBotId: "chief",
    roles: {
      chief: { displayName: "Chief", runner: "fast-llm", isolation: "none" },
      coder: { displayName: "Coder", runner: "t3code", isolation: "none" },
    },
  };
}

function makeEvent(overrides: Partial<BotInboundEvent>): BotInboundEvent {
  return {
    schemaVersion: 1,
    eventId: `evt-${Math.random().toString(36).slice(2, 8)}`,
    type: "message",
    botId: "coder",
    conversationId: "group:dev",
    messageId: `u-${Math.random().toString(36).slice(2, 8)}`,
    senderId: "owner-1",
    senderIsOwner: true,
    text: "hello",
    ts: Date.now(),
    ...overrides,
  };
}

function makeNeed(overrides: Partial<NeedRecord> & { needId: string }): NeedRecord {
  return {
    cardKey: overrides.needId,
    conversationId: "group:dev",
    title: overrides.needId,
    description: overrides.needId,
    teamId: null,
    projectId: null,
    projectName: null,
    projectPath: null,
    startWithRoleId: "coder",
    afterNeedIds: [],
    ticketIds: [],
    runIds: [],
    autoStart: true,
    closedOutcome: null,
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test("pure Need rules: card key formatting, cycle detection DAG, status derivation & ready finder", () => {
  assert.equal(formatNeedCardKey(3, "DemoApp"), "DEMOAP-3");
  assert.equal(formatNeedCardKey(3, null), "N-3");
  assert.deepEqual(parseAfterRefs("#N-1, n-2  DEMO-3, invalid"), ["N-1", "N-2", "DEMO-3"]);

  const n1 = makeNeed({ needId: "N-1", ticketIds: ["T-1"] });
  const n2 = makeNeed({ needId: "N-2", afterNeedIds: ["N-1"] });
  const n3 = makeNeed({ needId: "N-3", afterNeedIds: ["N-2"] });
  const map = new Map<string, NeedRecord>([
    ["N-1", n1],
    ["N-2", n2],
    ["N-3", n3],
  ]);

  // Self-loop and transitive cycle rejected; diamond DAG allowed
  assert.equal(wouldCreateNeedCycle(map, "N-1", ["N-1"]), true);
  assert.equal(wouldCreateNeedCycle(map, "N-1", ["N-3"]), true);
  assert.equal(wouldCreateNeedCycle(map, "N-4", ["N-1", "N-2", "N-3"]), false);

  const makeTicket = (id: string, stage: TicketRecord["stage"]): TicketRecord => ({
    ticketId: id,
    runId: `run-${id}`,
    conversationId: "group:dev",
    replyToMessageId: null,
    requesterBotId: "user",
    workerBotId: "coder",
    teamId: null,
    projectId: null,
    projectName: null,
    projectPath: null,
    baseBranch: "main",
    title: id,
    prompt: id,
    stage,
    reportTo: "direct",
    batchId: null,
    surfaceId: null,
    surfaceRev: 0,
    sessionScope: "group:dev",
    worktreePath: null,
    branch: null,
    externalRef: null,
    retries: 0,
    lastEventAt: 1,
    lastHumanAt: null,
    nudgedAt: null,
    stalledAt: null,
    summary: "",
    lastError: null,
    createdAt: 1,
    startedAt: 1,
    updatedAt: 1,
    endedAt: stage === "done" ? 2 : null,
  });

  // While T-1 is working, N-2 is blocked on N-1
  const tkWorking = new Map([["T-1", makeTicket("T-1", "working")]]);
  assert.equal(deriveNeedStatus(n1, tkWorking, map).status, "working");
  const d2Blocked = deriveNeedStatus(n2, tkWorking, map);
  assert.equal(d2Blocked.status, "blocked");
  assert.deepEqual(d2Blocked.waitingOnNeedIds, ["N-1"]);
  assert.deepEqual(findReadyDependentNeeds([n1, n2, n3], tkWorking), []);

  // Once T-1 finishes, N-2 becomes ready (N-3 still blocked on N-2)
  const tkDone = new Map([["T-1", makeTicket("T-1", "done")]]);
  assert.equal(deriveNeedStatus(n1, tkDone, map).status, "done");
  assert.equal(deriveNeedStatus(n2, tkDone, map).status, "todo");
  assert.equal(deriveNeedStatus(n3, tkDone, map).status, "blocked");
  assert.deepEqual(
    findReadyDependentNeeds([n1, n2, n3], tkDone).map((x) => x.needId),
    ["N-2"],
  );
});

test("P4 end-to-end: Need N-3 waits on N-1 + N-2 and auto-launches with predecessor context once both finish", async () => {
  const runners = new GatedRunnerClient();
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
    asyncDispatch: true,
  });

  const waitUntil = async (pred: () => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
      await new Promise((r) => setImmediate(r));
    }
  };

  // Start N-1 (后端接口) and N-2 (前端页面) concurrently
  await orch.handleEvent(makeEvent({ botId: "coder", text: "开发后端接口" }));
  await waitUntil(() => runners.gates.has("api"), "N-1 started");
  await orch.handleEvent(makeEvent({ botId: "coder", text: "开发前端页面" }));
  await waitUntil(() => runners.gates.has("ui"), "N-2 started");

  assert.ok(store.getNeed("N-1"));
  assert.ok(store.getNeed("N-2"));

  // File N-3 depending on BOTH N-1 and N-2
  await orch.handleEvent(makeEvent({ botId: "coder", text: "/need add --after N-1,N-2 --with @coder 联调发布上线" }));
  assert.match(sender.messages.at(-1)!.text, /blocked/);
  assert.equal(runners.prompts.some((p) => p.roleHint === "deploy"), false, "N-3 must NOT start while N-1 & N-2 are running");

  // Finish N-1 only -> N-3 must STILL wait on N-2!
  runners.gates.get("api")!({ status: "done", text: "后端 API v2 已就绪" });
  await waitUntil(() => store.getTicket("T-1")?.stage === "done", "T-1 done");
  assert.equal(runners.prompts.some((p) => p.roleHint === "deploy"), false, "N-3 must STILL wait on N-2");

  // Finish N-2 -> N-3 must AUTO-UNLOCK, receive predecessor summaries, and run to done!
  runners.gates.get("ui")!({ status: "done", text: "前端页面已接入" });
  await orch.waitForIdle();

  const deployPrompt = runners.prompts.find((p) => p.roleHint === "deploy");
  assert.ok(deployPrompt, "N-3 should have auto-launched after both N-1 and N-2 finished");
  assert.match(deployPrompt.prompt, /Completed prerequisite needs/);
  assert.match(deployPrompt.prompt, /#N-1/);
  assert.match(deployPrompt.prompt, /#N-2/);
  assert.ok(sender.messages.some((m) => m.text.includes("自动解锁并启动") && m.text.includes("#N-3")));

  const n3 = store.getNeed("N-3")!;
  assert.equal(n3.ticketIds.length, 1);
  assert.equal(store.getTicket(n3.ticketIds[0])?.stage, "done");
  store.close();
});

test("P4 end-to-end: A2UI board newAfterNeeds, cycle rejection, and /need done auto-unblock within 24 KiB budget", async () => {
  const runners = new GatedRunnerClient();
  runners.autoComplete = true;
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
    asyncDispatch: false,
  });

  // 1) Create N-1 as --todo via chat
  await orch.handleEvent(makeEvent({ botId: "coder", text: "/need add --todo --with @coder 准备基础环境" }));
  assert.match(sender.messages.at(-1)!.text, /已录入待办需求 `#N-1`/);

  // 2) Create N-2 via A2UI board composer with newAfterNeeds = "N-1"
  const uiRes = await orch.handleUiAction({
    surfaceId: "team-bot-board",
    actionId: "create_and_run_task",
    dataModel: {
      newTitle: "部署验证",
      newPrompt: "联调发布验证",
      newAfterNeeds: "N-1",
      new_task_role: "coder",
      new_task_conversation: "group:dev",
    },
  });
  assert.equal(uiRes.ok, true);
  assert.match(uiRes.notice, /等待 #N-1 完成后自动启动/);
  const boardBytes = Buffer.byteLength(JSON.stringify(uiRes.a2ui), "utf8");
  assert.ok(boardBytes <= 24 * 1024, `A2UI board exceeded 24 KiB budget: ${boardBytes} B`);
  assert.equal(runners.prompts.length, 0, "N-2 should remain blocked before N-1 completes");

  // 3) Attempting to make N-1 depend on N-2 must be rejected as a cycle!
  await orch.handleEvent(makeEvent({ botId: "coder", text: "/need after N-1 N-2" }));
  assert.match(sender.messages.at(-1)!.text, /循环/);

  // 4) Manually mark N-1 done -> N-2 immediately auto-starts and finishes!
  await orch.handleEvent(makeEvent({ botId: "coder", text: "/need done N-1" }));
  assert.equal(runners.prompts.length, 1);
  assert.match(runners.prompts[0].prompt, /联调发布验证/);

  const snap = orch.getConsoleSnapshot();
  const needs = snap.needs as Array<{ needId: string; derived: { status: string } }>;
  assert.equal(needs.find((n) => n.needId === "N-1")?.derived.status, "done");
  assert.equal(needs.find((n) => n.needId === "N-2")?.derived.status, "done");
  store.close();
});
