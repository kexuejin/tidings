// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTeamBotServer, HttpBotSender } from "../src/bot-server.ts";
import type { RunnerClient } from "../src/mcp-client.ts";
import { TeamOrchestrator, type BotInboundEvent, type TeamConfig } from "../src/orchestrator.ts";
import { TeamStateStore } from "../src/state-store.ts";

const here = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(here, "..");
const chiefSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "chief-route.schema.json"), "utf8"),
) as Record<string, unknown>;
const reviewSchema = JSON.parse(
  readFileSync(join(baseDir, "schemas", "review-verdict.schema.json"), "utf8"),
) as Record<string, unknown>;

async function listenEphemeral(server: Server): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  let closed = false;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      server.closeAllConnections?.();
      return new Promise<void>((res) => server.close(() => res()));
    },
  };
}

test("Full P0-P4 Real-HTTP E2E: async Router, +1 human slot, reply anchor, transient retry, 3-tier memory, Need DAG auto-unblock, per-task Kanban stop & restart recovery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-full-e2e-"));
  const dbPath = join(dir, "team.sqlite");
  const memoryDir = join(dir, "memory");
  const uiToken = "e2e-ui-secret-token";
  const pluginToken = "e2e-plugin-token";

  // 1. Real loopback BotGateway stub returning authentic `{ messageId }` on POST /v1/bot/send
  let msgSeq = 1;
  const delivered: Array<{ messageId: string; botId: string; conversationId: string; text: string; replyToMessageId?: string | null }> = [];
  const gatewayServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (req.url === "/v1/bot/send" && req.method === "POST") {
        assert.equal(req.headers.authorization, `Bearer ${pluginToken}`);
        const parsed = JSON.parse(body) as { botId: string; conversationId: string; text: string; replyToMessageId?: string | null };
        const messageId = `im-live-${msgSeq++}`;
        delivered.push({ messageId, ...parsed });
        const payload = JSON.stringify({ ok: true, messageId, senderId: `bot:mac:${parsed.botId}`, duplicate: false });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
        res.end(payload);
        return;
      }
      if (req.url === "/v1/plugin/groups" && req.method === "GET") {
        const payload = JSON.stringify({ groups: [{ groupId: "dev", name: "研发群", seatedBotIds: ["chief", "coder"] }] });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
        res.end(payload);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  const gw = await listenEphemeral(gatewayServer);

  // Controlled multi-runner client tracking concurrency, transient retry, memory injection, and follow-up bypass
  let leaderCalls = 0;
  let seq = 1;
  let transientFailuresLeft = 1;
  const gates = new Map<string, (outcome: Record<string, unknown>) => void>();
  const coderCalls: Array<{ tag: string; sessionId: string; prompt: string }> = [];
  const jobs = new Map<string, () => Record<string, unknown>>();

  const runners: RunnerClient = {
    listServerIds: () => ["fast-llm", "t3code"],
    async callTool(serverId, toolName, args) {
      if (toolName === "runner_list_targets") {
        return {
          healthy: true,
          detail: "ok",
          targets: [{ id: "default", label: "Default", provider: "codex", model: "gpt-5" }],
        };
      }
      if (toolName === "runner_open_session") {
        return { sessionId: `${serverId}_s_${seq++}` };
      }
      if (toolName === "runner_start_turn") {
        const jobId = `${serverId}_j_${seq++}`;
        const prompt = String(args.prompt ?? "");
        const sessionId = String(args.sessionId ?? "");
        if (serverId === "fast-llm") {
          leaderCalls += 1;
          const userReq = prompt.split("User request:\n").at(-1) ?? prompt;
          jobs.set(jobId, () => ({
            status: "done",
            text: "dispatch",
            structuredOutput: {
              action: "dispatch",
              target_role: "coder",
              reply: `已受理「${userReq.slice(0, 12)}」`,
              task_prompt: userReq.trim(),
            },
          }));
          return { jobId, status: "running" };
        }

        const tag = prompt.includes("Follow-up from user")
          ? "human_followup"
          : prompt.includes("最终联调发布")
            ? "need_final"
            : prompt.includes("需求A")
              ? "task_a"
              : prompt.includes("需求B")
                ? "task_b"
                : prompt.includes("需求C")
                  ? "task_c"
                  : `other_${seq}`;
        coderCalls.push({ tag, sessionId, prompt });

        // Inject 1 transient 503 error on task_a's first attempt to verify Watchdog auto-retry!
        if (tag === "task_a" && transientFailuresLeft > 0) {
          transientFailuresLeft -= 1;
          jobs.set(jobId, () => ({ status: "failed", error: "HTTP 503 Service Unavailable" }));
          return { jobId, status: "running" };
        }

        if (tag === "human_followup" || tag === "need_final") {
          jobs.set(jobId, () => ({
            status: "done",
            text: `${tag} 完成！\n[MEMORY:team:lesson] 联调前先跑完整 E2E 校验`,
          }));
          return { jobId, status: "running" };
        }

        let resVal: Record<string, unknown> | null = null;
        gates.set(tag, (v) => {
          resVal = v;
        });
        jobs.set(jobId, () => resVal ?? { status: "running" });
        return { jobId, status: "running" };
      }
      if (toolName === "runner_poll_job") {
        const fn = jobs.get(String(args.jobId));
        return fn ? fn() : { status: "failed", error: "missing" };
      }
      if (toolName === "runner_cancel_job") {
        jobs.set(String(args.jobId), () => ({ status: "cancelled" }));
        return { cancelled: true };
      }
      throw new Error(`unexpected ${toolName}`);
    },
  };

  const config: TeamConfig = {
    maxHops: 4,
    pollIntervalMs: 5,
    turnTimeoutMs: 5000,
    coordinatorBotId: "chief",
    roles: {
      chief: { displayName: "Chief", runner: "fast-llm", isolation: "none" },
      coder: { displayName: "Coder", runner: "t3code", isolation: "none" },
    },
  };

  const store1 = new TeamStateStore(dbPath);
  let store1Closed = false;
  const sender1 = new HttpBotSender(gw.baseUrl, pluginToken);
  const orch1 = new TeamOrchestrator({
    config,
    baseDir,
    memoryDir,
    runners,
    store: store1,
    sender: sender1,
    chiefSchema,
    reviewSchema,
    asyncDispatch: true,
    maxConcurrentTickets: 2,
    watchdog: { retryDelaysMs: [10, 20], stallMinutes: 20 },
  });
  const botServer1 = createTeamBotServer(orch1, { uiToken });
  const srv1 = await listenEphemeral(botServer1);

  const waitUntil = async (pred: () => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  const postEvent = async (baseUrl: string, evt: Partial<BotInboundEvent>) => {
    const t0 = Date.now();
    const res = await fetch(`${baseUrl}/bot/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemaVersion: 1,
        eventId: `e2e-${Math.random().toString(36).slice(2, 8)}`,
        type: "message",
        botId: "chief",
        conversationId: "group:dev",
        messageId: `u-${Math.random().toString(36).slice(2, 8)}`,
        senderId: "owner-1",
        senderIsOwner: true,
        text: "hello",
        ts: Date.now(),
        ...evt,
      }),
    });
    assert.equal(res.status, 202);
    return Date.now() - t0;
  };

  try {
    // Step 1 (P3): Write team memory & verify secret rejection via real HTTP /bot/event
    await postEvent(srv1.baseUrl, { text: "/memory add team --pin 回答永远先给结论再给细节" });
    await waitUntil(() => delivered.some((m) => m.text.includes("已写入 `team` 记忆")), "team memory saved");
    await postEvent(srv1.baseUrl, { text: "/memory add bot sk-proj-1234567890abcdefghij123456" });
    await waitUntil(() => delivered.some((m) => m.text.includes("已拦截")), "secret blocked");

    // Step 1b (P1 prep): Create a quick ticket T-1 (N-1) that asks a question, so we can prove
    // quoting an idle/question ticket fires IMMEDIATELY on the +1 human slot even while 2/2 normal slots are full!
    // And quoting a currently-running ticket (T-2) queues serially without corrupting its stage!
    const qRunId = "run-q-seed";
    store1.createTaskRun({
      runId: qRunId,
      conversationId: "group:dev",
      title: "待确认问题工单",
      prompt: "先问用户细节",
      roleId: "coder",
      lane: "review",
      maxHops: 1,
    });
    const qTicket = store1.createTicket({
      runId: qRunId,
      conversationId: "group:dev",
      requesterBotId: "chief",
      workerBotId: "coder",
      title: "待确认问题工单",
      prompt: "先问用户细节",
      stage: "question",
    });
    store1.saveMessageAnchor({
      messageId: "im-q-anchor",
      conversationId: "group:dev",
      botId: "coder",
      ticketId: qTicket.ticketId,
      runId: qRunId,
    });

    // Step 2 (P0): Dispatch 需求A (T-2 / N-1) + 需求B (T-3 / N-2) + 需求C (T-4 / N-3) with maxConcurrent=2!
    const latA = await postEvent(srv1.baseUrl, { text: "实现需求A" });
    assert.ok(latA < 200, `HTTP /bot/event should return 202 immediately, took ${latA}ms`);
    await waitUntil(() => gates.has("task_a"), "task_a started after transient 503 auto-retry");
    assert.equal(store1.getTicket("T-2")?.retries, 1, "Watchdog should have auto-retried task_a once after 503");

    await postEvent(srv1.baseUrl, { text: "实现需求B" });
    await waitUntil(() => gates.has("task_b"), "task_b started concurrently");

    await postEvent(srv1.baseUrl, { text: "实现需求C" });
    await waitUntil(() => orch1.getSchedulerStats().queuedNormal === 1, "T-4 enqueued behind 2/2 slots");
    assert.ok(store1.getTicket("T-4"));
    assert.equal(gates.has("task_c"), false, "T-4 must stay queued while 2/2 normal slots are busy");
    assert.equal(orch1.getSchedulerStats().activeNormal, 2);
    assert.equal(orch1.getSchedulerStats().queuedNormal, 1);

    // Verify 3-tier memory was injected into task_a's worker prompt!
    const taskACall = coderCalls.find((c) => c.tag === "task_a")!;
    assert.match(taskACall.prompt, /回答永远先给结论再给细节/);

    // Step 3a (P1 +1 Human Slot): Quote idle/question ticket T-1 while 2/2 normal slots are FULL!
    // Must bypass Leader AND execute IMMEDIATELY via +1 reserved human slot ahead of queued T-4!
    const leaderCallsBeforeFollowUp = leaderCalls;
    await postEvent(srv1.baseUrl, {
      botId: "chief",
      replyToMessageId: "im-q-anchor",
      text: "确认用方案 B",
    });
    await waitUntil(() => delivered.some((m) => m.text.includes("human_followup 完成")), "human follow-up completed immediately via +1 slot");
    assert.equal(leaderCalls, leaderCallsBeforeFollowUp, "Quoted follow-up must bypass Leader completely");
    assert.equal(gates.has("task_c"), false, "Queued normal T-4 must still wait while T-2 & T-3 hold normal slots");

    // Step 3b (Per-ticket serialization): Quote currently-running T-2 -> must queue serially without clobbering T-2.stage!
    const t2Ack = delivered.find((m) => m.text.includes("#T-2"))!;
    assert.ok(t2Ack?.messageId);
    await postEvent(srv1.baseUrl, {
      botId: "chief",
      replyToMessageId: t2Ack.messageId,
      text: "补充一下：需求A 要兼容移动端",
    });
    await waitUntil(() => delivered.some((m) => m.text.includes("#T-2") && m.text.includes("当前步骤完成后立即优先处理")), "same-ticket follow-up queued cleanly");
    assert.equal(store1.getTicket("T-2")?.stage, "working", "Running ticket must stay working while follow-up waits serially");
    assert.equal(leaderCalls, leaderCallsBeforeFollowUp, "Same-ticket follow-up must also bypass Leader");

    // Step 4 (P4): File Need N-4 depending on N-1 + N-2 via real authenticated A2UI /ui/action!
    const uiRes = await fetch(`${srv1.baseUrl}/ui/action`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenon-UI-Token": uiToken,
      },
      body: JSON.stringify({
        surfaceId: "team-bot-board",
        actionId: "create_and_run_task",
        dataModel: {
          newTitle: "最终联调发布",
          newPrompt: "执行最终联调发布",
          newAfterNeeds: "N-1, N-2",
          new_task_role: "coder",
          new_task_conversation: "group:dev",
        },
      }),
    });
    assert.equal(uiRes.status, 200);
    const uiJson = (await uiRes.json()) as { ok: boolean; notice: string; a2ui: unknown[] };
    assert.equal(uiJson.ok, true);
    assert.match(uiJson.notice, /等待 #N-1, #N-2/);
    assert.ok(Buffer.byteLength(JSON.stringify(uiJson.a2ui), "utf8") <= 24 * 1024);

    // Step 5 (Per-task Kanban stop bugfix verification): Stop ONLY T-4 from board; T-2 & T-3 remain untouched!
    const t4RunId = store1.getTicket("T-4")!.runId;
    await fetch(`${srv1.baseUrl}/ui/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tenon-UI-Token": uiToken },
      body: JSON.stringify({ surfaceId: "team-bot-board", actionId: `stop_task:${t4RunId}` }),
    });
    assert.equal(store1.getTicket("T-4")?.stage, "stopped");
    assert.equal(store1.getTicket("T-3")?.stage, "working", "Stopping T-4 must NOT cancel sibling T-3");

    // Step 6 (P4 Auto-Unblock + P3 Reflection): Release T-2 and T-3 -> T-2's queued follow-up runs serially on same session, then N-4 auto-unlocks with predecessor summaries!
    gates.get("task_a")!({ status: "done", text: "需求A 交付完毕" });
    gates.get("task_b")!({ status: "done", text: "需求B 交付完毕" });
    await orch1.waitForIdle();

    const t2FollowUpCall = coderCalls.find((c) => c.tag === "human_followup" && c.prompt.includes("兼容移动端"))!;
    assert.ok(t2FollowUpCall, "T-2 queued follow-up should have executed right after task_a completed");
    assert.equal(t2FollowUpCall.sessionId, taskACall.sessionId, "T-2 follow-up must reuse T-2 isolated session");

    await waitUntil(() => delivered.some((m) => m.text.includes("need_final 完成")), "N-4 auto-unlocked and finished");
    const finalCall = coderCalls.find((c) => c.tag === "need_final")!;
    assert.match(finalCall.prompt, /Completed prerequisite needs/);
    assert.match(finalCall.prompt, /#N-1/);
    assert.match(finalCall.prompt, /#N-2/);

    // Verify P3 reflection captured the inline [MEMORY:team:lesson] automatically!
    assert.ok(
      orch1.getMemoryStore().listNotes("team", "global").some((n) => n.text.includes("联调前先跑完整 E2E 校验")),
    );

    // Verify real /ui/api/state includes scheduler, tickets, needs, memory & /ui HTML renders cleanly
    const stateRes = await fetch(`${srv1.baseUrl}/ui/api/state`, {
      headers: { "X-Tenon-UI-Token": uiToken },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = (await stateRes.json()) as Record<string, unknown>;
    assert.ok(stateJson.scheduler && stateJson.memory && Array.isArray(stateJson.needs) && Array.isArray(stateJson.tickets));

    // Step 7 (P2 Hard Restart Recovery): Persist 1 in-flight working ticket, kill server1, boot server2 on same DB!
    store1.createTaskRun({
      runId: "run-crash-1",
      conversationId: "group:dev",
      title: "崩溃前在途任务",
      prompt: "测试重启恢复",
      roleId: "coder",
      lane: "developing",
      maxHops: 1,
    });
    const crashTk = store1.createTicket({
      runId: "run-crash-1",
      conversationId: "group:dev",
      requesterBotId: "chief",
      workerBotId: "coder",
      title: "崩溃前在途任务",
      prompt: "测试重启恢复",
      stage: "working",
    });

    await srv1.close();
    store1.close();
    store1Closed = true;

    // Boot fresh instance on same SQLite + memory dir
    const store2 = new TeamStateStore(dbPath);
    try {
      const orch2 = new TeamOrchestrator({
        config,
        baseDir,
        memoryDir,
        runners,
        store: store2,
        sender: new HttpBotSender(gw.baseUrl, pluginToken),
        chiefSchema,
        reviewSchema,
        asyncDispatch: true,
      });
      const recovered = await orch2.recoverOnStartup();
      assert.deepEqual(recovered.interrupted, [crashTk.ticketId]);
      assert.equal(store2.getTicket(crashTk.ticketId)?.stage, "stalled");
      assert.ok(delivered.some((m) => m.text.includes(`#${crashTk.ticketId}`) && m.text.includes("重启")));
      // Memories persisted across restart!
      assert.ok(
        orch2.getMemoryStore().search("回答永远先给结论再给细节").notes.some((hit) => hit.scope === "team"),
      );
    } finally {
      store2.close();
    }
  } finally {
    for (const release of gates.values()) release({ status: "cancelled" });
    await orch1.waitForIdle().catch(() => {});
    await srv1.close();
    if (!store1Closed) store1.close();
    await gw.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
