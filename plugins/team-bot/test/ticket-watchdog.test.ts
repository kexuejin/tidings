// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerClient } from "../src/mcp-client.ts";
import {
  TeamOrchestrator,
  type BotInboundEvent,
  type BotOutboundMessage,
  type BotSender,
  type TeamConfig,
} from "../src/orchestrator.ts";
import { TeamStateStore } from "../src/state-store.ts";
import { extractTicketPrefix, SlotScheduler } from "../src/ticket-queue.ts";
import {
  checkTicketsForWatchdog,
  classifyBootTickets,
  isTransientError,
  retryDelayMs,
} from "../src/watchdog.ts";

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, "..");
const chiefSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "chief-route.schema.json"), "utf8"),
) as Record<string, unknown>;
const reviewSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "review-verdict.schema.json"), "utf8"),
) as Record<string, unknown>;

class AnchoredRecordingSender implements BotSender {
  public messages: Array<BotOutboundMessage & { assignedMessageId: string }> = [];
  private seq = 1;

  async send(message: BotOutboundMessage): Promise<{ messageId: string }> {
    const messageId = `im-msg-${this.seq++}`;
    this.messages.push({ ...message, assignedMessageId: messageId });
    return { messageId };
  }
}

class AsyncControlledRunnerClient implements RunnerClient {
  private readonly servers: string[];
  public calls: Array<{ serverId: string; toolName: string; args: Record<string, unknown> }> = [];
  private seq = 1;
  private jobs = new Map<string, () => Promise<Record<string, unknown>> | Record<string, unknown>>();
  public turnHandler: (
    serverId: string,
    sessionId: string,
    args: Record<string, unknown>,
    jobId: string,
  ) => () => Promise<Record<string, unknown>> | Record<string, unknown> = () => () => ({
    status: "done",
    text: "ok",
  });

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
    if (toolName === "runner_list_targets") {
      return {
        healthy: true,
        detail: "ok",
        targets: [{ id: "default", label: "Default", provider: "codex", model: "gpt-5" }],
      };
    }
    if (toolName === "runner_open_session") {
      return { sessionId: `${serverId}_sess_${this.seq++}` };
    }
    if (toolName === "runner_start_turn") {
      const jobId = `${serverId}_job_${this.seq++}`;
      const poller = this.turnHandler(serverId, String(args.sessionId), args, jobId);
      this.jobs.set(jobId, poller);
      return { jobId, status: "running" };
    }
    if (toolName === "runner_poll_job") {
      const poller = this.jobs.get(String(args.jobId));
      return poller ? await poller() : { status: "failed", error: "missing job" };
    }
    if (toolName === "runner_cancel_job") {
      this.jobs.set(String(args.jobId), () => ({ status: "cancelled" }));
      return { cancelled: true, backendStopGuaranteed: true };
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
      coder: { displayName: "Coder", runner: "t3code", isolation: "none" },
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
    messageId: `u-msg-${Math.random().toString(36).slice(2, 8)}`,
    senderId: "phone-user-1",
    text: "hello",
    ts: Date.now(),
    ...overrides,
  };
}

