#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
"""plugin.yaml 的共享读取与校验（adapter 与门禁共用，零第三方依赖）。

YAML 子集：顶层 `key: value`、二级缩进 map、行内 `[a, b]` list、`#` 注释。
只服务本模板的扁平配置；不追求通用 YAML（通用解析器会引入第三方依赖，
让"别人机器上能不能跑"变成未知数 —— 见 AGENTS §2.7-1）。

schema 的唯一口径是同目录 config.schema.json；必填字段、占位符取值域、
outputFormat 取值域都从它读，adapter 与门禁都不会另抄一份。
"""

import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMA_FILE = os.path.join(HERE, "config.schema.json")
PLACEHOLDER_RE = re.compile(r"\$\{([A-Za-z0-9_]+)\}")


def parse_scalar(raw):
    text = raw.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        return text[1:-1]
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [parse_scalar(part) for part in inner.split(",")]
    return text


def load_yaml(text):
    """把受支持的 YAML 子集解析成 dict；非法缩进/键行大声报错，不静默吞掉。"""
    root = {}
    child = None
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.rstrip()
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        content = line.strip()
        if ":" not in content:
            raise ValueError("line %d is not key: value — %r" % (number, line))
        key, _, value = content.partition(":")
        key = key.strip()
        if indent == 0:
            child = None
            if value.strip() == "":
                root[key] = {}
                child = root[key]
            else:
                root[key] = parse_scalar(value)
        elif indent == 2:
            if child is None:
                raise ValueError("line %d is indented but has no parent map" % number)
            child[key] = parse_scalar(value)
        else:
            raise ValueError("line %d uses unsupported indent %d" % (number, indent))
    return root


def load_schema(schema_path=SCHEMA_FILE):
    import json
    with open(schema_path, encoding="utf-8") as handle:
        return json.load(handle)


def read_config(config_path, schema_path=SCHEMA_FILE):
    """读 plugin.yaml + schema，返回 (obj, errors)。errors 非空即 fail-closed。"""
    errors = []
    try:
        with open(config_path, encoding="utf-8") as handle:
            obj = load_yaml(handle.read())
    except (OSError, ValueError) as exc:
        return None, [("bad-config", "cannot read %s: %s" % (config_path, exc))]
    try:
        schema = load_schema(schema_path)
    except (OSError, ValueError) as exc:
        return None, [("bad-schema", "cannot read schema: %s" % exc)]
    return obj, validate_config(obj, schema)


def validate_config(obj, schema):
    """纯函数：按 schema 校验配置对象，返回 [(code, message)]；空列表=通过。"""
    errors = []
    if not isinstance(obj, dict):
        return [("bad-config", "plugin.yaml top level must be a map")]

    for field in schema["requiredFields"]:
        if field not in obj or obj[field] in (None, "", []):
            errors.append(("missing-field", "missing required field: " + field))

    if "schemaVersion" in obj and str(obj["schemaVersion"]) != str(schema["schemaVersion"]):
        errors.append(("bad-schema-version", "schemaVersion must be %s" % schema["schemaVersion"]))

    provider = obj.get("provider")
    if provider is not None:
        if not isinstance(provider, dict):
            errors.append(("bad-provider", "provider must be a nested map"))
        else:
            extra = sorted(set(provider) - set(schema["providerKeys"]))
            if extra:
                errors.append(("bad-provider", "provider has unknown keys: " + ", ".join(extra)))
            driver = provider.get("driver")
            if not isinstance(driver, str) or not driver.strip():
                errors.append(("missing-driver", "provider.driver must be a non-empty string"))

    template = obj.get("entrypointTemplate")
    if isinstance(template, str):
        for placeholder in PLACEHOLDER_RE.findall(template):
            if placeholder not in schema["placeholders"]:
                errors.append(("bad-placeholder", "unknown placeholder ${%s}" % placeholder))
        if "${prompt}" not in template:
            errors.append(("bad-placeholder", "entrypointTemplate must reference ${prompt}"))
    elif "entrypointTemplate" in obj:
        errors.append(("bad-template", "entrypointTemplate must be a string"))

    fmt = obj.get("outputFormat")
    if fmt is not None and fmt not in schema["outputFormats"]:
        errors.append(("bad-output-format", "outputFormat must be one of " + ", ".join(schema["outputFormats"])))

    caps = obj.get("capabilities")
    if caps is not None:
        if not isinstance(caps, list) or not caps:
            errors.append(("bad-capabilities", "capabilities must be a non-empty list"))
        else:
            for cap in caps:
                if cap not in schema["capabilitiesAllowed"]:
                    errors.append(("bad-capability", "unknown capability: " + str(cap)))
    return errors
