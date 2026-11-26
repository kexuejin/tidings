#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""receivePersistenceGate：接收侧落库门（专治「发送成功 ≠ 对方收到」）。

三条判据，缺一不可（stage-gates §6.2 / AGENTS §3）：
  1. **at 列**：messages.log 每行是 `seq\\tat\\tpeer\\tdirection\\tenvelopeJson`。`at` 是
     **落库时刻**，不是信封 `ts`。真机现场曾把「当时没收到、后来补发」读反，判据只看 at。
     缺 at / at 非正整数 ⇒ `missing-at`。
  2. **同一 id**：一条 `dir=out` 必须在**另一端的日志**里有一条 `dir=in` 且 envelope id
     完全相同。只断言「队列清空」会把「补发成功」与「被判坏帧删掉」混为一谈。
     找不到 ⇒ `missing-inbound-id`。
  3. **取值域全遍历**：每种 kind/state 字段的**全部**取值都必须在 `dir=in` 里出现过一次；
     反过来，出现域外取值也要红（AGENTS §3 第 7 种：键在、值不在白名单 ⇒ 整帧静默拒收）。
     值域直接从 Kotlin 单一权威源对象里解析（不是本文件另抄一份），
     新增一个常量却没遍历到 ⇒ `missing-domain-value`。

读不到输入（日志 0 行 / 值域解析 0 项）一律 error —— 空集相等是假绿，不是通过。

用法（工作目录 = 仓库根）：
    python3 tools/receive-persistence-gate.py --check --root .
    python3 tools/receive-persistence-gate.py --check --root . --evidence <path>
    python3 tools/receive-persistence-gate.py --self-test
