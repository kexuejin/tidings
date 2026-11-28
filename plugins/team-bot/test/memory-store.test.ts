// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerClient } from "../src/mcp-client.ts";
import {
  extractInlineMemoryHints,
  looksSecret,
  MEMORY_CAPS,
  scrubSecrets,
  TeamMemoryStore,
} from "../src/memory-store.ts";
import {
  TeamOrchestrator,
  type BotInboundEvent,
  type BotOutboundMessage,
  type BotSender,
  type TeamConfig,
} from "../src/orchestrator.ts";
import { TeamStateStore } from "../src/state-store.ts";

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

class CapturingRunnerClient implements RunnerClient {
  public prompts: string[] = [];
  public nextReply = "任务已完成。";
  private seq = 1;
  private jobs = new Map<string, Record<string, unknown>>();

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
      this.prompts.push(prompt);
      const jobId = `${serverId}_j_${this.seq++}`;
      this.jobs.set(jobId, { status: "done", text: this.nextReply });
      return { jobId, status: "running" };
    }
    if (toolName === "runner_poll_job") {
      return this.jobs.get(String(args.jobId)) ?? { status: "failed", error: "missing" };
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

test("memory secret scrubbing blocks keys, tokens, JWTs, PEM blocks and passwords", () => {
  const secretSamples = [
    "OpenAI key is sk-proj-1234567890abcdefghij123456",
    "GitHub token ghp_abcdefghijklmnopqrstuvwxyz1234",
    "AWS key AKIAIOSFODNN7EXAMPLE",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmnop",
    "-----BEGIN RSA PRIVATE KEY-----",
    "db password=mySecretPassword123",
    "api_key: supersecretvalue999",
  ];
  for (const sample of secretSamples) {
    assert.equal(looksSecret(sample), true, `expected secret detection for: ${sample}`);
    assert.match(scrubSecrets(sample), /\[REDACTED\]/);
  }

  const safeSamples = [
    "提交前运行 ./gradlew :app:jvmTest",
    "用户偏好简洁中文结论 + 文件链接",
    "项目主干分支是 main，commit 29fd6dd9 已合入",
  ];
  for (const sample of safeSamples) {
    assert.equal(looksSecret(sample), false, `false positive on: ${sample}`);
  }
});

test("TeamMemoryStore persists 3 tiers with 0600 mode, TTL expiry, pinned protection, cap pruning & applyOps", () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-mem-"));
  try {
    const store1 = new TeamMemoryStore({ dir });
    const today = "2026-11-28";

    // Secret rejected
    const bad = store1.addNote("bot", "coder", { text: "token=ghp_abcdefghijklmnopqrstuvwxyz1234" });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.reason, "secret_detected");

    // Duplicate rejected
    const n1 = store1.addNote("bot", "coder", { text: "优先写纯函数方便单测", kind: "lesson", pinned: true });
    assert.equal(n1.ok, true);
    const dup = store1.addNote("bot", "coder", { text: "  优先写纯函数方便单测  " });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.reason, "duplicate");

    // Expired note hidden on read
    const exp = store1.addNote("team", "global", { text: "本周五封版", until: "2026-11-20" });
    assert.equal(exp.ok, true);
    const activeTeam = store1.addNote("team", "global", { text: "所有汇报先给结论", kind: "preference", until: "2026-12-31" });
    assert.equal(activeTeam.ok, true);
    assert.equal(store1.listNotes("team", "global", { today }).length, 1);

    // Pinned note survives automated remove & cap eviction in project tier (cap=60)
    const pinProj = store1.addNote("project", "proj-1", { text: "核心架构守卫：零 Compose 依赖", pinned: true });
    assert.equal(pinProj.ok, true);
    if (!pinProj.ok) throw new Error("unreachable");

    const delPinnedAuto = store1.removeNoteById(pinProj.note.id, { force: false });
    assert.equal(delPinnedAuto.ok, false);
    assert.equal(delPinnedAuto.reason, "pinned");

    for (let i = 0; i < MEMORY_CAPS.project + 10; i += 1) {
      store1.addNote("project", "proj-1", { text: `项目事实条目 #${i}`, now: 1000 + i });
    }
    const projList = store1.listNotes("project", "proj-1", { today });
    assert.equal(projList.length, MEMORY_CAPS.project);
    assert.ok(projList.some((n) => n.id === pinProj.note.id), "Pinned note must never be evicted by cap");

    // applyOps: merge + update + skip secret
    const a1 = store1.addNote("bot", "coder", { text: "规则A" });
    const a2 = store1.addNote("bot", "coder", { text: "规则B" });
    assert.ok(a1.ok && a2.ok);
    const applied = store1.applyOps("bot", "coder", [
      { op: "merge", ids: [a1.note.id, a2.note.id], text: "合并规则 A+B", kind: "procedure" },
      { op: "add", text: "api_key=sk-proj-1234567890abcdefghij123456" },
      { op: "remove", id: n1.ok ? n1.note.id : "" }, // pinned -> must NOT be removed
    ]);
    assert.equal(applied.merged, 1);
    assert.equal(applied.skippedSecrets, 1);
    assert.equal(applied.removed, 0);

    // Journal scrubs secrets and persists 0600
    const j = store1.appendJournal({
      botId: "coder",
      projectId: "proj-1",
      ticketId: "T-9",
      title: "修复鉴权",
      summary: "已修复，避免硬编码 sk-proj-1234567890abcdefghij123456",
      outcome: "DONE",
    });
    assert.doesNotMatch(j.summary, /sk-proj-/);
    assert.match(j.summary, /\[REDACTED\]/);

    const notesMode = statSync(join(dir, "memory-notes.json")).mode & 0o777;
    assert.equal(notesMode, 0o600);

    // Reload from disk and verify persistence + prompt rendering + search
    const store2 = new TeamMemoryStore({ dir });
    assert.ok(store2.listNotes("bot", "coder", { today }).some((n) => n.text === "合并规则 A+B"));
    assert.equal(store2.listJournal({ botId: "coder" }).length, 1);

    const promptBlock = store2.buildPromptMemorySection({
      botId: "coder",
      teamId: "global",
      projectId: "proj-1",
      projectName: "Tenon",
      today,
    });
    assert.match(promptBlock, /=== LONG-TERM MEMORY/);
    assert.match(promptBlock, /优先写纯函数方便单测/);
    assert.match(promptBlock, /所有汇报先给结论/);
    assert.match(promptBlock, /核心架构守卫：零 Compose 依赖/);
    assert.match(promptBlock, /#T-9 \[DONE\] 修复鉴权/);

    const hits = store2.search("Compose", { today });
    assert.equal(hits.notes.length, 1);
    assert.equal(hits.notes[0].scope, "project");

    // Inline reflection hint parser
    const hints = extractInlineMemoryHints(
      [
        "改动已完成。",
        "[MEMORY:project:procedure] 运行 ./gradlew :app:jvmTest",
        "[MEMORY:bot:lesson until=2026-12-31] 改完先看 git diff",
        "[MEMORY:team] api_key=sk-proj-1234567890abcdefghij123456",
      ].join("\n"),
    );
    assert.equal(hints.length, 2);
    assert.equal(hints[0].scope, "project");
    assert.equal(hints[0].kind, "procedure");
    assert.equal(hints[1].until, "2026-12-31");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Orchestrator P3: /memory commands (owner-only writes), prompt injection, and automatic post-task reflection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "teambot-p3-"));
  const repoDir = join(dir, "repo");
  try {
    const runners = new CapturingRunnerClient();
    const sender = new RecordingSender();
    const store = new TeamStateStore(":memory:");
    const orch = new TeamOrchestrator({
      config: makeConfig(),
      baseDir,
      memoryDir: join(dir, "memory"),
      projectsFilePath: join(dir, "projects.json"),
      runners,
      store,
      sender,
      chiefSchema,
      reviewSchema,
    });

    const proj = orch.getProjectStore().addOrUpdateProject({ path: repoDir, name: "DemoApp", source: "manual" });
    store.setProjectPath("group:dev", proj.path);

    // 1) Non-owner is blocked from writing memory, but allowed to read/list
    await orch.handleEvent(
      makeEvent({
        senderId: "guest-1",
        senderIsOwner: false,
        text: "/memory add team 陌生人试图注入记忆",
      }),
    );
    assert.match(sender.messages.at(-1)!.text, /仅当前宿主设备拥有者/);
    assert.equal(orch.getMemoryStore().listNotes("team", "global").length, 0);

    // 2) Owner adds team & project notes + secret blocked
    await orch.handleEvent(makeEvent({ text: "/memory add team --pin --kind preference 所有结论用简洁中文" }));
    assert.match(sender.messages.at(-1)!.text, /已写入 `team` 记忆/);
    await orch.handleEvent(makeEvent({ text: "/memory add project --kind procedure 先跑 npm test 再汇报" }));
    assert.match(sender.messages.at(-1)!.text, /已写入 `project` 记忆/);
    await orch.handleEvent(makeEvent({ text: "/memory add bot password=mySecretPassword123" }));
    assert.match(sender.messages.at(-1)!.text, /已拦截/);

    // 3) Run a worker task: verify memory is injected into prompt AND post-task inline reflection + journal are saved!
    runners.nextReply = [
      "已修完登录校验。",
      "[MEMORY:project:lesson] DemoApp 的 auth 模块需要同步更新 mock",
      "[MEMORY:bot] secret token=ghp_abcdefghijklmnopqrstuvwxyz1234",
    ].join("\n");
    await orch.handleEvent(makeEvent({ botId: "coder", text: "修一下登录校验" }));

    assert.equal(runners.prompts.length, 1);
    assert.match(runners.prompts[0], /=== LONG-TERM MEMORY/);
    assert.match(runners.prompts[0], /所有结论用简洁中文/);
    assert.match(runners.prompts[0], /先跑 npm test 再汇报/);

    // Post-task reflection captured safe project lesson, blocked secret hint, and wrote journal entry!
    const projNotes = orch.getMemoryStore().listNotes("project", proj.id);
    assert.ok(projNotes.some((n) => n.text.includes("DemoApp 的 auth 模块需要同步更新 mock")));
    assert.equal(orch.getMemoryStore().listNotes("bot", "coder").length, 0);
    assert.equal(orch.getMemoryStore().listJournal({ botId: "coder" }).length, 1);

    // 4) /memory list & /memory search work cleanly
    await orch.handleEvent(makeEvent({ text: "/memory search auth" }));
    assert.match(sender.messages.at(-1)!.text, /DemoApp 的 auth 模块/);

    const snap = orch.getConsoleSnapshot();
    const memSnap = snap.memory as Record<string, number>;
    assert.equal(memSnap.teamNotes, 1);
    assert.equal(memSnap.projectNotes, 2);
    assert.equal(memSnap.journalEntries, 1);

    // 5) Daily Memory Consolidation ("Dreaming") + Web Console UI actions (memory_add / pin / del / dream)
    // Add a note that was valid on 2026-11-20 (until 2026-11-27 -> expired on 2026-11-28)
    // plus a pair of redundant notes in the same bucket so Dream prunes 1 expired + merges 1 duplicate!
    orch.getMemoryStore().addNote("team", "global", { text: "上线前先跑回归" });
    orch.getMemoryStore().addNote("team", "global", { text: "上线前先跑回归并附上完整校验命令" });
    orch.getMemoryStore().addNote("bot", "chief", {
      text: "临时过期提醒",
      until: "2026-11-27",
      now: Date.parse("2026-11-20T00:00:00Z"),
    });
    const uiAddBad = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: "memory_add",
      dataModel: { memScope: "team", memScopeKey: "global", memText: "sk-proj-1234567890abcdefghij123456" },
    });
    assert.equal(uiAddBad.ok, false);
    assert.match(uiAddBad.notice, /已拦截/);

    const uiDream = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: "memory_dream",
    });
    assert.equal(uiDream.ok, true);
    assert.match(uiDream.notice, /清理过期 1 条/);
    assert.match(uiDream.notice, /合并重复 1 条/);
    assert.ok(orch.getMemoryStore().getLatestDigest(), "Daily digest should be persisted after dream");

    // Verify daily dream does not repeat on the same day unless forced, and digest injects into next prompt!
    const repeat = orch.getMemoryStore().consolidateDaily();
    assert.equal(repeat.ran, false);

    await orch.handleEvent(makeEvent({ botId: "coder", text: "验证日报注入" }));
    assert.match(runners.prompts.at(-1)!, /### Latest team digest/);

    // Verify Web Console memory_add + memory_pin + memory_del roundtrip
    const uiAddOk = await orch.handleUiAction({
      surfaceId: "team-bot-board",
      actionId: "memory_add",
      dataModel: { memScope: "bot", memScopeKey: "coder", memText: "Web 端手动写入记忆", memKind: "preference", memPinned: false },
    });
    assert.equal(uiAddOk.ok, true);
    const addedId = orch.getMemoryStore().listNotes("bot", "coder").find((n) => n.text === "Web 端手动写入记忆")!.id;
    const uiPin = await orch.handleUiAction({ surfaceId: "team-bot-board", actionId: `memory_pin:${addedId}` });
    assert.equal(uiPin.ok, true);
    assert.equal(orch.getMemoryStore().listNotes("bot", "coder").find((n) => n.id === addedId)?.pinned, true);
    const uiDel = await orch.handleUiAction({ surfaceId: "team-bot-board", actionId: `memory_del:${addedId}` });
    assert.equal(uiDel.ok, true);
    assert.equal(orch.getMemoryStore().listNotes("bot", "coder").some((n) => n.id === addedId), false);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
