#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""插件写范围声明（writeScope）单一真源校验器 + 量具自检。

单一源
------
字段与取值的唯一机器真源是 agent-contract/plugin-write-scope-spec.json（仿
plugin-port-invoke-spec.json 的纪律）。agent-contract/plugin-write-scope-types.md 是人类可读
typed 语义，其中 ```plugin-write-scope-types 块是字段集的**对拍投影**：本工具把它与 spec 逐项
比对，不另立第二份字段清单。高危写端口清单**不在这里复制**——按 spec.proxy.forbiddenPortsSource
的引用从 plugin-port-invoke-spec.json 读取；受控写端口与它不得有交集。

共享 schema + 每插件配置
------------------------
spec 是共享 schema，每个 manifest.json 的 writeScope 块是每插件配置。本门禁扫描仓库里所有
manifest.json：缺声明 / 野路径 / 越权 allowedRoots 逐条判红。接新插件只改它自己的 manifest。

缺输入 = 没验到 = 红
--------------------
spec / typed 文档 / 被引用的 port-invoke spec 不存在、JSON 不合法、文档缺对拍块、0 份 manifest，
一律非零退出；这里没有 SKIP。

用法（工作目录 = 仓库根）：
    python3 tools/plugin-write-scope-gate.py --check --root .
    python3 tools/plugin-write-scope-gate.py --self-test
"""
import argparse
import copy
import glob
import json
import os
import re
import sys
import tempfile
from typing import Any, Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_REL = "agent-contract/plugin-write-scope-spec.json"
DOC_REL = "agent-contract/plugin-write-scope-types.md"
PORT_INVOKE_SPEC_REL = "agent-contract/plugin-port-invoke-spec.json"

SUPPORTED_SCHEMA = 1
TOP_KEYS = {
    "schemaVersion", "note", "ownership", "declaration", "worktreeOnly",
    "allowedRoots", "enforcement", "proxy",
}
OWNERSHIP_KEYS = {"spec", "typedDoc", "gate", "designSource"}
DECLARATION_KEYS = {"field", "fields", "undeclaredPolicy", "note"}
WORKTREE_ONLY_KEYS = {"requiredValue", "note"}
ALLOWED_ROOTS_KEYS = {"allowedValues", "forbiddenPatternNames", "forbiddenPatterns", "maxRoots", "note"}
ENFORCEMENT_KEYS = {"pathEnforcedValue", "networkOnlyValue", "capabilityTable", "note"}
PROXY_KEYS = {"controlledWritePorts", "forbiddenPortsSource", "auditRequired", "note"}

# 契约断言（不是给插件投影的取值域；取值域只在 spec.json 里）。
EXPECTED_FIELD = "writeScope"
EXPECTED_FIELDS = {"worktreeOnly", "allowedRoots"}
EXPECTED_UNDECLARED = "REJECT_FAIL_CLOSED"
EXPECTED_PATH_ENFORCED = "path-enforced"
EXPECTED_NETWORK_ONLY = "network-only"
EXPECTED_CAPABILITIES = {
    "SEATBELT": "path-enforced",
    "UNSHARE": "network-only",
    "UNAVAILABLE": "network-only",
}
SYMBOL_RE = re.compile(r"^[a-z][a-z0-9-]*$")       # 符号根名：小写字母数字连字符
PORT_SYMBOL_RE = re.compile(r"^[A-Za-z][A-Za-z0-9-]*$")  # 端口名：允许 camelCase，但不许路径/通配符

# 扫描根：仓库里所有真插件 / 样例 / 夹具 / 驱动插件 manifest；排除构建物与工作树缓存。
SCAN_GLOBS = (
    "examples/plugins/**/manifest.json",
    "tools/fixtures/plugin-manifest-gate/**/manifest.json",
    "driver-plugins/**/manifest.json",
)
EXCLUDE_PARTS = {".git", "build", ".gradle", ".agents", ".workbuddy", ".workbuddy-ai", "node_modules"}

# 文档里恰好一个这样的代码块，块内每行 `设置名: 项, 项`。行首锚定避免正文提及误匹配。
DOC_BLOCK_RE = re.compile(r"^[ \t]*```plugin-write-scope-types[ \t]*\n(.*?)^[ \t]*```[ \t]*$", re.S | re.M)


class SpecError(Exception):
    """spec / typed 文档 / manifest 声明不合法。"""


def _req(cond: bool, msg: str) -> None:
    if not cond:
        raise SpecError(msg)


def _exact_keys(obj: Any, keys: set, label: str) -> None:
    _req(isinstance(obj, dict), f"{label} 必须是 JSON 对象")
    missing = keys - set(obj)
    extra = set(obj) - keys
    _req(not missing and not extra, f"{label} 键集不一致：缺 {sorted(missing)} / 多 {sorted(extra)}")


def _str_list(value: Any, label: str, unique: bool = True) -> List[str]:
    _req(isinstance(value, list) and len(value) > 0, f"{label} 必须是非空数组")
    for i, item in enumerate(value):
        _req(isinstance(item, str) and item.strip(), f"{label}[{i}] 必须是非空字符串")
    if unique:
        _req(len(set(value)) == len(value), f"{label} 有重复项：{value}")
    return value


def _note(obj: Any, label: str) -> None:
    _req(isinstance(obj, dict) and isinstance(obj.get("note"), str) and obj["note"].strip(),
         f"{label}.note 必须是非空字符串（单一源的理由要写下来）")


def _positive_int(value: Any, label: str) -> None:
    _req(isinstance(value, int) and not isinstance(value, bool) and value > 0,
         f"{label} 必须是正整数，实际 {value!r}")


# ── spec 结构 + 取值域校验 ──
def validate(spec: Any) -> None:
    _req(isinstance(spec, dict), "spec 顶层必须是 JSON 对象")
    missing = TOP_KEYS - set(spec)
    extra = set(spec) - TOP_KEYS
    _req(not missing, f"顶层缺键：{sorted(missing)}")
    _req(not extra, f"顶层多键：{sorted(extra)}")
    _req(spec["schemaVersion"] == SUPPORTED_SCHEMA,
         f"schemaVersion={spec['schemaVersion']!r}，本 gate 只认 {SUPPORTED_SCHEMA}")

    note = spec["note"]
    _req(isinstance(note, str) and all(s in note for s in ("唯一真源", "投影", "每插件")),
         "note 必须声明唯一真源 / 只投影 / 每插件配置（单一源 + 共享 schema 纪律）")

    owner = spec["ownership"]
    _exact_keys(owner, OWNERSHIP_KEYS, "ownership")
    for k in OWNERSHIP_KEYS:
        _req(isinstance(owner[k], str) and owner[k].strip(), f"ownership.{k} 必须是非空字符串")

    decl = spec["declaration"]
    _exact_keys(decl, DECLARATION_KEYS, "declaration")
    _req(decl["field"] == EXPECTED_FIELD, f"declaration.field 必须是 {EXPECTED_FIELD!r}，实际 {decl['field']!r}")
    _req(set(_str_list(decl["fields"], "declaration.fields")) == EXPECTED_FIELDS,
         f"declaration.fields 必须恰好 {sorted(EXPECTED_FIELDS)}")
    _req(decl["undeclaredPolicy"] == EXPECTED_UNDECLARED,
         f"declaration.undeclaredPolicy 必须是 {EXPECTED_UNDECLARED}，实际 {decl['undeclaredPolicy']!r}")
    _note(decl, "declaration")

    wt = spec["worktreeOnly"]
    _exact_keys(wt, WORKTREE_ONLY_KEYS, "worktreeOnly")
    _req(wt["requiredValue"] is True, "worktreeOnly.requiredValue 必须为 true（只有 true 才承诺只写 worktree）")
    _note(wt, "worktreeOnly")

    ar = spec["allowedRoots"]
    _exact_keys(ar, ALLOWED_ROOTS_KEYS, "allowedRoots")
    allowed_values = _str_list(ar["allowedValues"], "allowedRoots.allowedValues")
    for i, v in enumerate(allowed_values):
        _req(SYMBOL_RE.match(v) is not None,
             f"allowedRoots.allowedValues[{i}]={v!r} 必须是符号名（小写字母数字连字符），不许是路径 / 通配符 / 绝对路径")
    names = _str_list(ar["forbiddenPatternNames"], "allowedRoots.forbiddenPatternNames")
    patterns = ar["forbiddenPatterns"]
    _req(isinstance(patterns, dict), "allowedRoots.forbiddenPatterns 必须是 JSON 对象")
    _req(set(patterns) == set(names),
         f"forbiddenPatterns 的键必须与 forbiddenPatternNames 一致：缺 {sorted(set(names) - set(patterns))} / 多 {sorted(set(patterns) - set(names))}")
    for name in names:
        pat = patterns[name]
        _req(isinstance(pat, str) and pat.strip(), f"forbiddenPatterns.{name} 必须是非空正则字符串")
        try:
            re.compile(pat)
        except re.error as e:
            raise SpecError(f"forbiddenPatterns.{name} 正则编译失败：{e}")
    _positive_int(ar["maxRoots"], "allowedRoots.maxRoots")
    _note(ar, "allowedRoots")

    enf = spec["enforcement"]
    _exact_keys(enf, ENFORCEMENT_KEYS, "enforcement")
    _req(enf["pathEnforcedValue"] == EXPECTED_PATH_ENFORCED,
         f"enforcement.pathEnforcedValue 必须是 {EXPECTED_PATH_ENFORCED!r}")
    _req(enf["networkOnlyValue"] == EXPECTED_NETWORK_ONLY,
         f"enforcement.networkOnlyValue 必须是 {EXPECTED_NETWORK_ONLY!r}")
    table = enf["capabilityTable"]
    _req(isinstance(table, dict) and set(table) == set(EXPECTED_CAPABILITIES),
         f"capabilityTable 键必须恰好 {sorted(EXPECTED_CAPABILITIES)}，实际 {sorted(table) if isinstance(table, dict) else table!r}")
    for k, v in EXPECTED_CAPABILITIES.items():
        _req(table[k] == v, f"capabilityTable.{k} 必须是 {v!r}（能力诚实，不许把 network-only 记成已强制）")
    _note(enf, "enforcement")

    proxy = spec["proxy"]
    _exact_keys(proxy, PROXY_KEYS, "proxy")
    controlled = _str_list(proxy["controlledWritePorts"], "proxy.controlledWritePorts")
    for i, p in enumerate(controlled):
        _req(PORT_SYMBOL_RE.match(p) is not None,
             f"proxy.controlledWritePorts[{i}]={p!r} 必须是端口符号名（受控写端口不是高危写端口的别名）")
    source = proxy["forbiddenPortsSource"]
    _req(isinstance(source, str) and "plugin-port-invoke-spec.json" in source and "forbiddenPortNames" in source,
         "proxy.forbiddenPortsSource 必须引用 port-invoke spec 的 forbiddenPortNames（引用不是复制）")
    _req(proxy["auditRequired"] is True, "proxy.auditRequired 必须为 true（代理面全部记审计）")
    _note(proxy, "proxy")


# ── spec ↔ typed 文档字段集对拍 ──
def parse_typed_doc(text: Any) -> Dict[str, List[str]]:
    _req(isinstance(text, str) and text.strip(), "typed 文档为空")
    blocks = DOC_BLOCK_RE.findall(text)
    _req(len(blocks) == 1, f"typed 文档必须恰好一个 plugin-write-scope-types 块，实际 {len(blocks)} 个")
    parsed: Dict[str, List[str]] = {}
    for line in blocks[0].splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        _req(":" in line, f"字段集块行格式错误：{line!r}（应为 `设置名: 项, 项`）")
        name, rest = line.split(":", 1)
        name = name.strip()
        fields = [f.strip() for f in rest.split(",") if f.strip()]
        _req(name and fields, f"字段集块行缺设置名或项：{line!r}")
        _req(name not in parsed, f"字段集块重复设置名：{name}")
        parsed[name] = fields
    _req(len(parsed) > 0, "字段集块没有任何设置")
    return parsed


def expected_fieldsets(spec: Dict[str, Any]) -> Dict[str, List[str]]:
    return {
        "WriteScopeFields": spec["declaration"]["fields"],
        "AllowedRoot": spec["allowedRoots"]["allowedValues"],
        "ForbiddenRootPattern": spec["allowedRoots"]["forbiddenPatternNames"],
        "EnforcementKind": list(spec["enforcement"]["capabilityTable"].keys()),
        "EnforcementValue": [spec["enforcement"]["pathEnforcedValue"], spec["enforcement"]["networkOnlyValue"]],
        "ControlledWritePort": spec["proxy"]["controlledWritePorts"],
    }


def check_parity(spec: Dict[str, Any], doc_text: Any) -> None:
    doc = parse_typed_doc(doc_text)
    exp = expected_fieldsets(spec)
    missing = sorted(set(exp) - set(doc))
    extra = sorted(set(doc) - set(exp))
    _req(not missing and not extra, f"typed 文档设置集与 spec 不一致：缺 {missing} / 多 {extra}")
    for name in exp:
        a, b = set(exp[name]), set(doc[name])
        _req(a == b, f"{name} 字段集不一致：spec 有而文档缺 {sorted(a - b)} / 文档多出 {sorted(b - a)}")


# ── 每插件 manifest 的 writeScope 声明校验 ──
def validate_manifest_write_scope(manifest: Any, spec: Dict[str, Any], forbidden_ports: List[str]) -> List[str]:
    """返回错误列表；空 = 通过。纯函数，构建期 --check 与 --self-test 共用同一条判据。"""
    errors: List[str] = []
    if not isinstance(manifest, dict):
        return ["manifest 顶层必须是 JSON 对象"]
    field = spec["declaration"]["field"]
    if field not in manifest:
        errors.append(f"WRITE_SCOPE_UNDECLARED：manifest 缺 {field} 声明（缺声明 = 红，不许静默无范围）")
        return errors
    ws = manifest[field]
    if not isinstance(ws, dict):
        errors.append(f"{field} 必须是 JSON 对象")
        return errors
    expected = set(spec["declaration"]["fields"])
    if set(ws) != expected:
        errors.append(f"{field} 字段集不一致：缺 {sorted(expected - set(ws))} / 多 {sorted(set(ws) - expected)}")
        return errors
    if ws["worktreeOnly"] is not spec["worktreeOnly"]["requiredValue"]:
        errors.append("WORKTREE_ONLY_REQUIRED：worktreeOnly 必须为 true（false 不是放宽，是未声明受控写权限）")
    roots = ws["allowedRoots"]
    if not isinstance(roots, list) or not roots:
        errors.append("allowedRoots 必须是非空符号根名数组")
        return errors
    if len(roots) > spec["allowedRoots"]["maxRoots"]:
        errors.append(f"allowedRoots 超过上限 {spec['allowedRoots']['maxRoots']}")
    allowed = set(spec["allowedRoots"]["allowedValues"])
    patterns = spec["allowedRoots"]["forbiddenPatterns"]
    for i, root in enumerate(roots):
        if not isinstance(root, str) or not root.strip():
            errors.append(f"allowedRoots[{i}] 必须是非空字符串")
            continue
        hit = [name for name, pat in patterns.items() if re.search(pat, root)]
        if hit:
            errors.append(f"FORBIDDEN_ROOT_PATTERN：allowedRoots[{i}]={root!r} 命中禁忌模式 {hit}（野路径不许进声明）")
            continue
        if root not in allowed:
            errors.append(f"OUT_OF_DOMAIN_ROOT：allowedRoots[{i}]={root!r} 不在 allowedValues {sorted(allowed)} 内（越权根）")
    # 受控写端口与高危端口不得有交集（引用 port-invoke spec 的高危清单）。
    overlap = sorted(set(spec["proxy"]["controlledWritePorts"]) & set(forbidden_ports))
    if overlap:
        errors.append(f"CONTROLLED_WRITE_IS_HIGH_RISK：受控写端口与高危端口交集 {overlap}")
    return errors


# ── 完整门禁入口（缺输入 = 红，不 SKIP） ──
def load_json(root: str, rel: str) -> Any:
    path = os.path.join(root, rel)
    if not os.path.isfile(path):
        raise SpecError(f"真源不存在：{path}（缺输入 = 没验到，判红不是 SKIP）")
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_doc(root: str) -> str:
    path = os.path.join(root, DOC_REL)
    if not os.path.isfile(path):
        raise SpecError(f"typed 文档不存在：{path}（缺输入 = 没验到，判红不是 SKIP）")
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def forbidden_ports_of(root: str) -> List[str]:
    """按 spec.proxy.forbiddenPortsSource 的引用读 port-invoke spec，不复制高危清单。"""
    spec = load_json(root, SPEC_REL)
    source = spec["proxy"]["forbiddenPortsSource"]
    rel = source.split("#", 1)[0]
    inv = load_json(root, rel)
    try:
        names = inv["portKinds"]["highRiskWrite"]["forbiddenPortNames"]
    except (KeyError, TypeError) as e:
        raise SpecError(f"被引用的高危端口清单路径不可读：{source}（{e}）")
    if not isinstance(names, list) or not names:
        raise SpecError(f"被引用的高危端口清单为空：{source}")
    return names


def manifest_files(root: str) -> List[str]:
    found: List[str] = []
    for pattern in SCAN_GLOBS:
        for path in glob.glob(os.path.join(root, pattern), recursive=True):
            # 排除段只对「相对仓库根」的路径判定：工作树本身可能位于 .agents/ 下，
            # 用绝对路径判定会把整仓文件全排除掉（空集合 = 假绿）。
            rel = os.path.relpath(path, root)
            if EXCLUDE_PARTS & set(os.path.normpath(rel).split(os.sep)):
                continue
            found.append(path)
    return sorted(set(found))


def run_check(root: str) -> Dict[str, Any]:
    spec = load_json(root, SPEC_REL)
    doc = load_doc(root)
    forbidden = forbidden_ports_of(root)
    validate(spec)
    check_parity(spec, doc)
    files = manifest_files(root)
    _req(len(files) > 0, "0 份 manifest：空集合通过是假绿")
    bad: List[str] = []
    for path in files:
        with open(path, encoding="utf-8") as fh:
            try:
                manifest = json.load(fh)
            except json.JSONDecodeError as e:
                bad.append(f"{os.path.relpath(path, root)}: 坏 JSON {e}")
                continue
        for err in validate_manifest_write_scope(manifest, spec, forbidden):
            bad.append(f"{os.path.relpath(path, root)}: {err}")
    _req(not bad, "每插件 writeScope 声明校验失败：\n  " + "\n  ".join(bad))
    return {"spec": spec, "manifests": len(files), "forbidden": forbidden}


# ── 量具自检 ──
BASE_SPEC: Dict[str, Any] = {
    "schemaVersion": 1,
    "note": "self-test 唯一真源；宿主/插件只投影，共享 schema + 每插件配置。",
    "ownership": {
        "spec": "agent-contract/plugin-write-scope-spec.json",
        "typedDoc": "agent-contract/plugin-write-scope-types.md",
        "gate": "tools/plugin-write-scope-gate.py",
        "designSource": "design/PLUGIN-WRITE-SCOPE-SPEC.md",
    },
    "declaration": {
        "field": "writeScope", "fields": ["worktreeOnly", "allowedRoots"],
        "undeclaredPolicy": "REJECT_FAIL_CLOSED", "note": "self-test",
    },
    "worktreeOnly": {"requiredValue": True, "note": "self-test"},
    "allowedRoots": {
        "allowedValues": ["quest-worktree", "artifacts"],
        "forbiddenPatternNames": ["ABSOLUTE_PATH", "PARENT_TRAVERSAL", "WILDCARD", "HOME_EXPANSION", "WINDOWS_DRIVE"],
        "forbiddenPatterns": {
            "ABSOLUTE_PATH": "^/", "PARENT_TRAVERSAL": "\\.\\.", "WILDCARD": "\\*",
            "HOME_EXPANSION": "^~", "WINDOWS_DRIVE": "^[A-Za-z]:",
        },
        "maxRoots": 8, "note": "self-test",
    },
    "enforcement": {
        "pathEnforcedValue": "path-enforced", "networkOnlyValue": "network-only",
        "capabilityTable": {"SEATBELT": "path-enforced", "UNSHARE": "network-only", "UNAVAILABLE": "network-only"},
        "note": "self-test",
    },
    "proxy": {
        "controlledWritePorts": ["appendLedger"],
        "forbiddenPortsSource": "agent-contract/plugin-port-invoke-spec.json#/portKinds/highRiskWrite/forbiddenPortNames",
        "auditRequired": True, "note": "self-test",
    },
}

BASE_DOC = """# typed 语义 self-test

```plugin-write-scope-types
WriteScopeFields: worktreeOnly, allowedRoots
AllowedRoot: quest-worktree, artifacts
ForbiddenRootPattern: ABSOLUTE_PATH, PARENT_TRAVERSAL, WILDCARD, HOME_EXPANSION, WINDOWS_DRIVE
EnforcementKind: SEATBELT, UNSHARE, UNAVAILABLE
EnforcementValue: path-enforced, network-only
ControlledWritePort: appendLedger
```
"""

FORBIDDEN_PORTS = ["ffOnlyMerge", "sqlDelightWrite", "crossDeviceNotify", "cancelResume"]


def good_manifest() -> Dict[str, Any]:
    return {
        "pluginId": "p", "name": "P",
        "writeScope": {"worktreeOnly": True, "allowedRoots": ["quest-worktree"]},
    }


def self_test() -> int:
    failures = 0
    checked = 0
    caught = 0
    oks = 0

    def expect_ok(name: str, spec: Dict[str, Any], doc: str) -> None:
        nonlocal failures, oks
        try:
            validate(spec)
            check_parity(spec, doc)
            oks += 1
            print(f"  ok   {name} 良性输入放行")
        except (SpecError, KeyError, TypeError) as e:
            failures += 1
            print(f"  FAIL {name} 良性输入被误拒：{e}")

    def expect_bad(name: str, mutate=None, doc_mutate=None) -> None:
        nonlocal failures, checked, caught
        checked += 1
        spec = copy.deepcopy(BASE_SPEC)
        doc = BASE_DOC
        if mutate is not None:
            mutate(spec)
        if doc_mutate is not None:
            doc = doc_mutate(BASE_DOC)
        try:
            validate(spec)
            check_parity(spec, doc)
            failures += 1
            print(f"  FAIL {name} 坏输入没被抓住")
        except (SpecError, KeyError, TypeError) as e:
            caught += 1
            print(f"  ok   {name} 坏输入被拒：{str(e)[:90]}")

    def expect_manifest_ok(name: str, manifest: Any) -> None:
        nonlocal failures, oks
        errs = validate_manifest_write_scope(manifest, BASE_SPEC, FORBIDDEN_PORTS)
        if errs:
            failures += 1
            print(f"  FAIL {name} 良性声明被误拒：{errs}")
        else:
            oks += 1
            print(f"  ok   {name} 良性声明放行")

    def expect_manifest_bad(name: str, mutate) -> None:
        nonlocal failures, checked, caught
        checked += 1
        manifest = good_manifest()
        mutate(manifest)
        errs = validate_manifest_write_scope(manifest, BASE_SPEC, FORBIDDEN_PORTS)
        if errs:
            caught += 1
            print(f"  ok   {name} 坏声明被拒：{errs[0][:90]}")
        else:
            failures += 1
            print(f"  FAIL {name} 坏声明没被抓住")

    def expect_check_bad(name: str, setup) -> None:
        nonlocal failures, checked, caught
        checked += 1
        with tempfile.TemporaryDirectory() as td:
            setup(td)
            try:
                run_check(td)
                failures += 1
                print(f"  FAIL {name} 坏输入没被抓住")
            except (SpecError, json.JSONDecodeError) as e:
                caught += 1
                print(f"  ok   {name} 坏输入被拒：{str(e)[:90]}")

    def write(td: str, rel: str, text: str) -> None:
        path = os.path.join(td, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)

    # ── 良性基线 + 正向钉子 ──
    expect_ok("基线", BASE_SPEC, BASE_DOC)
    extended = copy.deepcopy(BASE_SPEC)
    extended["allowedRoots"]["allowedValues"].append("logs")
    extended["proxy"]["controlledWritePorts"].append("appendMetric")
    ext_doc = BASE_DOC.replace("AllowedRoot: quest-worktree, artifacts",
                               "AllowedRoot: quest-worktree, artifacts, logs")
    ext_doc = ext_doc.replace("ControlledWritePort: appendLedger",
                              "ControlledWritePort: appendLedger, appendMetric")
    expect_ok("加根/加受控写端口只改 spec + 文档（gate 不另立取值域）", extended, ext_doc)

    # ── spec 结构 / 取值域 ──
    expect_bad("schemaVersion 漂移", lambda s: s.update({"schemaVersion": 99}))
    expect_bad("顶层多键", lambda s: s.update({"typoKey": 1}))
    expect_bad("顶层缺键", lambda s: s.pop("enforcement"))
    expect_bad("note 未声明单一源/投影/每插件", lambda s: s.update({"note": "x"}))
    expect_bad("declaration.field 漂移", lambda s: s["declaration"].update({"field": "writes"}))
    expect_bad("declaration.fields 多字段", lambda s: s["declaration"]["fields"].append("ghost"))
    expect_bad("undeclaredPolicy 放宽", lambda s: s["declaration"].update({"undeclaredPolicy": "ACCEPT_WARN"}))
    expect_bad("worktreeOnly.requiredValue 放宽", lambda s: s["worktreeOnly"].update({"requiredValue": False}))
    expect_bad("allowedValues 写成绝对路径", lambda s: s["allowedRoots"].update({"allowedValues": ["/etc"]}))
    expect_bad("forbiddenPatternNames 缺项", lambda s: s["allowedRoots"]["forbiddenPatternNames"].remove("WILDCARD"))
    expect_bad("forbiddenPatterns 正则编译不过", lambda s: s["allowedRoots"]["forbiddenPatterns"].update({"WILDCARD": "["}))
    expect_bad("maxRoots 非正", lambda s: s["allowedRoots"].update({"maxRoots": 0}))
    expect_bad("pathEnforcedValue 漂移", lambda s: s["enforcement"].update({"pathEnforcedValue": "enforced"}))
    expect_bad("networkOnlyValue 漂移", lambda s: s["enforcement"].update({"networkOnlyValue": "network"}))
    expect_bad("capabilityTable 缺 UNSHARE", lambda s: s["enforcement"]["capabilityTable"].pop("UNSHARE"))
    expect_bad("capabilityTable 把 Linux 记成已强制", lambda s: s["enforcement"]["capabilityTable"].update({"UNSHARE": "path-enforced"}))
    expect_bad("controlledWritePorts 空", lambda s: s["proxy"].update({"controlledWritePorts": []}))
    expect_bad("forbiddenPortsSource 不再引用 port-invoke", lambda s: s["proxy"].update({"forbiddenPortsSource": "local-copy"}))
    expect_bad("auditRequired 放宽", lambda s: s["proxy"].update({"auditRequired": False}))

    # ── typed 文档对拍 ──
    expect_bad("文档缺对拍块", doc_mutate=lambda d: d.replace("```plugin-write-scope-types", "```other-kind"))
    expect_bad("文档重复对拍块", doc_mutate=lambda d: d + d[d.index("```plugin-write-scope-types"):])
    expect_bad("文档 AllowedRoot 少一项", doc_mutate=lambda d: d.replace(
        "AllowedRoot: quest-worktree, artifacts", "AllowedRoot: quest-worktree"))
    expect_bad("文档 EnforcementKind 多一项", doc_mutate=lambda d: d.replace(
        "EnforcementKind: SEATBELT, UNSHARE, UNAVAILABLE", "EnforcementKind: SEATBELT, UNSHARE, UNAVAILABLE, FREEBSD"))

    # ── 每插件声明：正常 + 反向注入 ──
    expect_manifest_ok("合法 writeScope 声明", good_manifest())
    expect_manifest_ok("两个符号根都合法", {
        "writeScope": {"worktreeOnly": True, "allowedRoots": ["quest-worktree", "artifacts"]}})
    expect_manifest_bad("缺声明", lambda m: m.pop("writeScope"))
    expect_manifest_bad("野路径（绝对路径）", lambda m: m["writeScope"].update({"allowedRoots": ["/etc/passwd"]}))
    expect_manifest_bad("野路径（父目录穿越）", lambda m: m["writeScope"].update({"allowedRoots": ["../main-repo"]}))
    expect_manifest_bad("野路径（通配符）", lambda m: m["writeScope"].update({"allowedRoots": ["quest-*"]}))
    expect_manifest_bad("越权 allowedRoots（main-repo）", lambda m: m["writeScope"].update({"allowedRoots": ["main-repo"]}))
    expect_manifest_bad("worktreeOnly=false", lambda m: m["writeScope"].update({"worktreeOnly": False}))
    expect_manifest_bad("allowedRoots 多一个键", lambda m: m["writeScope"].update({"mode": "wide"}))
    expect_manifest_bad("allowedRoots 为空", lambda m: m["writeScope"].update({"allowedRoots": []}))

    # ── 整条 --check 的缺输入 ──
    expect_check_bad("spec 缺失", lambda td: None)
    expect_check_bad("typed 文档缺失", lambda td: write(td, SPEC_REL, json.dumps(BASE_SPEC, ensure_ascii=False)))
    expect_check_bad("spec JSON 不合法", lambda td: (
        write(td, SPEC_REL, "{ this is not json"), write(td, DOC_REL, BASE_DOC)))
    expect_check_bad("0 份 manifest", lambda td: (
        write(td, SPEC_REL, json.dumps(BASE_SPEC, ensure_ascii=False)),
        write(td, DOC_REL, BASE_DOC),
        write(td, "agent-contract/plugin-port-invoke-spec.json",
              json.dumps({"portKinds": {"highRiskWrite": {"forbiddenPortNames": FORBIDDEN_PORTS}}}, ensure_ascii=False))))

    total = checked + oks
    if failures or caught != checked:
        print(f"量具自检失败：{failures} 项误判 / {checked - caught} 项坏注入放行（共 {checked} 条注入）")
        return 1
    print(f"量具自检全过：{caught}/{checked} 条坏注入逐条判红，{oks} 条良性输入放行（总计 {total} 条检查）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="plugin-write-scope 单一源门禁 + 量具自检")
    ap.add_argument("--check", action="store_true", help="门禁：spec 结构/取值域 + 对拍 + 每插件 writeScope 声明")
    ap.add_argument("--self-test", action="store_true", help="量具自检：已知坏输入必须逐条报红")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.check:
        print("请给 --check / --self-test 之一", file=sys.stderr)
        return 2
    try:
        result = run_check(os.path.abspath(args.root))
        spec = result["spec"]
        print(
            f"plugin-write-scope 单一真源校验通过：schemaVersion={spec['schemaVersion']}、"
            f"{len(spec['declaration']['fields'])} 个声明字段 / "
            f"{len(spec['allowedRoots']['allowedValues'])} 个符号根 / "
            f"{len(spec['enforcement']['capabilityTable'])} 档能力（Linux=network-only 诚实标注）/ "
            f"{len(spec['proxy']['controlledWritePorts'])} 个受控写端口（与 {len(result['forbidden'])} 个高危端口无交集）；"
            f"{result['manifests']} 份 manifest 的 writeScope 声明逐条通过；typed 文档字段集逐项一致。"
        )
    except (SpecError, json.JSONDecodeError) as e:
        print(f"plugin-write-scope 校验失败：{e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
