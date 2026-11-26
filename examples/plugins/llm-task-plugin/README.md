# llm-task-plugin — real LLM driver spike

An out-of-process Tenon plugin with the **same registration and IPC contract** as
`examples/plugins/echo-team-plugin`, but `task/execute` really calls an external
LLM command instead of echoing the prompt. It is the runnable subject of the
bot-step-2 spike (`design/runtime-evidence/llm-driver-plugin-spike.md`).

## How it works

- `main.py` starts a loopback IPC server (`healthz`, `session/open`, `task/execute`,
  `task/action`, `task/queryProgress`) and registers with the host control plane
  using `TENON_PLUGIN_TOKEN` / `TENON_CONTROL_URL`.
- On `task/execute` it runs `TENON_LLM_COMMAND` — a shlex argv template in which
  `${prompt}` is replaced with the task prompt — and streams the command's stdout
  back as NDJSON `thought` → `token` → `card` → `finished` lines (one line per
  chunk, flushed immediately). JSON-lines CLI output is walked for its text fields;
  plain text is passed through.
- A slow first token emits `thought` heartbeat lines so the stream stays alive
  under the host's per-read IPC budget. A failure, timeout, empty output, or
  malformed line produces an `error` event and `finishReason=error` — never a
  fabricated success.

## Environment

| Variable | Meaning |
|---|---|
| `TENON_PLUGIN_TOKEN` | Registration token (also read from the 0600 token file). |
| `TENON_CONTROL_URL` | Host control-plane base URL (default `http://127.0.0.1:8788`). |
| `TENON_LLM_COMMAND` | Required for useful work. External CLI argv template with `${prompt}`. |
| `TENON_LLM_TIMEOUT_S` | Overall LLM call budget in seconds (default 120). |
| `TENON_LLM_FAULT` | Test hook: `bad-ndjson` emits a malformed line to exercise fail-closed. |

`fake-llm-cli.py` is a deterministic CLI that returns prompt-derived markers (not
an echo). CI points `TENON_LLM_COMMAND` at it:

```sh
TENON_LLM_COMMAND="python3 <plugin-dir>/fake-llm-cli.py \${prompt}" python3 main.py
```

A real CLI uses the same path. The real-LLM smoke in the evidence used the
`dsh` driver declared in `manifest.json`:

```sh
TENON_LLM_COMMAND="dsh headless \${prompt}" python3 main.py
```

A codex-style template from `driver-specs.json` works identically:

```sh
TENON_LLM_COMMAND="codex exec --json --sandbox read-only \${prompt}" python3 main.py
```

No API key or personal path is baked into the plugin; supply everything via env.
