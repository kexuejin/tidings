#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
"""Generic out-of-process CLI adapter plugin for the Tenon plugin runtime.

This file is TOOL-AGNOSTIC. It never names a CLI, a driver, or a vendor: everything
tool-specific lives in that tool's plugin.yaml (driver reference, CLI entrypoint
template, model flag, output mapping, capabilities) and in its host manifest.json.
To add another CLI, write one more plugin.yaml + manifest.json; do not edit this
file and do not touch the host.

Protocol (unchanged from the existing example plugins, zero host changes):
  register    POST /v1/plugin/register   with the directory's manifest.json
  dispatch    POST /v1/plugin/task       -> host calls plugin /task/execute
  stream      /task/execute              NDJSON lines: thought / token / card /
                                         finished / error (the plugin dialect the
                                         host's ExternalPluginDriver already reads)

Internal vocabulary -> plugin dialect (no new host event type is introduced):
  progress    -> thought
  stream      -> token
  artifact    -> card
  done        -> finished
  error       -> error

Python standard library only; deterministic and offline-CI safe.
"""

import argparse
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

import config_loader

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = "[cli-adapter]"

# ---------------------------------------------------------------- plugin identity / registration


def load_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def find_token():
    env = os.environ.get("TENON_PLUGIN_TOKEN")
    if env:
        return env
    sibling = os.path.join(os.getcwd(), "plugin-token")
    if os.path.isfile(sibling):
        with open(sibling, encoding="utf-8") as handle:
            token = handle.read().strip()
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
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.status, response.read().decode("utf-8")


def register(manifest, port, token):
    body = json.dumps({"manifest": manifest, "httpPort": port}).encode("utf-8")
    headers = {"Authorization": "Bearer " + token}
    deadline = time.time() + 90.0
    while time.time() < deadline:
        try:
            status, text = http_post(control_url() + "/v1/plugin/register", body, headers)
            print(LOG + " registered: HTTP %d %s" % (status, text[:160]), flush=True)
            return status == 200
        except urllib.error.HTTPError as exc:
            print(LOG + " register rejected: HTTP %d %s" % (exc.code, exc.read().decode("utf-8")[:160]), flush=True)
            if exc.code in (400, 401, 403, 503):
                return False
            time.sleep(2.0)
        except (urllib.error.URLError, OSError) as exc:
            print(LOG + " control plane not ready (%s), retrying..." % exc, flush=True)
            time.sleep(2.0)
    print(LOG + " register timed out", flush=True)
    return False


def unregister(plugin_id, token):
    try:
        http_post(
            control_url() + "/v1/plugin/unregister",
            json.dumps({"pluginId": plugin_id}).encode("utf-8"),
            {"Authorization": "Bearer " + token},
            timeout=3,
        )
    except Exception as exc:  # best-effort teardown
        print(LOG + " unregister failed (ignored): %s" % exc, flush=True)


# ---------------------------------------------------------------- config-driven CLI execution

class AdapterError(Exception):
    """A configuration or CLI failure; always reported, never faked into success."""


def resolve_cli(config):
    """Resolve config `cli` to an argv[0]: a template-shipped script (repo-relative
    to this adapter) or a bare command name resolved on PATH. No tool name here.
    """
    name = str(config["cli"]).strip()
    if not name:
        raise AdapterError("config.cli is empty")
    if "/" in name or name.endswith(".py"):
        path = name if os.path.isabs(name) else os.path.join(HERE, name)
        if not os.path.isfile(path):
            raise AdapterError("config.cli points to a missing tool: " + name)
        return path
    return name


def build_argv(config, prompt, model):
    """Expand the entrypoint template into an argv (no shell evaluation)."""
    template = str(config["entrypointTemplate"]).strip()
    try:
        tokens = shlex.split(template)
    except ValueError as exc:
        raise AdapterError("invalid entrypointTemplate: " + str(exc))
    values = {
        "cli": resolve_cli(config),
        "prompt": str(prompt),
        "model": str(model),
        "modelFlag": str(config["modelFlag"]),
    }
    argv = []
    for token in tokens:
        for key, value in values.items():
            token = token.replace("${" + key + "}", value)
        if "${" in token:
            raise AdapterError("unexpanded placeholder in argv: " + token)
        argv.append(token)
    if not argv:
        raise AdapterError("empty argv from entrypointTemplate")
    return argv


def extract_text(line, config):
    """One CLI stdout line -> usable text, selected purely by config outputFormat."""
    stripped = line.strip()
    if not stripped:
        return None
    if config["outputFormat"] == "plain":
        return stripped
    try:
        obj = json.loads(stripped)
    except (ValueError, TypeError):
        return stripped
    fields = config.get("textFields", ["text", "content", "delta", "message"])
    found = []

    def walk(node):
        if isinstance(node, dict):
            for key in fields:
                value = node.get(key)
                if isinstance(value, str) and value.strip():
                    found.append(value.strip())
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(obj)
    return "\n".join(dict.fromkeys(found)) if found else None


