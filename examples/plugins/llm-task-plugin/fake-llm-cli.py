#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Deterministic stand-in for an external LLM CLI (CI / offline repeatability).

It is invoked through exactly the same path as a real CLI:

    python3 fake-llm-cli.py "${prompt}"

Its output is NOT an echo of the prompt. Each line is a marker derived from a hash
of the prompt, so a test can prove the prompt really crossed the process boundary
and that the plugin is streaming CLI output instead of repeating the request.

Fault injection for the reverse-path checks (environment only):
  FAKE_LLM_FAIL=1        exit non-zero with a diagnostic on stderr
  FAKE_LLM_DELAY_S=<n>   sleep before emitting anything (heartbeat observation)
  FAKE_LLM_EMPTY=1       exit zero with no output
"""

import hashlib
import os
import sys
import time


def main():
    prompt = sys.argv[1] if len(sys.argv) > 1 else ""
    if os.environ.get("FAKE_LLM_FAIL"):
        sys.stderr.write("fake LLM deliberately failed\n")
        return 3
    delay = os.environ.get("FAKE_LLM_DELAY_S", "0").strip()
    try:
        seconds = float(delay)
    except ValueError:
        seconds = 0.0
    if seconds > 0:
        time.sleep(seconds)
    if os.environ.get("FAKE_LLM_EMPTY"):
        return 0
    tag = hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:10]
    print("LLM-FAKE-THINK::" + tag)
    print("LLM-FAKE-ANSWER::" + tag + "::analysis-complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
