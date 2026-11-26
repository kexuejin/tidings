#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
"""pluginAdapterGate：把「任意 CLI → 插件」模板变成机器可判定的门禁。

守的是 Plugin-First P1 的核心承诺：**接一个新工具只写配置，零宿主源码改动**。
四件事缺一不可：

  1. 模板齐备：adapter.py / config_loader.py / config.schema.json / 两个 fake CLI /
     README 缺一即红（缺输入 = 没验到，绝不 SKIP）；
  2. 配置合法：每份 plugin.yaml 按 config.schema.json（唯一口径）校验；
  3. driver 引用：provider.driver 必须在 driver-specs.json 的 key 集里，且 manifest.json
     的 provider.driver / pluginId 与配置一致（不许出现第二份真相）；配置指向的 CLI
     文件必须真的存在；
  4. adapter 无工具硬编码：用 ast 剥掉注释与 docstring，只看活代码里的字符串字面量，
     任何 driver key / CLI 名出现即红。

至少两份配置（同一 adapter、不同工具）才通过 —— 这是「可复制性」的物理证据。
--self-test 反向注入逐条必红：野 driver / 缺字段 / adapter 夹带工具名 / 第二份配置指向
不存在的工具 / 缺模板 / 缺配置。任一条变绿 = 量具钝了，修本文件，不要删用例。

用法（工作目录 = 仓库根）：
    python3 tools/plugin-adapter-gate.py --check --root .
    python3 tools/plugin-adapter-gate.py --self-test
"""

import argparse
import ast
import glob
import importlib.util
import json
import os
import re
import sys
import tempfile
from typing import Any, Dict, List, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATE_REL = os.path.join("examples", "plugins", "adapter-template")
CONFIG_GLOB = os.path.join("examples", "plugins", "adapter-configs", "*", "plugin.yaml")
TEMPLATE_FILES = (
    "adapter.py", "config_loader.py", "config.schema.json",
    "fake-cli.py", "alt-cli.py", "README.md",
)
EXCLUDE_PARTS = {".git", "build", ".gradle", ".agents", ".workbuddy", ".workbuddy-ai", "node_modules"}


# ---------------------------------------------------------------- shared loaders (no second parser)

def _load_module(name: str, path: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load " + path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_config_loader(root: str):
    return _load_module("adapter_config_loader", os.path.join(root, TEMPLATE_REL, "config_loader.py"))


def load_driver_keys(root: str) -> List[str]:
    """driver key 集来自真源本身，复用真源校验器，不在本文件抄第二份。"""
    spec_tool = os.path.join(HERE, "driver-spec-project.py")
    module = _load_module("driver_spec_project", spec_tool)
    return [driver["key"] for driver in module.validate(module.load_spec(root))]


# ---------------------------------------------------------------- pure checks (unit-testable)

def missing_template_files(root: str) -> List[str]:
    return [name for name in TEMPLATE_FILES
            if not os.path.isfile(os.path.join(root, TEMPLATE_REL, name))]


def discover_configs(root: str) -> List[str]:
    found: List[str] = []
    for path in glob.glob(os.path.join(root, CONFIG_GLOB)):
        rel = os.path.relpath(path, root)
        if EXCLUDE_PARTS & set(rel.split(os.sep)):
            continue
        found.append(rel)
    return sorted(found)


def shipped_cli_names(root: str) -> set:
    """CLI 文件名集合：模板目录里的 *-cli.py。配置指向文件必须落在这里。"""
    names = set()
    template_dir = os.path.join(root, TEMPLATE_REL)
    for name in os.listdir(template_dir) if os.path.isdir(template_dir) else []:
        if name.endswith(".py") and "cli" in name and name != "config_loader.py":
            names.add(name)
    return names


def validate_config_with(validator, obj: Any, schema: Dict[str, Any], driver_keys: List[str], cli_names: set) -> List[Tuple[str, str]]:
    """纯函数：schema + driver 引用 + CLI 指向，返回 [(code, message)]。"""
    errors = list(validator(obj, schema))
    if not isinstance(obj, dict):
        return errors
    provider = obj.get("provider")
    if isinstance(provider, dict):
        driver = provider.get("driver")
        if isinstance(driver, str) and driver.strip() and driver not in driver_keys:
            errors.append(("unknown-driver", "provider.driver=%r not in driver-specs keys" % driver))
    cli = obj.get("cli")
    if isinstance(cli, str) and ("/" in cli or cli.endswith(".py")):
        base = os.path.basename(cli)
        if base not in cli_names:
            errors.append(("unknown-cli", "config.cli points at a tool that does not exist: " + cli))
    return errors


def live_string_literals(text: str) -> List[str]:
    """AST 剥掉注释与 docstring，只返回活代码里的字符串字面量。"""
    tree = ast.parse(text)
    docstring_ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) \
                    and isinstance(body[0].value.value, str):
                docstring_ids.add(id(body[0].value))
    return [node.value for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str)
            and id(node) not in docstring_ids]


