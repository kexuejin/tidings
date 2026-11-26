#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
"""Deterministic stand-in CLI with PLAIN-TEXT stdout (shipped with the template).

Invoked by the adapter through the tool's own entrypoint template; it never knows
about plugins or the host. Output is derived from the prompt hash so a test can
prove the prompt crossed the process boundary rather than being echoed by a plugin.

    python3 fake-cli.py --model <m> <prompt>
"""

import hashlib
import os
import sys


def main():
    args = [a for a in sys.argv[1:]]
    prompt = args[-1] if args else ""
    if os.environ.get("FAKE_CLI_FAIL"):
        sys.stderr.write("fake CLI deliberately failed\n")
        return 3
    tag = hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:10]
    print("CLI-PLAIN-BEGIN::" + tag)
    print("CLI-PLAIN-END::" + tag + "::completed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