def execute(config, prompt, model, emit):
    """Run the configured CLI and stream its output as plugin NDJSON events."""
    emit("thought", delta="dispatching task to configured CLI")
    argv = build_argv(config, prompt, model)
    timeout = 120.0
    raw = os.environ.get("TENON_ADAPTER_TIMEOUT_S", "").strip()
    if raw:
        try:
            candidate = float(raw)
            if candidate > 0:
                timeout = candidate
        except ValueError:
            pass
    try:
        proc = subprocess.Popen(
            argv, cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1,
        )
    except OSError as exc:
        raise AdapterError("cannot start configured CLI: " + str(exc))

    lines = queue.Queue()

    def pump():
        try:
            for line in proc.stdout:
                lines.put(line)
        finally:
            lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    deadline = time.monotonic() + timeout
    chunks = []
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            proc.kill()
            proc.wait(timeout=5)
            raise AdapterError("configured CLI timed out after %ss" % int(timeout))
        try:
            line = lines.get(timeout=min(5.0, remaining))
        except queue.Empty:
            if proc.poll() is not None and lines.empty():
                break
            emit("thought", delta="waiting for CLI output (liveness heartbeat)")
            continue
        if line is None:
            break
        text = extract_text(line, config)
        if text:
            chunks.append(text)
            emit("token", delta=text[:2000])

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
        raise AdapterError("configured CLI exited %s: %s" % (returncode, stderr or "no stderr"))
    if not chunks:
        raise AdapterError("configured CLI produced no usable output")

    # Artifact: one typed card carrying the CLI-derived output, not the prompt echo.
    card = {
        "schema": "cli-adapter-artifact",
        "version": 1,
        "pluginId": config["pluginId"],
        "driver": config["provider"]["driver"],
        "model": model,
        "summary": "\n".join(chunks)[:300],
        "lineCount": len(chunks),
        "items": [{"id": "1", "label": "CLI output captured", "status": "done"}],
    }
    emit("card", card=card)
    emit("finished", finishReason="stop", totalTokens=len(chunks))


# ---------------------------------------------------------------- sessions / IPC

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
            SESSIONS.setdefault(resume, {"state": "running", "stage": "resumed"})
            return {"sessionId": resume, "resumed": True, "createdAt": int(time.time() * 1000)}
        NEXT_SESSION[0] += 1
        session_id = "cli-adapter-session-%d" % NEXT_SESSION[0]
        SESSIONS[session_id] = {"state": "running", "stage": "opened"}
        return {"sessionId": session_id, "resumed": False, "createdAt": int(time.time() * 1000)}


def handle_execute(config, payload):
    session_id = str(payload.get("sessionId") or "")
    prompt = str(payload.get("prompt") or "")
    model = str(payload.get("model") or config["defaultModel"])
    with LOCK:
        SESSIONS.setdefault(session_id, {"state": "running", "stage": "executing"})

    events = queue.Queue()

    def emit(kind, **fields):
        events.put(event_line(kind, **fields))

    def worker():
        try:
            execute(config, prompt, model, emit)
            with LOCK:
                SESSIONS[session_id].update({"state": "done", "stage": "done"})
        except AdapterError as exc:
            emit("error", message="CLI adapter failed: " + str(exc))
            emit("finished", finishReason="error", totalTokens=0)
            with LOCK:
                SESSIONS[session_id].update({"state": "error", "stage": "failed"})
        except Exception as exc:
            emit("error", message="CLI adapter crashed: " + str(exc))
            emit("finished", finishReason="error", totalTokens=0)
            with LOCK:
                SESSIONS[session_id].update({"state": "error", "stage": "failed"})
        finally:
            events.put(None)

    threading.Thread(target=worker, daemon=True).start()
    while True:
        line = events.get()
        if line is None:
            break
        yield line


class IpcHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    config = None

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
            self._send_json(200, {"ok": True, "plugin": "cli-adapter"})
        else:
            self._send_json(404, {"error": "not-found"})

    def do_POST(self):
        payload = self._read_json()
        path = self.path.rstrip("/")
        if path == "/session/open":
            self._send_json(200, handle_session_open(payload))
        elif path == "/task/execute":
            self._send_ndjson(handle_execute(type(self).config, payload))
        elif path == "/task/action":
            self._send_json(200, {"ok": True})
        elif path == "/task/queryProgress":
            session_id = str(payload.get("sessionId") or "")
            with LOCK:
                snap = SESSIONS.get(session_id)
            self._send_json(200, None if not snap else {
                "sessionId": session_id,
                "state": snap["state"],
                "stage": snap["stage"],
                "progressPercent": 100 if snap["state"] in ("done", "error") else 30,
            })
        else:
            self._send_json(404, {"error": "not-found"})

    def log_message(self, fmt, *args):
        print(LOG + " " + fmt % args, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default="plugin.yaml", help="path to this tool's plugin.yaml")
    args = parser.parse_args()
    config_path = args.config if os.path.isabs(args.config) else os.path.join(os.getcwd(), args.config)

    config, errors = config_loader.read_config(config_path)
    if errors:
        for code, message in errors:
            print(LOG + " config %s: %s" % (code, message), flush=True)
        return 2
    # Fail closed if the tool this config points at is not actually present.
    try:
        resolve_cli(config)
    except AdapterError as exc:
        print(LOG + " refusing to start: " + str(exc), flush=True)
        return 2

    manifest_path = os.path.join(os.path.dirname(config_path), "manifest.json")
    manifest = load_json(manifest_path)
    token = find_token()
    if not token:
        print(LOG + " no token found; cannot register", flush=True)
        return 2

    port = int(os.environ.get("TENON_PLUGIN_PORT", "0"))
    server = ThreadingHTTPServer(("127.0.0.1", port), IpcHandler)
    server.daemon_threads = True
    IpcHandler.config = config
    print(LOG + " IPC listening on 127.0.0.1:%d" % server.server_address[1], flush=True)
    print(LOG + " config driven, driver=%s" % config["provider"]["driver"], flush=True)

    if not register(manifest, server.server_address[1], token):
        server.server_close()
        return 1

    def on_term(signum, frame):
        unregister(manifest["pluginId"], token)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    server.serve_forever()
    server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
