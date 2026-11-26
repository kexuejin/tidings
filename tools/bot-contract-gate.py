#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""IM bot 插件↔宿主 typed 契约单一真源校验器 + 量具自检。

单一源
------
字段与取值的唯一机器真源是 agent-contract/bot-contract-spec.json（仿
driver-specs.json / entity-spec.json 的纪律）。agent-contract/bot-contract-types.md
是人类可读 typed 语义，其中 ```bot-contract-types 块是字段集的**对拍投影**：
本工具把它与 spec 逐项比对，不另立第二份字段清单。加交互类型 / 加字段只改 spec + 文档，
不改本工具（自检里有一条正向钉子证明这点）。

这不是 Telegram / KOOK 的 Bot API：它校验的是 IM 内进程外插件与宿主之间的 typed 信封
（经 /v1/plugin/task 的 NDJSON 通道）。外部平台的 command/callback/inline 只被借鉴为
交互形态，不引入其运行时或依赖。

缺输入 = 没验到 = 红
--------------------
spec 或 typed 文档不存在、JSON 不合法、文档缺对拍块，一律非零退出；这里没有 SKIP。

用法（工作目录 = 仓库根）：
    python3 tools/bot-contract-gate.py --check --root .
    python3 tools/bot-contract-gate.py --self-test
    python3 tools/bot-contract-gate.py --check-events <NDJSON文件> --root .
"""
import argparse
import copy
import hashlib
import json
import os
import re
import sys
import tempfile
from typing import Any, Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_REL = "agent-contract/bot-contract-spec.json"
DOC_REL = "agent-contract/bot-contract-types.md"

SUPPORTED_SCHEMA = 1
TOP_KEYS = {
    "schemaVersion", "note", "ownership", "hostContractVersion", "versionCompatibility",
    "interactionTypes", "domains", "callbackCorrelation", "botManifest", "idempotencyKey",
    "delivery", "lineage",
}
OWNERSHIP_KEYS = {"spec", "typedDoc", "gate", "designSource"}
DOMAIN_KEYS = {"interactionType", "direction", "responseStatus", "inlineControlKind", "note"}
CALLBACK_KEYS = {"fields", "dataField", "note"}
BOT_MANIFEST_KEYS = {"fields", "forbiddenHostFields", "capabilitiesMin", "note"}
IDEMPOTENCY_KEYS = {"formula", "hash", "components", "note"}
DELIVERY_KEYS = {"ackRequired", "onTimeout", "note"}
TIMEOUT_KEYS = {"action", "allowedActions", "note"}
LINEAGE_KEYS = {"method", "findings", "judgment", "note"}
FINDING_KEYS = {"coordinate", "version", "note"}
# P0 必须覆盖的四类交互：少一个就不是通用 bot 契约（不是"只做 command"的半契约）。
REQUIRED_INTERACTIONS = {"command", "message", "callback", "proactive"}
# 幂等键安全不变量：公式漏一个就等于换键，不是给插件投影的取值域。
IDEMPOTENCY_REQUIRED = {"interactionId", "type", "conversationId", "payload"}
# 文档里恰好一个这样的代码块，块内每行 `类型.方向: 字段, 字段` 或 `类型: 字段, 字段`。
DOC_BLOCK_RE = re.compile(r"^[ \t]*```bot-contract-types[ \t]*\n(.*?)^[ \t]*```[ \t]*$", re.S | re.M)


class SpecError(Exception):
    """spec 或 typed 文档不合法。"""


def _req(cond: bool, msg: str) -> None:
    if not cond:
        raise SpecError(msg)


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


def _exact_keys(obj: Any, keys: set, label: str) -> None:
    _req(isinstance(obj, dict), f"{label} 必须是 JSON 对象")
    missing = keys - set(obj)
    extra = set(obj) - keys
    _req(not missing and not extra, f"{label} 键集不一致：缺 {sorted(missing)} / 多 {sorted(extra)}")


# ── 结构 + 取值域校验（不硬编码插件侧字段值；硬编码的是 P0 契约断言） ──
def validate(spec: Any) -> None:
    _req(isinstance(spec, dict), "spec 顶层必须是 JSON 对象")
    missing = TOP_KEYS - set(spec)
    extra = set(spec) - TOP_KEYS
    _req(not missing, f"顶层缺键：{sorted(missing)}")
    _req(not extra, f"顶层多键：{sorted(extra)}")
    _req(spec["schemaVersion"] == SUPPORTED_SCHEMA,
         f"schemaVersion={spec['schemaVersion']!r}，本 gate 只认 {SUPPORTED_SCHEMA}")
    note = spec["note"]
    _req(isinstance(note, str) and "唯一真源" in note and "投影" in note and "NDJSON" in note,
         "note 必须声明唯一真源、只投影、经 NDJSON 承载（单一源 + 通道纪律）")

    owner = spec["ownership"]
    _exact_keys(owner, OWNERSHIP_KEYS, "ownership")
    for k in OWNERSHIP_KEYS:
        _req(isinstance(owner[k], str) and owner[k].strip(), f"ownership.{k} 必须是非空字符串")

    hcv = spec["hostContractVersion"]
    _req(isinstance(hcv, int) and not isinstance(hcv, bool) and hcv > 0,
         f"hostContractVersion 必须是正整数，实际 {hcv!r}")
    vc = spec["versionCompatibility"]
    _req(isinstance(vc, dict) and vc.get("rule") == "MISMATCH_REJECT_INSTALL",
         "versionCompatibility.rule 必须是 MISMATCH_REJECT_INSTALL（版本不匹配 fail-closed 拒装）")
    _note(vc, "versionCompatibility")

    # 取值域先于交互类型校验（interactionType 必须与交互 id 集逐项相等）。
    domains = spec["domains"]
    _exact_keys(domains, DOMAIN_KEYS, "domains")
    itype_domain = _str_list(domains["interactionType"], "domains.interactionType")
    direction_domain = _str_list(domains["direction"], "domains.direction")
    status_domain = _str_list(domains["responseStatus"], "domains.responseStatus")
    control_domain = _str_list(domains["inlineControlKind"], "domains.inlineControlKind")
    _note(domains, "domains")
    _req({"ok", "error"}.issubset(set(status_domain)),
         f"domains.responseStatus 必须至少含 ok / error：{status_domain}")
    _req("button" in control_domain,
         f"domains.inlineControlKind 必须含 button（callback 交互的承载控件）：{control_domain}")

    interactions = spec["interactionTypes"]
    _req(isinstance(interactions, list) and len(interactions) > 0, "interactionTypes 不能为空")
    ids: List[str] = []
    for i, it in enumerate(interactions):
        _req(isinstance(it, dict), f"interactionTypes[{i}] 必须是对象")
        iid = it.get("id")
        _req(isinstance(iid, str) and iid.strip(), f"interactionTypes[{i}].id 必须是非空字符串")
        ids.append(iid)
        _req(isinstance(it.get("direction"), str) and it["direction"] in direction_domain,
             f"{iid}.direction={it.get('direction')!r} 不在 domains.direction 内")
        _str_list(it.get("request"), f"{iid}.request")
        _str_list(it.get("response"), f"{iid}.response")
        _note(it, f"interactionTypes.{iid}")
    _req(len(ids) == len(set(ids)), f"interactionTypes 有重复 id：{[x for x in ids if ids.count(x) > 1]}")
    _req(set(ids) == set(itype_domain),
         f"domains.interactionType 与交互 id 集不一致：域缺 {sorted(set(ids) - set(itype_domain))} / "
         f"域多 {sorted(set(itype_domain) - set(ids))}")
    _req(REQUIRED_INTERACTIONS.issubset(set(ids)),
         f"P0 四类交互缺：{sorted(REQUIRED_INTERACTIONS - set(ids))}（不是通用 bot 契约）")

    callback = spec["callbackCorrelation"]
    _exact_keys(callback, CALLBACK_KEYS, "callbackCorrelation")
    cb_fields = _str_list(callback["fields"], "callbackCorrelation.fields")
    _req(isinstance(callback.get("dataField"), str) and callback["dataField"] in cb_fields,
         f"callbackCorrelation.dataField={callback.get('dataField')!r} 不在 fields 内")
    _note(callback, "callbackCorrelation")

    manifest = spec["botManifest"]
    _exact_keys(manifest, BOT_MANIFEST_KEYS, "botManifest")
    fields = _str_list(manifest["fields"], "botManifest.fields")
    forbidden = _str_list(manifest["forbiddenHostFields"], "botManifest.forbiddenHostFields")
    clash = sorted(set(fields) & set(forbidden))
    _req(not clash, f"botManifest 夹带宿主字段：{clash}")
    cmin = manifest["capabilitiesMin"]
    _req(isinstance(cmin, int) and not isinstance(cmin, bool) and cmin > 0,
         f"botManifest.capabilitiesMin 必须是正整数，实际 {cmin!r}")
    _note(manifest, "botManifest")

    idem = spec["idempotencyKey"]
    _exact_keys(idem, IDEMPOTENCY_KEYS, "idempotencyKey")
    formula = idem["formula"]
    _req(isinstance(formula, str) and formula.strip(), "idempotencyKey.formula 必须是非空字符串")
    hash_name = idem["hash"]
    _req(isinstance(hash_name, str) and hash_name.strip() and formula.startswith(hash_name + "("),
         "idempotencyKey.formula 必须以 hash( 开头，且 hash 字段与之一致")
    comps = _str_list(idem["components"], "idempotencyKey.components")
    absent = sorted(IDEMPOTENCY_REQUIRED - set(comps))
    _req(not absent, f"幂等键成分缺：{absent}（四成分缺一不可）")
    for c in IDEMPOTENCY_REQUIRED:
        _req(c in formula, f"幂等键公式漏成分 {c}：{formula}")
    for c in comps:
        _req(c in formula, f"幂等键 components 里的 {c} 不在公式中：{formula}")
    _note(idem, "idempotencyKey")

    delivery = spec["delivery"]
    _exact_keys(delivery, DELIVERY_KEYS, "delivery")
    _req(delivery.get("ackRequired") is True, "delivery.ackRequired 必须为 true（收到响应必须回 ack）")
    timeout = delivery["onTimeout"]
    _exact_keys(timeout, TIMEOUT_KEYS, "delivery.onTimeout")
    _req(isinstance(timeout.get("action"), str) and timeout["action"] in timeout.get("allowedActions", []),
         "delivery.onTimeout.action 必须在其 allowedActions 内；超时必须拒绝并告警")
    _str_list(timeout.get("allowedActions"), "delivery.onTimeout.allowedActions")
    _note(timeout, "delivery.onTimeout")
    _note(delivery, "delivery")

    lineage = spec["lineage"]
    _exact_keys(lineage, LINEAGE_KEYS, "lineage")
    for k in ("method", "judgment", "note"):
        _req(isinstance(lineage[k], str) and lineage[k].strip(), f"lineage.{k} 必须是非空字符串")
    findings = lineage["findings"]
    _req(isinstance(findings, list) and len(findings) > 0, "lineage.findings 必须是非空数组")
    for i, f in enumerate(findings):
        _exact_keys(f, FINDING_KEYS, f"lineage.findings[{i}]")
        for k in FINDING_KEYS:
            _req(isinstance(f[k], str) and f[k].strip(), f"lineage.findings[{i}].{k} 必须是非空字符串")
    _req("不是同一问题" in lineage["judgment"],
         "lineage.judgment 必须写明平台连接器与 IM 插件协议不是同一问题（调研判断固化）")


# ── spec ↔ typed 文档字段集对拍（文本文档是投影，不是第二取值域） ──
def parse_typed_doc(text: Any) -> Dict[str, List[str]]:
    _req(isinstance(text, str) and text.strip(), "typed 文档为空")
    blocks = DOC_BLOCK_RE.findall(text)
    _req(len(blocks) == 1, f"typed 文档必须恰好一个 bot-contract-types 块，实际 {len(blocks)} 个")
    parsed: Dict[str, List[str]] = {}
    for line in blocks[0].splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        _req(":" in line, f"字段集块行格式错误：{line!r}（应为 `类型(.方向): 字段, 字段`）")
        name, rest = line.split(":", 1)
        name = name.strip()
        fields = [f.strip() for f in rest.split(",") if f.strip()]
        _req(name and fields, f"字段集块行缺类型名或字段：{line!r}")
        _req(name not in parsed, f"字段集块重复类型：{name}")
        parsed[name] = fields
    _req(len(parsed) > 0, "字段集块没有任何类型")
    return parsed


def expected_fieldsets(spec: Dict[str, Any]) -> Dict[str, List[str]]:
    exp: Dict[str, List[str]] = {}
    for it in spec["interactionTypes"]:
        exp[it["id"] + ".request"] = it["request"]
        exp[it["id"] + ".response"] = it["response"]
    exp["BotManifest"] = spec["botManifest"]["fields"]
    exp["CallbackCorrelation"] = spec["callbackCorrelation"]["fields"]
    return exp


def check_parity(spec: Dict[str, Any], doc_text: Any) -> None:
    doc = parse_typed_doc(doc_text)
    exp = expected_fieldsets(spec)
    missing = sorted(set(exp) - set(doc))
    extra = sorted(set(doc) - set(exp))
    _req(not missing and not extra, f"typed 文档类型集与 spec 不一致：缺 {missing} / 多 {extra}")
    for name in exp:
        a, b = set(exp[name]), set(doc[name])
        _req(a == b,
             f"{name} 字段集不一致：spec 有而文档缺 {sorted(a - b)} / 文档多出 {sorted(b - a)}")


# ── 完整门禁入口（缺输入 = 红，不 SKIP） ──
def load_spec(root: str) -> Dict[str, Any]:
    path = os.path.join(root, SPEC_REL)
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


def run_check(root: str) -> Dict[str, Any]:
    spec = load_spec(root)
    doc = load_doc(root)
    validate(spec)
    check_parity(spec, doc)
    return spec


# ── 真实插件输出校验：NDJSON 里的 typed bot 交互信封 ──
# 信封形状（NDJSON 一行一个，由插件投影 spec 产生；这里只校验，不另立字段清单）：
#   {"schema":"bot-interaction-envelope","hostContractVersion":<spec值>,
#    "interaction":{<某交互类型的 request 字段集>,"response":{<该类型 response 字段集>}},
#    "payload":<规范化 JSON>,"idempotencyKey":<sha256 四成分>}
# 字段清单与取值域全部从 spec 读取；野类型 / 缺字段 / 版本不匹配 / 域外值 / 幂等键漏成分一律判红。

ENVELOPE_SCHEMA = "bot-interaction-envelope"


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def validate_envelope(spec: Dict[str, Any], env: Any) -> None:
    _req(isinstance(env, dict), f"交互信封必须是 JSON 对象：{str(env)[:200]}")
    _req(env.get("schema") == ENVELOPE_SCHEMA,
         f"交互信封 schema 必须是 {ENVELOPE_SCHEMA}，实际 {env.get('schema')!r}")

    expected_version = spec["hostContractVersion"]
    version = env.get("hostContractVersion")
    _req(isinstance(version, int) and not isinstance(version, bool) and version == expected_version,
         f"hostContractVersion 不匹配：信封 {version!r} / spec {expected_version!r}"
         "（MISMATCH_REJECT_INSTALL，fail-closed 拒装）")

    interaction = env.get("interaction")
    _req(isinstance(interaction, dict), "交互信封缺 interaction 对象")
    itype = interaction.get("type")
    known = {it["id"]: it for it in spec["interactionTypes"]}
    _req(isinstance(itype, str) and itype in known,
         f"野交互类型 {itype!r} 不在 spec 的四类交互里：{sorted(known)}")
    expected_request = set(known[itype]["request"])
    actual_request = set(interaction) - {"response"}
    _req(actual_request == expected_request,
         f"{itype} request 字段集不一致：缺 {sorted(expected_request - actual_request)} / "
         f"多 {sorted(actual_request - expected_request)}")

    response = interaction.get("response")
    _req(isinstance(response, dict), "交互信封缺 response 对象")
    expected_response = set(known[itype]["response"])
    _req(set(response) == expected_response,
         f"{itype} response 字段集不一致：缺 {sorted(expected_response - set(response))} / "
         f"多 {sorted(set(response) - expected_response)}")
    status_domain = spec["domains"]["responseStatus"]
    _req(isinstance(response.get("status"), str) and response["status"] in status_domain,
         f"response.status={response.get('status')!r} 不在 domains.responseStatus {status_domain} 内")

    controls = response.get("inlineControls")
    if controls is not None:
        _req(isinstance(controls, list), "inlineControls 必须是数组")
        control_domain = spec["domains"]["inlineControlKind"]
        for i, control in enumerate(controls):
            _req(isinstance(control, dict), f"inlineControls[{i}] 必须是对象")
            _req(isinstance(control.get("kind"), str) and control["kind"] in control_domain,
                 f"inlineControls[{i}].kind={control.get('kind')!r} 不在 domains.inlineControlKind 内")
            if control["kind"] == "button":
                data = control.get("callbackData")
                _req(isinstance(data, str) and data.strip(),
                     f"inlineControls[{i}] 是 button 却缺非空 callbackData（点击后无法关联 callback）")

    _req("payload" in env, "交互信封缺 payload（幂等键四成分之一）")
    definition = spec["idempotencyKey"]
    values = {
        "interactionId": interaction.get("interactionId"),
        "type": itype,
        "conversationId": interaction.get("conversationId"),
        "payload": canonical(env.get("payload")),
    }
    absent = [c for c in definition["components"] if c not in values or values[c] is None]
    _req(not absent, f"幂等键成分漏项：{absent}（四成分缺一不可）")
    joined = "".join(str(values[c]) for c in definition["components"])
    expected_key = hashlib.new(definition["hash"], joined.encode("utf-8")).hexdigest()
    _req(env.get("idempotencyKey") == expected_key,
         f"幂等键不匹配：信封 {env.get('idempotencyKey')!r} / "
         f"{definition['formula']} 重算 {expected_key!r}")


def check_events(spec: Dict[str, Any], path: str) -> int:
    """校验一个 NDJSON 文件里的全部交互信封；空文件/坏行/任一坏信封即红。"""
    _req(os.path.isfile(path), f"插件交互输出文件不存在：{path}（缺输入 = 没验到，判红不是 SKIP）")
    envelopes = []
    with open(path, encoding="utf-8") as fh:
        for no, line in enumerate(fh, start=1):
            if not line.strip():
                continue
            try:
                envelopes.append(json.loads(line))
            except json.JSONDecodeError as e:
                raise SpecError(f"插件输出第 {no} 行不是合法 JSON：{e}")
    _req(len(envelopes) > 0, f"插件交互输出为空：{path}（空联合不是契约输出）")
    for i, env in enumerate(envelopes, start=1):
        try:
            validate_envelope(spec, env)
        except SpecError as e:
            raise SpecError(f"第 {i} 个交互信封校验失败：{e}")
    return len(envelopes)


# ── 量具自检 ──
BASE_SPEC: Dict[str, Any] = {
    "schemaVersion": 1,
    "note": "self-test 唯一真源；宿主/插件只投影，经 NDJSON 承载。",
    "ownership": {
        "spec": "agent-contract/bot-contract-spec.json",
        "typedDoc": "agent-contract/bot-contract-types.md",
        "gate": "tools/bot-contract-gate.py",
        "designSource": "Plugin-First IM P0",
    },
    "hostContractVersion": 1,
    "versionCompatibility": {"rule": "MISMATCH_REJECT_INSTALL", "note": "self-test"},
    "interactionTypes": [
        {"id": "command", "direction": "host-to-plugin",
         "request": ["interactionId", "type", "command", "args", "conversationId", "messageId", "senderId", "ts"],
         "response": ["interactionId", "status", "text", "inlineControls"], "note": "self-test"},
        {"id": "message", "direction": "bidirectional",
         "request": ["interactionId", "type", "conversationId", "messageId", "senderId", "text", "ts"],
         "response": ["interactionId", "status", "text", "inlineControls"], "note": "self-test"},
        {"id": "callback", "direction": "host-to-plugin",
         "request": ["interactionId", "type", "conversationId", "callbackId", "callbackData", "messageId", "senderId", "ts"],
         "response": ["interactionId", "status", "text", "inlineControls"], "note": "self-test"},
        {"id": "proactive", "direction": "plugin-to-host",
         "request": ["interactionId", "type", "conversationId", "text", "inlineControls", "ts"],
         "response": ["interactionId", "status", "deliveredTo"], "note": "self-test"},
    ],
    "domains": {
        "interactionType": ["command", "message", "callback", "proactive"],
        "direction": ["host-to-plugin", "plugin-to-host", "bidirectional"],
        "responseStatus": ["ok", "error"],
        "inlineControlKind": ["button"],
        "note": "self-test",
    },
    "callbackCorrelation": {
        "fields": ["callbackId", "callbackData"], "dataField": "callbackData", "note": "self-test",
    },
    "botManifest": {
        "fields": ["key", "hostContractVersion", "capabilities"],
        "forbiddenHostFields": ["socket", "token", "sessionStore", "protocolFrame", "credential"],
        "capabilitiesMin": 1, "note": "self-test",
    },
    "idempotencyKey": {
        "formula": "sha256(interactionId + type + conversationId + payload)",
        "hash": "sha256",
        "components": ["interactionId", "type", "conversationId", "payload"],
        "note": "self-test",
    },
    "delivery": {
        "ackRequired": True,
        "onTimeout": {"action": "REJECT_AND_ALERT", "allowedActions": ["REJECT_AND_ALERT"], "note": "self-test"},
        "note": "self-test",
    },
    "lineage": {
        "method": "klibs.io MCP",
        "findings": [{"coordinate": "eu.vendeli:telegram-bot", "version": "9.8.0", "note": "self-test"}],
        "judgment": "平台连接器与 IM 插件协议不是同一问题，self-test。",
        "note": "self-test",
    },
}

BASE_DOC = """# typed 语义 self-test

```bot-contract-types
command.request: interactionId, type, command, args, conversationId, messageId, senderId, ts
command.response: interactionId, status, text, inlineControls
message.request: interactionId, type, conversationId, messageId, senderId, text, ts
message.response: interactionId, status, text, inlineControls
callback.request: interactionId, type, conversationId, callbackId, callbackData, messageId, senderId, ts
callback.response: interactionId, status, text, inlineControls
proactive.request: interactionId, type, conversationId, text, inlineControls, ts
proactive.response: interactionId, status, deliveredTo
BotManifest: key, hostContractVersion, capabilities
CallbackCorrelation: callbackId, callbackData
```
"""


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
        except SpecError as e:
            failures += 1
            print(f"  FAIL {name} 良性输入被误拒：{e}")

    def expect_bad(name: str, mutate=None, doc_mutate=None) -> None:
        """与 --check 同一条 validate + check_parity；坏输入必须报红。"""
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

    def expect_check_bad(name: str, setup) -> None:
        """整条 --check 入口的坏输入：缺 spec / 缺文档 / 坏 JSON 都必须红。"""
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

    def write_spec(td: str, text: str) -> None:
        path = os.path.join(td, SPEC_REL)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)

    def write_doc(td: str, text: str) -> None:
        path = os.path.join(td, DOC_REL)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)

    def good_envelope(spec: Dict[str, Any], itype: str = "command") -> Dict[str, Any]:
        """按 spec 投影一个合法信封（自检夹具，不进生产路径）。"""
        values = {
            "interactionId": "int-self-test", "type": itype, "command": "ping", "args": ["a"],
            "conversationId": "conv-1", "messageId": "msg-1", "senderId": "user-1", "ts": 123,
            "callbackId": "cb-1", "callbackData": "ping:hi", "text": "pong",
            "inlineControls": [{"kind": "button", "label": "Hi", "callbackData": "ping:hi"}],
            "status": "ok", "deliveredTo": "conv-1",
        }
        meta = {it["id"]: it for it in spec["interactionTypes"]}[itype]
        interaction = {}
        for field in meta["request"]:
            interaction[field] = values[field]
        response = {}
        for field in meta["response"]:
            response[field] = values[field]
        interaction["response"] = response
        payload = {"probe": "self-test"}
        definition = spec["idempotencyKey"]
        components = {
            "interactionId": interaction["interactionId"], "type": itype,
            "conversationId": interaction["conversationId"], "payload": canonical(payload),
        }
        key = hashlib.new(definition["hash"],
                          "".join(str(components[c]) for c in definition["components"]).encode("utf-8")).hexdigest()
        return {
            "schema": ENVELOPE_SCHEMA, "hostContractVersion": spec["hostContractVersion"],
            "interaction": interaction, "payload": payload, "idempotencyKey": key,
        }

    def expect_output_ok(name: str, env: Dict[str, Any]) -> None:
        nonlocal failures, oks
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "events.ndjson")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(env, ensure_ascii=False) + "\n")
            try:
                count = check_events(BASE_SPEC, path)
                if count != 1:
                    raise SpecError("信封计数不对：" + str(count))
                oks += 1
                print(f"  ok   {name} 良性插件输出放行")
            except (SpecError, KeyError) as e:
                failures += 1
                print(f"  FAIL {name} 良性插件输出被误拒：{e}")

    def expect_output_bad(name: str, mutate=None, raw: Optional[str] = None) -> None:
        nonlocal failures, checked, caught
        checked += 1
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "events.ndjson")
            env = good_envelope(BASE_SPEC)
            if mutate is not None:
                mutate(env)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write((raw if raw is not None else json.dumps(env, ensure_ascii=False)) + "\n")
            try:
                check_events(BASE_SPEC, path)
                failures += 1
                print(f"  FAIL {name} 坏插件输出没被抓住")
            except (SpecError, KeyError) as e:
                caught += 1
                print(f"  ok   {name} 坏插件输出被拒：{str(e)[:90]}")

    # ── 良性基线 + 正向钉子：加交互 / 加控件种类只改 spec + 文档，不动 gate ──
    expect_ok("基线", BASE_SPEC, BASE_DOC)
    extended = copy.deepcopy(BASE_SPEC)
    extended["interactionTypes"].append({
        "id": "event", "direction": "host-to-plugin", "request": ["interactionId", "type", "eventName"],
        "response": ["interactionId", "status"], "note": "self-test",
    })
    extended["domains"]["interactionType"].append("event")
    extended["domains"]["inlineControlKind"].append("menu")
    extended_doc = BASE_DOC.replace(
        "BotManifest: key, hostContractVersion, capabilities",
        "event.request: interactionId, type, eventName\nevent.response: interactionId, status\n"
        "BotManifest: key, hostContractVersion, capabilities")
    expect_ok("加交互/加控件只改 spec + 文档（gate 不另立取值域）", extended, extended_doc)

    # ── 缺输入：spec / 文档 / 坏 JSON ──
    expect_check_bad("spec 缺失", lambda td: None)
    expect_check_bad("typed 文档缺失", lambda td: write_spec(td, json.dumps(BASE_SPEC, ensure_ascii=False)))
    expect_check_bad("spec JSON 不合法", lambda td: (
        write_spec(td, "{ this is not json"), write_doc(td, BASE_DOC)))

    # ── spec 结构 / 取值域 ──
    expect_bad("schemaVersion 不符", lambda s: s.update({"schemaVersion": 99}))
    expect_bad("顶层多键", lambda s: s.update({"typoKey": 1}))
    expect_bad("顶层缺键", lambda s: s.pop("domains"))
    expect_bad("note 未声明单一源", lambda s: s.update({"note": "x"}))
    expect_bad("hostContractVersion 缺失", lambda s: s.pop("hostContractVersion"))
    expect_bad("hostContractVersion 非正", lambda s: s.update({"hostContractVersion": 0}))
    expect_bad("版本兼容放宽为告警", lambda s: s["versionCompatibility"].update({"rule": "MISMATCH_WARN"}))
    expect_bad("interactionTypes 空", lambda s: s.update({"interactionTypes": []}))
    expect_bad("重复 interaction id", lambda s: s["interactionTypes"].append(copy.deepcopy(s["interactionTypes"][0])))
    expect_bad("缺 P0 交互 proactive", lambda s: (
        s["interactionTypes"].pop(), s["domains"]["interactionType"].remove("proactive")))
    expect_bad("interaction request 缺字段", lambda s: s["interactionTypes"][0]["request"].remove("args"))
    expect_bad("interaction response 缺字段", lambda s: s["interactionTypes"][0]["response"].remove("inlineControls"))
    expect_bad("interaction direction 域外", lambda s: s["interactionTypes"][0].update({"direction": "sideways"}))
    expect_bad("domains.interactionType 漏一值", lambda s: s["domains"]["interactionType"].remove("proactive"))
    expect_bad("domains.inlineControlKind 空", lambda s: s["domains"].update({"inlineControlKind": []}))
    expect_bad("domains.responseStatus 缺 ok", lambda s: s["domains"]["responseStatus"].remove("ok"))
    expect_bad("callback dataField 野值", lambda s: s["callbackCorrelation"].update({"dataField": "ghost"}))
    expect_bad("botManifest 夹带宿主字段", lambda s: s["botManifest"]["fields"].append("token"))
    expect_bad("botManifest 字段缺失", lambda s: s["botManifest"]["fields"].remove("capabilities"))
    expect_bad("botManifest capabilitiesMin 非正", lambda s: s["botManifest"].update({"capabilitiesMin": 0}))
    expect_bad("幂等键公式漏 conversationId", lambda s: s["idempotencyKey"].update(
        {"formula": "sha256(interactionId + type + payload)"}))
    expect_bad("幂等键成分缺 payload", lambda s: s["idempotencyKey"]["components"].remove("payload"))
    expect_bad("幂等键 hash 与公式不符", lambda s: s["idempotencyKey"].update({"hash": "md5"}))
    expect_bad("delivery ackRequired 放宽", lambda s: s["delivery"].update({"ackRequired": False}))
    expect_bad("delivery onTimeout action 域外", lambda s: s["delivery"]["onTimeout"].update({"action": "IGNORE"}))
    expect_bad("lineage 缺失", lambda s: s.pop("lineage"))
    expect_bad("lineage 未写明判断", lambda s: s["lineage"].update({"judgment": "x"}))

    # ── typed 文档对拍 ──
    expect_bad("文档缺对拍块", doc_mutate=lambda d: d.replace("```bot-contract-types", "```other-kind"))
    expect_bad("文档重复对拍块", doc_mutate=lambda d: d + d[d.index("```bot-contract-types"):])
    expect_bad("文档字段集少一字段", doc_mutate=lambda d: d.replace(
        "command.request: interactionId, type, command, args, conversationId, messageId, senderId, ts",
        "command.request: interactionId, type, command, conversationId, messageId, senderId, ts"))
    expect_bad("文档字段集多一字段", doc_mutate=lambda d: d.replace(
        "command.response: interactionId, status, text, inlineControls",
        "command.response: interactionId, status, text, inlineControls, ghost"))
    expect_bad("文档类型集缺失", doc_mutate=lambda d: d.replace(
        "proactive.response: interactionId, status, deliveredTo\n", ""))

    # ── 真实插件输出（typed 交互信封）：正向钉子 + 反向注入 ──
    expect_output_ok("插件合法 command 输出", good_envelope(BASE_SPEC, "command"))
    expect_output_ok("插件合法 proactive 输出", good_envelope(BASE_SPEC, "proactive"))
    expect_output_bad("插件野交互类型", lambda e: e["interaction"].update({"type": "bogus"}))
    expect_output_bad("插件 request 缺字段", lambda e: e["interaction"].pop("args"))
    expect_output_bad("插件 request 多字段", lambda e: e["interaction"].update({"ghost": 1}))
    expect_output_bad("插件 response 缺字段", lambda e: e["interaction"]["response"].pop("inlineControls"))
    expect_output_bad("插件 response 多字段", lambda e: e["interaction"]["response"].update({"ghost": 1}))
    expect_output_bad("插件 response status 域外", lambda e: e["interaction"]["response"].update({"status": "maybe"}))
    expect_output_bad("插件 inline 控件 kind 域外", lambda e: e["interaction"]["response"].update(
        {"inlineControls": [{"kind": "carousel"}]}))
    expect_output_bad("插件 button 缺 callbackData", lambda e: e["interaction"]["response"].update(
        {"inlineControls": [{"kind": "button", "label": "Hi"}]}))
    expect_output_bad("插件 hostContractVersion 不匹配", lambda e: e.update({"hostContractVersion": 2}))
    expect_output_bad("插件 hostContractVersion 缺失", lambda e: e.pop("hostContractVersion"))
    expect_output_bad("幂等键缺 payload 成分", lambda e: e.pop("payload"))
    expect_output_bad("幂等键取值被篡改", lambda e: e.update({"idempotencyKey": "deadbeef"}))
    expect_output_bad("信封 schema 不符", lambda e: e.update({"schema": "other"}))
    expect_output_bad("输出空文件", raw="")
    expect_output_bad("输出含非 JSON 行", raw="this line is not json")

    total = checked + oks
    if failures or caught != checked:
        print(f"量具自检失败：{failures} 项误判 / {checked - caught} 项坏注入放行（共 {checked} 条注入）")
        return 1
    print(f"量具自检全过：{caught}/{checked} 条坏注入逐条判红，{oks} 条良性输入放行（总计 {total} 条检查）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="bot-contract 单一源门禁 + 量具自检")
    ap.add_argument("--check", action="store_true", help="门禁：spec 结构/取值域 + spec↔typed 文档字段集对拍")
    ap.add_argument("--check-events", metavar="NDJSON", help="校验真实插件输出的 typed 交互 NDJSON 文件")
    ap.add_argument("--self-test", action="store_true", help="量具自检：已知坏输入必须逐条报红")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if not args.check and not args.check_events:
        print("请给 --check / --check-events / --self-test 之一", file=sys.stderr)
        return 2
    try:
        root = os.path.abspath(args.root)
        spec = load_spec(root)
        if args.check:
            validate(spec)
            check_parity(spec, load_doc(root))
            print(
                f"bot-contract 单一真源校验通过：hostContractVersion={spec['hostContractVersion']}、"
                f"{len(spec['interactionTypes'])} 类交互 / "
                f"{len(spec['domains']['interactionType'])} 个交互取值 / "
                f"{len(spec['botManifest']['fields'])} 个 manifest 字段 / "
                f"{len(spec['idempotencyKey']['components'])} 个幂等键成分；"
                f"typed 文档字段集逐项一致。"
            )
        if args.check_events:
            count = check_events(spec, os.path.abspath(args.check_events))
            print(f"bot-contract 插件输出校验通过：{count} 个 typed 交互信封字段集 / 取值域 / "
                  f"hostContractVersion / 幂等键四成分均与 spec 一致。")
    except (SpecError, json.JSONDecodeError) as e:
        print(f"bot-contract 校验失败：{e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
