// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createMcpHttpServer } from "../src/mcp-http.ts";
import { RunnerService } from "../src/runner-service.ts";
import { discoverLocalT3Catalog, type RunningHandle, type T3CliExecutor, type T3ThreadDetails, type T3TurnInput, type T3TurnResult } from "../src/t3-cli.ts";

class FakeT3Executor implements T3CliExecutor {
  public healthy = true;
  public calls: T3TurnInput[] = [];
  public nextResult: (input: T3TurnInput) => Promise<T3TurnResult> = async (input) => ({
    exitCode: 0,
    signal: null,
    threadId: input.threadId ?? "mcp:thread-1",
    runId: "run:1",
    status: "completed",
    reply: `ok:${input.prompt}`,
    output: input.outputSchema ? { action: "dispatch", target_role: "coder" } : null,
    error: null,
    stderr: "",
  });
  public detailsByThread = new Map<string, T3ThreadDetails>([
    [
      "mcp:thread-1",
      {
        threadId: "mcp:thread-1",
        status: "completed",
        link: "https://app.t3.codes/threads/env/mcp%3Athread-1",
        worktreePath: "/tmp/wt/branch-1",
        branch: "branch-1",
        pendingRequestCount: 0,
        providerInstanceId: "fake",
        model: "fake-model",
      },
    ],
  ]);
  public cancelCalls = 0;

  async probeHealth(): Promise<{ healthy: boolean; detail: string }> {
    return { healthy: this.healthy, detail: this.healthy ? "ok" : "server down" };
  }

  runTurn(input: T3TurnInput): RunningHandle {
    this.calls.push(input);
    let resolveFn!: (res: T3TurnResult) => void;
    const promise = new Promise<T3TurnResult>((resolve) => {
      resolveFn = resolve;
    });
    void this.nextResult(input).then((r) => resolveFn(r));
    return {
      promise,
      cancel: () => {
        this.cancelCalls += 1;
        resolveFn({
          exitCode: null,
          signal: "SIGTERM",
          threadId: input.threadId ?? "mcp:thread-1",
          runId: null,
          status: null,
          reply: null,
          output: null,
          error: "cancelled",
          stderr: "",
        });
      },
    };
  }

  async showThread(threadId: string): Promise<T3ThreadDetails | null> {
    return this.detailsByThread.get(threadId) ?? null;
  }
}

async function waitForTerminal(service: RunnerService, jobId: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 50; i++) {
    const snap = service.pollJob({ jobId });
    if (snap.status !== "running") return snap;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`job ${jobId} did not settle`);
}

