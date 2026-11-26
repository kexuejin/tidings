# CLI → Plugin Adapter Template

Turn **any command-line tool into a Tenon plugin without touching the host**. The
adapter in this directory is tool-agnostic: it reads a plugin task (prompt and,
when present, model), runs the CLI described by that tool's `plugin.yaml`, and
streams the CLI output back over the plugin's existing NDJSON task channel as
`thought` / `token` / `card` / `finished` / `error` events. Registration and IPC
use exactly the same routes as the other example plugins (`/v1/plugin/register`,
`/v1/plugin/task` → `/task/execute`) — **no host endpoint, hook or source change**.

## Layout

```
adapter-template/
  adapter.py            shared, tool-agnostic adapter (never edit per tool)
  config_loader.py      YAML-subset reader + schema validation (shared by gate)
  config.schema.json    the only definition of plugin.yaml's required fields/values
  fake-cli.py           shipped deterministic CLI, plain-text stdout (test/example)
  alt-cli.py            shipped deterministic CLI, JSON-lines stdout (second example)
  README.md             this file
../adapter-configs/<tool>/
  plugin.yaml           the one tool-specific file
  manifest.json         host registration shim (entrypoint → this shared adapter)
```

## Three steps to add a tool

1. **Write the config.** Create `examples/plugins/adapter-configs/<tool>/plugin.yaml`
   following `config.schema.json`. It declares: `provider.driver` (a **reference**
   to a key in `agent-contract/driver-specs.json` — the adapter never redefines
   argv/env/probe), `cli` (script shipped next to the adapter, or a command on
   PATH), `entrypointTemplate` (argv template with `${cli} ${modelFlag} ${model}
   ${prompt}`), `modelFlag`, `outputFormat` (`plain` or `jsonl`) and `capabilities`.
   Add a sibling `manifest.json` whose `entrypoint` points at this shared adapter
   with `--config plugin.yaml` and whose `provider.driver` matches the config.

2. **Register.** Drop the config directory into the host's plugins directory. The
   host reads `manifest.json`, spawns `python3 ../adapter-template/adapter.py
   --config plugin.yaml`, and the adapter registers itself with the declared
   manifest. No host code path is added or changed.

3. **Verify.** Run `./gradlew :pluginAdapterGate :pluginAdapterGateSelfTest`
   (schema, driver reference, no-tool-hardcoding, ≥2 configs) and then
   `./gradlew :agentNode:test --tests '*CliAdapterTemplateSpikeTest'` for the
   real `/v1/plugin/task` round-trip. Or run `tools/plugin-adapter-apply.sh`.

## Applying it to another CLI (e.g. a T3-Code-style tool)

The mechanism is deliberately not tied to the seven built-in drivers. For a new
CLI you write **one more `plugin.yaml` + `manifest.json`**: point `cli` at the new
executable, choose `outputFormat` and (for `jsonl`) `textFields`, set
`provider.driver` to the driver key that describes that CLI, and declare the same
entrypoint shim. The adapter script and host source stay byte-for-byte identical;
`:pluginAdapterGate` proves it by scanning the adapter's live code for any tool
name and by failing when a config points at a tool that is not present.

**Honest boundary:** no T3 Code binary was wired up for this template deliverable.
The two shipped configs use local deterministic CLIs, and one config references an
existing driver key (`codex`) and another (`claude`) to prove the reference shape.
What is proven here is the *mechanism* — a new CLI is onboarded by configuration
alone — not an integration with any particular external product. If a future tool
needs a genuinely new capability (a new event type or a host-side permission), that
is a separate, explicitly reviewed host change and is outside this zero-change
template.
