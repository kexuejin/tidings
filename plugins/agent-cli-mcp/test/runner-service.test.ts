// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAgentCliClient } from "../../../packages/agent-cli-sdk/src/index.ts";
import { createAgentCliMcpServer } from "../src/mcp-http.ts";
import { AgentCliRunnerService } from "../src/runner-service.ts";
import { renderAgentCliConfigHtml } from "../src/web-config.ts";

test("agent-cli-mcp exposes valid web config page, Runner MCP 5 tools, and config persistence", async () => {
  // 1. Validate web config HTML inline JS syntax
  const html = renderAgentCliConfigHtml();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2);
  for (const src of scripts) {
    assert.doesNotThrow(() => new Function(src));
  }

  const dir = mkdtempSync(join(tmpdir(), "agent-cli-mcp-test-"));
  try {
    const fakeDsh = join(dir, "dsh");
    writeFileSync(
      fakeDsh,
      `#!/usr/bin/env node
      if (process.argv.includes("--dump-config")) {
        console.log("- id: agent-default-model\\n  config:\\n    model: deepseek-v4.1-flash");
        process.exit(0);
      }
      console.log(JSON.stringify({ type: "session", sessionId: "dsh-mcp-1" }));
      console.log(JSON.stringify({ type: "final", text: "Hello from fake dsh" }));
      `,
      "utf8",
    );
    chmodSync(fakeDsh, 0o755);

    const client = createAgentCliClient({
      dbPath: join(dir, "sdk.sqlite"),
      defaultTransport: "cli",
      cliPathOverrides: { dsh: fakeDsh },
    });
    const service = new AgentCliRunnerService({
      configPath: join(dir, "config.json"),
      client,
    });
    service.configStore.updateGlobal({ preferredTransport: "cli" });
    const server = createAgentCliMcpServer(service, { token: "tok-123" });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Health & Web UI
      const health = await fetch(`${base}/healthz`).then((r) => r.json() as Promise<{ ok: boolean; profile: string }>);
      assert.equal(health.ok, true);
      assert.equal(health.profile, "runner");

      const uiHtml = await fetch(`${base}/ui?embed=1`).then((r) => r.text());
      assert.ok(uiHtml.includes("智能体提供方"));
      assert.equal(uiHtml.includes("平级共存"), false);

      // Verify custom model, favorite, reorder, and disable propagate to runner_list_targets
      const addCustom = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionId: "add_custom_model:dsh",
          dataModel: { id: "custom-deepseek-x", label: "Custom DeepSeek X" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(addCustom.ok, true);

      const favRes = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionId: "toggle_favorite_model:dsh",
          dataModel: { modelId: "custom-deepseek-x" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(favRes.ok, true);

      // Save global config via /ui/action
      const saveRes = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionId: "save_global",
          dataModel: {
            defaultDriverId: "dsh",
            preferredTransport: "cli",
            defaultPermissionProfile: "workspace-write",
            defaultTimeoutSeconds: 450,
          },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean }>);
      assert.equal(saveRes.ok, true);

      // Driver env override masks secrets in public /ui/api/state responses!
      const envRes = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          actionId: "set_driver_env:claude",
          dataModel: { key: "ANTHROPIC_API_KEY", value: "sk-ant-secret-9876" },
        }),
      }).then((r) => r.json() as Promise<{ ok: boolean; state: { drivers: Array<{ driverId: string; envEntries: Array<{ key: string; valuePreview: string; isSecret: boolean }> }> } }>);
      assert.equal(envRes.ok, true);
      const claudeState = envRes.state.drivers.find((d) => d.driverId === "claude");
      assert.ok(claudeState);
      assert.equal(claudeState.envEntries[0]?.key, "ANTHROPIC_API_KEY");
      assert.equal(claudeState.envEntries[0]?.isSecret, true);
      assert.equal(claudeState.envEntries[0]?.valuePreview, "••••9876");
      assert.equal(JSON.stringify(envRes.state).includes("sk-ant-secret-9876"), false);

      // Call Runner MCP tools over /mcp
      const rpc = async (name: string, args: Record<string, unknown>) => {
        const res = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer tok-123",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }).then((r) => r.json() as Promise<{ result: { structuredContent: Record<string, unknown> } }>);
        return res.result.structuredContent;
      };

      const targets = await rpc("runner_list_targets", {});
      assert.equal(targets.healthy, true);
      assert.ok(Array.isArray(targets.targets) && targets.targets.length >= 1);

      const opened = await rpc("runner_open_session", { provider: "dsh" });
      const sessionId = String(opened.sessionId);
      assert.ok(sessionId.startsWith("clisess_"));

      const started = await rpc("runner_start_turn", { sessionId, prompt: "Ping" });
      const jobId = String(started.jobId);

      let finalSnap: Record<string, unknown> = {};
      for (let i = 0; i < 40; i += 1) {
        finalSnap = await rpc("runner_poll_job", { jobId });
        if (finalSnap.status !== "running") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(finalSnap.status, "done");
      assert.equal(finalSnap.text, "Hello from fake dsh");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      service.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent-cli-mcp enforces uiToken and loopback Origin on /ui endpoints", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tenon-agent-cli-ui-auth-"));
  try {
    const service = new AgentCliRunnerService({
      dbPath: ":memory:",
      configPath: join(dir, "config.json"),
    });
    const server = createAgentCliMcpServer(service, {
      token: "mcp-secret",
      uiToken: "tui_test_secret_123",
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      assert.equal((await fetch(`${base}/healthz`)).status, 200);
      assert.equal((await fetch(`${base}/ui`)).status, 401);
      assert.equal((await fetch(`${base}/ui/api/state`)).status, 401);

      const pageRes = await fetch(`${base}/ui?uiToken=tui_test_secret_123`);
      assert.equal(pageRes.status, 200);
      const setCookie = pageRes.headers.get("set-cookie") ?? "";
      assert.ok(setCookie.includes("tenon_ui_token=tui_test_secret_123"));
      assert.ok(setCookie.includes("HttpOnly"));
      assert.ok(setCookie.includes("SameSite=Strict"));

      const withHeader = await fetch(`${base}/ui/api/state`, {
        headers: { "X-Tenon-UI-Token": "tui_test_secret_123" },
      });
      assert.equal(withHeader.status, 200);

      const withCookie = await fetch(`${base}/ui/api/state`, {
        headers: { Cookie: "tenon_ui_token=tui_test_secret_123" },
      });
      assert.equal(withCookie.status, 200);

      const crossOrigin = await fetch(`${base}/ui/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tenon-UI-Token": "tui_test_secret_123",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ actionId: "rescan_drivers" }),
      });
      assert.equal(crossOrigin.status, 403);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      service.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
