#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""designWebCjkGate：桌面 Web UI 的硬编码中文棘轮（复用 design-locale-parity 的 CJK 口径）。

为什么需要它（N4c）
------------------
脱离 CMP 后新桌面 Web UI（desktop-native/ui/src/*.ts）从未被任何中文门禁扫到：
cjkLiteralGate 只收 .kt，design-locale-parity 只收 composeResources/*.xml。
于是往新 UI 里塞一句用户可见的硬编码中文，所有门禁全绿——"测试绿 ≠ 测到了"。

本门复用 design-locale-parity.py 的 CJK_RE 与棘轮口径（只许降不许升）：
基线冻结新 Web UI 的存量中文（移动端保持不动，桌面新 UI 当前无 i18n 层），
**新增**一处即红；逐批迁到 Web i18n 后基线自然变小。方案说明见 evidence。

用法（工作目录 = 仓库根）：
    python3 tools/design-web-cjk-gate.py --check --root .
    python3 tools/design-web-cjk-gate.py --baseline --root .   # 新源入场时记一次，需理由
    python3 tools/design-web-cjk-gate.py --self-test
"""
import argparse
import importlib.util
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# 单一口径：不另立 CJK 正则，复用 design-locale-parity.py 的 CJK_RE。
# 文件名带连字符，不能普通 import，按路径加载。
_loader = importlib.util.spec_from_file_location(
    "design_locale_parity", os.path.join(HERE, "design-locale-parity.py"))
_mod = importlib.util.module_from_spec(_loader)
_loader.loader.exec_module(_mod)
CJK_RE = _mod.CJK_RE

SRC_REL = "desktop-native/ui/src"
BASELINE_REL = "tools/design-web-cjk-baseline.txt"
# U1.5：i18n 字典是文案唯一权威源（允许源）；视图只写 t('key')。
I18N_DICT = "i18n.ts"
T_CALL_RE = re.compile(r"\bt\(\s*(['\"`])((?:[^'\"`\\]|\\.)*)\1\s*\)", re.S)
HEADER = "# N4c Web UI 硬编码中文基线（棘轮：只允许减少，不允许增加）"


def strip_comments(text: str) -> str:
    """剥 // 与 /* */ 注释；模板字符串里的中文是用户可见文案，必须保留。"""
    out = []
    i, n = 0, len(text)
    while i < n:
        if text[i:i + 2] == "//":
            j = text.find("\n", i)
            if j < 0:
                break
            out.append("\n")
            i = j + 1
            continue
        if text[i:i + 2] == "/*":
            j = text.find("*/", i + 2)
            if j < 0:
                break
            out.append("\n" * text.count("\n", i, j))
            i = j + 2
            continue
        out.append(text[i])
        i += 1
    return "".join(out)


def strip_i18n_keys(text: str) -> str:
    """剥 t('key') 的 key 参数；key 是查表键，不是硬编码用户文案。"""
    return T_CALL_RE.sub("t()", text)


def scan(root: str) -> dict:
    base = os.path.join(root, SRC_REL)
    if not os.path.isdir(base):
        raise ValueError(f"扫描根不存在：{SRC_REL}（缺输入 = 没验到）")
    counts = {}
    t_calls = 0
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", "build", "dist")]
        for name in sorted(filenames):
            if not name.endswith((".ts", ".js")) or name.endswith(("Test.ts", "Test.js")):
                continue
            if name == I18N_DICT:  # 字典是允许源，不参与"硬编码中文"棘轮
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding="utf-8") as fh:
                text = strip_comments(fh.read())
            t_calls += len(T_CALL_RE.findall(text))
            text = strip_i18n_keys(text)
            counts[os.path.relpath(path, root)] = len(CJK_RE.findall(text))
    if not counts:
        raise ValueError(f"{SRC_REL} 下 0 个源码文件 —— 空扫描不是通过")
    if not any(counts.values()) and t_calls == 0:
        raise ValueError(f"{SRC_REL} 下既无中文也无 t() 调用 —— 空扫描不是通过")
    return counts


def read_baseline(path: str) -> dict:
    if not os.path.isfile(path):
        raise ValueError(f"缺少基线 {BASELINE_REL}；新源入场先跑 --baseline 并给理由")
    out = {}
    for raw in open(path, encoding="utf-8"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) != 2 or not parts[0].isdigit():
            raise ValueError(f"基线格式错误（应 `<count>\\t<path>`）：{raw}")
        out[parts[1]] = int(parts[0])
    return out


def write_baseline(path: str, counts: dict, reason: str) -> None:
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(HEADER + "\n#\n# 新源入场理由：" + reason + "\n")
        for rel, n in sorted(counts.items()):
            fh.write(f"{n}\t{rel}\n")


def issues(current: dict, baseline: dict) -> list:
    out = []
    for rel, n in sorted(current.items()):
        was = baseline.get(rel, 0)
        if n > was:
            out.append(f"{rel}: 硬编码中文 {was} → {n}（新增 {n - was} 处；"
                       "视图只能写 t('key')；文案请放进 i18n.ts 字典（允许源））")
    for rel in sorted(set(baseline) - set(current)):
        out.append(f"{rel}: 基线里的文件不见了（迁移/删除请同步重记基线，别让旧条目掩盖新文件）")
    return out


def self_test() -> int:
    failures = 0

    def check(name: str, cond: bool, detail: str) -> None:
        nonlocal failures
        print(("  ok   " if cond else "  FAIL ") + name + " — " + detail)
        if not cond:
            failures += 1

    src = "// 注释里的中文不算\nexport const t = '会话';\n"  # noqa
    check("剥注释", "注释" not in strip_comments(src), "注释已剥离")
    check("模板/字符串中文保留", bool(CJK_RE.findall(strip_comments(src))), "命中 会话")
    check("t() key 不算硬编码", not CJK_RE.findall(strip_i18n_keys("const x = t('会话');")), "t('会话') 已剥")
    check("新增中文判红", bool(issues({"a.ts": 2}, {"a.ts": 1})), "1→2 报红")
    check("减少中文放行", not issues({"a.ts": 0}, {"a.ts": 1}), "1→0 不报")
    check("新文件判红", bool(issues({"b.ts": 1}, {"a.ts": 1})), "基线缺 b.ts 报红")
    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("designWebCjkGate 量具自检全过")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="门禁：新增硬编码中文即红")
    ap.add_argument("--baseline", action="store_true", help="新源入场记基线（必须带 --reason）")
    ap.add_argument("--reason", default="", help="重记基线的理由")
    ap.add_argument("--self-test", action="store_true", help="量具自检")
    ap.add_argument("--root", default=".", help="仓库根")
    args = ap.parse_args()
    root = os.path.abspath(args.root)
    if args.self_test:
        return self_test()
    try:
        current = scan(root)
    except ValueError as e:
        print(f"FAIL — {e}", file=sys.stderr)
        return 1
    path = os.path.join(root, BASELINE_REL)
    if args.baseline:
        if not args.reason.strip():
            print("重记基线必须给 --reason（新源入场/有意接受，写清楚为什么）", file=sys.stderr)
            return 2
        write_baseline(path, current, args.reason.strip())
        print(f"已写入 {BASELINE_REL}（{len(current)} 个文件 / {sum(current.values())} 处）")
        return 0
    if not args.check:
        print("请给 --check / --baseline / --self-test", file=sys.stderr)
        return 2
    try:
        baseline = read_baseline(path)
    except ValueError as e:
        print(f"FAIL — {e}", file=sys.stderr)
        return 1
    found = issues(current, baseline)
    print(f"扫描 {SRC_REL}：{len(current)} 个文件 / {sum(current.values())} 处硬编码中文（基线 {sum(baseline.values())}）")
    if found:
        for f in found:
            print("FAIL " + f, file=sys.stderr)
        return 1
    print("OK — 桌面 Web UI 无新增硬编码中文")
    return 0


if __name__ == "__main__":
    sys.exit(main())
