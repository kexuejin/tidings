#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pluginManifestDriverRefGate：插件清单的 driver 引用守门 + 量具自检。

单一权威源（2026-11-20-im-agent-decouple-design-v5 §9 / agent-plugin-form-spec §5）：
  * `provider.driver` 是**引用** —— 插件只回答「用谁」；
  * `driver-specs.json` 是驱动行为的**唯一真源** —— 它回答「怎么跑」（argv/env/sandbox/probe）。

所以本门禁判两件事，缺一不可：
  1. `provider.driver` 必须在 driver-specs.json 的 drivers[].key 里存在（拼错即 `unknown-driver`）；
  2. manifest 里**不得出现** argv/env/sandbox/probe 等驱动字段（`driver-field-in-manifest`）——
     出现即在第二个地方定义了同一个事实，等于把「两份真相」重新请回来。

反例（必须红，见 --self-test）：写 `"driver": "ghost-cli"`、或 manifest 顶层塞 `"argv": [...]`、
或把 argv 藏进 `provider` —— 三种都正是「发送侧一切正常、派单时才炸」的清单版。

driver key 集来自 driver-specs.json 本身，复用 driver-spec-project.py 的 load_spec/validate，
本文件不再写第二份解析器（它就是被本门禁守的那个单一真源）。

用法（工作目录 = 仓库根）：
    python3 tools/plugin-manifest-gate.py --check --root .   # 扫所有 manifest.json，逐条校验引用
    python3 tools/plugin-manifest-gate.py --self-test        # 量具自检：坏注入必须逐条报红