test("watchdog pure rules: transient error classification, backoff delays, stall sweep & boot plan", () => {
  assert.equal(isTransientError(429), true);
  assert.equal(isTransientError(503), true);
  assert.equal(isTransientError("HTTP 502 Bad Gateway"), true);
  assert.equal(isTransientError({ code: "ECONNRESET", message: "socket hang up" }), true);
  assert.equal(isTransientError({ cause: { status: 408 } }), true);

  assert.equal(isTransientError(400), false);
  assert.equal(isTransientError(401), false);
  assert.equal(isTransientError({ name: "AbortError", message: "aborted" }), false);
  assert.equal(isTransientError({ status: 429, message: "429 insufficient_quota: billing limit reached" }), false);
  assert.equal(isTransientError("invalid_api_key"), false);

  assert.equal(retryDelayMs(0), 15_000);
  assert.equal(retryDelayMs(1), 30_000);
  assert.equal(retryDelayMs(2), 60_000);
  assert.equal(retryDelayMs(3), undefined);

  const t0 = 1_000_000;
  const min = 60_000;
  // Live job is ignored even if lastEventAt is old
  assert.deepEqual(
    checkTicketsForWatchdog(
      [
        {
          ticketId: "T-1",
          stage: "working",
          hasLiveJob: true,
          createdAt: t0,
          startedAt: t0,
          lastEventAt: t0,
          lastHumanAt: null,
          nudgedAt: null,
          stalledAt: null,
          endedAt: null,
        },
      ],
      { stallMinutes: 20 },
      t0 + 25 * min,
    ),
    [],
  );

  // Quiet >= 20m without live job -> nudge
  const nudged = checkTicketsForWatchdog(
    [
      {
        ticketId: "T-2",
        stage: "working",
        hasLiveJob: false,
        createdAt: t0,
        startedAt: t0,
        lastEventAt: t0,
        lastHumanAt: null,
        nudgedAt: null,
        stalledAt: null,
        endedAt: null,
      },
    ],
    { stallMinutes: 20 },
    t0 + 21 * min,
  );
  assert.deepEqual(nudged, [{ kind: "nudge", ticketId: "T-2", quietMinutes: 21 }]);

  // Already nudged, still quiet >= 20m -> stall
  const stalled = checkTicketsForWatchdog(
    [
      {
        ticketId: "T-2",
        stage: "working",
        hasLiveJob: false,
        createdAt: t0,
        startedAt: t0,
        lastEventAt: t0,
        lastHumanAt: null,
        nudgedAt: t0 + 21 * min,
        stalledAt: null,
        endedAt: null,
      },
    ],
    { stallMinutes: 20 },
    t0 + 42 * min,
  );
  assert.deepEqual(stalled, [{ kind: "stall", ticketId: "T-2", quietMinutes: 21 }]);

  // Boot recovery classification
  const boot = classifyBootTickets([
    { ticketId: "T-1", stage: "queued", endedAt: null },
    { ticketId: "T-2", stage: "working", endedAt: null },
    { ticketId: "T-3", stage: "question", endedAt: null },
    { ticketId: "T-4", stage: "done", endedAt: t0 },
  ]);
  assert.deepEqual(boot, { requeueIds: ["T-1"], interruptedIds: ["T-2"] });
});

test("SlotScheduler enforces concurrency cap and reserves +1 human follow-up slot", async () => {
  const scheduler = new SlotScheduler({ maxConcurrent: 2 });
  const releases = new Map<string, () => void>();
  const started: string[] = [];
  let currentActive = 0;
  let maxNormalObserved = 0;

  const makeGate = (id: string, trackNormal = true) => () =>
    new Promise<void>((res) => {
      started.push(id);
      if (trackNormal) {
        currentActive += 1;
        maxNormalObserved = Math.max(maxNormalObserved, currentActive);
      }
      releases.set(id, () => {
        if (trackNormal) currentActive -= 1;
        res();
      });
    });

  // Schedule 3 normal tasks: only 2 start, 3rd stays queued.
  const p1 = scheduler.schedule("T-1", makeGate("T-1"), "normal");
  const p2 = scheduler.schedule("T-2", makeGate("T-2"), "normal");
  const p3 = scheduler.schedule("T-3", makeGate("T-3"), "normal");
  assert.deepEqual(started, ["T-1", "T-2"]);
  assert.equal(scheduler.getStats().queuedNormal, 1);

  // Schedule a human follow-up while all normal slots are full: MUST start immediately via +1 human slot!
  const pHuman = scheduler.schedule("T-H", makeGate("T-H", false), "human");
  assert.deepEqual(started, ["T-1", "T-2", "T-H"]);
  assert.equal(scheduler.getStats().activeHuman, 1);

  // Cancel queued T-3 before it ever runs
  assert.equal(scheduler.cancelQueued("T-3"), 1);

  releases.get("T-H")!();
  releases.get("T-1")!();
  releases.get("T-2")!();
  await Promise.all([p1, p2, p3, pHuman]);
  await scheduler.waitForIdle();

  assert.equal(maxNormalObserved, 2);
  assert.deepEqual(started, ["T-1", "T-2", "T-H"]);
  assert.equal(scheduler.isIdle(), true);

  assert.deepEqual(extractTicketPrefix("#T-12: 请补充单测"), { ticketId: "T-12", rest: "请补充单测" });
  assert.deepEqual(extractTicketPrefix("t-3 继续"), { ticketId: "T-3", rest: "继续" });
  assert.equal(extractTicketPrefix("普通消息 T-3 在中间"), null);
});

