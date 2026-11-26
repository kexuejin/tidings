#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Shadow-only process-out decider for TicketReducerHost.decide.

It receives a decision input through the host's single dispatch route: a task
prompt carrying stateJson/eventJson. It re-implements the five-branch decision
independently (a differential oracle, not a copy of the Kotlin reducer) and
emits the ordered effect-type sequence as an NDJSON ``card`` event.

This plugin never executes an effect. The host keeps calling the Kotlin decision
and only compares signatures; the shadow switch is off by default on the host.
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
LOG = "[ticket-shadow-plugin]"
LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]

# Mirrors the decision-critical keyword set of the host abort judge. Unicode
# escapes keep this source ASCII-only (no hardcoded literals in source).
ABORT_KEYWORDS = ("stop", "abort", "cancel", "/stop", "\u505c", "\u53d6\u6d88")
MENTION_BREAKS = (" ", "\n", "\t", "\u3000")


def strip_mentions(text):
    rest = text.strip()
    while rest.startswith("@"):
        cut = -1
        for i, ch in enumerate(rest):
            if ch in MENTION_BREAKS:
                cut = i
                break
        if cut < 0:
            return ""
        rest = rest[cut:].strip()
    return rest


def is_abort(text):
    trimmed = strip_mentions(text).lower()
    if not trimmed:
        return False
    return any(trimmed == k or trimmed.startswith(k) for k in ABORT_KEYWORDS)


def decide_effects(state, event):
    """Independent minimal oracle: ordered effect types for the five branches."""
    text = event.get("text", "") if isinstance(event, dict) else ""
    intent = event.get("cognitive_intent", 1)
    explicit = event.get("explicit_mention") is True
    has_handler = event.get("has_follow_up_handler") is True
    active = isinstance(state, dict)
    if active and is_abort(text):
        return ["AbortWorker", "Terminal"]
    if active and state.get("stage") == "blocked" and has_handler:
        return ["ResumeBlockedWorker"]
    if active and state.get("stage") == "working" and strip_mentions(text):
        return ["SteerWorker"]
    if (not explicit) and intent == 0:
        return ["StartDiscussion"]
    return ["StartWorker"]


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
            session_id = "ticket-shadow-session-%d" % NEXT_SESSION[0]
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
            state = json.loads(task["stateJson"])
            event = json.loads(task["eventJson"])
            effects = decide_effects(state, event)
            fault = os.environ.get("TENON_TICKET_FAULT", "").strip()
            if fault == "wild-effect":
                effects = ["BogusEffect"]
            body = {"ticketShadow": {"schemaVersion": 1, "effects": effects}}
            emit("card", card=body)
            with LOCK:
                SESSIONS[session_id] = {"state": "done", "stage": "done"}
        except (ValueError, KeyError, TypeError) as exc:
            status = "error"
            emit("error", message="ticket reducer shadow refused task: " + str(exc))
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
            self._send_json(200, {"ok": True, "plugin": "ticket-reducer-shadow"})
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
