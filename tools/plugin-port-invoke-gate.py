#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""插件→宿主 port-invoke 往返契约单一真源校验器 + 量具自检。

单一源
------
字段与取值的唯一机器真源是 agent-contract/plugin-port-invoke-spec.json（仿
bot-contract-spec.json / entity-spec.json 的纪律）。
agent-contract/plugin-port-invoke-types.md 是人类可读 typed 语义，其中
```plugin-port-invoke-types 块是字段集的**对拍投影**：本工具把它与 spec 逐项比对，
不另立第二份字段清单。加错误码 / 加只读端口只改 spec + 文档（或只改每插件 manifest），
不改本工具（自检里有正向钉子证明这点）。

这不是新 IPC：契约复用现有已鉴权 HTTP 回环（TENON_CONTROL_URL + TENON_PLUGIN_TOKEN，
新增 POST /v1/plugin/port-invoke 路由）。NDJSON 任务事件流保持不动。

缺输入 = 没验到 = 红
--------------------
spec 或 typed 文档不存在、JSON 不合法、文档缺对拍块，一律非零退出；这里没有 SKIP。

用法（工作目录 = 仓库根）：
    python3 tools/plugin-port-invoke-gate.py --check --root .
    python3 tools/plugin-port-invoke-gate.py --self-test
    python3 tools/plugin-port-invoke-gate.py --check-invoke <JSON文件> --root .
"""
import argparse
import copy
import json
import os
import re
import sys
import tempfile
from typing import Any, Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_REL = "agent-contract/plugin-port-invoke-spec.json"
DOC_REL = "agent-contract/plugin-port-invoke-types.md"

SUPPORTED_SCHEMA = 1
TOP_KEYS = {
    "schemaVersion", "note", "ownership", "transport", "requestEnvelope", "responseEnvelope",
    "errorShape", "portKinds", "manifestPorts", "errorCodes", "timeout", "callId",
}
OWNERSHIP_KEYS = {"spec", "typedDoc", "gate", "designSource"}
TRANSPORT_KEYS = {"mode", "allowedModes", "route", "auth", "note"}
FIELDSET_KEYS = {"fields", "note"}
RESPONSE_KEYS = {"okTrue", "okFalse", "okDomain", "note"}
PORT_KINDS_KEYS = {"readOnlyCompute", "highRiskWrite", "note"}
PROXYABLE_KEYS = {"policy", "note"}
FORBIDDEN_KIND_KEYS = {"policy", "forbiddenPortNames", "note"}
MANIFEST_KEYS = {"field", "forbiddenFields", "undeclaredPolicy", "note"}
ERROR_CODES_KEYS = {"values", "note"}
TIMEOUT_KEYS = {"unit", "positiveInteger", "maxMs", "onExceed", "note"}
CALL_ID_KEYS = {"idempotency", "cancellation", "cancelledErrorCode", "note"}

# 契约断言（不是给插件投影的取值域；取值域只在 spec.json 里）。
EXPECTED_TRANSPORT_MODE = "REUSE_AUTHENTICATED_HTTP_LOOPBACK"
EXPECTED_ROUTE = "POST /v1/plugin/port-invoke"
REQUIRED_REQUEST_FIELDS = {"schemaVersion", "callId", "port", "args", "timeoutMs"}
REQUIRED_OK_FIELDS = {"schemaVersion", "callId", "ok", "result"}
REQUIRED_ERR_FIELDS = {"schemaVersion", "callId", "ok", "error"}
REQUIRED_ERROR_SHAPE = {"code", "message"}
REQUIRED_PORT_KINDS = {"readOnlyCompute", "highRiskWrite"}
REQUIRED_MANIFEST_FORBIDDEN = {"argv", "env"}
REQUIRED_ERROR_CODES = {"CANCELLED", "TIMEOUT", "PORT_NOT_DECLARED", "UNAUTHORIZED"}
ENVELOPE_SCHEMA = "plugin-port-invoke-envelope-set"

# 文档里恰好一个这样的代码块，块内每行 `设置名: 项, 项`。行首锚定避免正文提及误匹配。
DOC_BLOCK_RE = re.compile(r"^[ \t]*```plugin-port-invoke-types[ \t]*\n(.*?)^[ \t]*```[ \t]*$", re.S | re.M)


class SpecError(Exception):
    """spec 或 typed 文档不合法。"""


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


# ── 结构 + 取值域校验（不硬编码插件侧字段值；硬编码的是契约断言） ──
def validate(spec: Any) -> None:
    _req(isinstance(spec, dict), "spec 顶层必须是 JSON 对象")
    missing = TOP_KEYS - set(spec)
    extra = set(spec) - TOP_KEYS
    _req(not missing, f"顶层缺键：{sorted(missing)}")
    _req(not extra, f"顶层多键：{sorted(extra)}")
    _req(spec["schemaVersion"] == SUPPORTED_SCHEMA,
         f"schemaVersion={spec['schemaVersion']!r}，本 gate 只认 {SUPPORTED_SCHEMA}")

    note = spec["note"]
    _req(isinstance(note, str) and all(s in note for s in ("唯一真源", "投影", "回环", "不是新 IPC")),
         "note 必须声明唯一真源 / 只投影 / 复用回环 / 不是新 IPC（单一源 + 通道纪律）")

    owner = spec["ownership"]
    _exact_keys(owner, OWNERSHIP_KEYS, "ownership")
    for k in OWNERSHIP_KEYS:
        _req(isinstance(owner[k], str) and owner[k].strip(), f"ownership.{k} 必须是非空字符串")

    transport = spec["transport"]
    _exact_keys(transport, TRANSPORT_KEYS, "transport")
    _req(transport["mode"] == EXPECTED_TRANSPORT_MODE and
         transport["mode"] in _str_list(transport["allowedModes"], "transport.allowedModes"),
         f"transport.mode 必须是 {EXPECTED_TRANSPORT_MODE} 且在其 allowedModes 内")
    _req(transport["route"] == EXPECTED_ROUTE,
         f"transport.route 必须是 {EXPECTED_ROUTE!r}，实际 {transport['route']!r}")
    _req(isinstance(transport["auth"], str) and "TENON_PLUGIN_TOKEN" in transport["auth"],
         "transport.auth 必须复用 TENON_PLUGIN_TOKEN Bearer，不引入第二套凭据")
    _note(transport, "transport")

    # 请求信封：封闭字段集，多/少一个键就是第二处定义协议。
    req = spec["requestEnvelope"]
    _exact_keys(req, FIELDSET_KEYS, "requestEnvelope")
    req_fields = _str_list(req["fields"], "requestEnvelope.fields")
    _req(set(req_fields) == REQUIRED_REQUEST_FIELDS,
         f"requestEnvelope 字段集不一致：缺 {sorted(REQUIRED_REQUEST_FIELDS - set(req_fields))} / "
         f"多 {sorted(set(req_fields) - REQUIRED_REQUEST_FIELDS)}")
    _note(req, "requestEnvelope")

    # 响应信封：ok 两态互斥，字段集逐项对拍。
    resp = spec["responseEnvelope"]
    _exact_keys(resp, RESPONSE_KEYS, "responseEnvelope")
    ok_true = resp["okTrue"]
    ok_false = resp["okFalse"]
    _exact_keys(ok_true, FIELDSET_KEYS, "responseEnvelope.okTrue")
    _exact_keys(ok_false, FIELDSET_KEYS, "responseEnvelope.okFalse")
    ok_fields = set(_str_list(ok_true["fields"], "responseEnvelope.okTrue.fields"))
    err_fields = set(_str_list(ok_false["fields"], "responseEnvelope.okFalse.fields"))
    _req(ok_fields == REQUIRED_OK_FIELDS,
         f"ok=true 字段集不一致：缺 {sorted(REQUIRED_OK_FIELDS - ok_fields)} / "
         f"多 {sorted(ok_fields - REQUIRED_OK_FIELDS)}")
    _req(err_fields == REQUIRED_ERR_FIELDS,
         f"ok=false 字段集不一致（error 分支不可缺）：缺 {sorted(REQUIRED_ERR_FIELDS - err_fields)} / "
         f"多 {sorted(err_fields - REQUIRED_ERR_FIELDS)}")
    _req("result" in ok_fields and "error" not in ok_fields,
         "ok=true 必须带 result 且不得夹带 error")
    _req("error" in err_fields and "result" not in err_fields,
         "ok=false 必须带 error 且不得夹带 result（错误不伪装成成功）")
    ok_domain = resp["okDomain"]
    _req(isinstance(ok_domain, list) and len(ok_domain) == 2 and
         all(isinstance(x, bool) for x in ok_domain) and ok_domain == [True, False],
         f"responseEnvelope.okDomain 必须是布尔两态 [true, false]，实际 {ok_domain!r}")
    _note(ok_true, "responseEnvelope.okTrue")
    _note(ok_false, "responseEnvelope.okFalse")
    _note(resp, "responseEnvelope")

    shape = spec["errorShape"]
    _exact_keys(shape, FIELDSET_KEYS, "errorShape")
    _req(set(_str_list(shape["fields"], "errorShape.fields")) == REQUIRED_ERROR_SHAPE,
         f"errorShape 字段集必须恰好 {sorted(REQUIRED_ERROR_SHAPE)}")
    _note(shape, "errorShape")

    # 端口种类：只读计算可代理，高危写禁直调。
    kinds = spec["portKinds"]
    _exact_keys(kinds, PORT_KINDS_KEYS, "portKinds")
    ro = kinds["readOnlyCompute"]
    hw = kinds["highRiskWrite"]
    _exact_keys(ro, PROXYABLE_KEYS, "portKinds.readOnlyCompute")
    _exact_keys(hw, FORBIDDEN_KIND_KEYS, "portKinds.highRiskWrite")
    _req(ro["policy"] == "PROXYABLE",
         f"readOnlyCompute.policy 必须是 PROXYABLE，实际 {ro['policy']!r}")
    _req(hw["policy"] == "FORBIDDEN_DIRECT_PLUGIN_INVOKE",
         f"highRiskWrite.policy 必须是 FORBIDDEN_DIRECT_PLUGIN_INVOKE（禁插件直调），实际 {hw['policy']!r}")
    forbidden_port_names = _str_list(hw["forbiddenPortNames"], "portKinds.highRiskWrite.forbiddenPortNames")
    _note(ro, "portKinds.readOnlyCompute")
    _note(hw, "portKinds.highRiskWrite")
    _note(kinds, "portKinds")

    # manifest 端口声明：只是引用名，不得夹带驱动/运行期字段。
    manifest = spec["manifestPorts"]
    _exact_keys(manifest, MANIFEST_KEYS, "manifestPorts")
    _req(isinstance(manifest["field"], str) and manifest["field"].strip(),
         "manifestPorts.field 必须是非空字符串")
    forbidden_fields = _str_list(manifest["forbiddenFields"], "manifestPorts.forbiddenFields")
    absent = sorted(REQUIRED_MANIFEST_FORBIDDEN - set(forbidden_fields))
    _req(not absent, f"manifestPorts.forbiddenFields 漏高危字段：{absent}（argv/env 必须禁夹带）")
    _req(manifest["field"] not in forbidden_fields, "manifestPorts.field 与 forbiddenFields 冲突")
    _req(manifest["undeclaredPolicy"] == "REJECT_FAIL_CLOSED",
         f"undeclaredPolicy 必须是 REJECT_FAIL_CLOSED，实际 {manifest['undeclaredPolicy']!r}")
    _note(manifest, "manifestPorts")

    codes = spec["errorCodes"]
    _exact_keys(codes, ERROR_CODES_KEYS, "errorCodes")
    values = _str_list(codes["values"], "errorCodes.values")
    absent = sorted(REQUIRED_ERROR_CODES - set(values))
    _req(not absent, f"errorCodes.values 缺必含码：{absent}")
    _note(codes, "errorCodes")

    timeout = spec["timeout"]
    _exact_keys(timeout, TIMEOUT_KEYS, "timeout")
    _req(timeout["unit"] == "ms", "timeout.unit 必须是 ms")
    _req(timeout["positiveInteger"] is True, "timeout.positiveInteger 必须为 true（timeoutMs 必须正整数）")
    _positive_int(timeout["maxMs"], "timeout.maxMs")
    _req(timeout["onExceed"] == "REJECT_FAIL_CLOSED",
         f"timeout.onExceed 必须是 REJECT_FAIL_CLOSED，实际 {timeout['onExceed']!r}")
    _note(timeout, "timeout")

    call_id = spec["callId"]
    _exact_keys(call_id, CALL_ID_KEYS, "callId")
    _req(call_id["idempotency"] == "PLUGIN_GENERATED_UNIQUE",
         f"callId.idempotency 必须是 PLUGIN_GENERATED_UNIQUE，实际 {call_id['idempotency']!r}")
    _req(call_id["cancellation"] == "HOST_CANCEL_BY_CALL_ID",
         f"callId.cancellation 必须是 HOST_CANCEL_BY_CALL_ID，实际 {call_id['cancellation']!r}")
    _req(call_id["cancelledErrorCode"] == "CANCELLED" and call_id["cancelledErrorCode"] in values,
         "callId.cancelledErrorCode 必须是 CANCELLED 且在 errorCodes.values 内")
    _note(call_id, "callId")


# ── spec ↔ typed 文档字段集对拍（文本文档是投影，不是第二取值域） ──
def parse_typed_doc(text: Any) -> Dict[str, List[str]]:
    _req(isinstance(text, str) and text.strip(), "typed 文档为空")
    blocks = DOC_BLOCK_RE.findall(text)
    _req(len(blocks) == 1, f"typed 文档必须恰好一个 plugin-port-invoke-types 块，实际 {len(blocks)} 个")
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
        "RequestEnvelope": spec["requestEnvelope"]["fields"],
        "ResponseOk": spec["responseEnvelope"]["okTrue"]["fields"],
        "ResponseError": spec["responseEnvelope"]["okFalse"]["fields"],
        "ErrorShape": spec["errorShape"]["fields"],
        "PortKinds": [k for k in spec["portKinds"] if k != "note"],
        "ErrorCode": spec["errorCodes"]["values"],
        "ManifestPorts": [spec["manifestPorts"]["field"]],
        "ManifestForbidden": spec["manifestPorts"]["forbiddenFields"],
        "ForbiddenPort": spec["portKinds"]["highRiskWrite"]["forbiddenPortNames"],
    }


def check_parity(spec: Dict[str, Any], doc_text: Any) -> None:
    doc = parse_typed_doc(doc_text)
    exp = expected_fieldsets(spec)
    missing = sorted(set(exp) - set(doc))
    extra = sorted(set(doc) - set(exp))
    _req(not missing and not extra, f"typed 文档设置集与 spec 不一致：缺 {missing} / 多 {extra}")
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


# ── 真实往返校验：请求/响应信封 + 每插件 manifest ports 白名单 ──
# 信封集合形状（JSON 文件，由插件/宿主投影 spec 产生；这里只校验，不另立字段清单）：
#   {"schema":"plugin-port-invoke-envelope-set","schemaVersion":<spec值>,
#    "manifestPorts":["runTask","gate"],
#    "calls":[{"direction":"request","envelope":{<requestEnvelope 字段集>}},
#             {"direction":"response","envelope":{<okTrue 或 okFalse 字段集>}}]}
# 字段集/取值域/白名单全部从 spec 读取；野端口 / 未声明端口 / 高危写端口 / argv/env 夹带 /
# 缺 callId / 非布尔 ok / 野错误码 / 非正或超上限 timeout / schema 漂移一律判红。

def _check_version(spec: Dict[str, Any], value: Any, label: str) -> None:
    _req(isinstance(value, int) and not isinstance(value, bool) and value == spec["schemaVersion"],
         f"{label} schemaVersion 不匹配：信封 {value!r} / spec {spec['schemaVersion']!r}（漂移即拒）")


def _check_call_id(value: Any) -> None:
    _req(isinstance(value, str) and value.strip(), "callId 必须是非空字符串（幂等与取消关联）")


def validate_request(spec: Dict[str, Any], env: Any, declared_ports: List[str]) -> None:
    _req(isinstance(env, dict), "request 信封必须是 JSON 对象")
    expected = set(spec["requestEnvelope"]["fields"])
    actual = set(env)
    _req(actual == expected,
         f"request 字段集不一致：缺 {sorted(expected - actual)} / 多 {sorted(actual - expected)}")
    _check_version(spec, env["schemaVersion"], "request")
    _check_call_id(env["callId"])
    port = env["port"]
    _req(isinstance(port, str) and port.strip(), "port 必须是非空字符串")
    _req(port in declared_ports,
         f"PORT_NOT_DECLARED：port={port!r} 不在 manifest 声明的 ports {declared_ports} 内")
    forbidden = set(spec["portKinds"]["highRiskWrite"]["forbiddenPortNames"])
    _req(port not in forbidden,
         f"FORBIDDEN_DIRECT_PLUGIN_INVOKE：port={port!r} 是高危写端口，禁插件直调")
    _req(isinstance(env["args"], dict), "args 必须是 JSON 对象（端口入参）")
    t = env["timeoutMs"]
    _req(isinstance(t, int) and not isinstance(t, bool) and t > 0, "timeoutMs 必须是正整数")
    _req(t <= spec["timeout"]["maxMs"],
         f"TIMEOUT：timeoutMs={t} 超过宿主硬上限 {spec['timeout']['maxMs']}（fail-closed，不静默截断）")


def validate_response(spec: Dict[str, Any], env: Any) -> None:
    _req(isinstance(env, dict), "response 信封必须是 JSON 对象")
    ok = env.get("ok")
    _req(isinstance(ok, bool), f"ok 必须是布尔两态，实际 {ok!r}（不是字符串或 0/1）")
    _check_version(spec, env.get("schemaVersion"), "response")
    _check_call_id(env.get("callId"))
    if ok is True:
        expected = set(spec["responseEnvelope"]["okTrue"]["fields"])
        actual = set(env)
        _req(actual == expected,
             f"ok=true 字段集不一致：缺 {sorted(expected - actual)} / 多 {sorted(actual - expected)}")
        _req("result" in env and "error" not in env, "ok=true 必须带 result 且不得夹带 error")
        return
    expected = set(spec["responseEnvelope"]["okFalse"]["fields"])
    actual = set(env)
    _req(actual == expected,
         f"ok=false 字段集不一致（error 分支不可缺）：缺 {sorted(expected - actual)} / "
         f"多 {sorted(actual - expected)}")
    _req("error" in env and "result" not in env, "ok=false 必须带 error 且不得夹带 result")
    err = env["error"]
    _req(isinstance(err, dict), "error 必须是 JSON 对象")
    _req(set(err) == set(spec["errorShape"]["fields"]),
         f"error 字段集必须恰好 {sorted(REQUIRED_ERROR_SHAPE)}，实际 {sorted(set(err))}")
    code = err.get("code")
    _req(isinstance(code, str) and code in spec["errorCodes"]["values"],
         f"野错误码 code={code!r} 不在 errorCodes.values {spec['errorCodes']['values']} 内")
    _req(isinstance(err.get("message"), str) and err["message"].strip(),
         "error.message 必须是非空字符串")


def validate_invocation(spec: Dict[str, Any], inv: Any) -> int:
    _req(isinstance(inv, dict), "往返信封集合必须是 JSON 对象")
    _req(inv.get("schema") == ENVELOPE_SCHEMA,
         f"信封集合 schema 必须是 {ENVELOPE_SCHEMA}，实际 {inv.get('schema')!r}")
    _check_version(spec, inv.get("schemaVersion"), "信封集合")

    declared = inv.get("manifestPorts")
    _req(isinstance(declared, list) and len(declared) > 0, "manifestPorts 必须是非空数组")
    for i, p in enumerate(declared):
        _req(isinstance(p, str) and p.strip(), f"manifestPorts[{i}] 必须是非空字符串")
    _req(len(set(declared)) == len(declared), f"manifestPorts 有重复项：{declared}")
    forbidden_fields = set(spec["manifestPorts"]["forbiddenFields"])
    clash = sorted(set(declared) & forbidden_fields)
    _req(not clash, f"manifest ports 夹带运行期字段（argv/env 等）：{clash}（第二处定义宿主事实）")
    forbidden_names = set(spec["portKinds"]["highRiskWrite"]["forbiddenPortNames"])
    clash = sorted(set(declared) & forbidden_names)
    _req(not clash, f"manifest 声明高危写端口，fail-closed：{clash}")

    calls = inv.get("calls")
    _req(isinstance(calls, list) and len(calls) > 0, "calls 必须是非空数组（空集合不是契约输出）")
    for i, c in enumerate(calls):
        _req(isinstance(c, dict), f"calls[{i}] 必须是对象")
        direction = c.get("direction")
        _req(direction in ("request", "response"),
             f"calls[{i}].direction 必须是 request 或 response，实际 {direction!r}")
        env = c.get("envelope")
        _req(isinstance(env, dict), f"calls[{i}].envelope 必须是对象")
        try:
            if direction == "request":
                validate_request(spec, env, declared)
            else:
                validate_response(spec, env)
        except SpecError as e:
            raise SpecError(f"第 {i + 1} 个 {direction} 信封校验失败：{e}")
    return len(calls)


def check_invocation_file(spec: Dict[str, Any], path: str) -> int:
    _req(os.path.isfile(path), f"往返信封文件不存在：{path}（缺输入 = 没验到，判红不是 SKIP）")
    with open(path, encoding="utf-8") as fh:
        inv = json.load(fh)  # 坏 JSON → JSONDecodeError → 判红
    return validate_invocation(spec, inv)


# ── 量具自检 ──
BASE_SPEC: Dict[str, Any] = {
    "schemaVersion": 1,
    "note": "self-test 唯一真源；宿主/插件只投影，复用回环 HTTP，不是新 IPC。",
    "ownership": {
        "spec": "agent-contract/plugin-port-invoke-spec.json",
        "typedDoc": "agent-contract/plugin-port-invoke-types.md",
        "gate": "tools/plugin-port-invoke-gate.py",
        "designSource": "design/PLUGIN-PORT-INVOKE-SPEC.md §2/§4",
    },
    "transport": {
        "mode": "REUSE_AUTHENTICATED_HTTP_LOOPBACK",
        "allowedModes": ["REUSE_AUTHENTICATED_HTTP_LOOPBACK"],
        "route": "POST /v1/plugin/port-invoke",
        "auth": "TENON_PLUGIN_TOKEN (Bearer)",
        "note": "self-test",
    },
    "requestEnvelope": {
        "fields": ["schemaVersion", "callId", "port", "args", "timeoutMs"], "note": "self-test",
    },
    "responseEnvelope": {
        "okTrue": {"fields": ["schemaVersion", "callId", "ok", "result"], "note": "self-test"},
        "okFalse": {"fields": ["schemaVersion", "callId", "ok", "error"], "note": "self-test"},
        "okDomain": [True, False],
        "note": "self-test",
    },
    "errorShape": {"fields": ["code", "message"], "note": "self-test"},
    "portKinds": {
        "readOnlyCompute": {"policy": "PROXYABLE", "note": "self-test"},
        "highRiskWrite": {
            "policy": "FORBIDDEN_DIRECT_PLUGIN_INVOKE",
            "forbiddenPortNames": ["ffOnlyMerge", "sqlDelightWrite", "crossDeviceNotify", "cancelResume"],
            "note": "self-test",
        },
        "note": "self-test",
    },
    "manifestPorts": {
        "field": "ports",
        "forbiddenFields": ["argv", "env", "sandbox", "probe", "credential", "token"],
        "undeclaredPolicy": "REJECT_FAIL_CLOSED",
        "note": "self-test",
    },
    "errorCodes": {
        "values": ["CANCELLED", "TIMEOUT", "PORT_NOT_DECLARED", "UNAUTHORIZED",
                   "BAD_REQUEST", "PORT_EXECUTION_FAILED"],
        "note": "self-test",
    },
    "timeout": {
        "unit": "ms", "positiveInteger": True, "maxMs": 60000,
        "onExceed": "REJECT_FAIL_CLOSED", "note": "self-test",
    },
    "callId": {
        "idempotency": "PLUGIN_GENERATED_UNIQUE",
        "cancellation": "HOST_CANCEL_BY_CALL_ID",
        "cancelledErrorCode": "CANCELLED",
        "note": "self-test",
    },
}

BASE_DOC = """# typed 语义 self-test

```plugin-port-invoke-types
RequestEnvelope: schemaVersion, callId, port, args, timeoutMs
ResponseOk: schemaVersion, callId, ok, result
ResponseError: schemaVersion, callId, ok, error
ErrorShape: code, message
PortKinds: readOnlyCompute, highRiskWrite
ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, BAD_REQUEST, PORT_EXECUTION_FAILED
ManifestPorts: ports
ManifestForbidden: argv, env, sandbox, probe, credential, token
ForbiddenPort: ffOnlyMerge, sqlDelightWrite, crossDeviceNotify, cancelResume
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
        except (SpecError, KeyError, TypeError) as e:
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

    def good_request(spec: Dict[str, Any], port: str = "runTask", call_id: str = "call-1") -> Dict[str, Any]:
        values = {
            "schemaVersion": spec["schemaVersion"], "callId": call_id, "port": port,
            "args": {"k": "v"}, "timeoutMs": 5000,
        }
        return {f: values[f] for f in spec["requestEnvelope"]["fields"]}

    def good_ok_response(spec: Dict[str, Any], call_id: str = "call-1") -> Dict[str, Any]:
        values = {
            "schemaVersion": spec["schemaVersion"], "callId": call_id,
            "ok": True, "result": {"verdict": "ok"},
        }
        return {f: values[f] for f in spec["responseEnvelope"]["okTrue"]["fields"]}

    def good_err_response(spec: Dict[str, Any], call_id: str = "call-1", code: str = "TIMEOUT") -> Dict[str, Any]:
        err = {}
        for f in spec["errorShape"]["fields"]:
            err[f] = code if f == "code" else "timeout message"
        values = {
            "schemaVersion": spec["schemaVersion"], "callId": call_id,
            "ok": False, "error": err,
        }
        return {f: values[f] for f in spec["responseEnvelope"]["okFalse"]["fields"]}

    def good_invocation(spec: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "schema": ENVELOPE_SCHEMA,
            "schemaVersion": spec["schemaVersion"],
            "manifestPorts": ["runTask", "gate"],
            "calls": [
                {"direction": "request", "envelope": good_request(spec)},
                {"direction": "response", "envelope": good_ok_response(spec)},
                {"direction": "response", "envelope": good_err_response(spec)},
            ],
        }

    def expect_output_ok(name: str, inv: Dict[str, Any], spec=None) -> None:
        nonlocal failures, oks
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "invocation.json")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(inv, ensure_ascii=False))
            try:
                count = check_invocation_file(spec or BASE_SPEC, path)
                if count < 1:
                    raise SpecError("往返集合计数不对：" + str(count))
                oks += 1
                print(f"  ok   {name} 良性往返放行（{count} 个信封）")
            except (SpecError, json.JSONDecodeError, KeyError, TypeError) as e:
                failures += 1
                print(f"  FAIL {name} 良性往返被误拒：{e}")

    def expect_output_bad(name: str, mutate=None, raw: str = None) -> None:
        nonlocal failures, checked, caught
        checked += 1
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "invocation.json")
            inv = good_invocation(BASE_SPEC)
            if mutate is not None:
                mutate(inv)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(raw if raw is not None else json.dumps(inv, ensure_ascii=False))
            try:
                check_invocation_file(BASE_SPEC, path)
                failures += 1
                print(f"  FAIL {name} 坏输入没被抓住")
            except (SpecError, json.JSONDecodeError, KeyError, TypeError) as e:
                caught += 1
                print(f"  ok   {name} 坏输入被拒：{str(e)[:90]}")

    # ── 良性基线 + 正向钉子：加错误码/高危端口只改 spec + 文档；加只读端口只改 manifest ──
    expect_ok("基线", BASE_SPEC, BASE_DOC)
    extended = copy.deepcopy(BASE_SPEC)
    extended["errorCodes"]["values"].append("NEW_PROTOCOL_ERROR")
    extended["portKinds"]["highRiskWrite"]["forbiddenPortNames"].append("newHighRiskPort")
    extended_doc = BASE_DOC.replace(
        "ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, BAD_REQUEST, PORT_EXECUTION_FAILED",
        "ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, BAD_REQUEST, PORT_EXECUTION_FAILED, NEW_PROTOCOL_ERROR")
    extended_doc = extended_doc.replace(
        "ForbiddenPort: ffOnlyMerge, sqlDelightWrite, crossDeviceNotify, cancelResume",
        "ForbiddenPort: ffOnlyMerge, sqlDelightWrite, crossDeviceNotify, cancelResume, newHighRiskPort")
    expect_ok("加错误码/高危端口只改 spec + 文档（gate 不另立取值域）", extended, extended_doc)
    replica = good_invocation(BASE_SPEC)
    replica["manifestPorts"].append("brandNewReadOnlyPort")
    replica["calls"].append({"direction": "request", "envelope": good_request(BASE_SPEC, "brandNewReadOnlyPort", "call-2")})
    expect_output_ok("新增只读端口只改 manifest ports（不碰协议）", replica)

    # ── 缺输入：spec / 文档 / 坏 JSON ──
    expect_check_bad("spec 缺失", lambda td: None)
    expect_check_bad("typed 文档缺失", lambda td: write_spec(td, json.dumps(BASE_SPEC, ensure_ascii=False)))
    expect_check_bad("spec JSON 不合法", lambda td: (
        write_spec(td, "{ this is not json"), write_doc(td, BASE_DOC)))

    # ── spec 结构 / 取值域 ──
    expect_bad("schemaVersion 漂移", lambda s: s.update({"schemaVersion": 99}))
    expect_bad("顶层多键", lambda s: s.update({"typoKey": 1}))
    expect_bad("顶层缺键", lambda s: s.pop("portKinds"))
    expect_bad("note 未声明单一源/回环/非新 IPC", lambda s: s.update({"note": "x"}))
    expect_bad("transport.mode 域外", lambda s: s["transport"].update({"mode": "NEW_IPC"}))
    expect_bad("transport.route 漂移", lambda s: s["transport"].update({"route": "POST /v2/other"}))
    expect_bad("transport auth 丢 TENON_PLUGIN_TOKEN", lambda s: s["transport"].update({"auth": "basic"}))
    expect_bad("requestEnvelope 缺字段（timeoutMs）", lambda s: s["requestEnvelope"]["fields"].remove("timeoutMs"))
    expect_bad("requestEnvelope 多字段", lambda s: s["requestEnvelope"]["fields"].append("ghost"))
    expect_bad("response 缺 error 分支", lambda s: s["responseEnvelope"].pop("okFalse"))
    expect_bad("ok 非布尔域", lambda s: s["responseEnvelope"].update({"okDomain": ["true", "false"]}))
    expect_bad("okTrue 混入 error", lambda s: s["responseEnvelope"]["okTrue"]["fields"].append("error"))
    expect_bad("okFalse 混入 result", lambda s: s["responseEnvelope"]["okFalse"]["fields"].append("result"))
    expect_bad("errorShape 缺 message", lambda s: s["errorShape"]["fields"].remove("message"))
    expect_bad("portKinds 缺 high-risk-write forbidden", lambda s: s["portKinds"].pop("highRiskWrite"))
    expect_bad("highRiskWrite policy 放宽", lambda s: s["portKinds"]["highRiskWrite"].update({"policy": "PROXYABLE"}))
    expect_bad("forbiddenPortNames 空", lambda s: s["portKinds"]["highRiskWrite"].update({"forbiddenPortNames": []}))
    expect_bad("manifestPorts field 漂移", lambda s: s["manifestPorts"].update({"field": "exposes"}))
    expect_bad("manifest forbiddenFields 缺 argv", lambda s: s["manifestPorts"]["forbiddenFields"].remove("argv"))
    expect_bad("manifest forbiddenFields 缺 env", lambda s: s["manifestPorts"]["forbiddenFields"].remove("env"))
    expect_bad("undeclaredPolicy 放宽", lambda s: s["manifestPorts"].update({"undeclaredPolicy": "ACCEPT_WARN"}))
    expect_bad("errorCodes 缺必含码", lambda s: s["errorCodes"]["values"].remove("UNAUTHORIZED"))
    expect_bad("errorCodes 重复", lambda s: s["errorCodes"]["values"].append("CANCELLED"))
    expect_bad("timeout maxMs 非正", lambda s: s["timeout"].update({"maxMs": 0}))
    expect_bad("timeout positiveInteger 放宽", lambda s: s["timeout"].update({"positiveInteger": False}))
    expect_bad("timeout onExceed 放宽", lambda s: s["timeout"].update({"onExceed": "CLAMP"}))
    expect_bad("callId cancelledErrorCode 野值", lambda s: s["callId"].update({"cancelledErrorCode": "ABORTED"}))
    expect_bad("callId idempotency 放宽", lambda s: s["callId"].update({"idempotency": "HOST_GENERATED"}))
    expect_bad("callId cancellation 放宽", lambda s: s["callId"].update({"cancellation": "NONE"}))

    # ── typed 文档对拍 ──
    expect_bad("文档缺对拍块", doc_mutate=lambda d: d.replace("```plugin-port-invoke-types", "```other-kind"))
    expect_bad("文档重复对拍块", doc_mutate=lambda d: d + d[d.index("```plugin-port-invoke-types"):])
    expect_bad("文档 RequestEnvelope 少一字段", doc_mutate=lambda d: d.replace(
        "RequestEnvelope: schemaVersion, callId, port, args, timeoutMs",
        "RequestEnvelope: schemaVersion, callId, port, args"))
    expect_bad("文档 ErrorCode 少一码", doc_mutate=lambda d: d.replace(
        "ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, UNAUTHORIZED, BAD_REQUEST, PORT_EXECUTION_FAILED",
        "ErrorCode: CANCELLED, TIMEOUT, PORT_NOT_DECLARED, BAD_REQUEST, PORT_EXECUTION_FAILED"))
    expect_bad("文档 ErrorShape 多字段", doc_mutate=lambda d: d.replace(
        "ErrorShape: code, message", "ErrorShape: code, message, stack"))
    expect_bad("文档 ManifestForbidden 少 argv", doc_mutate=lambda d: d.replace(
        "ManifestForbidden: argv, env, sandbox, probe, credential, token",
        "ManifestForbidden: env, sandbox, probe, credential, token"))

    # ── 真实往返信封：正向钉子 + 反向注入 ──
    expect_output_ok("合法往返集合（request + ok + error）", good_invocation(BASE_SPEC))
    expect_output_bad("野端口（manifest 未声明）", lambda i: i["calls"][0]["envelope"].update({"port": "bogusPort"}))
    expect_output_bad("manifest 夹带 argv", lambda i: i["manifestPorts"].append("argv"))
    expect_output_bad("manifest 夹带 env", lambda i: i["manifestPorts"].append("env"))
    expect_output_bad("manifest 声明高危写端口", lambda i: i["manifestPorts"].append("ffOnlyMerge"))
    expect_output_bad("request 缺 callId", lambda i: i["calls"][0]["envelope"].pop("callId"))
    expect_output_bad("request timeoutMs 非正", lambda i: i["calls"][0]["envelope"].update({"timeoutMs": 0}))
    expect_output_bad("request timeoutMs 超上限", lambda i: i["calls"][0]["envelope"].update({"timeoutMs": 60001}))
    expect_output_bad("request args 非对象", lambda i: i["calls"][0]["envelope"].update({"args": "not-an-object"}))
    expect_output_bad("request schemaVersion 漂移", lambda i: i["calls"][0]["envelope"].update({"schemaVersion": 99}))
    expect_output_bad("response ok 非布尔", lambda i: i["calls"][1]["envelope"].update({"ok": "true"}))
    expect_output_bad("response ok=false 缺 error 分支", lambda i: (
        i["calls"][2]["envelope"].pop("error"),
        i["calls"][2]["envelope"].update({"result": {}})))
    expect_output_bad("response 野错误码", lambda i: i["calls"][2]["envelope"]["error"].update({"code": "WHATEVER"}))
    expect_output_bad("response error 缺 message", lambda i: i["calls"][2]["envelope"]["error"].pop("message"))
    expect_output_bad("response 缺 callId", lambda i: i["calls"][1]["envelope"].pop("callId"))
    expect_output_bad("信封集合 schemaVersion 漂移", lambda i: i.update({"schemaVersion": 99}))
    expect_output_bad("信封集合 schema 不符", lambda i: i.update({"schema": "other"}))
    expect_output_bad("calls 空", lambda i: i.update({"calls": []}))
    expect_output_bad("非 JSON 文件", raw="{ this is not json")

    total = checked + oks
    if failures or caught != checked:
        print(f"量具自检失败：{failures} 项误判 / {checked - caught} 项坏注入放行（共 {checked} 条注入）")
        return 1
    print(f"量具自检全过：{caught}/{checked} 条坏注入逐条判红，{oks} 条良性输入放行（总计 {total} 条检查）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="plugin-port-invoke 单一源门禁 + 量具自检")
    ap.add_argument("--check", action="store_true", help="门禁：spec 结构/取值域 + spec↔typed 文档字段集对拍")
    ap.add_argument("--check-invoke", metavar="JSON", help="校验真实往返信封集合 + 每插件 manifest ports 白名单")
    ap.add_argument("--self-test", action="store_true", help="量具自检：已知坏输入必须逐条报红")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    if not args.check and not args.check_invoke:
        print("请给 --check / --check-invoke / --self-test 之一", file=sys.stderr)
        return 2
    try:
        root = os.path.abspath(args.root)
        spec = load_spec(root)
        if args.check:
            validate(spec)
            check_parity(spec, load_doc(root))
            print(
                f"plugin-port-invoke 单一真源校验通过：schemaVersion={spec['schemaVersion']}、"
                f"{len(spec['requestEnvelope']['fields'])} 个请求字段 / "
                f"{len(spec['responseEnvelope']['okTrue']['fields'])}+{len(spec['responseEnvelope']['okFalse']['fields'])} "
                f"个响应两态字段 / {len(spec['errorCodes']['values'])} 个错误码 / "
                f"{len(spec['portKinds']['highRiskWrite']['forbiddenPortNames'])} 个高危端口；"
                f"typed 文档字段集逐项一致。"
            )
        if args.check_invoke:
            count = check_invocation_file(spec, os.path.abspath(args.check_invoke))
            print(f"plugin-port-invoke 往返校验通过：{count} 个信封字段集 / 白名单 / 副作用边界 / "
                  f"错误码 / 超时上限均与 spec 一致。")
    except (SpecError, json.JSONDecodeError) as e:
        print(f"plugin-port-invoke 校验失败：{e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