test("runner lifecycle: open -> start_turn (worktree + schema) -> follow-up preserves t3ThreadId", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3mcp-test-"));
  const dbPath = join(dir, "state.sqlite");
  try {
    const exec = new FakeT3Executor();
    const service = new RunnerService(exec, { dbPath });

    const opened = service.openSession({
      project: "/repo/demo",
      isolation: { mode: "worktree", baseRef: "main", branch: "feat-x" },
    });
    const sessionId = String(opened.sessionId);

    const started1 = service.startTurn({
      sessionId,
      prompt: "first turn",
      outputSchema: { type: "object" },
    });
    const done1 = await waitForTerminal(service, String(started1.jobId));
    assert.equal(done1.status, "done");
    assert.equal(done1.text, "ok:first turn");
    assert.deepEqual(done1.structuredOutput, { action: "dispatch", target_role: "coder" });
    assert.equal(done1.worktreePath, "/tmp/wt/branch-1");
    assert.equal(exec.calls[0].worktree, "main");
    assert.equal(exec.calls[0].branch, "feat-x");
    assert.equal(exec.calls[0].threadId, undefined);

    // Reopen service from SQLite to verify restart persistence of t3ThreadId.
    service.close();
    const reopened = new RunnerService(exec, { dbPath });
    const started2 = reopened.startTurn({ sessionId, prompt: "second turn" });
    const done2 = await waitForTerminal(reopened, String(started2.jobId));
    assert.equal(done2.status, "done");
    assert.equal(exec.calls[1].threadId, "mcp:thread-1");
    assert.equal(exec.calls[1].worktree, undefined);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scratch (no-project) mode works without binding a directory and disables worktree", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3mcp-scratch-"));
  const dbPath = join(dir, "state.sqlite");
  const fakeScratch = join(dir, "scratch");
  try {
    const exec = new FakeT3Executor();
    const service = new RunnerService(exec, { dbPath, scratchProject: fakeScratch });

    // Omit 'project' completely even if caller asks for worktree isolation.
    const opened = service.openSession({
      isolation: { mode: "worktree", baseRef: "main", branch: "ignored" },
      title: "casual chat",
    });
    const sessionId = String(opened.sessionId);
    const meta = opened.meta as Record<string, unknown>;
    assert.equal(meta.project, null);
    assert.equal(meta.scratch, true);
    assert.equal(meta.worktree, null);
    assert.equal(meta.branch, null);

    const started1 = service.startTurn({ sessionId, prompt: "hello without repo" });
    const done1 = await waitForTerminal(service, String(started1.jobId));
    assert.equal(done1.status, "done");
    assert.equal(exec.calls[0].project, fakeScratch);
    assert.equal(exec.calls[0].scratch, true);
    assert.equal(exec.calls[0].worktree, undefined);
    assert.equal(exec.calls[0].branch, undefined);

    // Reopen from SQLite and verify follow-up preserves scratch mode + t3ThreadId.
    service.close();
    const reopened = new RunnerService(exec, { dbPath, scratchProject: fakeScratch });
    const started2 = reopened.startTurn({ sessionId, prompt: "follow up" });
    const done2 = await waitForTerminal(reopened, String(started2.jobId));
    assert.equal(done2.status, "done");
    assert.equal(exec.calls[1].threadId, "mcp:thread-1");
    assert.equal(exec.calls[1].scratch, true);
    assert.equal(exec.calls[1].project, fakeScratch);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exit=2 maps honestly to waiting_human with externalRef link", async () => {
  const exec = new FakeT3Executor();
  exec.nextResult = async () => ({
    exitCode: 2,
    signal: null,
    threadId: "mcp:thread-1",
    runId: "run:2",
    status: "waiting",
    reply: null,
    output: null,
    error: null,
    stderr: "Thread mcp:thread-1 is waiting for an answer. Open it in T3 Code to respond.",
  });
  const service = new RunnerService(exec);
  const { sessionId } = service.openSession({ project: "/repo/demo" });
  const { jobId } = service.startTurn({ sessionId: String(sessionId), prompt: "ambiguous" });
  const snap = await waitForTerminal(service, String(jobId));
  assert.equal(snap.status, "waiting_human");
  assert.equal(snap.externalRef, "https://app.t3.codes/threads/env/mcp%3Athread-1");
  assert.match(String(snap.question), /waiting for an answer/);
  service.close();
});

test("cancel_job stops waiter and honestly reports backendStopGuaranteed=false", async () => {
  const exec = new FakeT3Executor();
  exec.nextResult = () => new Promise(() => {}); // Never settles unless cancelled.
  const service = new RunnerService(exec);
  const { sessionId } = service.openSession({ project: "/repo/demo" });
  const { jobId } = service.startTurn({ sessionId: String(sessionId), prompt: "slow job" });

  const cancelRes = service.cancelJob({ jobId: String(jobId) });
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.backendStopGuaranteed, false);
  assert.equal(exec.cancelCalls, 1);
  assert.equal(service.pollJob({ jobId: String(jobId) }).status, "cancelled");
  service.close();
});