"""
import argparse
import json
import os
import re
import sys
from typing import Any, Dict, List, Set

HERE = os.path.dirname(os.path.abspath(__file__))
EVIDENCE_REL = "design/runtime-evidence/s8-receive-persistence.json"

# 取值域唯一权威源 = Kotlin object 的 const val 字面量。本门只读，不复制值。
DOMAIN_SOURCES = {
    "ackKind": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/MessageTypes.kt", "AgentAckKinds"),
    "grantScope": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/MessageTypes.kt", "AgentGrantScopes"),
    "grantAccess": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/MessageTypes.kt", "AgentGrantAccess"),
    "offerState": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AgentStateWords.kt", "OfferDeliveryStates"),
    "runState": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AgentStateWords.kt", "AgentRunStates"),
    "execPolicy": ("core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AgentExecPolicies.kt", "AgentExecPolicies"),
}

CONST_RE = re.compile(r'const\s+val\s+\w+\s*(?::\s*String)?\s*=\s*"([^"]*)"')


def extract_domain_values_from_text(text: str, object_name: str) -> Set[str]:
    """从 Kotlin 源文本里解析 object NAME 的 const val 字符串值（括号平衡收尾）。"""
    match = re.search(r'\bobject\s+' + re.escape(object_name) + r'\s*\{', text)
    if match is None:
        raise ValueError(f"Kotlin 源里找不到 object {object_name}（量具读不到 = 没验到）")
    start = match.end()
    depth = 1
    i = start
    while i < len(text) and depth > 0:
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
        i += 1
    if depth != 0:
        raise ValueError(f"object {object_name} 括号不平衡")
    body = text[start:i - 1]
    values = set(CONST_RE.findall(body))
    if not values:
        raise ValueError(f"object {object_name} 里没有 const val 字符串（值域空 = 没验到）")
    return values


def load_domains(root: str) -> Dict[str, Set[str]]:
    domains: Dict[str, Set[str]] = {}
    cache: Dict[str, str] = {}
    for field, (rel, object_name) in DOMAIN_SOURCES.items():
        path = os.path.join(root, rel)
        if path not in cache:
            if not os.path.isfile(path):
                raise ValueError(f"值域源文件缺失：{rel}")
            with open(path, encoding="utf-8") as fh:
                cache[path] = fh.read()
        domains[field] = extract_domain_values_from_text(cache[path], object_name)
    return domains


def check_device_rows(rows: List[Dict[str, Any]]) -> List[str]:
    """at 列 + 同一 id 的双向断言。返回错误列表。"""
    errors: List[str] = []
    if not rows:
        return ["deviceRows 为 0：没有任何真机落库行被检查（空集不是通过）"]
    by_id: Dict[str, List[Dict[str, Any]]] = {}
    for idx, row in enumerate(rows):
        rid = row.get("id")
        at = row.get("at")
        if not isinstance(at, int) or isinstance(at, bool) or at <= 0:
            errors.append(f"deviceRows[{idx}] id={rid}: 缺 at 列或 at 非正整数（got {at!r}）")
        if not isinstance(rid, str) or not rid:
            errors.append(f"deviceRows[{idx}]: 缺 envelope id（同一 id 判据无从比对）")
            continue
        if row.get("direction") not in ("in", "out"):
            errors.append(f"deviceRows[{idx}] id={rid}: direction 非法 {row.get('direction')!r}")
        by_id.setdefault(rid, []).append(row)

    matched = 0
    for rid, group in by_id.items():
        outs = [r for r in group if r.get("direction") == "out"]
        ins = [r for r in group if r.get("direction") == "in"]
        if not outs or not ins:
            errors.append(f"id={rid}: 只有 {'out' if outs else 'in'} 一侧，没有对端落库（发送成功≠对方收到）")
            continue
        matched += 1
    if matched == 0:
        errors.append("0 条消息同时有 out 与 in 的同 id 落库行：接收侧落库从未被证明")
    return errors


def check_domain_rows(rows: List[Dict[str, Any]], domains: Dict[str, Set[str]]) -> List[str]:
    errors: List[str] = []
    if not rows:
        return ["domainRows 为 0：取值域全遍历从未执行（空集不是通过）"]
    for field, expected in domains.items():
        present = {r.get("value") for r in rows
                   if r.get("domain") == field and r.get("direction") == "in"}
        if not present:
            errors.append(f"域 {field}: 0 条 inbound 遍历行（空集不是通过）")
            continue
        missing = expected - present
        unknown = present - expected
        if missing:
            errors.append(f"域 {field}: 漏遍历取值 {sorted(missing)}（Kotlin 单一源有、证据里没有）")
        if unknown:
            errors.append(f"域 {field}: 域外取值 {sorted(unknown)}（键对值不对 = 整帧静默拒收）")
    for idx, row in enumerate(rows):
        at = row.get("at")
        if not isinstance(at, int) or isinstance(at, bool) or at <= 0:
            errors.append(f"domainRows[{idx}]: 缺 at 列或 at 非正整数（落库时刻不可省）")
    return errors


def check(root: str, evidence_path: str) -> int:
    path = evidence_path if os.path.isabs(evidence_path) else os.path.join(root, evidence_path)
    try:
        with open(path, encoding="utf-8") as fh:
            evidence = json.load(fh)
    except (OSError, json.JSONDecodeError) as e:
        print(f"FAIL — 读不了落库证据 {evidence_path}：{e}", file=sys.stderr)
        return 1

    failures: List[str] = []
    try:
        domains = load_domains(root)
    except ValueError as e:
        print(f"FAIL — 取值域读取失败：{e}", file=sys.stderr)
        return 1
    print("取值域（来自 Kotlin 单一源）：" + "; ".join(f"{k}={len(v)}" for k, v in sorted(domains.items())))

    source = evidence.get("source")
    if source not in ("device", "synthetic"):
        failures.append(f"evidence.source 必须是 device 或 synthetic，got {source!r}")
    device_errors = check_device_rows(evidence.get("deviceRows", []))
    failures.extend(device_errors)
    domain_errors = check_domain_rows(evidence.get("domainRows", []), domains)
    failures.extend(domain_errors)

    if source == "synthetic":
        print("WARN — 证据 source=synthetic：量具判据已执行，但**不是真机通过**", file=sys.stderr)

    if failures:
        for f in failures:
            print(f"FAIL {f}", file=sys.stderr)
        print(f"FAIL — receivePersistenceGate {len(failures)} 项未通过", file=sys.stderr)
        return 1
    print(f"OK — {len(evidence.get('deviceRows', []))} 条真机落库行 at 齐全、同 id 双向命中；"
          f"{len(evidence.get('domainRows', []))} 条取值域遍历全覆盖")
    return 0


def self_test() -> int:
    failures = 0

    def show(name: str, ok: bool, detail: str) -> None:
        nonlocal failures
        if ok:
            print(f"  ok   {name} — {detail}")
        else:
            failures += 1
            print(f"  FAIL {name} — {detail}")

    good_rows = [
        {"log": "phone", "seq": 1, "at": 1000, "direction": "out", "id": "m1"},
        {"log": "desktop", "seq": 9, "at": 1100, "direction": "in", "id": "m1"},
    ]
    show("同 id 双向命中", not check_device_rows(good_rows), "out/in 跨端同 id")
    bad_at = [dict(good_rows[0], at=None), good_rows[1]]
    show("缺 at 判红", any("at" in e for e in check_device_rows(bad_at)), str(check_device_rows(bad_at)))
    bad_id = [good_rows[0], dict(good_rows[1], id="other")]
    show("同 id 缺失判红", any("id=" in e for e in check_device_rows(bad_id)), str(check_device_rows(bad_id)))
    show("0 行判红", any("0" in e for e in check_device_rows([])), str(check_device_rows([])))

    # 值域解析：读不到 = 没验到，必须抛错（不是返回空集放行）。
    src = 'object X { const val A = "a"; const val B = "b" }'
    show("Kotlin 值域解析", extract_domain_values_from_text(src, "X") == {"a", "b"}, "a,b")
    try:
        extract_domain_values_from_text("object Y {}", "X")
        show("值域读不到判红", False, "没抛错")
    except ValueError:
        show("值域读不到判红", True, "ValueError")

    domains = {"ackKind": {"queued", "approved", "revoke_session"}}
    good_domain = [
        {"domain": "ackKind", "direction": "in", "value": "queued", "at": 1},
        {"domain": "ackKind", "direction": "in", "value": "approved", "at": 2},
        {"domain": "ackKind", "direction": "in", "value": "revoke_session", "at": 3},
    ]
    show("取值域全遍历通过", not check_domain_rows(good_domain, domains), "3/3")
    bad_missing = good_domain[:-1]
    show("漏一个取值判红", any("漏遍历" in e for e in check_domain_rows(bad_missing, domains)),
         str(check_domain_rows(bad_missing, domains)))
    bad_unknown = good_domain + [{"domain": "ackKind", "direction": "in", "value": "typo", "at": 4}]
    show("域外取值判红", any("域外取值" in e for e in check_domain_rows(bad_unknown, domains)),
         str(check_domain_rows(bad_unknown, domains)))

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("receivePersistenceGate 量具自检全过（at / 同 id / 取值域三种坏输入逐条报红）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="按落库证据执行三条判据")
    ap.add_argument("--self-test", action="store_true", help="量具自检：坏输入必须逐条报红")
    ap.add_argument("--evidence", default=EVIDENCE_REL, help=f"落库证据 JSON（默认 {EVIDENCE_REL}）")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.check:
        return check(os.path.abspath(args.root), args.evidence)
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
