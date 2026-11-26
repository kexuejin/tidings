#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""entitySpecParityGate：三栈实体/取值域单一源守卫（ARCH-B / A5）。

真源 `agent-contract/entity-spec.json` 定义 Conversation/Message/TaskCard 的规范字段与
取值域。三栈源码里的常量/字段只是**被钉住的投影**，不是各自维护的第二份真源：

  * Rust  crates/ui-data/src/lib.rs      — STATUSES / SOURCES / PUSH_TARGETS / PUSH_ON / ACTIONS
  * TS    desktop-native/ui/src/board.ts — STATUSES（看板 5 列）
  * Kotlin core CodecMsg.kt              — GroupAgentStates（jvmTest 里另有实体字段守卫）

改任一栈的枚举/字段不同步 ⇒ 红。`:entitySpecSelfTest` 用真实真源 + 注入坏值验证量具本身有效。

用法（工作目录 = 仓库根）：
    python3 tools/entity-spec-parity-gate.py --check --root .
    python3 tools/entity-spec-parity-gate.py --self-test --root .
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from typing import Dict, List, Optional, Set, Tuple

SPEC_REL = "agent-contract/entity-spec.json"
STACKS = ("rust", "ts", "kotlin")
FIELD_RE = {
    "rust": lambda alias: re.compile(r"\bpub\s+" + re.escape(alias) + r"\s*:"),
    "ts": lambda alias: re.compile(r"\b" + re.escape(alias) + r"\s*\??\s*:"),
    "kotlin": lambda alias: re.compile(r"\bval\s+" + re.escape(alias) + r"\s*:"),
}
QUOTED = re.compile(r"""["']([^"']+)["']""")
# senderId 的身份形态写在真源的 note 里；此前 gate 只比字段集/取值域，不读 note，
# 于是 note 敢写 `bot:<kind>` 两段而写侧实际只产三段（A7）。形态断言就落在这里。
SENDER_NOTE_FORMS = re.compile(r"`([^`]*bot:[^`]*)`")
SENDER_ID_THREE_SEG = re.compile(r"bot:<[^<>:]+>:<[^<>:]+>")
SENDER_ID_TWO_SEG = re.compile(r"bot:<[^<>:]+>")


def load_spec(root: str) -> dict:
    path = os.path.join(root, SPEC_REL)
    if not os.path.isfile(path):
        raise ValueError(f"真源缺失：{SPEC_REL}（缺输入=没验到）")
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    if not isinstance(doc.get("domains"), dict) or not doc["domains"]:
        raise ValueError("entity-spec.json 的 domains 不能为空（空账本不是通过）")
    if not isinstance(doc.get("entities"), dict) or not doc["entities"]:
        raise ValueError("entity-spec.json 的 entities 不能为空（空账本不是通过）")
    return doc


def read_source(root: str, rel: str) -> str:
    path = os.path.join(root, rel)
    if not os.path.isfile(path):
        raise ValueError(f"投影源码缺失：{rel}（缺输入=没验到）")
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def extract_values(source: str, decl: dict) -> List[str]:
    """按声明的抽取模式从投影源码取值。mode=bracket 取括号/方括号内容里的引号串；
    mode=matches 收全部正则捕获组。"""
    mode = decl.get("mode")
    pattern = decl.get("pattern")
    if mode not in ("bracket", "matches") or not pattern:
        raise ValueError(f"非法抽取声明：{decl!r}")
    if mode == "matches":
        return [m.group(1) for m in re.finditer(pattern, source, re.S)]
    m = re.search(pattern, source, re.S)
    if m is None:
        raise ValueError(f"投影里找不到声明锚点：{pattern}")
    return QUOTED.findall(m.group(1))


def sender_note_issues(spec: dict) -> List[str]:
    """Message.senderId.note 里的身份形态断言（语义真源，字段集对拍看不到）。"""
    field = spec.get("entities", {}).get("Message", {}).get("fields", {}).get("senderId", {})
    note = field.get("note")
    if not isinstance(note, str) or not note.strip():
        return ["Message.senderId.note 缺失：bot 身份形态没有真源说明"]
    forms = SENDER_NOTE_FORMS.findall(note)
    if not any(SENDER_ID_THREE_SEG.fullmatch(form) for form in forms):
        return [f"Message.senderId.note 缺三段写侧形态 `bot:<hostNodeId>:<agentId>`：{note}"]
    if any(SENDER_ID_TWO_SEG.fullmatch(form) for form in forms) and not re.search(r"读侧|历史", note):
        return [f"Message.senderId.note 写了两段 bot:<kind> 却没标「仅读侧兼容/历史」：{note}"]
    return []


