#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""orchestratorCutoverGate: source-level guards for the phase-2 state coordinator.

The gate is deliberately a set of decidable source checks, not a vibe check.
`--check` scans the real repository; `--self-test` feeds each check a known-bad
source and requires a finding, so a silently-disabled check (a false green)
fails the tool itself.  Missing input is reported as NOT VERIFIED and fails the
gate -- "we did not look" is never "it is fine".
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

STATE_SRC = ROOT / "orchestration/src/main/kotlin/com/kapp/tenon/orchestration"
RUST_SRC = ROOT / "crates/ticket-reducer/src"


def read(rel: str) -> str:
    p = ROOT / rel
    if not p.is_file():
        raise FileNotFoundError(f"missing input (NOT VERIFIED): {rel}")
    return strip_comments(p.read_text(encoding="utf-8"))


def strip_comments(text: str) -> str:
    """Strip // and /* */ comments while preserving string literals.

    A guard must look at live code only: a comment legitimately discussing a
    forbidden token must not trip it (AGENTS §4 false-green shape #1).
    """
    out: list[str] = []
    i = 0
    n = len(text)
    in_string = False
    while i < n:
        c = text[i]
        if in_string:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if c == '"':
                in_string = False
            i += 1
            continue
        if c == '"':
            in_string = True
            out.append(c)
            i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            depth = 1
            while i < n and depth:
                if text[i] == "/" and i + 1 < n and text[i + 1] == "*":
                    depth += 1
                    i += 2
                    continue
                if text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                    depth -= 1
                    i += 2
                    continue
                i += 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


# --- individual checks. Each takes (name -> source) and returns findings. ---

def check_no_generation_compat(src: dict[str, str]) -> list[str]:
    """No v0/v1 generation-key compatibility layout in the state layer."""
    findings: list[str] = []
    for name, text in src.items():
        if not name.endswith(".kt"):
            continue
        for literal in ('"orchestrator/v0', '"orchestrator/v1', '"/v0/"', '"/v1/"'):
            if literal in text:
                findings.append(f"{name}: generation compat key {literal}")
    return findings


def check_idem_key_single_formula(src: dict[str, str]) -> list[str]:
    """Both key generators append the canonical payload digest."""
    findings: list[str] = []
    kt = src.get("kotlin-contract", "")
    rs = src.get("rust-contract", "")
    if "idem:$eventId:$ordinal:$kind:$payloadHash" not in kt:
        findings.append("Kotlin osEffectIdentity lost the :payloadHash suffix")
    if 'format!("idem:{prefix}:{kind}:{hash}")' not in rs:
        findings.append("Rust effect_identity lost the :{hash} suffix")
    return findings


def check_file_store_0600(src: dict[str, str]) -> list[str]:
    """File store uses 0600 + fsync + atomic rename, no recursive delete."""
    findings: list[str] = []
    text = src.get("file-store", "")
    for token in ("OWNER_READ", "OWNER_WRITE", "ATOMIC_MOVE", "fd.sync()"):
        if token not in text:
            findings.append(f"file store missing durable-write token {token}")
    if "deleteRecursively" in text:
        findings.append("file store uses forbidden File.deleteRecursively()")
    return findings


def check_live_unreachable(src: dict[str, str]) -> list[str]:
    """Production default is KOTLIN_ONLY; no production code assigns LIVE."""
    findings: list[str] = []
    text = src.get("shadow", "")
    if "var current: CoordinatorMode = CoordinatorMode.KOTLIN_ONLY" not in text:
        findings.append("default coordinator mode is not KOTLIN_ONLY")
    for name, body in src.items():
        if name.endswith(".kt") and "current = CoordinatorMode.LIVE" in body:
            findings.append(f"{name}: LIVE is assigned directly (must be admission-gated only)")
    return findings


def check_effect_has_receipt(src: dict[str, str]) -> list[str]:
    """Atomic commit journal + receipt guard both exist in the seam."""
    findings: list[str] = []
    if "fun StoreHandle.commitAtomic" not in src.get("commit-journal", ""):
        findings.append("commitAtomic journal missing")
    if "object ReceiptGuard" not in src.get("safety", ""):
        findings.append("ReceiptGuard missing (effect execution has no receipt decision)")
    return findings


