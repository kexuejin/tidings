#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Shadow-only process-out oracle for the QuestRunner lifecycle trace.

The host precomputes every port result and puts the whole input script into the
task prompt (no reverse port, no real git/DB/CLI on this side). This plugin
replays the orchestration with an independent minimal state machine and emits
an ordered four-segment trace as an NDJSON ``card`` event:

  notices - status/rev/clientToken/convId/questId per notice
  ports   - ordered runTask / gate / autoMerge / merge calls with arg digests
  ledger  - ordered ledger transitions (status + operation)
  terminal- DispatchResult kind + terminalStatus

It is a differential oracle, not a Kotlin copy. It never executes an effect,
never opens a real repo, and the host shadow switch is off by default.
"""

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
LOG = "[quest-shadow-plugin]"
LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]

# Non-deterministic quantities are normalized by contract, never guessed here.
QUEST_ID_PLACEHOLDER = "<QUEST_ID>"


def replay(script):
    """Independent shortest state machine: script -> ordered four-segment trace."""
    quest_id = QUEST_ID_PLACEHOLDER
    conv_id = script.get("convId") or "assistant"
    client_token = script.get("clientToken")

    notices = []
    ports = []
    ledger = []

    def notice(status, rev):
        notices.append({
            "status": status,
            "rev": rev,
            "clientToken": client_token,
            "convId": conv_id,
            "questId": quest_id,
        })

    def port(name, args):
        ports.append({"name": name, "args": args})

    def row(status, op):
        ledger.append({"status": status, "op": op})

    def terminal(kind, status):
        return {
            "notices": notices,
            "ports": ports,
            "ledger": ledger,
            "terminal": {"kind": kind, "terminalStatus": status},
        }

    run = script.get("runTask") or {}
    port("runTask", {
        "questId": quest_id,
        "prompt": script.get("prompt"),
        "agentKey": script.get("agentKey"),
        "ok": bool(run.get("ok")),
        "summary": run.get("summary"),
        "error": run.get("error"),
    })

    # dispatch: notice first, then the ledger insert (matches the real order).
    notice("RUNNING", 0)
    row("RUNNING", "INSERT")

    if not run.get("ok"):
        notice("FAILED", 1)
        row("FAILED", "UPDATE")
        return terminal("Started", "FAILED")

    committed = bool(run.get("ok")) and bool(run.get("producesChange"))
    if not committed:
        # cli exited zero but nothing landed: no commit to merge -> FAILED.
        notice("FAILED", 1)
        row("FAILED", "UPDATE")
        return terminal("Started", "FAILED")

    effective_auto = bool(script.get("autoMerge")) or (
        bool(script.get("allowAutoMergeDecision")) and bool(script.get("autoMergeDecider"))
    )
    # The || short-circuits: the decider port is called only for tasks that did
    # not already opt into auto merge and whose discovery flag allows it.
    if script.get("allowAutoMergeDecision") and not script.get("autoMerge"):
        port("autoMerge", {"result": bool(script.get("autoMergeDecider"))})

    if not effective_auto:
        notice("WAITING_INPUT", 1)
        row("WAITING_INPUT", "UPDATE")
        if script.get("postAction") == "cancel":
            notice("CANCELLED", 1)
            row("DELETED", "DELETE")
        return terminal("Started", None)

    # merge phase. A dirty host workspace blocks before the gate is invoked.
    if script.get("hostDirty"):
        port("merge", {"result": "host-dirty"})
        notice("PAUSED", 2)
        row("PAUSED", "UPDATE")
        return terminal("Started", "PAUSED")

    gate_result = bool(script.get("gate"))
    port("gate", {"result": gate_result})

    merge_result = script.get("merge")
    if not gate_result:
        merge_result = "gate-failed"
    port("merge", {"result": merge_result})

    if merge_result == "success":
        # COMPLETED deletes the ledger row outright in the real path; there is
        # no COMPLETED status write. Keep the trace faithful to that.
        notice("COMPLETED", 2)
        row("DELETED", "DELETE")
        return terminal("Started", "COMPLETED")
    if merge_result == "conflict":
        notice("CONFLICT", 2)
        row("CONFLICT", "UPDATE")
        return terminal("Started", "CONFLICT")
    # gate-failed and every other pre-merge failure share the FAILED mapping.
    notice("FAILED", 2)
    row("FAILED", "UPDATE")
    return terminal("Started", "FAILED")


def apply_fault(trace):
    """Reverse-injection seam; opt-in only, never used by the normal path."""
    fault = os.environ.get("TENON_QUEST_FAULT", "").strip()
    if not fault:
        return trace
    if fault == "always-wrong":
        trace["notices"] = []
        trace["ports"] = []
        trace["ledger"] = []
        trace["terminal"] = {"kind": "Rejected", "terminalStatus": "BOGUS"}
        return trace
    if fault == "flip-notice" and trace["notices"]:
        trace["notices"][0]["rev"] = 99
    if fault == "flip-port" and trace["ports"]:
        trace["ports"][0]["name"] = "bogus-port"
    if fault == "flip-ledger" and trace["ledger"]:
        trace["ledger"][0]["status"] = "BOGUS"
    if fault == "flip-terminal":
        trace["terminal"]["kind"] = "Rejected"
    return trace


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
            session_id = "quest-shadow-session-%d" % NEXT_SESSION[0]
            SESSIONS[session_id] = {"state": "running", "stage": "opened"}
            resumed = False
    return {"sessionId": session_id, "resumed": resumed,
            "createdAt": int(time.time() * 1000)}


def handle_execute(session_id, task_text):
    events = queue.Queue()

    def emit(kind, **fields):
        events.put(event_line(kind, **fields))

    def worker():
        status = "finished"
        try:
            task = json.loads(task_text)
            script = task["script"]
            if not isinstance(script, dict):
                raise ValueError("script must be an object")
            trace = apply_fault(replay(script))
            body = {"questLifecycleShadow": {"schemaVersion": 1, "trace": trace}}
            emit("card", card=body)
            with LOCK:
                SESSIONS[session_id] = {"state": "done", "stage": "done"}
        except (ValueError, KeyError, TypeError) as exc:
            status = "error"
            emit("error", message="quest lifecycle shadow refused task: " + str(exc))
            with LOCK:
                SESSIONS[session_id] = {"state": "error", "stage": "failed"}
        finally:
            emit("finished", finishReason="stop" if status == "finished" else "error")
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
        body = ("\n".join(lines) + "\n").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/healthz":
            self._send_json(200, {"ok": True, "plugin": "quest-lifecycle-shadow"})
        else:
            self._send_json(404, {"error": "not-found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        payload = self._read_json()
        if path == "/session/open":
            self._send_json(200, handle_session_open(payload))
        elif path == "/task/execute":
            session_id = payload.get("sessionId") or ""
            prompt = payload.get("prompt") or ""
            text = prompt if isinstance(prompt, str) else json.dumps(prompt, ensure_ascii=False)
            self._send_ndjson(handle_execute(session_id, text))
        elif path == "/task/queryProgress":
            session_id = payload.get("sessionId") or ""
            snap = SESSIONS.get(session_id, {"state": "unknown", "stage": "unknown"})
            self._send_json(200, {"sessionId": session_id, "state": snap["state"],
                                  "stage": snap["stage"], "events": []})
        else:
            self._send_json(404, {"error": "not-found"})

    def log_message(self, fmt, *args):
        pass


def find_token():
    env = os.environ.get("TENON_PLUGIN_TOKEN")
    if env:
        return env
    sibling = os.path.join(HERE, "plugin-token")
    if os.path.isfile(sibling):
        with open(sibling, encoding="utf-8") as fh:
            token = fh.read().strip()
        if token:
            return token
    return None


def control_url():
    return os.environ.get("TENON_CONTROL_URL", "http://127.0.0.1:8788").rstrip("/")


def http_post(url, body_bytes, headers=None, timeout=10):
    req = urllib.request.Request(url, data=body_bytes, method="POST")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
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
        except urllib.error.HTTPError as exc:
            print(LOG + " register rejected: HTTP %d %s" % (exc.code, exc.read().decode("utf-8")[:200]), flush=True)
            if exc.code in (400, 401, 403, 503):
                return False
            time.sleep(2.0)
        except (urllib.error.URLError, OSError) as exc:
            print(LOG + " control plane not ready (%s), retrying..." % exc, flush=True)
            time.sleep(2.0)
    return False


def main():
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