def spec_issues(spec: dict) -> List[str]:
    """真源自身的结构判据：空集/重复值/空别名都算坏规格。"""
    out: List[str] = []
    out.extend(sender_note_issues(spec))
    for name, dom in spec["domains"].items():
        values = dom.get("values")
        if not isinstance(values, list) or not values:
            out.append(f"domain {name} 的 values 不能为空")
            continue
        if len(set(values)) != len(values):
            out.append(f"domain {name} 有重复取值：{values}")
        if not dom.get("declarations"):
            out.append(f"domain {name} 没有任何栈的投影声明（没验到≠通过）")
        for stack, decl in dom["declarations"].items():
            if stack not in STACKS:
                out.append(f"domain {name} 声明了未知栈 {stack}")
            if not decl.get("file") or not decl.get("pattern"):
                out.append(f"domain {name}.{stack} 缺 file/pattern")
    for name, entity in spec["entities"].items():
        fields = entity.get("fields")
        if not isinstance(fields, dict) or not fields:
            out.append(f"entity {name} 的 fields 不能为空")
            continue
        if not entity.get("projectionFiles"):
            out.append(f"entity {name} 缺 projectionFiles")
        for field, meta in fields.items():
            aliases = meta.get("aliases")
            if not isinstance(aliases, dict):
                out.append(f"{name}.{field} 缺 aliases")
                continue
            if all(v is None for v in aliases.values()):
                out.append(f"{name}.{field} 三栈全无投影（死字段？）")
            for stack, alias in aliases.items():
                if alias is not None and stack not in STACKS:
                    out.append(f"{name}.{field} 声明了未知栈 {stack}")
    return out


def parity_issues(spec: dict, sources: Dict[str, str]) -> List[str]:
    out: List[str] = []
    for name, dom in spec["domains"].items():
        want = dom["values"]
        for stack, decl in dom["declarations"].items():
            if stack not in sources:
                continue
            got = extract_values(sources[stack], decl)
            if len(got) != len(set(got)):
                out.append(f"{stack} 投影 {name} 有重复取值：{got}")
            if set(got) != set(want) or len(got) != len(want):
                out.append(f"{stack} 投影 {name} 与真源漂移：spec={want} {stack}={got}（{decl['file']}）")

    for name, entity in spec["entities"].items():
        for stack, rel in entity.get("projectionFiles", {}).items():
            if rel is None or stack not in sources:
                continue
            body = sources[stack]
            for field, meta in entity["fields"].items():
                alias = meta.get("aliases", {}).get(stack)
                if alias is None:
                    continue
                # 点号别名（payload.text）：逐段判，第一段按字段声明，其余按源码里出现过的 token。
                for idx, part in enumerate(alias.split(".")):
                    if idx == 0:
                        if not FIELD_RE[stack](part).search(body):
                            out.append(f"{stack} 投影缺字段 {name}.{field}（期望 `{alias}`，{rel}）")
                    elif part not in body:
                        out.append(f"{stack} 投影缺嵌套 token {name}.{field}（期望 `{alias}` 里的 `{part}`，{rel}）")
    return out


def collect_sources(spec: dict, root: str) -> Dict[str, str]:
    """按需读取每个栈涉及的文件；同一栈多文件拼接后判定。"""
    wanted: Dict[str, Set[str]] = {s: set() for s in STACKS}
    for dom in spec["domains"].values():
        for stack, decl in dom["declarations"].items():
            if stack in wanted:
                wanted[stack].add(decl["file"])
    for entity in spec["entities"].values():
        for stack, rel in entity.get("projectionFiles", {}).items():
            if rel is not None and stack in wanted:
                wanted[stack].add(rel)
    out: Dict[str, str] = {}
    for stack, rels in wanted.items():
        if rels:
            out[stack] = "\n".join(read_source(root, rel) for rel in sorted(rels))
    return out


def run(root: str, injected_spec: Optional[dict] = None, injected_sources: Optional[Dict[str, str]] = None) -> List[str]:
    spec = injected_spec if injected_spec is not None else load_spec(root)
    problems = spec_issues(spec)
    if problems:
        return problems
    sources = injected_sources if injected_sources is not None else collect_sources(spec, root)
    return parity_issues(spec, sources)