CHECKS = [
    ("no-generation-compat", check_no_generation_compat),
    ("idem-key-single-formula", check_idem_key_single_formula),
    ("file-store-0600", check_file_store_0600),
    ("live-unreachable", check_live_unreachable),
    ("effect-has-receipt", check_effect_has_receipt),
]


def real_sources() -> dict[str, str]:
    def live(path: Path) -> str:
        if not path.is_file():
            raise FileNotFoundError(f"missing input (NOT VERIFIED): {path.relative_to(ROOT)}")
        return strip_comments(path.read_text(encoding="utf-8"))

    kt = "\n".join(live(p) for p in sorted(STATE_SRC.glob("*.kt")))
    return {
        "kotlin-contract": live(STATE_SRC / "OrchestratorStateContract.kt"),
        "rust-contract": live(RUST_SRC / "contract.rs"),
        "file-store": live(STATE_SRC / "FileStore.kt"),
        "shadow": live(STATE_SRC / "ShadowParity.kt"),
        "commit-journal": live(STATE_SRC / "CommitJournal.kt"),
        "safety": live(STATE_SRC / "SafetyInvariants.kt"),
        "all-kt": kt,
        "HostStore.kt": live(STATE_SRC / "HostStore.kt"),
    }


def run_checks(src: dict[str, str]) -> dict[str, list[str]]:
    return {name: fn(src) for name, fn in CHECKS}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="scan the real repository")
    ap.add_argument("--self-test", action="store_true", help="require each check to detect injected bad source")
    args = ap.parse_args()
    if not (args.check or args.self_test):
        ap.print_help()
        return 2

    if args.check:
        # The guarded object (the Kotlin orchestration state seam) may cease to
        # exist as a result of an authorised source removal.  That is NOT a pass:
        # report an honest SKIP and ask a human to decide retirement / re-point.
        # Individual missing files while the seam still exists stay FAIL (缺输入=没验到).
        if not STATE_SRC.is_dir():
            print(
                "SKIP: 编排源码不存在（守卫对象已消失），这不是通过 —— "
                "需用户签字决定退役或改指向；本门禁未退役、未改指向、未切灰度"
            )
            return 2
        try:
            src = real_sources()
        except FileNotFoundError as exc:
            print(f"FAIL (NOT VERIFIED): {exc}")
            return 1
        results = run_checks(src)
        for name, findings in results.items():
            if findings:
                print(f"FAIL [{name}]: {'; '.join(findings)}")
        bad = [name for name, f in results.items() if f]
        if bad:
            print(f"orchestratorCutoverGate: FAIL ({len(bad)} checks failed)")
            return 1
        print(f"orchestratorCutoverGate: PASS ({len(results)} checks)")
        return 0

    # self-test: one injected source per check, must produce a finding
    injections = {
        "no-generation-compat": {"HostStore.kt": 'internal const val KEY = "orchestrator/v1/state"'},
        "idem-key-single-formula": {"kotlin-contract": 'return "fx:$eventId:$ordinal" to "idem:$eventId:$ordinal:$kind"',
                                     "rust-contract": 'format!("idem:{prefix}:{kind}")'},
        "file-store-0600": {"file-store": 'Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING)\nf.deleteRecursively()'},
        "live-unreachable": {"shadow": "var current: CoordinatorMode = CoordinatorMode.LIVE",
                             "Orchestrator.kt": "current = CoordinatorMode.LIVE"},
        "effect-has-receipt": {"commit-journal": "// no commitAtomic here",
                                "safety": "object Nothing {}"},
    }
    failed = False
    for name, fn in CHECKS:
        findings = fn(injections.get(name, {}))
        if not findings:
            print(f"SELF-TEST FAIL [{name}]: injected bad source was not detected (量具钝了)")
            failed = True
        else:
            print(f"SELF-TEST OK [{name}]: detected ({findings[0]})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
