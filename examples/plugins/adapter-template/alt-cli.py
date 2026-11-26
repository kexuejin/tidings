#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
"""Second stand-in CLI with JSON-LINES stdout (shipped with the template).

A deliberately different tool: different output shape, different text field. The
shared adapter handles it by config alone (outputFormat: jsonl + textFields), which
is the point of the template — swapping tools never touches adapter code or host.

    python3 alt-cli.py --model <m> <prompt>
"""

import hashlib
import json
import sys


def main():
    args = [a for a in sys.argv[1:]]
    prompt = args[-1] if args else ""
    tag = hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:10]
    print(json.dumps({"kind": "status", "message": "ALT-CLI-START::" + tag}))
    print(json.dumps({"kind": "result", "text": "ALT-CLI-RESULT::" + tag + "::verified"}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
