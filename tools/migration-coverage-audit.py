#!/usr/bin/env python3
"""S6 迁移覆盖率台账审计（只读观测 + 新增量具，不改任何已有模块）。

用法（仓库根）：
  python3 tools/migration-coverage-audit.py            # 打印人读报告
  python3 tools/migration-coverage-audit.py --check    # 有假绿声明/缺失 fixture 即红
  python3 tools/migration-coverage-audit.py --json     # 机器可读

判据：native 单元的 case 数必须与入库 fixture 行数逐项相等；若有任何
"全后端 lift / fallback=0 / 删除 fallback / 强制 native"声明就报红 —— 这些是
S6 裁决明确禁止的假绿。缺输入 = 没验到，不冒充通过。
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEDGER = ROOT / "tools/migration-coverage-ledger.json"


def count_json_values(path: Path) -> int:
    """按 JSON 值计数，而不是物理行：record 的自定义输入可能含换行，会产生片段行。"""
    text = path.read_text()
    decoder = json.JSONDecoder()
    idx, count = 0, 0
    while idx < len(text):
        while idx < len(text) and text[idx].isspace():
            idx += 1
        if idx >= len(text):
            break
        _, end = decoder.raw_decode(text, idx)
        idx = end
        count += 1
    return count


def audit() -> tuple[dict, list[str]]:
    ledger = json.loads(LEDGER.read_text())
    errors: list[str] = []
    h = ledger.get("honesty", {})

    for key in ("full_backend_lift_claimed", "full_backend_fallback_zero_claimed",
                "kotlin_fallback_removed", "kill_switch_removed",
                "uncovered_inputs_forced_to_native"):
        if h.get(key) is not False:
            errors.append(f"honesty.{key} must be false (S6 hard boundary)")

    if h.get("full_backend_fallback_rate") != "unmeasured":
        errors.append("full_backend_fallback_rate must be 'unmeasured', not a number")

    references = ledger.get("references", {}).get("stage_evidence", [])
    for rel in references:
        if not (ROOT / rel).is_file():
            errors.append(f"stage evidence missing: {rel}")

    native_units = 0
    total_cases = 0
    for module in ledger.get("modules", []):
        name = module.get("module", "?")
        for unit in module.get("native_units", []):
            native_units += 1
            fixture = unit.get("fixture")
            declared = unit.get("cases", 0)
            if fixture:
                path = ROOT / fixture
                if not path.is_file():
                    errors.append(f"{name}/{unit['id']}: fixture missing: {fixture}")
                    continue
                actual = count_json_values(path)
                if actual != declared:
                    errors.append(f"{name}/{unit['id']}: declared {declared} cases, fixture has {actual}")
                total_cases += actual
            elif declared != 0:
                errors.append(f"{name}/{unit['id']}: declares cases but has no fixture")

    classes = {"A": 0, "B": 0, "C": 0}
    for module in ledger.get("modules", []):
        for path in module.get("kotlin_paths", []):
            cls = path.get("class")
            if cls not in classes:
                errors.append(f"{module.get('module')}/{path.get('path')}: missing A/B/C class")
                continue
            classes[cls] += 1
            blocker = path.get("backend_blocker")
            if cls == "C" and blocker is not False:
                errors.append(f"{module.get('module')}/{path.get('path')}: C class must not be a backend blocker")
            if cls in ("A", "B") and blocker is not True:
                errors.append(f"{module.get('module')}/{path.get('path')}: {cls} class must be a backend blocker")

    report = {
        "schema": ledger.get("schema"),
        "classes": classes,
        "backend_blockers": classes["A"] + classes["B"],
        "modules": len(ledger.get("modules", [])),
        "native_units": native_units,
        "native_replay_cases": total_cases,
        "kotlin_paths": sum(len(m.get("kotlin_paths", [])) for m in ledger.get("modules", [])),
        "honesty": h,
        "ledger_sha256": hashlib.sha256(LEDGER.read_bytes()).hexdigest(),
        "errors": errors,
    }
    return report, errors


def human(report: dict) -> str:
    h = report["honesty"]
    lines = [
        "=== S6 迁移覆盖率台账审计（只读）===",
        f"schema                : {report['schema']}",
        f"模块数                : {report['modules']}",
        f"native 单元数         : {report['native_units']}",
        f"native 录制用例数     : {report['native_replay_cases']}",
        f"暂留 Kotlin code path : {report['kotlin_paths']}（A={report['classes']['A']} B={report['classes']['B']} C={report['classes']['C']}）",
        f"真卡住后端的 path     : {report['backend_blockers']}（C 类已剔除分母）",
        f"全后端 fallback 率    : {h.get('full_backend_fallback_rate')}（不是 0）",
        f"声称全后端 lift       : {h.get('full_backend_lift_claimed')}",
        f"台账 sha256           : {report['ledger_sha256']}",
    ]
    if report["errors"]:
        lines.append("FAIL:")
        lines.extend("  - " + e for e in report["errors"])
    else:
        lines.append("OK — 台账自洽；未发现全后端 lift/fallback=0 的假绿声明")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    report, errors = audit()
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(human(report))
    return 1 if (args.check and errors) else 0


if __name__ == "__main__":
    sys.exit(main())
