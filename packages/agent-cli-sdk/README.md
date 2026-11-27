# `@tenon/agent-cli-sdk`

Zero-dependency standalone Node.js / TypeScript SDK for orchestrating local coding agent CLIs under one clean, extensible API.

## Built-in Drivers (6) — ACP v1 + Headless CLI Dual Transport

| Driver ID | CLI | ACP v1 Transport | Headless CLI Fallback | Native Schema | Notes |
|---|---|---|---|---|---|
| `dsh` | DeepSeek Harness (`dsh`) | `dsh --profile acp` | `--profile headless --json` | JSON fallback + 1-shot repair | ACP discovers all configured multi-provider models (30+), supports `session/resume` & `session/set_config_option`; CLI mode parses provider+model tuple into `--patch` |
| `claude` | Claude Code (`claude`) | — | `-p --output-format stream-json` | `--json-schema` | `--resume` continuation, `bypassPermissions` / `plan` |
| `codex` | OpenAI Codex (`codex`) | — | `exec --json` | `--output-schema` | `exec resume`, sandbox modes |
| `opencode` | OpenCode (`opencode`) | `opencode acp` | `run --standalone --auto --format json` | JSON fallback + 1-shot repair | ACP discovers live multi-provider catalog, supports `session/resume` |
| `agy` | Antigravity (`agy`) | `agy acp` | `-p --output-format stream-json` | `--json-schema` (CLI) | Auto-uses CLI `--json-schema` when `outputSchema` is set, ACP otherwise |
| `gemini` | Gemini CLI (`gemini`) | `gemini --experimental-acp` | `-p -o stream-json` | JSON fallback + 1-shot repair | ACP v1 + `-r` CLI fallback |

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

## Custom Drivers & Third-Party ACP Agents

```ts
import { AgentDriverRegistry, createAcpDriver, createAgentCliClient } from "@tenon/agent-cli-sdk";

const registry = new AgentDriverRegistry();
// Register any third-party ACP v1 stdio agent in 5 lines:
registry.register(
  createAcpDriver({
    id: "my-acp-agent",
    displayName: "My ACP Agent",
    vendor: "custom",
    binName: "my-agent",
    acpArgs: ["--acp"],
  }),
);
const client = createAgentCliClient({ registry, defaultTransport: "auto" });
```