def forbidden_tool_names(root: str) -> set:
    """禁止出现在 adapter 活代码里的工具名：driver key + 现有 CLI 名 + 外部工具哨兵。"""
    names = set(load_driver_keys(root))
    names.update(name[:-3] for name in shipped_cli_names(root) if name.endswith(".py"))
    names.update({"t3-code", "t3code", "t3"})
    return {name for name in names if name}


def scan_adapter_source(text: str, forbidden: set) -> List[Tuple[str, str]]:
    """活代码字符串里出现任何工具名即红；注释与 docstring 不算。"""
    errors: List[Tuple[str, str]] = []
    try:
        literals = live_string_literals(text)
    except SyntaxError as exc:
        return [("adapter-syntax", "adapter.py does not parse: " + str(exc))]
    for name in sorted(forbidden):
        pattern = re.compile(r"(?<![A-Za-z0-9])" + re.escape(name) + r"(?![A-Za-z0-9])", re.IGNORECASE)
        for literal in literals:
            if pattern.search(literal):
                errors.append(("tool-hardcode-in-adapter",
                               "adapter live code hardcodes tool name %r in %r" % (name, literal[:80])))
                return errors
    return errors


def load_manifest(path: str) -> Any:
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def check_manifest_consistency(config_path: str, obj: Dict[str, Any]) -> List[Tuple[str, str]]:
    """manifest.json 是注册 shim；它的身份/driver/能力必须与 plugin.yaml 一致。"""
    errors: List[Tuple[str, str]] = []
    directory = os.path.dirname(config_path)
    manifest_path = os.path.join(directory, "manifest.json")
    if not os.path.isfile(manifest_path):
        return [("missing-manifest", "config has no sibling manifest.json")]
    try:
        manifest = load_manifest(manifest_path)
    except (OSError, ValueError) as exc:
        return [("bad-manifest", "cannot read manifest.json: " + str(exc))]
    if manifest.get("pluginId") != obj.get("pluginId"):
        errors.append(("manifest-drift", "manifest.pluginId != plugin.yaml pluginId"))
    if manifest.get("provider", {}).get("driver") != obj.get("provider", {}).get("driver"):
        errors.append(("manifest-drift", "manifest.provider.driver != plugin.yaml provider.driver"))
    if list(manifest.get("capabilities", [])) != list(obj.get("capabilities", [])):
        errors.append(("manifest-drift", "manifest.capabilities != plugin.yaml capabilities"))
    entrypoint = str(manifest.get("entrypoint", ""))
    if "adapter.py" not in entrypoint or "--config" not in entrypoint:
        errors.append(("bad-entrypoint", "manifest.entrypoint must spawn the shared adapter with --config"))
    return errors


# ---------------------------------------------------------------- top-level check

def check(root: str) -> int:
    missing = missing_template_files(root)
    if missing:
        print("FAIL — adapter template missing files: " + ", ".join(missing), file=sys.stderr)
        print("      缺模板 = 没验到，按红处理（不是 SKIP）", file=sys.stderr)
        return 1

    try:
        driver_keys = load_driver_keys(root)
        loader = load_config_loader(root)
        schema = loader.load_schema(os.path.join(root, TEMPLATE_REL, "config.schema.json"))
    except Exception as exc:
        print("FAIL — cannot load truth sources: " + str(exc), file=sys.stderr)
        return 1

    configs = discover_configs(root)
    if len(configs) < 2:
        print("FAIL — found %d config(s), need at least 2 distinct tools (replicability): %s"
              % (len(configs), configs), file=sys.stderr)
        return 1

    cli_names = shipped_cli_names(root)
    forbidden = forbidden_tool_names(root)
    failures = 0
    seen_drivers = set()
    seen_clis = set()
    for rel in configs:
        config_path = os.path.join(root, rel)
        obj, errors = loader.read_config(config_path, os.path.join(root, TEMPLATE_REL, "config.schema.json"))
        errors = validate_config_with(loader.validate_config, obj, schema, driver_keys, cli_names)
        if obj and isinstance(obj, dict):
            errors += check_manifest_consistency(config_path, obj)
            seen_drivers.add(str(obj.get("provider", {}).get("driver")))
            seen_clis.add(str(obj.get("cli")))
        if errors:
            failures += 1
            for code, message in errors:
                print("FAIL %s [%s] %s" % (rel, code, message), file=sys.stderr)
        else:
            print("ok   %s (driver=%s cli=%s)" % (rel, obj["provider"]["driver"], obj["cli"]))

    if len(seen_drivers) < 2 or len(seen_clis) < 2:
        failures += 1
        print("FAIL — configs must exercise >=2 distinct drivers and >=2 distinct CLIs; got %s / %s"
              % (sorted(seen_drivers), sorted(seen_clis)), file=sys.stderr)

    adapter_path = os.path.join(root, TEMPLATE_REL, "adapter.py")
    try:
        with open(adapter_path, encoding="utf-8") as handle:
            adapter_errors = scan_adapter_source(handle.read(), forbidden)
    except OSError as exc:
        adapter_errors = [("missing-adapter", "cannot read adapter.py: " + str(exc))]
    if adapter_errors:
        failures += 1
        for code, message in adapter_errors:
            print("FAIL adapter.py [%s] %s" % (code, message), file=sys.stderr)
    else:
        print("ok   adapter.py — no tool-specific hardcoding in live code")

    if failures:
        print("FAIL — pluginAdapterGate: %d problem(s)" % failures, file=sys.stderr)
        return 1
    print("OK — template present, %d configs valid, driver refs in truth source, adapter tool-agnostic" % len(configs))
    return 0


