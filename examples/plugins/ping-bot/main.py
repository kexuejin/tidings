#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Minimal out-of-process IM bot example for Tenon.

This plugin is the runnable half of ``agent-contract/bot-contract-spec.json``.
It receives a typed bot interaction on the same ``/task/execute`` IPC route the
host's ExternalPluginDriver already uses (reached through ``/v1/plugin/task``),
and returns a **typed bot interaction envelope** as an NDJSON ``card`` event:

    /ping (command)  ->  text "pong" + one inline button
    click button     ->  callback interaction -> text "callback <data>"

The contract is NOT a Telegram platform Bot API. It is the IM-internal
plugin<->host protocol carried over the existing NDJSON channel. The command /
callback / inline shapes are borrowed from external frameworks as interaction
*abstractions* only; no platform runtime or library is used here.

Single source: hostContractVersion, the four interaction field sets, the value
domains and the idempotency formula are read from the spec at runtime. Nothing
is copied into this program as a second field list or version literal.
``bot-manifest.json`` declares ``hostContractVersion`` by *reference* into the
same spec; a mismatching literal is rejected at startup (fail-closed install).

Zero third-party dependencies. No API key or personal path is baked in.
"""

import hashlib
import json
import os
import queue
import signal
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = "[ping-bot]"
SPEC_REL = "agent-contract/bot-contract-spec.json"
ENVELOPE_SCHEMA = "bot-interaction-envelope"
CALLBACK_DATA = "ping:hi"


class ContractError(Exception):
    """Spec/manifest/interaction violates the contract; never fake a success."""


# ---------------------------------------------------------------- single source

def repo_root():
    override = os.environ.get("TENON_BOT_ROOT", "").strip()
    if override:
        return os.path.abspath(override)
    directory = HERE
    while True:
        if os.path.isfile(os.path.join(directory, SPEC_REL)):
            return directory
        parent = os.path.dirname(directory)
        if parent == directory:
            raise ContractError("cannot locate " + SPEC_REL + " above " + HERE)
        directory = parent


def spec_path():
    override = os.environ.get("TENON_BOT_SPEC", "").strip()
    return os.path.abspath(override) if override else os.path.join(repo_root(), SPEC_REL)


def load_spec():
    path = spec_path()
    if not os.path.isfile(path):
        raise ContractError("bot contract spec missing: " + path)
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def resolve_pointer(document, pointer):
    value = document
    for token in pointer.strip("/").split("/"):
        if not token:
            continue
        value = value[int(token)] if isinstance(value, list) else value[token]
    return value


def declared_version(spec):
    """Resolve BotManifest.hostContractVersion to the spec's own value.

    A ``ref:`` string points into the spec (no second literal). An integer is
    allowed for an externally supplied manifest but must equal the spec value.
    Field set and forbidden host fields are validated here too (fail-closed).
    """
    manifest_path = os.environ.get("TENON_BOT_MANIFEST", "").strip()
    path = os.path.abspath(manifest_path) if manifest_path else os.path.join(HERE, "bot-manifest.json")
    if not os.path.isfile(path):
        raise ContractError("bot manifest missing: " + path)
    with open(path, encoding="utf-8") as fh:
        manifest = json.load(fh)

    expected_fields = set(spec["botManifest"]["fields"])
    if set(manifest) != expected_fields:
        raise ContractError(
            "bot manifest field set mismatch: missing " + str(sorted(expected_fields - set(manifest))) +
            " / extra " + str(sorted(set(manifest) - expected_fields)))
    forbidden = set(spec["botManifest"]["forbiddenHostFields"]) & set(manifest)
    if forbidden:
        raise ContractError("bot manifest carries host fields: " + str(sorted(forbidden)))

    capabilities = manifest["capabilities"]
    allowed = set(spec["domains"]["interactionType"])
    if not isinstance(capabilities, list) or len(capabilities) < spec["botManifest"]["capabilitiesMin"]:
        raise ContractError("bot manifest capabilities below minimum")
    wild = set(capabilities) - allowed
    if wild:
        raise ContractError("bot manifest declares wild capabilities: " + str(sorted(wild)))

    declared = manifest["hostContractVersion"]
    if isinstance(declared, str) and declared.startswith("ref:"):
        ref, _, pointer = declared[4:].partition("#")
        target = os.path.join(repo_root(), ref) if not os.path.isabs(ref) else ref
        if not os.path.isfile(target):
            raise ContractError("bot manifest version ref target missing: " + target)
        with open(target, encoding="utf-8") as fh:
            version = resolve_pointer(json.load(fh), pointer)
    elif isinstance(declared, int) and not isinstance(declared, bool):
        version = declared
    else:
        raise ContractError("bot manifest hostContractVersion must be a ref: pointer or an integer")
    if version != spec["hostContractVersion"]:
        raise ContractError(
            "hostContractVersion mismatch: manifest=" + str(version) +
            " spec=" + str(spec["hostContractVersion"]) + " (MISMATCH_REJECT_INSTALL)")
    return version


# ---------------------------------------------------------------- spec projections

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def interaction_meta(spec, itype, kind):
    for it in spec["interactionTypes"]:
        if it["id"] == itype:
            return it[kind]
    raise ContractError("wild interaction type is not in the spec: " + str(itype))


def idempotency_key(spec, interaction, payload):
    definition = spec["idempotencyKey"]
    values = {
        "interactionId": interaction.get("interactionId"),
        "type": interaction.get("type"),
        "conversationId": interaction.get("conversationId"),
        "payload": canonical(payload),
    }
    absent = [c for c in definition["components"] if c not in values or values[c] is None]
    if absent:
        raise ContractError("idempotency key component missing: " + str(absent))
    joined = "".join(str(values[c]) for c in definition["components"])
    return hashlib.new(definition["hash"], joined.encode("utf-8")).hexdigest()


def envelope(spec, version, interaction, payload, drop_payload=False):
    body = {
        "schema": ENVELOPE_SCHEMA,
        "hostContractVersion": version,
        "interaction": dict(interaction),
        "payload": payload,
    }
    components = [c for c in spec["idempotencyKey"]["components"]
                  if not (drop_payload and c == "payload")]
    key_components = {
        "interactionId": interaction.get("interactionId"),
        "type": interaction.get("type"),
        "conversationId": interaction.get("conversationId"),
        "payload": canonical(payload),
    }
    body["idempotencyKey"] = hashlib.new(
        spec["idempotencyKey"]["hash"],
        "".join(str(key_components[c]) for c in components).encode("utf-8"),
    ).hexdigest()
    if drop_payload:
        body.pop("payload", None)
    return body


# ---------------------------------------------------------------- bot behaviour

def build_response(spec, interaction):
    """Field names come from the spec; this map only supplies values.

    If the spec adds a field we have no producer for, we fail closed instead of
    inventing a value. This keeps the field set single-sourced.
    """
    itype = interaction["type"]
    response_fields = interaction_meta(spec, itype, "response")
    cmd = str(interaction.get("command", ""))
    args = interaction.get("args", [])
    text = str(interaction.get("text", ""))
    callback_data = str(interaction.get("callbackData", ""))

    producers = {
        "interactionId": lambda: interaction["interactionId"],
        "status": lambda: "ok",
        "text": lambda: reply_text(itype, cmd, args, text, callback_data),
        "inlineControls": lambda: inline_controls(itype),
        "deliveredTo": lambda: interaction.get("conversationId", ""),
    }
    response = {}
    for field in response_fields:
        if field not in producers:
            raise ContractError("no value producer for spec field " + field)
        response[field] = producers[field]()
    return response


def reply_text(itype, cmd, args, text, callback_data):
    if itype == "command" and cmd == "ping":
        return "pong" + (" " + " ".join(args) if args else "")
    if itype == "command":
        return "unknown command: " + cmd
    if itype == "callback":
        return "callback " + callback_data
    if itype == "message":
        return "echo " + text
    if itype == "proactive":
        return "delivered"
    raise ContractError("no reply for interaction type " + itype)


def inline_controls(itype):
    # Only command/message/callback responses declare inlineControls in the
    # current spec; proactive does not, so this is never called for it.
    return [{"kind": "button", "label": "Say hi", "callbackData": CALLBACK_DATA}]


# ---------------------------------------------------------------- session + IPC

LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]


def event_line(kind, **fields):
    payload = {"type": kind}
    payload.update(fields)
    return json.dumps(payload, ensure_ascii=False)


def handle_session_open(payload):
    resume = payload.get("resumeSessionId")
    with LOCK:
        if resume:
            session_id = resume
            SESSIONS.setdefault(session_id, {"state": "running", "stage": "resumed"})
            resumed = True
        else:
            NEXT_SESSION[0] += 1
            session_id = "ping-bot-session-%d" % NEXT_SESSION[0]
            SESSIONS[session_id] = {"state": "running", "stage": "opened"}
            resumed = False
    return {"sessionId": session_id, "resumed": resumed, "createdAt": int(time.time() * 1000)}


def write_events(lines):
    path = os.environ.get("TENON_BOT_OUT", "").strip()
    if not path:
        return
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        for line in lines:
            fh.write(line + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def handle_execute(session_id, interaction_text):
    """Bot interaction -> typed envelope, streamed as NDJSON card events."""
    events = queue.Queue()

    def emit(kind, **fields):
        events.put(event_line(kind, **fields))

    def worker():
        emitted = []
        status = "finished"
        try:
            emit("thought", delta="bot contract loaded; projecting interaction")
            spec = load_spec()
            version = declared_version(spec)
            interaction = json.loads(interaction_text)
            if not isinstance(interaction, dict):
                raise ContractError("bot interaction must be a JSON object")
            itype = interaction.get("type")
            if itype not in {it["id"] for it in spec["interactionTypes"]}:
                raise ContractError("wild interaction type: " + str(itype))
            expected_request = set(interaction_meta(spec, itype, "request"))
            if set(interaction) != expected_request:
                raise ContractError(
                    "bot interaction field set mismatch: " + str(sorted(interaction.keys())))

            response = build_response(spec, interaction)
            body = dict(interaction)
            body["response"] = response
            payload = {"bot": "ping-bot", "echo": response.get("text", "")[:80]}

            fault = os.environ.get("TENON_BOT_FAULT", "").strip()
            if fault == "wild-type":
                body["type"] = "bogus"
            if fault == "missing-field":
                fields = interaction_meta(spec, body["type"] if body["type"] in
                                          {it["id"] for it in spec["interactionTypes"]} else itype, "response")
                body["response"].pop(fields[-1], None)
            if fault == "control-kind-wild":
                if "inlineControls" in body["response"]:
                    body["response"]["inlineControls"] = [{"kind": "carousel"}]
            if fault == "button-no-data":
                if "inlineControls" in body["response"]:
                    body["response"]["inlineControls"] = [{"kind": "button", "label": "Hi"}]

            env = envelope(spec, version, body, payload,
                           drop_payload=(fault == "idem-missing-component"))
            if fault == "version-mismatch":
                env["hostContractVersion"] = version + 99
            line = json.dumps(env, ensure_ascii=False)
            emitted.append(line)
            emit("card", card=env)
            write_events(emitted)
            with LOCK:
                SESSIONS[session_id] = {"state": "done", "stage": "done"}
        except (ContractError, ValueError, KeyError, TypeError) as e:
            status = "error"
            emit("error", message="bot contract refused task: " + str(e))
            with LOCK:
                SESSIONS[session_id] = {"state": "error", "stage": "failed"}
        finally:
            emit("finished", finishReason="stop" if status == "finished" else "error",
                 totalTokens=len(emitted))
            events.put(None)

    threading.Thread(target=worker, daemon=True).start()
    while True:
        line = events.get()
        if line is None:
            break
        yield line


class IpcHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def _send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_ndjson(self, lines):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for line in lines:
            chunk = (line + "\n").encode("utf-8")
            self.wfile.write(("%x\r\n" % len(chunk)).encode("ascii"))
            self.wfile.write(chunk)
            self.wfile.write(b"\r\n")
            self.wfile.flush()
        self.wfile.write(b"0\r\n\r\n")

    def do_GET(self):
        if self.path.rstrip("/") == "/healthz":
            self._send_json(200, {"ok": True, "plugin": "ping-bot"})
        else:
            self._send_json(404, {"error": "not-found"})

    def do_POST(self):
        payload = self._read_json()
        path = self.path.rstrip("/")
        if path == "/session/open":
            self._send_json(200, handle_session_open(payload))
        elif path == "/task/execute":
            session_id = str(payload.get("sessionId") or "")
            interaction = payload.get("interaction")
            if interaction is None:
                interaction = payload.get("workRequest")
            if interaction is None:
                interaction = payload.get("prompt") or ""
            text = interaction if isinstance(interaction, str) else json.dumps(interaction, ensure_ascii=False)
            self._send_ndjson(handle_execute(session_id, text))
        elif path == "/task/queryProgress":
            session_id = str(payload.get("sessionId") or "")
            with LOCK:
                snap = SESSIONS.get(session_id)
            self._send_json(200, {"sessionId": session_id, "state": snap["state"],
                                  "stage": snap["stage"]} if snap else None)
        else:
            self._send_json(404, {"error": "not-found"})

    def log_message(self, fmt, *args):
        print(LOG + " " + fmt % args, flush=True)


# ---------------------------------------------------------------- registration

def find_token():
    env = os.environ.get("TENON_PLUGIN_TOKEN", "")
    if env:
        return env
    sibling = os.path.join(HERE, "plugin-token")
    if os.path.isfile(sibling):
        with open(sibling, encoding="utf-8") as f:
            token = f.read().strip()
        if token:
            return token
    return None


def control_url():
    return os.environ.get("TENON_CONTROL_URL", "http://127.0.0.1:8788").rstrip("/")


def http_post(url, body_bytes, headers=None, timeout=10):
    req = urllib.request.Request(url, data=body_bytes, method="POST")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    req.add_header("Content-Type", "application/json; charset=utf-8")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read().decode("utf-8")


def register(manifest, port, token):
    body = json.dumps({"manifest": manifest, "httpPort": port}).encode("utf-8")
    headers = {"Authorization": "Bearer " + token}
    deadline = time.time() + 90.0
    while time.time() < deadline:
        try:
            status, text = http_post(control_url() + "/v1/plugin/register", body, headers)
            print(LOG + " registered: HTTP %d %s" % (status, text[:200]), flush=True)
            return status == 200
        except urllib.error.HTTPError as e:
            print(LOG + " register rejected: HTTP %d %s" % (e.code, e.read().decode("utf-8")[:200]), flush=True)
            if e.code in (400, 401, 403, 503):
                return False
            time.sleep(2.0)
        except (urllib.error.URLError, OSError) as e:
            print(LOG + " control plane not ready (%s), retrying..." % e, flush=True)
            time.sleep(2.0)
    return False


def main():
    try:
        spec = load_spec()
        version = declared_version(spec)
    except (ContractError, ValueError, KeyError, TypeError) as e:
        print(LOG + " REFUSING TO INSTALL: " + str(e), flush=True)
        return 3
    print(LOG + " contract handshake ok: hostContractVersion=" + str(version), flush=True)

    with open(os.path.join(HERE, "manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)
    token = find_token()
    if not token:
        print(LOG + " no token found; cannot register", flush=True)
        return 2
    port = int(os.environ.get("TENON_PLUGIN_PORT", "0"))
    server = ThreadingHTTPServer(("127.0.0.1", port), IpcHandler)
    server.daemon_threads = True
    print(LOG + " IPC listening on 127.0.0.1:%d" % server.server_address[1], flush=True)

    if not register(manifest, server.server_address[1], token):
        server.server_close()
        return 1

    def on_term(signum, frame):
        print(LOG + " shutting down", flush=True)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    server.serve_forever()
    server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