test("P0 non-blocking Router dispatches concurrent isolated tickets and supports /stop T-N per ticket", async () => {
  const runners = new AsyncControlledRunnerClient(["fast-llm", "t3code"]);
  const sender = new AnchoredRecordingSender();
  const store = new TeamStateStore(":memory:");

  const gates = new Map<string, { release: (val: Record<string, unknown>) => void }>();
  const coderSessions: string[] = [];

  runners.turnHandler = (serverId, sessionId, args) => {
    if (serverId === "fast-llm") {
      const prompt = String(args.prompt ?? "");
      if (prompt.includes("Completed Step Ledger (0 entries)")) {
        return () => ({
          status: "done",
          text: "dispatching",
          structuredOutput: {
            action: "dispatch",
            target_role: "coder",
            reply: "收到，马上安排后台处理。",
            task_prompt: prompt.includes("User request:\n请做需求A") ? "完成需求A" : "完成需求B",
          },
        });
      }
      return () => ({
        status: "done",
        text: "done",
        structuredOutput: { action: "finish", reply: "已完成" },
      });
    }

    // Slow coder worker gated manually so we can prove handleEvent returns BEFORE worker finishes!
    coderSessions.push(sessionId);
    let result: Record<string, unknown> | null = null;
    const key = String(args.prompt ?? "").includes("需求A") ? "A" : "B";
    gates.set(key, {
      release: (val) => {
        result = val;
      },
    });
    return () => result ?? { status: "running" };
  };

  const orch = new TeamOrchestrator({
    config: makeConfig(),
    baseDir,
    runners,
    store,
    sender,
    chiefSchema,
    reviewSchema,
    asyncDispatch: true,
    maxConcurrentTickets: 4,
  });

  const waitUntil = async (pred: () => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 2000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
      await new Promise((r) => setImmediate(r));
    }
  };

  // Send 需求A -> handleEvent must return immediately with #T-1 ack while coder is still running!
  await orch.handleEvent(msgEvent({ botId: "chief", text: "请做需求A" }));
  assert.equal(sender.messages.length, 1);
  assert.match(sender.messages[0].text, /#T-1/);
  await waitUntil(() => gates.has("A"), "Ticket T-1 worker started");

  // Send 需求B while T-1 is still running -> handleEvent returns immediately with #T-2!
  await orch.handleEvent(msgEvent({ botId: "chief", text: "请做需求B" }));
  assert.equal(sender.messages.length, 2);
  assert.match(sender.messages[1].text, /#T-2/);
  await waitUntil(() => gates.has("B"), "Ticket T-2 worker started");

  // Both concurrent tickets for the SAME role must have distinct isolated sessions!
  assert.equal(coderSessions.length, 2);
  assert.notEqual(coderSessions[0], coderSessions[1]);

  // Targeted /stop T-1 must stop ONLY T-1 while leaving T-2 alive!
  await orch.handleEvent(msgEvent({ type: "command", command: "stop", args: ["T-1"] }));
  assert.equal(store.getTicket("T-1")?.stage, "stopped");
  assert.equal(store.getTicket("T-2")?.stage, "working");

  // Release T-2 -> finishes cleanly to done
  gates.get("B")!.release({ status: "done", text: "需求B实现完成" });
  await orch.waitForIdle();

  assert.equal(store.getTicket("T-2")?.stage, "done");
  assert.ok(sender.messages.some((m) => m.botId === "coder" && m.text.includes("#T-2") && m.text.includes("需求B实现完成")));
  store.close();
});

test("P1 reply-to-message anchor and #T-N prefix route follow-ups directly to Ticket worker without waking Leader", async () => {
  const runners = new AsyncControlledRunnerClient(["fast-llm", "t3code"]);
  const sender = new AnchoredRecordingSender();
  const store = new TeamStateStore(":memory:");

  let leaderCalls = 0;
  const coderPrompts: Array<{ sessionId: string; prompt: string }> = [];

  runners.turnHandler = (serverId, sessionId, args) => {
    if (serverId === "fast-llm") {
      leaderCalls += 1;
      return () => ({
        status: "done",
        text: "dispatch",
        structuredOutput: {
          action: "dispatch",
          target_role: "coder",
          reply: "已派给研发处理。",
          task_prompt: "实现登录验证码",
        },
      });
    }
    const prompt = String(args.prompt ?? "");
    coderPrompts.push({ sessionId, prompt });
    if (coderPrompts.length === 1) {
      return () => ({ status: "waiting_human", text: "", question: "验证码要 4 位还是 6 位？" });
    }
    return () => ({ status: "done", text: `已按要求处理（第 ${coderPrompts.length} 轮）` });
  };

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

  await orch.handleEvent(msgEvent({ botId: "chief", text: "给登录页加个验证码" }));
  await orch.waitForIdle();

  assert.equal(leaderCalls, 1);
  assert.equal(store.getTicket("T-1")?.stage, "question");

  // Find the anchored question message emitted by coder
  const questionMsg = sender.messages.find((m) => m.botId === "coder" && m.text.includes("4 位还是 6 位"))!;
  assert.ok(questionMsg);
  assert.equal(store.findAnchorByMessageId(questionMsg.assignedMessageId)?.ticketId, "T-1");

  // 1) User quotes that message (even mentioning @chief!): MUST bypass Leader and hit T-1's exact coder session!
  await orch.handleEvent(
    msgEvent({
      botId: "chief",
      replyToMessageId: questionMsg.assignedMessageId,
      text: "用 6 位数字验证码",
    }),
  );
  await orch.waitForIdle();

  assert.equal(leaderCalls, 1, "Leader must NOT be woken for quoted ticket follow-up");
  assert.equal(coderPrompts.length, 2);
  assert.equal(coderPrompts[0].sessionId, coderPrompts[1].sessionId, "Follow-up must reuse Ticket T-1 isolated session");
  assert.match(coderPrompts[1].prompt, /6 位数字验证码/);
  assert.equal(store.getTicket("T-1")?.stage, "done");

  // 2) User sends explicit "#T-1 ..." without replyToMessageId -> also bypasses Leader & reuses T-1 session!
  await orch.handleEvent(msgEvent({ botId: "chief", text: "#T-1 顺便加上 60 秒倒计时" }));
  await orch.waitForIdle();

  assert.equal(leaderCalls, 1, "Leader must NOT be woken for #T-1 prefix follow-up");
  assert.equal(coderPrompts.length, 3);
  assert.equal(coderPrompts[0].sessionId, coderPrompts[2].sessionId);
  assert.match(coderPrompts[2].prompt, /60 秒倒计时/);
  store.close();
});

test("P2 Watchdog: transient backoff retry succeeds, quota error does not retry, stall sweep & startup recovery work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-wd-"));
  const dbPath = join(dir, "team.sqlite");
  try {
    const runners = new AsyncControlledRunnerClient(["fast-llm", "t3code"]);
    const sender = new AnchoredRecordingSender();
    const store1 = new TeamStateStore(dbPath);

    let coderAttempts = 0;
    let mode: "transient_then_ok" | "quota_fail" | "ok" = "transient_then_ok";
    runners.turnHandler = (serverId) => {
      if (serverId === "t3code") {
        coderAttempts += 1;
        if (mode === "transient_then_ok" && coderAttempts <= 2) {
          return () => ({ status: "failed", error: "HTTP 503 Service Unavailable" });
        }
        if (mode === "quota_fail") {
          return () => ({ status: "failed", error: "HTTP 429 insufficient_quota" });
        }
        return () => ({ status: "done", text: "重试后成功完成" });
      }
      return () => ({ status: "done", text: "ok" });
    };

    const orch1 = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      runners,
      store: store1,
      sender,
      chiefSchema,
      reviewSchema,
      asyncDispatch: false,
      watchdog: { retryDelaysMs: [5, 10, 15], stallMinutes: 20 },
    });

    // 1) Transient 503 twice -> auto retries and succeeds on attempt 3!
    await orch1.handleEvent(msgEvent({ botId: "coder", text: "跑个容易抖动的任务" }));
    assert.equal(coderAttempts, 3);
    assert.equal(store1.getTicket("T-1")?.stage, "done");
    assert.equal(store1.getTicket("T-1")?.retries, 2);

    // 2) Quota 429 error -> MUST NOT retry (fails immediately on 1 attempt)
    mode = "quota_fail";
    coderAttempts = 0;
    await orch1.handleEvent(msgEvent({ botId: "coder", text: "欠费场景" }));
    assert.equal(coderAttempts, 1);
    assert.equal(store1.getTicket("T-2")?.stage, "failed");
    assert.equal(store1.getTicket("T-2")?.retries, 0);

    // 3) Stall sweep: create a simulated stuck working ticket -> nudge then stall
    const stuckRunId = "run-stuck-1";
    store1.createTaskRun({
      runId: stuckRunId,
      conversationId: "group:dev",
      title: "卡住的任务",
      prompt: "卡住测试",
      roleId: "coder",
      lane: "developing",
      maxHops: 1,
    });
    const stuckTk = store1.createTicket({
      runId: stuckRunId,
      conversationId: "group:dev",
      requesterBotId: "chief",
      workerBotId: "coder",
      title: "卡住的任务",
      prompt: "卡住测试",
      stage: "working",
    });
    const baseTime = stuckTk.lastEventAt;
    const pass1 = await orch1.runWatchdogSweep(baseTime + 21 * 60_000);
    assert.equal(pass1.length, 1);
    assert.equal(pass1[0].kind, "nudge");
    assert.equal(store1.getTicket(stuckTk.ticketId)?.stage, "working");

    const pass2 = await orch1.runWatchdogSweep(baseTime + 42 * 60_000);
    assert.equal(pass2.length, 1);
    assert.equal(pass2[0].kind, "stall");
    assert.equal(store1.getTicket(stuckTk.ticketId)?.stage, "stalled");
    assert.equal(store1.getTaskRun(stuckRunId)?.verdict, "STALLED");

    // 4) Simulate process crash with 1 queued + 1 working ticket on disk, then boot new orchestrator
    store1.createTaskRun({
      runId: "run-boot-q",
      conversationId: "group:dev",
      title: "重启前排队任务",
      prompt: "重启后应自动跑完",
      roleId: "coder",
      lane: "developing",
      maxHops: 1,
    });
    const bootQueued = store1.createTicket({
      runId: "run-boot-q",
      conversationId: "group:dev",
      requesterBotId: "chief",
      workerBotId: "coder",
      title: "重启前排队任务",
      prompt: "重启后应自动跑完",
      stage: "queued",
    });
    store1.createTaskRun({
      runId: "run-boot-w",
      conversationId: "group:dev",
      title: "重启前执行中任务",
      prompt: "重启时中断",
      roleId: "coder",
      lane: "developing",
      maxHops: 1,
    });
    const bootWorking = store1.createTicket({
      runId: "run-boot-w",
      conversationId: "group:dev",
      requesterBotId: "chief",
      workerBotId: "coder",
      title: "重启前执行中任务",
      prompt: "重启时中断",
      stage: "working",
    });
    store1.close();

    // Boot fresh orchestrator against the same SQLite DB
    mode = "ok";
    const store2 = new TeamStateStore(dbPath);
    const orch2 = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      runners,
      store: store2,
      sender,
      chiefSchema,
      reviewSchema,
      asyncDispatch: true,
    });
    const recovery = await orch2.recoverOnStartup();
    await orch2.waitForIdle();

    assert.deepEqual(recovery.requeued, [bootQueued.ticketId]);
    assert.deepEqual(recovery.interrupted, [bootWorking.ticketId]);
    assert.equal(store2.getTicket(bootQueued.ticketId)?.stage, "done");
    assert.equal(store2.getTicket(bootWorking.ticketId)?.stage, "stalled");
    assert.equal(store2.getTaskRun("run-boot-w")?.verdict, "INTERRUPTED");
    assert.ok(
      sender.messages.some((m) => m.text.includes(`#${bootWorking.ticketId}`) && m.text.includes("重启")),
    );
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
