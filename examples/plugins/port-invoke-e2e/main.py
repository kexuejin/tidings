#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""End-to-end example plugin for the port-invoke sidecar SDK (P3-FOUNDATION).

This plugin proves the whole real chain without duplicating ANY protocol code:

  PluginHost spawns this process (injecting TENON_CONTROL_URL + TENON_PLUGIN_TOKEN)
  -> /v1/plugin/task dispatch reaches /task/execute over the NDJSON channel
  -> this file calls host.call_port(...) from the SHARED SDK (port_invoke_client)
  -> host routes POST /v1/plugin/port-invoke, looks up its port registry
  -> handler runs (ping / echo / sum), response comes back
  -> SDK decodes result; this file emits it as an NDJSON ``card`` event
  -> the host test compares the card's result field-by-field with the expectation.

Only the three test ports are used. Production ports are NOT registered on the
host and are never called here.

The dispatch ``prompt`` selects a scenario so one process exercises every case:
  all (default) | ping | echo | sum | wild-port | no-token | wrong-token | timeout
"""

import json
import os
import queue
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# --- shared SDK: one import, no protocol boilerplate in this plugin -----------
_SDK_DIR = os.environ.get("TENON_PORT_INVOKE_SDK", "").strip()
if _SDK_DIR:
    sys.path.insert(0, os.path.abspath(_SDK_DIR))
else:
    _HERE = os.path.dirname(os.path.abspath(__file__))
    _CANDIDATE = os.path.abspath(os.path.join(_HERE, "..", "port-invoke-sdk"))
    if os.path.isfile(os.path.join(_CANDIDATE, "port_invoke_client.py")):
        sys.path.insert(0, _CANDIDATE)

from port_invoke_client import PortInvokeHost, PortInvokeError  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = "[port-invoke-e2e]"
CARD_SCHEMA = "port-invoke-e2e-card"
LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]


def event_line(kind, **fields):
    payload = {"type": kind}
    payload.update(fields)
    return json.dumps(payload, ensure_ascii=False)


def write_events(lines):
    path = os.environ.get("TENON_PORT_INVOKE_OUT", "").strip()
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


def card(scenario, port, ok, result=None, error=None, call_id=None):
    body = {"schema": CARD_SCHEMA, "scenario": scenario, "port": port, "ok": ok}
    if ok:
        body["result"] = result
    else:
        body["error"] = {"code": error.code, "message": error.message}
        if call_id:
            body["error"]["callId"] = call_id
    return body


def run_scenario(scenario, emit):
    """The only business code in the plugin: choose ports, call them, emit cards."""
    host = PortInvokeHost()
    calls = []
    if scenario in ("all", "ping", "echo", "sum"):
        selected = ["ping", "echo", "sum"] if scenario == "all" else [scenario]
        args = {
            "ping": {},
            "echo": {"k": "v", "n": 7},
            "sum": {"a": 20, "b": 22},
        }
        for port in selected:
            calls.append((port, args[port]))
    elif scenario == "wild-port":
        calls.append(("bogusPort", {}))
    elif scenario == "no-token":
        calls.append(("__NO_TOKEN__", {}))
    elif scenario == "wrong-token":
        calls.append(("__WRONG_TOKEN__", {}))
    elif scenario == "timeout":
        calls.append(("__TIMEOUT__", {}))
    else:
        raise ValueError("unknown scenario: " + str(scenario))

    cards = []
    for port, port_args in calls:
        try:
            if port == "__NO_TOKEN__":
                result = PortInvokeHost(token="").call_port("ping", {})
            elif port == "__WRONG_TOKEN__":
                result = PortInvokeHost(token="deliberately-wrong-token").call_port("ping", {})
            elif port == "__TIMEOUT__":
                result = host.call_port("ping", {}, timeout_ms=host.timeout_max_ms + 1)
            else:
                result = host.call_port(port, port_args)
            body = card(scenario, port, True, result=result)
        except PortInvokeError as exc:
            body = card(scenario, port, False, error=exc, call_id=exc.call_id)
        emit("card", card=body)
        cards.append(body)
    return cards


def handle_execute(session_id, prompt_text):
    events = queue.Queue()

    def emit(kind, **fields):
        events.put(event_line(kind, **fields))

    def worker():
        status = "finished"
        card_count = 0
        try:
            scenario = (prompt_text or "all").strip() or "all"
            emit("thought", delta="scenario=" + scenario)
            cards = run_scenario(scenario, emit)
            card_count = len(cards)
            # Persist the card bodies for out-of-band inspection (same discipline as ping-bot).
            write_events([json.dumps(c, ensure_ascii=False) for c in cards])
            with LOCK:
                SESSIONS[session_id] = {"state": "done", "stage": "done"}
        except (PortInvokeError, ValueError, KeyError, TypeError, OSError) as exc:
            status = "error"
            emit("error", message="port-invoke e2e refused task: " + str(exc))
            with LOCK:
                SESSIONS[session_id] = {"state": "error", "stage": "failed"}
        finally:
            emit("finished", finishReason="stop" if status == "finished" else "error",
                 totalTokens=card_count)
            events.put(None)

    threading.Thread(target=worker, daemon=True).start()
    while True:
        line = events.get()
        if line is None:
            break
        yield line


def handle_session_open(payload):
    resume = payload.get("resumeSessionId")
    with LOCK:
        if resume:
            session_id = resume
            SESSIONS.setdefault(session_id, {"state": "running", "stage": "resumed"})
            resumed = True
        else:
            NEXT_SESSION[0] += 1
            session_id = "port-invoke-e2e-session-%d" % NEXT_SESSION[0]
            SESSIONS[session_id] = {"state": "running", "stage": "opened"}
            resumed = False
    return {"sessionId": session_id, "resumed": resumed, "createdAt": int(time.time() * 1000)}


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
            self._send_json(200, {"ok": True, "plugin": "port-invoke-e2e"})
        else:
            self._send_json(404, {"error": "not-found"})

    def do_POST(self):
        payload = self._read_json()
        path = self.path.rstrip("/")
        if path == "/session/open":
            self._send_json(200, handle_session_open(payload))
        elif path == "/task/execute":
            session_id = str(payload.get("sessionId") or "")
            prompt = payload.get("interaction")
            if prompt is None:
                prompt = payload.get("workRequest")
            if prompt is None:
                prompt = payload.get("prompt") or ""
            text = prompt if isinstance(prompt, str) else json.dumps(prompt, ensure_ascii=False)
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


def find_token():
    env = os.environ.get("TENON_PLUGIN_TOKEN", "")
    return env or None


def control_url():
    return os.environ.get("TENON_CONTROL_URL", "http://127.0.0.1:8788").rstrip("/")


def http_post(url, body_bytes, headers=None, timeout=10):
    import urllib.request
    req = urllib.request.Request(url, data=body_bytes, method="POST")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    req.add_header("Content-Type", "application/json; charset=utf-8")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read().decode("utf-8")


def register(manifest, port, token):
    import urllib.error
    import urllib.request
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
    # Fail-closed handshake: the SDK resolves the contract spec at construction.
    try:
        probe = PortInvokeHost()
        print(LOG + " contract handshake ok: schemaVersion=%d timeoutMaxMs=%d" %
              (probe.schema_version, probe.timeout_max_ms), flush=True)
    except PortInvokeError as exc:
        print(LOG + " REFUSING TO INSTALL: " + exc.message, flush=True)
        return 3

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
