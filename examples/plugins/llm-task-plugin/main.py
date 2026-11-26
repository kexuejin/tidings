#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Out-of-process LLM driver plugin for Tenon.

The registration and IPC contract is identical to examples/plugins/echo-team-plugin.
The one deliberate difference is task execution: the prompt is handed to an
**external LLM command** (TENON_LLM_COMMAND), that command's stdout is streamed
back as token events, and a failure/timeout/empty result is reported as an error
event with a failed finish reason. Prompt text is never echoed back.

Zero third-party dependencies (standard library only). A deterministic CLI for
CI lives next to this file as fake-llm-cli.py; a real CLI is injected via env.
"""

import json
import os
import queue
import shlex
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = "[llm-task-plugin]"

# ---------------------------------------------------------------- plugin identity


def load_manifest():
    with open(os.path.join(HERE, "manifest.json"), "r", encoding="utf-8") as f:
        return json.load(f)


def find_token():
    """Token sources, in priority order (same contract as the echo reference plugin)."""
    env = os.environ.get("TENON_PLUGIN_TOKEN")
    if env:
        return env
    sibling = os.path.join(HERE, "plugin-token")
    if os.path.isfile(sibling):
        with open(sibling, "r", encoding="utf-8") as f:
            token = f.read().strip()
        if token:
            return token
    home = os.path.expanduser("~")
    candidates = [
        os.path.join(home, "Library", "Application Support", "Tenon", "plugins", "plugin-token"),
        os.path.join(os.environ.get("XDG_DATA_HOME", os.path.join(home, ".local", "share")),
                     "tenon", "plugins", "plugin-token"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as f:
                token = f.read().strip()
            if token:
                return token
    return None


def control_url():
    return os.environ.get("TENON_CONTROL_URL", "http://127.0.0.1:8788").rstrip("/")


# ---------------------------------------------------------------- registration

REGISTER_TIMEOUT = 90.0
REGISTER_INTERVAL = 2.0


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
    deadline = time.time() + REGISTER_TIMEOUT
    while time.time() < deadline:
        try:
            status, text = http_post(control_url() + "/v1/plugin/register", body, headers)
            print(LOG + " registered: HTTP %d %s" % (status, text[:200]), flush=True)
            return status == 200
        except urllib.error.HTTPError as e:
            print(LOG + " register rejected: HTTP %d %s" % (e.code, e.read().decode("utf-8")[:200]), flush=True)
            if e.code in (400, 401, 403, 503):
                return False
            time.sleep(REGISTER_INTERVAL)
        except (urllib.error.URLError, OSError) as e:
            print(LOG + " control plane not ready (%s), retrying..." % e, flush=True)
            time.sleep(REGISTER_INTERVAL)
    print(LOG + " register timed out after %ss" % REGISTER_TIMEOUT, flush=True)
    return False


def unregister(plugin_id, token):
    try:
        http_post(
            control_url() + "/v1/plugin/unregister",
            json.dumps({"pluginId": plugin_id}).encode("utf-8"),
            {"Authorization": "Bearer " + token},
            timeout=3,
        )
    except Exception as e:
        print(LOG + " unregister failed (ignored): %s" % e, flush=True)


# ---------------------------------------------------------------- sessions / task state

LOCK = threading.Lock()
SESSIONS = {}
NEXT_SESSION = [0]
NEXT_TASK = [0]


def event_line(kind, **fields):
    payload = {"type": kind}
    payload.update(fields)
    return json.dumps(payload, ensure_ascii=False)


def handle_session_open(payload):
    resume = payload.get("resumeSessionId")
    with LOCK:
        if resume:
            session_id = resume
            SESSIONS.setdefault(session_id, {"progress": 0, "state": "running", "stage": "resumed"})
            resumed = True
        else:
            NEXT_SESSION[0] += 1
            session_id = "llm-session-%d" % NEXT_SESSION[0]
            SESSIONS[session_id] = {"progress": 0, "state": "running", "stage": "opened"}
            resumed = False
    return {"sessionId": session_id, "resumed": resumed, "createdAt": int(time.time() * 1000)}


class LlmError(Exception):
    """The external LLM call failed; callers must report it, never fake a success."""


def _text_of(raw_line):
    """One CLI stdout line -> usable text.

    Plain-text CLIs (the CI fake) are taken as-is. JSON-lines CLIs (codex --json,
    dsh --json) are walked for their text-bearing fields. Returns None for noise.
    """
    text = raw_line.strip()
    if not text:
        return None
    try:
        obj = json.loads(text)
    except (ValueError, TypeError):
        return text
    found = []

    def walk(x):
        if isinstance(x, dict):
            for key in ("text", "content", "delta", "message", "answer"):
                value = x.get(key)
                if isinstance(value, str) and value.strip():
                    found.append(value.strip())
            for value in x.values():
                walk(value)
        elif isinstance(x, list):
            for value in x:
                walk(value)

    walk(obj)
    return "\n".join(dict.fromkeys(found)) if found else None


def _timeout_seconds():
    raw = os.environ.get("TENON_LLM_TIMEOUT_S", "120").strip()
    try:
        value = float(raw)
    except ValueError:
        return 120.0
    return value if value > 0 else 120.0


def run_llm(prompt, on_text, on_heartbeat):
    """Run the external LLM command with the prompt and stream its stdout back.

    The command comes from TENON_LLM_COMMAND, a shlex template in which ``${prompt}``
    is replaced by the real prompt (the same argv-template shape as driver-specs.json).
    Nothing is shell-evaluated. Every failure mode raises LlmError so the task path
    lands in the fail-closed branch; a slow first token only produces heartbeats.
    """
    template = os.environ.get("TENON_LLM_COMMAND", "").strip()
    if not template:
        raise LlmError("TENON_LLM_COMMAND is not configured; refusing to invent an answer")
    try:
        argv = shlex.split(template)
    except ValueError as e:
        raise LlmError("invalid TENON_LLM_COMMAND: " + str(e))
    argv = [part.replace("${prompt}", prompt) for part in argv]
    if not argv:
        raise LlmError("TENON_LLM_COMMAND is empty")
    try:
        proc = subprocess.Popen(
            argv, cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1,
        )
    except OSError as e:
        raise LlmError("cannot start LLM command: " + str(e))

    lines = queue.Queue()

    def pump():
        try:
            for line in proc.stdout:
                lines.put(line)
        finally:
            lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    deadline = time.monotonic() + _timeout_seconds()
    chunks = []
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            proc.kill()
            proc.wait(timeout=5)
            raise LlmError("LLM command timed out after %ss" % int(_timeout_seconds()))
        try:
            line = lines.get(timeout=min(5.0, remaining))
        except queue.Empty:
            if proc.poll() is not None and lines.empty():
                break
            on_heartbeat()
            continue
        if line is None:
            break
        text = _text_of(line)
        if text:
            chunks.append(text)
            on_text(text)

    try:
        returncode = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        returncode = proc.wait()
    stderr = ""
    try:
        stderr = proc.stderr.read().strip()[:300]
    except Exception:
        pass
    if returncode != 0:
        raise LlmError("LLM command exited %s: %s" % (returncode, stderr or "no stderr"))
    return chunks


def handle_execute(session_id, prompt):
    """Stream one LLM task as NDJSON: thought -> token(s) -> card -> finished.

    A malformed-line fault mode is provided for the reverse-injection test; it is a
    fixture hook, never used in the normal path. Every other branch either carries
    real CLI output or reports a failed state.
    """
    with LOCK:
        SESSIONS.setdefault(session_id, {"progress": 0, "state": "running", "stage": "executing"})
        SESSIONS[session_id].update({"progress": 30, "state": "running", "stage": "thinking"})
        NEXT_TASK[0] += 1
        task_no = NEXT_TASK[0]

    events = queue.Queue()

    def emit(kind, **fields):
        events.put(event_line(kind, **fields))

    def worker():
        try:
            if os.environ.get("TENON_LLM_FAULT", "").strip() == "bad-ndjson":
                events.put("this line is deliberately not a JSON object")
                emit("finished", finishReason="error", totalTokens=0)
                with LOCK:
                    SESSIONS[session_id].update({"progress": 100, "state": "error", "stage": "failed"})
                return

            chunks = []

            def on_text(text):
                chunks.append(text)
                emit("token", delta=text[:2000])

            def on_heartbeat():
                emit("thought", delta="waiting for LLM (liveness heartbeat)")

            got = run_llm(prompt, on_text, on_heartbeat)
            if not got:
                emit("error", message="LLM command produced no output")
                emit("finished", finishReason="error", totalTokens=0)
                with LOCK:
                    SESSIONS[session_id].update({"progress": 100, "state": "error", "stage": "failed"})
                return

            card = {
                "type": "team-task-board",
                "version": 1,
                "cardId": "llm-card-%s-%d" % (session_id, task_no),
                "rev": 1,
                "title": "LLM task #%d" % task_no,
                "progress": 100,
                "summary": "\n".join(got)[:200],
                "items": [
                    {"id": "1", "label": "dispatch prompt to LLM", "status": "done", "assignee": "@llm-driver"},
                    {"id": "2", "label": "stream LLM output", "status": "done", "assignee": "@llm-driver"},
                ],
            }
            emit("card", card=card)
            emit("finished", finishReason="stop", totalTokens=len(got))
            with LOCK:
                SESSIONS[session_id].update({"progress": 100, "state": "done", "stage": "done"})
        except LlmError as e:
            emit("error", message="LLM call failed: " + str(e))
            emit("finished", finishReason="error", totalTokens=0)
            with LOCK:
                SESSIONS[session_id].update({"progress": 100, "state": "error", "stage": "failed"})
        except Exception as e:
            emit("error", message="LLM call crashed: " + str(e))
            emit("finished", finishReason="error", totalTokens=0)
            with LOCK:
                SESSIONS[session_id].update({"progress": 100, "state": "error", "stage": "failed"})
        finally:
            events.put(None)

    emit("thought", delta="dispatching prompt to external LLM")
    threading.Thread(target=worker, daemon=True).start()
    while True:
        line = events.get()
        if line is None:
            break
        yield line


# ---------------------------------------------------------------- IPC server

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
            self._send_json(200, {"ok": True, "plugin": "llm-task"})
        else:
            self._send_json(404, {"error": "not-found"})

    def do_POST(self):
        payload = self._read_json()
        path = self.path.rstrip("/")
        if path == "/session/open":
            self._send_json(200, handle_session_open(payload))
        elif path == "/task/execute":
            session_id = str(payload.get("sessionId") or "")
            prompt = str(payload.get("prompt") or "")
            self._send_ndjson(handle_execute(session_id, prompt))
        elif path == "/task/action":
            print(LOG + " action received: %s (decided by %s)" % (
                payload.get("actionId"), payload.get("decidedBy")), flush=True)
            self._send_json(200, {"ok": True})
        elif path == "/task/queryProgress":
            session_id = str(payload.get("sessionId") or "")
            with LOCK:
                snap = SESSIONS.get(session_id)
            if not snap:
                self._send_json(200, None)
            else:
                self._send_json(200, {
                    "sessionId": session_id,
                    "state": snap["state"],
                    "stage": snap["stage"],
                    "progressPercent": snap["progress"],
                })
        else:
            self._send_json(404, {"error": "not-found"})

    def log_message(self, fmt, *args):
        print(LOG + " " + fmt % args, flush=True)


def main():
    manifest = load_manifest()
    token = find_token()
    if not token:
        print(LOG + " no token found; cannot register", flush=True)
        return 2

    port = int(os.environ.get("TENON_PLUGIN_PORT", "0"))
    server = ThreadingHTTPServer(("127.0.0.1", port), IpcHandler)
    server.daemon_threads = True
    bound_port = server.server_address[1]
    print(LOG + " IPC listening on 127.0.0.1:%d" % bound_port, flush=True)
    print(LOG + " LLM command configured: %s" % bool(os.environ.get("TENON_LLM_COMMAND", "").strip()), flush=True)

    if not register(manifest, bound_port, token):
        server.server_close()
        return 1

    def on_term(signum, frame):
        print(LOG + " shutting down", flush=True)
        unregister(manifest["pluginId"], token)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)

    server.serve_forever()
    server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
