// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LlmConfigStore } from "../src/config-store.ts";
import { createLlmMcpServer } from "../src/http-server.ts";
import { LlmRunnerService } from "../src/llm-runner.ts";

function startFakeOpenAiServer(): Promise<{ server: Server; baseUrl: string; requests: Array<Record<string, unknown>> }> {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/v1/models" && req.method === "GET") {
      const body = JSON.stringify({ data: [{ id: "gpt-4.1-mini" }, { id: "qwen2.5:14b" }] });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
      return;
    }
    if (url === "/v1/chat/completions" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        requests.push({ auth: req.headers.authorization, body: parsed });
        const messages = (parsed.messages as Array<{ role: string; content: string }>) ?? [];
        const hasSchema = Boolean(parsed.response_format);
        const content = hasSchema
          ? JSON.stringify({ action: "direct_reply", reply: `structured:${messages.length}` })
          : `reply(count=${messages.length}):${messages.at(-1)?.content ?? ""}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/v1`, requests });
    });
  });
}

async function waitDone(service: LlmRunnerService, jobId: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 60; i++) {
    const snap = service.pollJob({ jobId });
    if (snap.status !== "running") return snap;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`job ${jobId} timed out`);
}

test("llm-api-mcp supports multi-turn SQLite history, structured output, and 0600 settings UI", async () => {
  const dir = mkdtempSync(join(tmpdir(), "llmapi-test-"));
  const dbPath = join(dir, "llm.sqlite");
  const cfgPath = join(dir, "config.json");
  const fake = await startFakeOpenAiServer();

  try {
    const store = new LlmConfigStore(cfgPath, {
      provider: "openai",
      baseUrl: fake.baseUrl,
      apiKey: "sk-initial-9999",
      model: "gpt-4.1-mini",
    });
    const service = new LlmRunnerService(store, dbPath);

    // 1. Settings A2UI surface masks API key and never echoes plaintext.
    const surfaceJson = JSON.stringify(service.getSettingsSurface());
    assert.ok(!surfaceJson.includes("sk-initial-9999"), "API key plaintext must never appear in UI surface");
    assert.ok(surfaceJson.includes("sk-...9999"));

    // 2. Save settings via UI action persists with 0600 and test_connection probes /models.
    const saved = await service.handleUiAction({
      actionId: "save_settings",
      dataModel: {
        provider: "custom",
        baseUrl: fake.baseUrl,
        model: "qwen2.5:14b",
        temperature: "0.3",
        apiKeyInput: "sk-updated-7777",
      },
    });
    assert.equal(saved.ok, true);
    const mode = statSync(cfgPath).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.ok(readFileSync(cfgPath, "utf8").includes("qwen2.5:14b"));

    const probed = await service.handleUiAction({ actionId: "test_connection" });
    assert.equal(probed.ok, true);
    assert.match(probed.notice, /2 models listed/);

    // 3. Open session without project (scratch) + multi-turn persistence + structured output.
    const opened = service.openSession({});
    const sessionId = String(opened.sessionId);
    const j1 = service.startTurn({ sessionId, prompt: "first question" });
    const d1 = await waitDone(service, String(j1.jobId));
    assert.equal(d1.status, "done");
    assert.match(String(d1.text), /reply\(count=1\):first question/);
    assert.equal(fake.requests[0].auth, "Bearer sk-updated-7777");

    // Reopen SQLite from disk and confirm conversation history is preserved.
    service.close();
    const reopened = new LlmRunnerService(new LlmConfigStore(cfgPath), dbPath);
    const j2 = reopened.startTurn({
      sessionId,
      prompt: "route this",
      outputSchema: { type: "object", properties: { action: { type: "string" } } },
    });
    const d2 = await waitDone(reopened, String(j2.jobId));
    assert.equal(d2.status, "done");
    assert.deepEqual(d2.structuredOutput, { action: "direct_reply", reply: "structured:4" });
    reopened.close();
  } finally {
    await new Promise<void>((r) => fake.server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("llm-api-mcp HTTP server enforces Bearer auth on /mcp and serves /ui/surface", async () => {
  const store = new LlmConfigStore(undefined, { baseUrl: "http://127.0.0.1:11434/v1" });
  const service = new LlmRunnerService(store);
  const server = createLlmMcpServer(service, { token: "tok-llm" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;

  try {
    const unauth = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(unauth.status, 401);

    const ui = await fetch(`http://127.0.0.1:${port}/ui/surface?page=settings`);
    assert.equal(ui.status, 200);
    const uiBody = (await ui.json()) as unknown[];
    assert.equal(uiBody.length, 3);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    service.close();
  }
});
