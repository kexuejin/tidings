# `@tenon/agent-cli-sdk`

Zero-dependency standalone Node.js / TypeScript SDK for orchestrating local coding agent CLIs under one clean, extensible API.

## Built-in Drivers — 6 hand-written + spec-declared vendors

Hand-written classes exist only where a declaration can't express the behaviour (patch files, a
`resume` subcommand, per-profile ACP args). Everything else is a row in
[`specs/drivers.json`](specs/drivers.json): adding a CLI there needs **zero `.ts` changes**.

## Hand-written Drivers (6) — ACP v1 + Headless CLI Dual Transport

| Driver ID | CLI | ACP v1 Transport | Headless CLI Fallback | Native Schema | Notes |
|---|---|---|---|---|---|
| `dsh` | DeepSeek Harness (`dsh`) | `dsh --profile acp` | `--profile headless --json` | JSON fallback + 1-shot repair | ACP discovers all configured multi-provider models (30+), supports `session/resume` & `session/set_config_option`; CLI mode parses provider+model tuple into `--patch` |
| `claude` | Claude Code (`claude`) | — | `-p --output-format stream-json` | `--json-schema` | `--resume` continuation, `bypassPermissions` / `plan` |
| `codex` | OpenAI Codex (`codex`) | — | `exec --json` | `--output-schema` | `exec resume`, sandbox modes |
| `opencode` | OpenCode (`opencode`) | `opencode acp` | `run --standalone --auto --format json` | JSON fallback + 1-shot repair | ACP discovers live multi-provider catalog, supports `session/resume` |
| `agy` | Antigravity (`agy`) | `agy acp` | `-p --output-format stream-json` | `--json-schema` (CLI) | Auto-uses CLI `--json-schema` when `outputSchema` is set, ACP otherwise |
| `gemini` | Gemini CLI (`gemini`) | `gemini --experimental-acp` | `-p -o stream-json` | JSON fallback + 1-shot repair | ACP v1 + `-r` CLI fallback |

## Spec-declared vendors (`specs/drivers.json`)

| Driver ID | CLI | Parser | argv 证据 |
|---|---|---|---|
| `codebuddy` | CodeBuddy (`codebuddy`) | `claude-stream-json` | 宿主 `agent-contract/driver-specs.json` 同源 |
| `zcode` | ZCode (`zcode`) | `json-or-text` | 同上；不支持按次选模型，模板无 `${model}` |
| `copilot` | GitHub Copilot CLI (`copilot`) | `json-or-text` | 官方 CLI 编程参考 |
| `cursor` | Cursor CLI (`cursor-agent`) | `json-or-text` | 官方 headless 文档 |
| `qwen` | Qwen Code (`qwen`) | `gemini-stream-json` | 官方 settings 文档 |
| `kimi` | Kimi CLI (`kimi`) | `json-or-text` | 官方命令参考 |
| `iflow` | iFlow CLI (`iflow`) | `json-or-text` | `unverified-argv`（需一次真实冒烟） |

`verified` 字段记录 argv 的证据来源；只有真跑过 `scripts/smoke-driver.ts <id> "..."` 才能改成
`docs:<url>`。未知键会被解析器静默忽略，`spec-driver.test.ts` 因此钉住「JSON 里不许出现
解析器不认识的键」，`supportsNativeSchema` 由 `schemaFlag` / `schemaFileFlag` 推导而不是声明。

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

// 5. Structured output works uniformly across every built-in driver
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