# ---------------------------------------------------------------- reverse-injection self test

def self_test() -> int:
    failures = 0

    def expect_bad(name: str, codes: set, errors: List[Tuple[str, str]]) -> None:
        nonlocal failures
        got = {code for code, _ in errors}
        if codes & got:
            print("  ok   %s — rejected [%s]" % (name, ", ".join(sorted(codes & got))))
        else:
            failures += 1
            print("  FAIL %s — expected %s but got %s" % (name, sorted(codes), errors))

    def expect_ok(name: str, errors: List[Tuple[str, str]]) -> None:
        nonlocal failures
        if errors:
            failures += 1
            print("  FAIL %s — good input rejected: %s" % (name, errors))
        else:
            print("  ok   %s — good input accepted" % name)

    # truth sources read from the real repo (this tool runs at the repo root)
    root = os.path.abspath(os.getcwd())
    driver_keys = load_driver_keys(root)
    loader = load_config_loader(root)
    schema = loader.load_schema(os.path.join(root, TEMPLATE_REL, "config.schema.json"))
    cli_names = shipped_cli_names(root)
    good = {
        "schemaVersion": 1, "pluginId": "p", "name": "P",
        "provider": {"driver": driver_keys[0]}, "cli": "fake-cli.py",
        "entrypointTemplate": "python3 ${cli} ${modelFlag} ${model} ${prompt}",
        "modelFlag": "--model", "defaultModel": "m", "outputFormat": "plain",
        "capabilities": ["task-execution"],
    }
    expect_ok("良性配置", validate_config_with(loader.validate_config, good, schema, driver_keys, cli_names))

    wild = dict(good, provider={"driver": "ghost-cli"})
    expect_bad("野 driver 引用", {"unknown-driver"},
               validate_config_with(loader.validate_config, wild, schema, driver_keys, cli_names))

    missing = {k: v for k, v in good.items() if k != "entrypointTemplate"}
    expect_bad("配置缺字段", {"missing-field"},
               validate_config_with(loader.validate_config, missing, schema, driver_keys, cli_names))

    second_bad = dict(good, pluginId="q", cli="t3-code.py", provider={"driver": driver_keys[1]})
    expect_bad("第二份配置指向不存在的工具", {"unknown-cli"},
               validate_config_with(loader.validate_config, second_bad, schema, driver_keys, cli_names))

    with open(os.path.join(root, TEMPLATE_REL, "adapter.py"), encoding="utf-8") as handle:
        adapter_text = handle.read()
    forbidden = forbidden_tool_names(root)
    expect_ok("adapter 活代码无工具名", scan_adapter_source(adapter_text, forbidden))
    injected = adapter_text + '\nHARDCODED_TOOL = "' + driver_keys[0] + '"\n'
    expect_bad("adapter 夹带工具名硬编码", {"tool-hardcode-in-adapter"},
               scan_adapter_source(injected, forbidden))

    with tempfile.TemporaryDirectory() as tmp:
        expect_bad("缺模板", {"missing-template"},
                   [("missing-template", n) for n in missing_template_files(tmp)])
    with tempfile.TemporaryDirectory() as tmp:
        expect_bad("缺配置", {"missing-config"},
                   [("missing-config", "no plugin.yaml")] if len(discover_configs(tmp)) < 2 else [])

    if failures:
        print("pluginAdapterGate 量具自检失败 %d 项 —— 门禁本身不可信" % failures, file=sys.stderr)
        return 1
    print("pluginAdapterGate 量具自检全过（反向注入逐条报红）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="校验模板、配置、引用与 adapter 无硬编码")
    ap.add_argument("--self-test", action="store_true", help="量具自检：反向注入必须逐条报红")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.check:
        return check(os.path.abspath(args.root))
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
