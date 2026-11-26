#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Shared sidecar SDK: plugin -> host ``port-invoke`` round trip (P3-FOUNDATION).

This module is a language-agnostic *template*. A plugin author imports this one
file, creates one :class:`PortInvokeHost`, and calls ``host.call_port(name, args)``.
Every piece of protocol boilerplate lives here and is NEVER duplicated in an
individual plugin:

  * request envelope (schemaVersion / callId / port / args / timeoutMs)
  * callId generation (uuid4)
  * reading TENON_CONTROL_URL / TENON_PLUGIN_TOKEN from the environment
  * optional TENON_PORT_INVOKE_TOKEN: the host-issued per-plugin bearer (falls
    back to TENON_PLUGIN_TOKEN, so existing plugins are not broken)
  * Bearer header + POST /v1/plugin/port-invoke
  * response decoding: ok -> result, ok=false -> PortInvokeError(code, message)
  * timeout / transport / schema validation (fail-closed)

Zero third-party dependencies (urllib only, like ping-bot). No personal paths,
no baked-in credentials. Field sets, error codes and the timeout ceiling are
read from the contract at runtime (agent-contract/plugin-port-invoke-spec.json),
so this file never becomes a second definition of the protocol.
"""

import json
import os
import uuid
import urllib.error
import urllib.request

ENV_CONTROL_URL = "TENON_CONTROL_URL"
ENV_PLUGIN_TOKEN = "TENON_PLUGIN_TOKEN"
ENV_PORT_INVOKE_TOKEN = "TENON_PORT_INVOKE_TOKEN"  # host-issued per-plugin bearer (preferred)
ENV_SPEC = "TENON_PORT_INVOKE_SPEC"        # optional explicit spec path
ENV_ROOT = "TENON_PORT_INVOKE_ROOT"        # optional repo root (like TENON_BOT_ROOT)
SPEC_REL = "agent-contract/plugin-port-invoke-spec.json"
ROUTE = "/v1/plugin/port-invoke"


class PortInvokeError(Exception):
    """A port-invoke call failed. ``code`` is a spec error code, never a guess."""

    def __init__(self, code, message, call_id=None, http_status=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.call_id = call_id
        self.http_status = http_status


def locate_spec():
    """Resolve the contract single source (explicit env > repo root > walk up)."""
    explicit = os.environ.get(ENV_SPEC, "").strip()
    if explicit:
        return os.path.abspath(explicit)
    root = os.environ.get(ENV_ROOT, "").strip()
    if root:
        candidate = os.path.join(os.path.abspath(root), SPEC_REL)
        if os.path.isfile(candidate):
            return candidate
    directory = os.path.dirname(os.path.abspath(__file__))
    while True:
        candidate = os.path.join(directory, SPEC_REL)
        if os.path.isfile(candidate):
            return candidate
        parent = os.path.dirname(directory)
        if parent == directory:
            return None
        directory = parent


class PortInvokeHost:
    """One host handle per plugin process; ``call_port`` is the only method authors use."""

    def __init__(self, control_url=None, token=None, spec=None, http_timeout_s=30.0):
        self.control_url = (control_url or os.environ.get(ENV_CONTROL_URL, "")).rstrip("/")
        if not self.control_url:
            raise PortInvokeError("BAD_REQUEST", "TENON_CONTROL_URL is not set")
        # ``token=None`` means "read the environment"; an explicit "" is kept so a
        # plugin can exercise the host's UNAUTHORIZED path in a test (fail-closed).
        # Per-plugin token (issued in the register receipt) wins when present; old
        # plugins that only know TENON_PLUGIN_TOKEN keep working (same Bearer slot).
        if token is None:
            self.token = (os.environ.get(ENV_PORT_INVOKE_TOKEN, "").strip()
                          or os.environ.get(ENV_PLUGIN_TOKEN, "").strip())
        else:
            self.token = token
        spec_doc = spec if spec is not None else self._load_spec()
        self.schema_version = spec_doc["schemaVersion"]
        self.timeout_max_ms = spec_doc["timeout"]["maxMs"]
        self.error_codes = set(spec_doc["errorCodes"]["values"])
        self.request_fields = set(spec_doc["requestEnvelope"]["fields"])
        self.http_timeout_s = http_timeout_s

    @staticmethod
    def port_token_from_registration(registration):
        """Read the host-issued per-plugin token from a successful register receipt.

        Returns None when the host did not issue one (legacy shared-token host):
        the caller then keeps using TENON_PLUGIN_TOKEN. This SDK never persists the
        token — keep it in process memory and pass it as ``token=`` or through
        TENON_PORT_INVOKE_TOKEN. No request-envelope field changes.
        """
        if not isinstance(registration, dict):
            raise PortInvokeError("BAD_REQUEST", "registration receipt is not an object")
        value = registration.get("portInvokeToken")
        if value is None:
            return None
        if not isinstance(value, str) or not value.strip():
            raise PortInvokeError("BAD_REQUEST", "portInvokeToken is not a non-empty string")
        return value.strip()

    @staticmethod
    def _load_spec():
        path = locate_spec()
        if not path or not os.path.isfile(path):
            raise PortInvokeError("BAD_REQUEST", "port-invoke spec missing: " + str(path))
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)

    def call_port(self, port, args=None, timeout_ms=None):
        """Call a host port and return its ``result`` dict; raise on any failure.

        ``timeout_ms`` is passed through verbatim -- the spec says over-limit is
        REJECT_FAIL_CLOSED, so we never clamp it. The host is the single authority
        that decides TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, etc.
        """
        if not self.token:
            raise PortInvokeError("UNAUTHORIZED", "TENON_PLUGIN_TOKEN is not set")
        if args is None:
            args = {}
        if not isinstance(args, dict):
            raise PortInvokeError("BAD_REQUEST", "args must be a JSON object")
        if timeout_ms is None:
            timeout_ms = self.timeout_max_ms
        if not isinstance(timeout_ms, int) or isinstance(timeout_ms, bool) or timeout_ms <= 0:
            raise PortInvokeError("BAD_REQUEST", "timeoutMs must be a positive integer")

        call_id = str(uuid.uuid4())
        envelope = {
            "schemaVersion": self.schema_version,
            "callId": call_id,
            "port": port,
            "args": args,
            "timeoutMs": timeout_ms,
        }
        if set(envelope) != self.request_fields:
            raise PortInvokeError("BAD_REQUEST", "envelope fields drifted from spec")

        body = json.dumps(envelope, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(self.control_url + ROUTE, data=body, method="POST")
        req.add_header("Authorization", "Bearer " + self.token)
        req.add_header("Content-Type", "application/json; charset=utf-8")
        try:
            with urllib.request.urlopen(req, timeout=self.http_timeout_s) as resp:
                status, text = resp.status, resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            status, text = exc.code, exc.read().decode("utf-8")
        except (urllib.error.URLError, OSError) as exc:
            raise PortInvokeError("TIMEOUT", "port-invoke transport failed: " + str(exc), call_id)

        try:
            response = json.loads(text)
        except ValueError:
            raise PortInvokeError("BAD_REQUEST", "response not JSON: " + text[:200], call_id, status)
        if not isinstance(response, dict):
            raise PortInvokeError("BAD_REQUEST", "response is not an object", call_id, status)
        if response.get("schemaVersion") != self.schema_version:
            raise PortInvokeError("BAD_REQUEST", "response schemaVersion mismatch", call_id, status)
        if response.get("callId") != call_id:
            raise PortInvokeError("BAD_REQUEST", "response callId mismatch", call_id, status)
        if response.get("ok") is True:
            if "error" in response:
                raise PortInvokeError("BAD_REQUEST", "ok response carries error", call_id, status)
            return response.get("result")
        if response.get("ok") is False:
            error = response.get("error") if isinstance(response.get("error"), dict) else {}
            code = error.get("code")
            if code not in self.error_codes:
                code = "BAD_REQUEST"
            raise PortInvokeError(code, error.get("message") or "port-invoke error", call_id, status)
        raise PortInvokeError("BAD_REQUEST", "ok is not a boolean", call_id, status)
