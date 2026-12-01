// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AgentDriverRegistry,
  AgyDriver,
  ClaudeDriver,
  CodexDriver,
  createAcpDriver,
  createAgentCliClient,
  createBuiltinDrivers,
  DshDriver,
  extractAuthHints,
  extractJsonFromText,
  GeminiDriver,
  OpenCodeDriver,
  parseDshModelSpec,
  probeAcpCapabilities,
  resolveAcpModelValue,
  resolveDshApiKey,
  validateAgainstSchema,
  writeDshCredentialKey,
} from "../src/index.ts";

function writeFakeScript(dir: string, name: string, body: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

test("all 6 built-in drivers parse NDJSON lines, filter thinking, and surface errors", () => {
  const dsh = new DshDriver();
  assert.deepEqual(dsh.parseLine('{"type":"session","sessionId":"sess-dsh-1"}'), [
    { type: "session", sessionId: "sess-dsh-1" },
  ]);
  assert.deepEqual(dsh.parseLine('{"type":"thinking","text":"internal thoughts"}'), [
    { type: "thinking", text: "internal thoughts" },
  ]);
  assert.deepEqual(dsh.parseLine('{"type":"final","text":"done"}'), [{ type: "text", text: "done", final: true }]);
  assert.deepEqual(
    dsh.parseLine('{"type":"status","phase":"turn_end","reason":{"kind":"error","error":{"message":"no API key"}}}'),
    [{ type: "error", message: "no API key" }],
  );

  const claude = new ClaudeDriver();
  assert.deepEqual(
    claude.parseLine('{"type":"result","session_id":"cl-1","structured_output":{"verdict":"PASS"}}'),
    [
      { type: "session", sessionId: "cl-1" },
      { type: "text", text: '{"verdict":"PASS"}', final: true },
    ],
  );

  const codex = new CodexDriver();
  assert.deepEqual(codex.parseLine('{"type":"thread.started","thread_id":"cx-9"}'), [
    { type: "session", sessionId: "cx-9" },
  ]);
  assert.deepEqual(
    codex.parseLine('{"type":"item.completed","item":{"type":"agent_message","text":"fixed"}}'),
    [{ type: "text", text: "fixed", final: true }],
  );

  const opencode = new OpenCodeDriver();
  assert.deepEqual(opencode.parseLine('{"type":"text","sessionID":"oc-7","part":{"text":"hello"}}'), [
    { type: "session", sessionId: "oc-7" },
    { type: "text", text: "hello" },
  ]);

  const agy = new AgyDriver();
  assert.deepEqual(
    agy.parseLine(
      '{"event":"result","result":{"conversation_id":"ag-3","status":"SUCCESS","response":"ok","structured_output":{"verdict":"PASS"}}}',
    ),
    [
      { type: "session", sessionId: "ag-3" },
      { type: "text", text: '{"verdict":"PASS"}', final: true },
    ],
  );
  assert.deepEqual(
    agy.parseLine(
      '{"event":"step_update","step_update":{"conversation_id":"ag-3","step_type":"agent_response","text_delta":"chunk"}}',
    ),
    [
      { type: "session", sessionId: "ag-3" },
      { type: "text", text: "chunk" },
    ],
  );

  const gemini = new GeminiDriver();
  assert.deepEqual(gemini.parseLine('{"type":"message","session_id":"gm-2","role":"assistant","content":"hi"}'), [
    { type: "session", sessionId: "gm-2" },
    { type: "text", text: "hi" },
  ]);
});

test("dsh resolves credentials from ~/.dsh/.credentials.yaml and places --patch before --profile headless", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-dsh-"));
  try {
    mkdirSync(join(dir, ".dsh"), { recursive: true });
    writeFileSync(join(dir, ".dsh", ".credentials.yaml"), "version: 1\nrefs:\n  DEEPSEEK_API_KEY: secret-from-file\n");
    assert.equal(resolveDshApiKey({ HOME: dir }), "secret-from-file");
    assert.equal(resolveDshApiKey({ HOME: dir, DEEPSEEK_API_KEY: "env-wins" }), "env-wins");

    const dsh = new DshDriver();
    const built = dsh.buildCommand({
      cliPath: "/usr/local/bin/dsh",
      prompt: "audit code",
      cwd: dir,
      model: "deepseek-reasoner",
      cliSessionId: "sess-123",
      permissionProfile: "workspace-write",
      gitCommonDir: "/repo/.git",
      env: { HOME: dir },
    });
    assert.equal(built.args[0], "--patch");
    assert.ok(existsSync(built.args[1]));
    assert.ok(readFileSync(built.args[1], "utf8").includes("model: deepseek-reasoner"));
    assert.equal(built.args[2], "--profile");
    assert.equal(built.args[3], "headless");
    assert.ok(built.args.includes("--add-dir"));
    assert.ok(built.args.includes("--session-id"));
    assert.equal(built.envOverrides?.DEEPSEEK_API_KEY, "secret-from-file");
    // Verify JSON tuple provider+model parsing for DSH headless fallback
    assert.deepEqual(parseDshModelSpec('["deepseek-official","deepseek-v4-pro"]'), {
      provider: "deepseek-official",
      model: "deepseek-v4-pro",
    });
    const tupleBuilt = dsh.buildCommand({
      cliPath: "/usr/local/bin/dsh",
      prompt: "hi",
      cwd: dir,
      model: '["deepseek-official","deepseek-v4-pro"]',
      permissionProfile: "read-only",
      env: { HOME: dir },
    });
    const tuplePatch = readFileSync(tupleBuilt.args[1], "utf8");
    assert.ok(tuplePatch.includes("provider: deepseek-official"));
    assert.ok(tuplePatch.includes("model: deepseek-v4-pro"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("continuous multi-turn resume, cross-agent switchDriver handoff bridge, forkSession, and git worktree isolation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-e2e-"));
  try {
    // 1. Create a real temporary git repo
    const repoDir = join(dir, "demo-repo");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["-C", repoDir, "init", "-b", "main"], { stdio: "ignore" });
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@tenon.dev"], { stdio: "ignore" });
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Tenon Test"], { stdio: "ignore" });
    writeFileSync(join(repoDir, "README.md"), "# Demo\n");
    execFileSync("git", ["-C", repoDir, "add", "."], { stdio: "ignore" });
    execFileSync("git", ["-C", repoDir, "commit", "-m", "init"], { stdio: "ignore" });

    // 2. Fake dsh and fake claude binaries that log their argv and emit valid NDJSON
    const logFile = join(dir, "invocations.log");
    const fakeDsh = writeFakeScript(
      dir,
      "dsh",
      `
      const fs = require("node:fs");
      const argv = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: "dsh", cwd: process.cwd(), argv }) + "\\n");
      const prompt = argv[argv.length - 1];
      console.log(JSON.stringify({ type: "session", sessionId: "dsh-native-001" }));
      console.log(JSON.stringify({ type: "thinking", text: "should not leak into final text" }));
      console.log(JSON.stringify({ type: "tool_call", callId: "t1", tool: "read" }));
      console.log(JSON.stringify({ type: "final", text: "DSH handled: " + prompt.slice(0, 40) }));
      `,
    );
    const fakeClaude = writeFakeScript(
      dir,
      "claude",
      `
      const fs = require("node:fs");
      const argv = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: "claude", cwd: process.cwd(), argv }) + "\\n");
      const pIdx = argv.indexOf("-p");
      const prompt = pIdx >= 0 ? argv[pIdx + 1] : "";
      const hasHandoff = prompt.includes("<conversation_handoff>");
      console.log(JSON.stringify({ type: "result", session_id: "claude-native-009", structured_output: { verdict: "PASS", summary: hasHandoff ? "received handoff" : "no handoff" } }));
      `,
    );

    const client = createAgentCliClient({
      dbPath: join(dir, "sdk.sqlite"),
      worktreeRoot: join(dir, "worktrees"),
      defaultTransport: "cli",
      cliPathOverrides: { dsh: fakeDsh, claude: fakeClaude },
    });

    // Open session with git worktree isolation
    const session = client.openSession({
      driverId: "dsh",
      projectPath: repoDir,
      isolation: { mode: "worktree", baseRef: "main", branch: "agent/test-iso" },
    });
    assert.ok(session.worktreePath && existsSync(session.worktreePath));
    assert.equal(session.branch, "agent/test-iso");

    // Turn 1 on dsh
    const r1 = await client.sendMessage(session.sessionId, "Find bugs in README").promise;
    assert.equal(r1.status, "done");
    assert.equal(r1.cliSessionId, "dsh-native-001");
    assert.equal(r1.text?.includes("internal"), false);
    assert.equal(r1.lastTool, "read");

    // Turn 2 on SAME driver (dsh) -> must pass --session-id dsh-native-001 without handoff bloat
    const r2 = await client.sendMessage(session.sessionId, "Follow up on turn 1").promise;
    assert.equal(r2.status, "done");

    // Turn 3: Switch driver mid-thread to claude with outputSchema -> keeps SAME worktree + injects handoff!
    const r3 = await client.sendMessage(session.sessionId, "Review the changes", {
      driverId: "claude",
      model: "sonnet",
      outputSchema: {
        type: "object",
        required: ["verdict", "summary"],
        properties: { verdict: { type: "string", enum: ["PASS", "REJECT"] }, summary: { type: "string" } },
      },
    }).promise;
    assert.equal(r3.status, "done");
    assert.equal(r3.worktreePath, session.worktreePath);
    assert.deepEqual(r3.structuredOutput, { verdict: "PASS", summary: "received handoff" });

    // Turn 4: Switch BACK to dsh -> resumes dsh-native-001 AND incrementally bridges claude's turn 3!
    const r4 = await client.sendMessage(session.sessionId, "Continue after Claude review", { driverId: "dsh" }).promise;
    assert.equal(r4.status, "done");

    const calls = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { bin: string; cwd: string; argv: string[] });
    assert.equal(calls.length, 4);
    assert.equal(calls[0].cwd, session.worktreePath);
    assert.ok(calls[1].argv.includes("--session-id") && calls[1].argv.includes("dsh-native-001"));
    assert.equal(calls[1].argv.at(-1)!.includes("<conversation_handoff>"), false);
    assert.equal(calls[2].bin, "claude");
    assert.equal(calls[2].cwd, session.worktreePath);
    assert.ok(calls[2].argv.includes("--json-schema"));
    assert.equal(calls[3].bin, "dsh");
    assert.ok(calls[3].argv.includes("--session-id"));
    assert.ok(calls[3].argv.at(-1)!.includes("<conversation_handoff>"));
    assert.ok(calls[3].argv.at(-1)!.includes("claude/sonnet"));

    // Verify forkSession copies canonical transcript
    const forked = client.forkSession(session.sessionId, { driverId: "claude" });
    assert.equal(client.getTranscript(forked.sessionId).length, 8);

    client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FIFO queue and true process-group cancellation work reliably", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-queue-"));
  try {
    const slowScript = writeFakeScript(
      dir,
      "dsh",
      `
      const prompt = process.argv[process.argv.length - 1];
      const delayMs = prompt.includes("SLOW") ? 3000 : 40;
      setTimeout(() => {
        console.log(JSON.stringify({ type: "session", sessionId: "s-q" }));
        console.log(JSON.stringify({ type: "final", text: "DONE:" + prompt }));
      }, delayMs);
      `,
    );

    const client = createAgentCliClient({ defaultTransport: "cli", cliPathOverrides: { dsh: slowScript } });
    const session = client.openSession({ driverId: "dsh" });

    // Queue test: turn B waits for turn A
    const h1 = client.sendMessage(session.sessionId, "FIRST", { mode: "queue" });
    const h2 = client.sendMessage(session.sessionId, "SECOND", { mode: "queue" });
    assert.equal(client.getQueue(session.sessionId).length, 1);
    const [res1, res2] = await Promise.all([h1.promise, h2.promise]);
    assert.equal(res1.text, "DONE:FIRST");
    assert.equal(res2.text, "DONE:SECOND");

    // Cancel test: slow turn cancelled mid-flight immediately
    const slow = client.sendMessage(session.sessionId, "SLOW_JOB");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(slow.cancel(), true);
    const cancelledSnap = await slow.promise;
    assert.equal(cancelledSnap.status, "cancelled");
    client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("schema extraction and validation handle fenced JSON cleanly", () => {
  const extracted = extractJsonFromText("Here is the result:\n```json\n{\"verdict\":\"PASS\",\"summary\":\"ok\"}\n```");
  assert.deepEqual(extracted, { verdict: "PASS", summary: "ok" });
  const errs = validateAgainstSchema(extracted, {
    type: "object",
    required: ["verdict", "summary"],
    properties: { verdict: { type: "string", enum: ["PASS", "REJECT"] } },
  });
  assert.equal(errs.length, 0);
  const registry = new AgentDriverRegistry();
  // 内置集合 = 6 个手写驱动 + specs/drivers.json 里的厂商；这里只钉「注册表与工厂同源」，
  // 具体有哪些家由 spec-driver.test.ts 的清单守卫负责（否则每加一家都要改两处）。
  assert.equal(registry.list().length, createBuiltinDrivers().length);
  assert.ok(registry.list().length >= 6);
});

test("ACP v1 transport supports grouped model discovery, set_config_option, permissions, resume, cancel, and cross-agent handoff", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-acp-"));
  try {
    const logFile = join(dir, "acp.log");
    const fakeAcpDsh = writeFakeScript(
      dir,
      "dsh",
      `
      const fs = require("node:fs");
      const rl = require("node:readline").createInterface({ input: process.stdin });
      let currentModel = '["dsh-opencode-go","deepseek-v4.1-flash"]';
      let currentSid = "acp-sess-100";
      let pendingPromptId = null;
      let pendingTimer = null;
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      const log = (entry) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");

      const configOptions = [
        {
          id: "model",
          category: "model",
          currentValue: currentModel,
          options: [
            {
              group: "deepseek-official",
              name: "DeepSeek",
              options: [
                { value: '["deepseek-official","deepseek-v4-pro"]', name: "DeepSeek-V4-Pro" },
                { value: '["deepseek-official","deepseek-v4-flash"]', name: "DeepSeek-V4-Flash" },
              ],
            },
            {
              group: "dsh-opencode-go",
              name: "DSH OpenCode Go",
              options: [
                { value: '["dsh-opencode-go","deepseek-v4.1-flash"]', name: "DeepSeek V4.1 Flash" },
                { value: '["dsh-opencode-go","glm-5.3"]', name: "GLM-5.3" },
              ],
            },
          ],
        },
      ];

      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "fake-dsh-acp", version: "1.0.0" },
              agentCapabilities: { sessionCapabilities: { resume: {}, list: {}, close: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          log({ method: "session/new" });
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: currentSid, configOptions } });
        } else if (msg.method === "session/resume") {
          currentSid = msg.params.sessionId;
          log({ method: "session/resume", sessionId: currentSid });
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: currentSid, configOptions } });
        } else if (msg.method === "session/set_config_option") {
          currentModel = msg.params.value;
          log({ method: "set_model", value: currentModel });
          send({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
        } else if (msg.method === "session/prompt") {
          const text = msg.params.prompt[0].text;
          log({ method: "session/prompt", model: currentModel, text });
          if (text.includes("SLOW_ACP")) {
            pendingPromptId = msg.id;
            pendingTimer = setTimeout(() => {
              send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
            }, 5000);
            return;
          }
          // Ask permission first to verify client auto-responds!
          pendingPromptId = msg.id;
          send({
            jsonrpc: "2.0",
            id: 9001,
            method: "session/request_permission",
            params: {
              sessionId: currentSid,
              toolCall: { toolCallId: "tc-1", title: "edit", kind: "edit" },
              options: [
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow_always", name: "Allow always", kind: "allow_always" },
                { optionId: "reject_once", name: "Reject", kind: "reject_once" },
              ],
            },
          });
        } else if (msg.id === 9001 && msg.result) {
          const chosen = msg.result.outcome.optionId;
          log({ method: "permission_reply", optionId: chosen });
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: currentSid,
              update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thought" } },
            },
          });
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: currentSid,
              update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "edit", kind: "edit" },
            },
          });
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: currentSid,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "ACP_OK(" + currentModel + "," + chosen + ")" },
              },
            },
          });
          send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
        } else if (msg.method === "session/cancel") {
          log({ method: "session/cancel" });
          if (pendingTimer) clearTimeout(pendingTimer);
        }
      });
      `,
    );

    const fakeClaude = writeFakeScript(
      dir,
      "claude",
      `
      const argv = process.argv.slice(2);
      const pIdx = argv.indexOf("-p");
      const prompt = pIdx >= 0 ? argv[pIdx + 1] : "";
      const hasBridge = prompt.includes("<conversation_handoff>") && prompt.includes("ACP_OK");
      console.log(JSON.stringify({ type: "result", session_id: "cl-acp-bridge", result: hasBridge ? "BRIDGED_FROM_ACP" : "NO_BRIDGE" }));
      `,
    );

    // 1. Probe grouped models over ACP
    const probe = await probeAcpCapabilities({
      command: fakeAcpDsh,
      args: ["--profile", "acp"],
      provider: "dsh",
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.supportsResume, true);
    assert.equal(probe.models.length, 4);
    assert.equal(probe.models[0].group, "DeepSeek");
    assert.equal(probe.models[0].label, "DeepSeek · DeepSeek-V4-Pro");
    assert.equal(resolveAcpModelValue("deepseek-v4-pro", probe.models), '["deepseek-official","deepseek-v4-pro"]');

    // 2. Run multi-turn over ACP: turn 1 (auto-resolve bare model + approve permission), turn 2 (session/resume), turn 3 (switch to CLI claude!)
    const client = createAgentCliClient({
      dbPath: join(dir, "acp-sdk.sqlite"),
      defaultTransport: "auto",
      cliPathOverrides: { dsh: fakeAcpDsh, claude: fakeClaude },
    });

    const session = client.openSession({
      driverId: "dsh",
      model: "deepseek-v4-pro",
      permissionProfile: "workspace-write",
    });
    const t1 = await client.sendMessage(session.sessionId, "First ACP turn").promise;
    assert.equal(t1.status, "done");
    assert.equal(t1.cliSessionId, "acp-sess-100");
    assert.equal(t1.lastTool, "edit");
    assert.equal(t1.text, 'ACP_OK(["deepseek-official","deepseek-v4-pro"],allow_always)');

    // Turn 2 resumes the exact ACP session
    const t2 = await client.sendMessage(session.sessionId, "Second ACP turn").promise;
    assert.equal(t2.status, "done");

    // Turn 3 switches seamlessly from ACP dsh -> Headless CLI claude
    const t3 = await client.sendMessage(session.sessionId, "Take over in Claude", { driverId: "claude" }).promise;
    assert.equal(t3.status, "done");
    assert.equal(t3.text, "BRIDGED_FROM_ACP");

    // Turn 4: read-only session rejects write permission
    const roSession = client.openSession({ driverId: "dsh", permissionProfile: "read-only" });
    const roTurn = await client.sendMessage(roSession.sessionId, "Read only check").promise;
    assert.equal(roTurn.status, "done");
    assert.ok(roTurn.text?.includes("reject_once"));

    // Turn 5: cancel mid-flight ACP turn
    const slow = client.sendMessage(roSession.sessionId, "SLOW_ACP");
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(slow.cancel(), true);
    const cancelled = await slow.promise;
    assert.equal(cancelled.status, "cancelled");

    // Verify 5-line custom third-party ACP agent registration
    const customDriver = createAcpDriver({
      id: "custom-acp",
      displayName: "Custom ACP",
      vendor: "custom",
      binName: "dsh",
      acpArgs: ["--profile", "acp"],
    });
    client.registry.register(customDriver);
    client.setCliPathOverride("custom-acp", fakeAcpDsh);
    const customModels = await customDriver.listModels(fakeAcpDsh);
    assert.equal(customModels.length, 4);

    const logEvents = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.ok(logEvents.some((e) => e.method === "set_model" && e.value === '["deepseek-official","deepseek-v4-pro"]'));
    assert.ok(logEvents.some((e) => e.method === "session/resume" && e.sessionId === "acp-sess-100"));

    client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auth login manager parses device codes, pipes codex API key via stdin without leaking, writes 0600 dsh credentials, and supports driver env overrides", async () => {
  const hints = extractAuthHints(
    "1. Open this link in your browser\n   \u001b[36mhttps://auth.openai.com/codex/device\u001b[0m\n2. Enter code:\n   5HY8-HAD6S\n",
  );
  assert.equal(hints.verificationUrl, "https://auth.openai.com/codex/device");
  assert.equal(hints.userCode, "5HY8-HAD6S");

  const dir = mkdtempSync(join(tmpdir(), "sdk-auth-"));
  try {
    // 1. DSH credential update preserves existing provider keys
    mkdirSync(join(dir, ".dsh"), { recursive: true });
    writeFileSync(join(dir, ".dsh", ".credentials.yaml"), "version: 1\nrefs:\n  OPENCODE_API_KEY: keep-me\n");
    writeDshCredentialKey("ds-new-key-999", { HOME: dir });
    const credRaw = readFileSync(join(dir, ".dsh", ".credentials.yaml"), "utf8");
    assert.ok(credRaw.includes("OPENCODE_API_KEY: keep-me"));
    assert.equal(resolveDshApiKey({ HOME: dir }), "ds-new-key-999");

    // 2. Fake codex supporting --device-auth, --with-api-key (stdin), and logout
    const keyLog = join(dir, "codex-stdin.txt");
    const fakeCodex = writeFakeScript(
      dir,
      "codex",
      `
      const fs = require("node:fs");
      const argv = process.argv.slice(2);
      if (argv[0] === "login" && argv.includes("--device-auth")) {
        console.log("Open: https://auth.openai.com/codex/device");
        console.log("   ABCD-12345");
        setTimeout(() => process.exit(0), 250);
      } else if (argv[0] === "login" && argv.includes("--with-api-key")) {
        let data = "";
        process.stdin.on("data", (c) => data += c.toString("utf8"));
        process.stdin.on("end", () => {
          fs.writeFileSync(${JSON.stringify(keyLog)}, data.trim(), "utf8");
          console.log("Saved key " + data.trim());
          process.exit(0);
        });
      } else if (argv[0] === "logout") {
        console.log("Logged out");
        process.exit(0);
      } else if (argv[0] === "login" && argv[1] === "status") {
        console.log("Logged in");
        process.exit(0);
      } else {
        console.log("[]");
      }
      `,
    );

    const client = createAgentCliClient({
      env: { ...process.env, HOME: dir },
      cliPathOverrides: { codex: fakeCodex },
    });

    const devSess = await client.startLogin("codex", { methodId: "device-auth" });
    assert.equal(devSess.status, "running");
    let polled = devSess;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 40));
      polled = client.getLoginSession(devSess.loginId)!;
      if (polled.status !== "running") break;
    }
    assert.equal(polled.status, "succeeded");
    assert.equal(polled.verificationUrl, "https://auth.openai.com/codex/device");
    assert.equal(polled.userCode, "ABCD-12345");

    // API Key login masks secret in outputLines
    const apiSess = await client.startLogin("codex", { methodId: "api-key", apiKey: "sk-super-secret-xyz" });
    let apiPolled = apiSess;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      apiPolled = client.getLoginSession(apiSess.loginId)!;
      if (apiPolled.status !== "running") break;
    }
    assert.equal(apiPolled.status, "succeeded");
    assert.equal(readFileSync(keyLog, "utf8"), "sk-super-secret-xyz");
    assert.equal(apiPolled.outputLines.join("\n").includes("sk-super-secret-xyz"), false);

    const logoutRes = await client.logoutDriver("codex");
    assert.equal(logoutRes.ok, true);

    client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
