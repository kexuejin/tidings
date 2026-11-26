#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Shadow-only process-out decider for AutoMergeRiskClassifier.classify.

It receives a unified diff through the host's single dispatch route: a task
prompt carrying patchText. It re-implements the fail-closed risk criteria
independently (a differential oracle, not a copy of the Kotlin classifier)
and emits a LOW/HIGH verdict as an NDJSON ``card`` event.

This plugin never gates a merge. The host keeps calling the Kotlin classifier
and only compares verdicts; the shadow switch is off by default on the host.
"""

import json
import os
import queue
import re
import signal
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = "[auto-merge-risk-shadow]"
LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]

# Mirrors the decision-critical criteria of the host classifier. The two lists
# are the independent oracle side; the parity gate proves behavioural alignment.
MAX_FILES = 2
MAX_CHANGED_LINES = 40
DIFF_HEADER = re.compile(r"^diff --git a/(.+) b/(.+)$")
HIGH_PATH_MARKERS = (
    "protocol", "security", "transport", "crypto", "credentials", ".sq", ".sqm",
    "build.gradle", "settings.gradle", "libs.versions.toml", ".github/", "agentnode/",
    "core/src/commonmain/kotlin",
    "orchestration/src/main/kotlin/com/kapp/tenon/orchestration/desktopextension",
)
LOW_PATH_MARKERS = (
    "/test/", "/tests/", "srctest", "src/test", "src/jvmtest", "src/commontest",
    "src/androidtest", "src/androidhosttest", "src/screenshot", "test.kt", "spec.kt",
    "docs/", ".md", "readme", "changelog",
)


def normalized_path(raw):
    return raw.lower().replace("\\", "/")


def is_high_path(raw):
    path = normalized_path(raw)
    return any(marker in path for marker in HIGH_PATH_MARKERS)


def is_low_path(raw):
    path = normalized_path(raw)
    return any(marker in path for marker in LOW_PATH_MARKERS)


def classify(patch_text):
    """Independent oracle: fail-closed LOW/HIGH risk verdict for a unified diff."""
    if not patch_text or not patch_text.strip():
        return "HIGH"
    paths = []
    changed_lines = 0
    for line in patch_text.splitlines():
        match = DIFF_HEADER.match(line)
        if match:
            paths.append(match.group(2).strip())
            continue
        if line.startswith("+++") or line.startswith("---"):
            continue
        if line.startswith("+") or line.startswith("-"):
            changed_lines += 1
    if not paths or changed_lines == 0:
        return "HIGH"
    if any(is_high_path(p) for p in paths):
        return "HIGH"
    if all(is_low_path(p) for p in paths):
        return "LOW"
    return "LOW" if len(paths) <= MAX_FILES and changed_lines <= MAX_CHANGED_LINES else "HIGH"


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
            session_id = "auto-merge-risk-shadow-session-%d" % NEXT_SESSION[0]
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
            patch_text = task["patchText"]
            if not isinstance(patch_text, str):
                raise TypeError("patchText must be a string")
            verdict = classify(patch_text)
            fault = os.environ.get("TENON_AUTOMERGE_FAULT", "").strip()
            if fault == "flip-verdict":
                verdict = "LOW" if verdict == "HIGH" else "HIGH"
            body = {"autoMergeRiskShadow": {"schemaVersion": 1, "verdict": verdict}}
            emit("card", card=body)
            with LOCK:
                SESSIONS[session_id] = {"state": "done", "stage": "done"}
        except (ValueError, KeyError, TypeError) as exc:
            status = "error"
            emit("error", message="auto merge risk shadow refused task: " + str(exc))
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
            self._send_json(200, {"ok": True, "plugin": "auto-merge-risk-shadow"})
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
