// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BoundedJobRegistry,
  atomicWriteJson0600,
  authorizeUiRequest,
  authorizeWebhookRequest,
  createSafeHttpServer,
  handleMcpHttpRequest,
  loadJsonWithCorruptBackup,
  readCookie,
  safeDecodeURIComponent,
  tokensMatch,
  writeJson,
} from "../src/index.ts";

test("http-guard: safeDecodeURIComponent, tokensMatch, readCookie, auth & 500 catch", async () => {
  assert.equal(safeDecodeURIComponent("hello%20world"), "hello world");
  assert.equal(safeDecodeURIComponent("%E0%A4%A"), null);
  assert.equal(readCookie("a=1; tenon_ui_token=%E0%A4%A; b=2", "tenon_ui_token"), "");
  assert.equal(readCookie("tenon_ui_token=abc%20123", "tenon_ui_token"), "abc 123");
  assert.equal(tokensMatch("secret-1", "secret-1"), true);
  assert.equal(tokensMatch("secret-1", "secret-2"), false);
  assert.equal(tokensMatch("short", "longer-token"), false);

  const server = createSafeHttpServer(async (req, res) => {
    if (req.url === "/boom") throw new Error("unexpected boom");
    if (req.url === "/ui/surface") {
      if (!authorizeUiRequest(req, res, "ui_tok_1", false).ok) return;
      writeJson(res, 200, { ok: true });
      return;
    }
    if (req.url === "/bot/event") {
      if (!authorizeWebhookRequest(req, res, "wh_tok_1")) return;
      writeJson(res, 202, { ok: true });
      return;
    }
    writeJson(res, 404, { ok: false });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const boom = await fetch(`${base}/boom`);
    assert.equal(boom.status, 500);
    const boomBody = (await boom.json()) as { error: string };
    assert.equal(boomBody.error, "internal_error");

    assert.equal((await fetch(`${base}/ui/surface`)).status, 401);
    assert.equal(
      (await fetch(`${base}/ui/surface`, {
        headers: { "X-Tenon-UI-Token": "ui_tok_1", "Sec-Fetch-Site": "cross-site" },
      })).status,
      403,
    );
    assert.equal(
      (await fetch(`${base}/ui/surface`, { headers: { "X-Tenon-UI-Token": "ui_tok_1" } })).status,
      200,
    );

    assert.equal((await fetch(`${base}/bot/event`, { method: "POST" })).status, 401);
    assert.equal(
      (await fetch(`${base}/bot/event`, {
        method: "POST",
        headers: { "X-Tenon-Webhook-Token": "wh_tok_1" },
      })).status,
      202,
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("mcp-router: supports initialize, ping, tools/list, tools/call & Bearer auth", async () => {
  const server = createSafeHttpServer(async (req, res) => {
    await handleMcpHttpRequest(req, res, {
      serverName: "test-mcp",
      serverVersion: "1.0.0",
      token: "mcp_secret",
      tools: [{ name: "echo", description: "Echo input", inputSchema: { type: "object" } }],
      callTool: (name, args) => {
        if (name === "echo") return { echoed: args.text };
        throw new Error(`Unknown tool: ${name}`);
      },
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/mcp`;
  try {
    const unauth = await fetch(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    assert.equal(unauth.status, 401);

    const ping = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer mcp_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(ping.status, 200);
    assert.deepEqual(await ping.json(), { jsonrpc: "2.0", id: 1, result: {} });

    const callOk = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer mcp_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } }),
    });
    const callOkJson = (await callOk.json()) as { result: { isError: boolean; structuredContent: { echoed: string } } };
    assert.equal(callOkJson.result.isError, false);
    assert.equal(callOkJson.result.structuredContent.echoed, "hi");

    const callErr = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer mcp_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "missing", arguments: {} } }),
    });
    const callErrJson = (await callErr.json()) as { result: { isError: boolean } };
    assert.equal(callErrJson.result.isError, true);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("config-store: atomicWriteJson0600 and loadJsonWithCorruptBackup preserve corrupt files", () => {
  const dir = mkdtempSync(join(tmpdir(), "tenon-plugin-core-"));
  const file = join(dir, "config.json");
  try {
    atomicWriteJson0600(file, { apiKey: "sk-123" });
    if (process.platform !== "win32") {
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
    const loaded = loadJsonWithCorruptBackup(file, () => ({ apiKey: "" }));
    assert.equal(loaded.data.apiKey, "sk-123");
    assert.equal(loaded.corruptBackupPath, null);

    // Corrupt the file and verify it is backed up rather than silently wiped.
    writeFileSync(file, "{not-valid-json", "utf8");
    const recovered = loadJsonWithCorruptBackup(file, () => ({ apiKey: "" }));
    assert.equal(recovered.data.apiKey, "");
    assert.ok(recovered.corruptBackupPath && existsSync(recovered.corruptBackupPath));
    assert.equal(readFileSync(recovered.corruptBackupPath!, "utf8"), "{not-valid-json");
    assert.ok(recovered.warning && recovered.warning.includes("corrupted"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BoundedJobRegistry: evicts expired terminal jobs and enforces max capacity", () => {
  let now = 1_000_000;
  const reg = new BoundedJobRegistry<{ id: string; status: string; finishedAt?: number | null }>({
    maxEntries: 3,
    terminalTtlMs: 10_000,
    now: () => now,
  });

  reg.set("j1", { id: "j1", status: "succeeded", finishedAt: now });
  reg.set("j2", { id: "j2", status: "running", finishedAt: null });
  reg.set("j3", { id: "j3", status: "failed", finishedAt: now });
  assert.equal(reg.size, 3);

  // Adding a 4th evicts oldest terminal (j1), keeping running job j2.
  reg.set("j4", { id: "j4", status: "running", finishedAt: null });
  assert.equal(reg.size, 3);
  assert.equal(reg.has("j1"), false);
  assert.equal(reg.has("j2"), true);

  // Advancing time past TTL evicts terminal j3 while keeping running jobs.
  now += 15_000;
  assert.equal(reg.has("j3"), false);
  assert.equal(reg.has("j2"), true);
  assert.equal(reg.has("j4"), true);
  assert.equal(reg.size, 2);
});
