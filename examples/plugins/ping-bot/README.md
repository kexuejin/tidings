# ping-bot — runnable IM bot contract spike

An out-of-process Tenon plugin implementing the smallest useful slice of
`agent-contract/bot-contract-spec.json`: it answers a `/ping` **command** with
`pong` plus one inline button, and answers a **callback** (button click) with
the echoed `callbackData`. It runs on the same `/task/execute` NDJSON route the
host's `ExternalPluginDriver` uses, reached through `/v1/plugin/task`.

This is **not** a Telegram bot. The command / inline button / callback shapes
are borrowed as interaction abstractions; nothing here connects to an external
platform or imports a platform library.

## Contract single source

- `hostContractVersion`, the four interaction field sets, value domains and the
  idempotency formula are read from the spec at runtime — no second copy.
- `bot-manifest.json` declares `hostContractVersion` as a `ref:` pointer into
  the spec. A literal that differs makes the plugin refuse to install (exit 3).
  `capabilities` must be non-empty and a subset of `domains.interactionType`;
  this plugin declares `command` + `callback`.
- Response fields are built by iterating the spec field names and pulling a
  value from a per-field producer map; an unknown field fails closed.

The NDJSON envelope emitted as a `card` event:

```json
{"schema":"bot-interaction-envelope","hostContractVersion":1,
 "interaction":{"interactionId":"int-1","type":"command","command":"ping","args":[],
   "conversationId":"conv-1","messageId":"msg-1","senderId":"user-1","ts":123,
   "response":{"interactionId":"int-1","status":"ok","text":"pong",
     "inlineControls":[{"kind":"button","label":"Say hi","callbackData":"ping:hi"}]}},
 "payload":{"bot":"ping-bot","echo":"pong"},
 "idempotencyKey":"<sha256 of the four spec components>"}
```

## Interaction flow (end to end)

1. Host sends a `command` interaction (`/ping`) as the `prompt` of
   `/v1/plugin/task`. Plugin emits a `card` event with `text: pong` and a button
   carrying `callbackData: ping:hi`.
2. Host sends a `callback` interaction carrying that `callbackData` (and a
   `callbackId`). Plugin emits a `card` event with `text: callback ping:hi`.
3. `tools/bot-contract-gate.py --check-events` validates both envelopes against
   the spec; reverse injections must be rejected.

The `PingBotContractSpikeTest` (agentNode) runs this through the real
`PluginHost` spawner + `/v1/plugin/task` + `ExternalPluginDriver` NDJSON channel,
then validates the ledger cards with the gate.

## Environment

| Variable | Meaning |
|---|---|
| `TENON_PLUGIN_TOKEN` / `TENON_CONTROL_URL` | Registration (as in every example plugin). |
| `TENON_BOT_SPEC` / `TENON_BOT_ROOT` | Spec location injected by the host test; the plugin also walks up from its own directory. |
| `TENON_BOT_MANIFEST` | Optional alternate `bot-manifest.json`. |
| `TENON_BOT_OUT` | Optional NDJSON file mirror of the emitted envelopes (test evidence). |
| `TENON_BOT_FAULT` | Test hook: `wild-type`, `missing-field`, `version-mismatch`, `idem-missing-component`, `control-kind-wild`, `button-no-data`. |

## Honest boundary

The host driver transports and stores the envelope but does not interpret bot
interaction types; real-device rendering of inline buttons, real platform
connectors and formal rollout are out of scope. See
`design/runtime-evidence/p0-bot-contract.md`.
