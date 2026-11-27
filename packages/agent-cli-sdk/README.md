# `@tenon/agent-cli-sdk`

Zero-dependency standalone Node.js / TypeScript SDK for orchestrating local coding agent CLIs under one clean, extensible API.

## Built-in Drivers (6)

| Driver ID | CLI | Resume | Native Schema | Notes |
|---|---|---|---|---|
| `dsh` | DeepSeek Harness (`dsh`) | `--session-id` | JSON fallback + 1-shot repair | Auto-resolves `~/.dsh/.credentials.yaml`, `--patch` model override, `--add-dir` for git worktree |
| `claude` | Claude Code (`claude`) | `--resume` | `--json-schema` | `stream-json` streaming, `bypassPermissions` / `plan` |
| `codex` | OpenAI Codex (`codex`) | `exec resume` | `--output-schema` | `exec --json`, sandbox modes |
| `opencode` | OpenCode (`opencode`) | `--session` | JSON fallback + 1-shot repair | `run --standalone --auto --format json` |
| `agy` | Antigravity (`agy`) | `--conversation` | `--json-schema` | `stream-json` streaming, `auto` / `plan` |
| `gemini` | Gemini CLI (`gemini`) | `-r` | JSON fallback + 1-shot repair | `stream-json`, `--approval-mode` |

## Quickstart

```ts
import { createAgentCliClient } from "@tenon/agent-cli-sdk";

const client = createAgentCliClient({ dbPath: ".data/agent-cli.sqlite" });

// 1. Discover installed CLIs, auth status, and models
const drivers = await client.discoverDrivers();

// 2. Open a logical session with deterministic Git worktree isolation
const session = client.openSession({
  driverId: "dsh",
  projectPath: "/path/to/repo",
  isolation: { mode: "worktree", baseRef: "main" },
});

// 3. Continuous multi-turn dialogue (queue | steer | restart)
const turn1 = await client.sendMessage(session.sessionId, "Inspect module X for edge-case bugs", {
  onEvent: (ev) => console.log(ev),
}).promise;

// 4. Seamlessly switch agents mid-thread (keeps the SAME worktree + bridges Canonical Transcript!)
client.switchDriver(session.sessionId, { driverId: "claude", model: "sonnet" });
const turn2 = await client.sendMessage(session.sessionId, "Implement the fix and run unit tests").promise;

// 5. Structured output works uniformly across all 6 CLIs
const review = await client.sendMessage(session.sessionId, "Review the diff", {
  driverId: "codex",
  outputSchema: {
    type: "object",
    required: ["verdict", "summary"],
    properties: { verdict: { type: "string", enum: ["PASS", "REJECT"] }, summary: { type: "string" } },
  },
}).promise;

client.close();
```

## Custom Drivers

```ts
import { AgentDriverRegistry, createAgentCliClient } from "@tenon/agent-cli-sdk";

const registry = new AgentDriverRegistry();
registry.register(myCustomCliDriver);
const client = createAgentCliClient({ registry });
```