def self_test(root: str) -> int:
    try:
        spec = load_spec(root)
        sources = collect_sources(spec, root)
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(f"FAIL — self-test 读不到真源/投影：{e}", file=sys.stderr)
        return 1
    failures = 0

    def show(name: str, want_bad: bool, got: List[str]) -> None:
        nonlocal failures
        ok = bool(got) == want_bad
        print(("  ok   " if ok else "  FAIL ") + name + " — " + (str(got[:2]) if got else "无命中"))
        if not ok:
            failures += 1

    show("真实真源 + 三栈投影放行", False, run(root, spec, sources))

    # 1) spec 自身坏：空域 / 重复值 / 死字段。
    bad_spec = json.loads(json.dumps(spec))
    bad_spec["domains"]["taskCardStatus"]["values"] = ["open", "doing"]
    show("真源少一个状态判红", True, run(root, bad_spec, sources))
    bad_spec = json.loads(json.dumps(spec))
    bad_spec["domains"]["taskCardStatus"]["values"].append("open")
    show("真源值重复判红", True, run(root, bad_spec, sources))

    # 2) Rust 投影漂移：把 STATUSES 改回 4 值（本轮真实冲突）。
    drifted = dict(sources)
    rust_rel = spec["domains"]["taskCardStatus"]["declarations"]["rust"]["file"]
    drifted["rust"] = sources["rust"].replace(
        'pub const STATUSES: &[&str] = &["open", "doing", "approval", "done", "blocked"];',
        'pub const STATUSES: &[&str] = &["open", "doing", "blocked", "done"];',
    )
    show("Rust STATUSES 退回 4 值判红", True, run(root, spec, drifted))

    # 3) TS 投影漂移：看板列去掉 approval。
    drifted = dict(sources)
    drifted["ts"] = sources["ts"].replace(
        "const STATUSES = ['open', 'doing', 'approval', 'done', 'blocked'];",
        "const STATUSES = ['open', 'doing', 'done', 'blocked'];",
    )
    show("TS 看板列去掉 approval 判红", True, run(root, spec, drifted))

    # 4) Kotlin 投影漂移：agentState 四态里改掉一个（真源在 GroupAgentStates 的 const val）。
    #    锚从旧的私有 setOf 字面量迁到公共 object 的常量：取值域提升为公共单一源后，
    #    量具必须仍盯住同一处，否则"门禁在跑、其实什么都放行"。
    drifted = dict(sources)
    drifted["kotlin"] = sources["kotlin"].replace(
        'const val FAILED = "failed"',
        'const val FAILED = "done"',
    )
    show("Kotlin agentState 改一态判红", True, run(root, spec, drifted))

    # 5) 字段漂移：Rust Message.sender_id 改名。
    drifted = dict(sources)
    drifted["rust"] = sources["rust"].replace("pub sender_id: String,", "pub sender: String,")
    show("Rust Message 字段改名判红", True, run(root, spec, drifted))

    # 6) A7 语义漂移：note 退回两段形态 / 两段不标读侧 / note 整个缺失，逐条判红。
    bad_spec = json.loads(json.dumps(spec))
    bad_spec["entities"]["Message"]["fields"]["senderId"]["note"] = (
        "真正的说话者；真人=nodeId，bot=`bot:<kind>`。不是信封 from。"
    )
    show("senderId note 退回两段形态判红", True, run(root, bad_spec, sources))
    bad_spec = json.loads(json.dumps(spec))
    bad_spec["entities"]["Message"]["fields"]["senderId"]["note"] = (
        "bot=`bot:<hostNodeId>:<agentId>`；也接受 `bot:<kind>`。"
    )
    show("senderId note 两段形态未标读侧兼容判红", True, run(root, bad_spec, sources))
    bad_spec = json.loads(json.dumps(spec))
    del bad_spec["entities"]["Message"]["fields"]["senderId"]["note"]
    show("senderId note 缺失判红", True, run(root, bad_spec, sources))

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("entitySpecParityGate 量具自检全过（spec 自身 + 三栈投影 + 字段漂移逐条报红）")
    return 0


def check(root: str) -> int:
    try:
        found = run(root)
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(f"FAIL — entitySpecParityGate 读不到判据：{e}", file=sys.stderr)
        return 1
    if found:
        for line in found:
            print("FAIL " + line, file=sys.stderr)
        return 1
    print("OK — 三栈实体字段/取值域与 entity-spec.json 逐项一致，senderId 身份形态与真源 note 一致")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--root", default=".")
    args = ap.parse_args()
    root = os.path.abspath(args.root)
    if args.self_test:
        return self_test(root)
    if args.check:
        return check(root)
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
