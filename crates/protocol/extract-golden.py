#!/usr/bin/env python3
"""从 Kotlin 测试源提取 46 条 golden vectors 的机器可读副本（绝不改源数据）。

用法（仓库根）：python3 crates/protocol/extract-golden.py
输出：crates/protocol/cases/golden.jsonl
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "core/src/commonTest/kotlin/com/kapp/tenon/core/protocol/GoldenVectorsData.kt"
OUT = Path(__file__).resolve().parent / "cases/golden.jsonl"

PATTERN = re.compile(
    r'GoldenVector\(\s*name = "([^"]+)",.*?known = (true|false),\s*'
    r'decodes = (true|false),\s*reason = (null|"[^"]*"),\s*json = """(.*?)""",\s*\)',
    re.S,
)


def main() -> None:
    rows = []
    for match in PATTERN.finditer(SRC.read_text()):
        name, known, decodes, reason, payload = match.groups()
        rows.append({
            "name": name,
            "known": known == "true",
            "decodes": decodes == "true",
            "reason": None if reason == "null" else reason[1:-1],
            "json": payload,
        })
    if len(rows) != 46 or len({r["name"] for r in rows}) != 46:
        raise SystemExit(f"expected 46 unique golden vectors, got {len(rows)}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n")
    print(f"OK — extracted {len(rows)} golden vectors to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