test("MCP HTTP server enforces Bearer token auth and exposes 5 vendor-neutral tools", async () => {
  const exec = new FakeT3Executor();
  const service = new RunnerService(exec);
  const server = createMcpHttpServer(service, { token: "secret-123" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Reverse check: missing token is rejected with 401.
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(unauth.status, 401);

    // Authorized tools/list returns all 5 vendor-neutral runner_* tools (no vendor prefix).
    const listed = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-123",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal(listed.status, 200);
    const listBody = (await listed.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listBody.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "runner_cancel_job",
      "runner_list_targets",
      "runner_open_session",
      "runner_poll_job",
      "runner_start_turn",
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    service.close();
  }
});

test("t3code-mcp serves A2UI settings page, persists 0600 config, and probes T3 server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3mcp-ui-"));
  const cfgPath = join(dir, "t3code-mcp-config.json");
  const exec = new FakeT3Executor();
  const service = new RunnerService(exec, { configPath: cfgPath, scratchProject: join(dir, "scratch-a") });
  const server = createMcpHttpServer(service, { token: "tok" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const surfaceRes = await fetch(`http://127.0.0.1:${port}/ui/surface?page=settings`);
    assert.equal(surfaceRes.status, 200);
    const surface = (await surfaceRes.json()) as unknown[];
    assert.equal(surface.length, 3);

    const newScratch = join(dir, "scratch-b");
    const saveRes = await fetch(`http://127.0.0.1:${port}/ui/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionId: "save_settings",
        dataModel: { scratchProject: newScratch, defaultProject: "" },
      }),
    });
    assert.equal(saveRes.status, 200);
    const saved = (await saveRes.json()) as { ok: boolean; notice: string };
    assert.equal(saved.ok, true);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    assert.ok(readFileSync(cfgPath, "utf8").includes("scratch-b"));

    const probeRes = await fetch(`http://127.0.0.1:${port}/ui/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionId: "probe_t3" }),
    });
    assert.equal(probeRes.status, 200);
    const probed = (await probeRes.json()) as { ok: boolean; notice: string };
    assert.equal(probed.ok, true);
    assert.match(probed.notice, /online/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("discoverLocalT3Catalog reads enabled providers, excludes hiddenModels/disabled providers, and sorts favorites first", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3-catalog-"));
  try {
    mkdirSync(join(dir, "userdata"), { recursive: true });
    mkdirSync(join(dir, "caches"), { recursive: true });
    writeFileSync(
      join(dir, "userdata", "settings.json"),
      JSON.stringify({
        defaultModelSelection: { instanceId: "opencode", model: "m-visible" },
        favorites: [{ provider: "opencode", model: "m-fav" }],
        providerInstances: {
          opencode: { displayName: "OpenCode", enabled: true },
          disabledProv: { displayName: "Disabled", enabled: false },
        },
        providerModelPreferences: {
          opencode: { hiddenModels: ["m-hidden"], modelOrder: [] },
        },
      }),
    );
    writeFileSync(
      join(dir, "caches", "opencode.json"),
      JSON.stringify({
        instanceId: "opencode",
        displayName: "OpenCode",
        enabled: true,
        installed: true,
        status: "ready",
        models: [
          { slug: "m-hidden", name: "Hidden Model" },
          { slug: "m-visible", name: "Visible Model" },
          { slug: "m-fav", name: "Favorite Model" },
        ],
      }),
    );
    writeFileSync(
      join(dir, "caches", "disabledProv.json"),
      JSON.stringify({
        instanceId: "disabledProv",
        displayName: "Disabled",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "should-not-appear", name: "Nope" }],
      }),
    );

    const cat = discoverLocalT3Catalog(dir);
    assert.deepEqual(cat.defaultSelection, { provider: "opencode", model: "m-visible" });
    assert.equal(cat.providers.length, 1);
    assert.equal(cat.providers[0].instanceId, "opencode");
    assert.deepEqual(
      cat.providers[0].models.map((m) => m.slug),
      ["m-fav", "m-visible"],
    );
    assert.equal(cat.providers[0].models[0].favorite, true);

    // Absent T3 home returns empty catalog (never invents hardcoded fake models).
    const empty = discoverLocalT3Catalog(join(dir, "missing"));
    assert.equal(empty.providers.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