"""
import argparse
import glob
import importlib.util
import json
import os
import sys
from typing import Any, Dict, List, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC_REL = "agent-contract/driver-specs.json"

# 扫描根：真插件样例 + 门禁自持的 bot 样例（后者保证 provider.driver 这条判据每天都在真实
# 扫描路径上被执行，而不是只在 --self-test 的内存里跑一遍）。排除 .git / build / .agents / 缓存。
SCAN_GLOBS = (
    "examples/plugins/**/manifest.json",
    "tools/fixtures/plugin-manifest-gate/**/manifest.json",
)
EXCLUDE_PARTS = {".git", "build", ".gradle", ".agents", ".workbuddy", ".workbuddy-ai", "node_modules"}

# 清单顶层合法键（agent-plugin-form-spec §4 的 manifest 形状）。未知键按 fail-closed 处理——
# Kotlin 侧 PluginRegistration 已有同样的 strict 解析，这里在构建期先挡一道，避免「写了个
# 看起来有意义的字段、宿主静默忽略」。
KNOWN_MANIFEST_KEYS = {
    "pluginId", "name", "version", "type", "entrypoint", "leader", "members",
    "allowedWorkspaces", "defaultWsId", "capabilities", "triggers",
    "events", "slots", "provider", "catalogs", "permissions",
    # P3-FOUNDATION port-invoke 的端口白名单引用名（spec manifestPorts.field="ports"）。
    # 只是引用名；夹带 argv/env 等运行期驱动字段仍由 FORBIDDEN_DRIVER_KEYS 拒。
    "ports",
    # P3-FOUNDATION 第 4 步：写范围声明（spec declaration.field="writeScope"，共享 schema +
    # 每插件配置）。字段形状 / 越权根由 tools/plugin-write-scope-gate.py 单独校验；这里只认这个键。
    "writeScope",
}
# provider 里只允许引用与覆盖，不允许定义驱动行为。
PROVIDER_KEYS = {"driver", "model", "sandbox"}
# 驱动行为字段：出现在 manifest 顶层或 provider 里都判红（第二份真相）。
FORBIDDEN_DRIVER_KEYS = {
    "argv", "argvWhenSandboxed", "argvPlain", "argvSandbox",
    "env", "envKeys", "credentialKeys", "credentialFile",
    "sandboxMode", "sandboxHomeLinks", "probe", "probeLimits",
    "authProbe", "modelProbe", "modelFlag", "discovery", "networkPolicy",
    "signals", "golden",
}


def load_driver_keys(root: str) -> List[str]:
    """从单一真源加载 driver key；复用真源自己的校验器，失败即大声报错。"""
    tool = os.path.join(HERE, "driver-spec-project.py")
    loader = importlib.util.spec_from_file_location("driver_spec_project", tool)
    if loader is None or loader.loader is None:
        raise RuntimeError(f"无法加载真源校验器：{tool}")
    module = importlib.util.module_from_spec(loader)
    loader.loader.exec_module(module)
    spec = module.load_spec(root)
    drivers = module.validate(spec)
    return [d["key"] for d in drivers]


def validate_manifest(obj: Any, driver_keys: List[str]) -> List[Tuple[str, str]]:
    """校验一份 manifest 对象，返回 (错误码, 说明) 列表；空列表 = 通过。纯函数，便于自检。"""
    errors: List[Tuple[str, str]] = []
    if not isinstance(obj, dict):
        return [("bad-manifest", "manifest 顶层必须是 JSON 对象")]

    unknown = sorted(set(obj) - KNOWN_MANIFEST_KEYS)
    if unknown:
        errors.append(("unknown-field", "manifest 有未知顶层键 " + ", ".join(unknown) +
                       "；宿主会静默忽略它们，删掉或升级宿主"))

    leaked = sorted(FORBIDDEN_DRIVER_KEYS & set(obj))
    if leaked:
        errors.append(("driver-field-in-manifest", "manifest 顶层出现驱动行为字段 " + ", ".join(leaked) +
                       "；它们只在 driver-specs.json 定义一次，插件只回答用谁"))

    provider = obj.get("provider")
    if provider is not None:
        if not isinstance(provider, dict):
            errors.append(("bad-provider", "provider 必须是对象"))
            return errors
        leaked_in_provider = sorted(FORBIDDEN_DRIVER_KEYS & set(provider))
        if leaked_in_provider:
            errors.append(("driver-field-in-manifest", "provider 里藏着驱动行为字段 " +
                           ", ".join(leaked_in_provider) + "；引用不许夹带定义"))
        extra_provider = sorted(set(provider) - PROVIDER_KEYS - FORBIDDEN_DRIVER_KEYS)
        if extra_provider:
            errors.append(("bad-provider", "provider 有未知键 " + ", ".join(extra_provider)))
        driver = provider.get("driver")
        if not isinstance(driver, str) or not driver.strip():
            errors.append(("missing-driver", "provider.driver 必填且为非空字符串"))
        elif driver not in driver_keys:
            errors.append(("unknown-driver", "provider.driver=" + repr(driver) +
                           " 不在 driver-specs.json 的 drivers[].key 里：" + ", ".join(driver_keys)))
    return errors


def discover_manifests(root: str) -> List[str]:
    found: List[str] = []
    for pattern in SCAN_GLOBS:
        for path in glob.glob(os.path.join(root, pattern), recursive=True):
            rel = os.path.relpath(path, root)
            if EXCLUDE_PARTS & set(rel.split(os.sep)):
                continue
            found.append(rel)
    return sorted(set(found))


def check(root: str) -> int:
    try:
        driver_keys = load_driver_keys(root)
    except Exception as e:  # 真源坏 = 门禁不该放行
        print(f"FAIL — 无法从 driver-specs.json 读 driver key：{e}", file=sys.stderr)
        return 1
    manifests = discover_manifests(root)
    if not manifests:
        # 「0 份清单检查过」不是通过 —— 空集相等是假绿（stage-gates §0）。
        print("FAIL — 没找到任何 manifest.json：0 份清单检查过 ≠ 通过", file=sys.stderr)
        return 1

    failures = 0
    with_provider = 0
    for rel in manifests:
        path = os.path.join(root, rel)
        try:
            with open(path, encoding="utf-8") as fh:
                obj = json.load(fh)
        except (OSError, json.JSONDecodeError) as e:
            print(f"FAIL {rel} — 读不了：{e}", file=sys.stderr)
            failures += 1
            continue
        if isinstance(obj, dict) and isinstance(obj.get("provider"), dict):
            with_provider += 1
        errors = validate_manifest(obj, driver_keys)
        if errors:
            failures += 1
            for code, msg in errors:
                print(f"FAIL {rel} [{code}] {msg}", file=sys.stderr)

    print(f"扫描 {len(manifests)} 份 manifest（{with_provider} 份声明 provider），driver key 集：{', '.join(driver_keys)}")
    if failures:
        print(f"FAIL — {failures} 份清单未通过 pluginManifestDriverRefGate", file=sys.stderr)
        return 1
    print("OK — 所有 provider.driver 都是 driver-specs.json 的引用，manifest 无第二份驱动定义")
    return 0


def self_test() -> int:
    keys = ["codex", "claude", "dsh"]
    failures = 0

    def ok(name: str, obj: Any) -> None:
        nonlocal failures
        errs = validate_manifest(obj, keys)
        if errs:
            failures += 1
            print(f"  FAIL {name} 良性输入被误拒：{errs}")
        else:
            print(f"  ok   {name} 良性输入通过")

    def bad(name: str, obj: Any, code: str) -> None:
        nonlocal failures
        errs = validate_manifest(obj, keys)
        codes = {c for c, _ in errs}
        if code not in codes:
            failures += 1
            print(f"  FAIL {name} 坏输入没被抓住（期望 {code}）：{errs}")
        else:
            print(f"  ok   {name} 坏输入被拒 [{code}]")

    ok("无 provider 的阶段二清单", {"pluginId": "p", "name": "P", "capabilities": ["x"]})
    ok("port-invoke 端口白名单引用", {"pluginId": "p", "name": "P", "ports": ["ping", "echo", "sum"]})
    ok("合法 driver 引用", {"pluginId": "p", "name": "P", "provider": {"driver": "codex"}})
    ok("合法模型/sandbox 覆盖", {"pluginId": "p", "name": "P",
                             "provider": {"driver": "codex", "model": "opus", "sandbox": "workspace-write"}})
    bad("野 driver key", {"pluginId": "p", "name": "P", "provider": {"driver": "ghost-cli"}}, "unknown-driver")
    bad("空 driver key", {"pluginId": "p", "name": "P", "provider": {"driver": ""}}, "missing-driver")
    bad("缺 driver 字段", {"pluginId": "p", "name": "P", "provider": {"model": "opus"}}, "missing-driver")
    bad("顶层 argv", {"pluginId": "p", "name": "P", "argv": ["-p", "${prompt}"]}, "driver-field-in-manifest")
    bad("顶层 envKeys", {"pluginId": "p", "name": "P", "envKeys": ["KEY"]}, "driver-field-in-manifest")
    bad("顶层 sandboxMode", {"pluginId": "p", "name": "P", "sandboxMode": {"allowed": ["x"]}}, "driver-field-in-manifest")
    bad("provider 里藏 argv", {"pluginId": "p", "name": "P",
                            "provider": {"driver": "codex", "argv": ["-p"]}}, "driver-field-in-manifest")
    bad("未知顶层键", {"pluginId": "p", "name": "P", "typoField": 1}, "unknown-field")

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("pluginManifestDriverRefGate 量具自检全过（反向注入逐条报红）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="扫所有 manifest.json 并校验 driver 引用")
    ap.add_argument("--self-test", action="store_true", help="量具自检：反向注入必须报红")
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
