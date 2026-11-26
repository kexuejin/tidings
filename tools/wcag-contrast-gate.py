#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""wcagContrastGate：按 token × 字号 × 背景计算 WCAG 对比度，小字 <4.5:1 判红。

为什么单开一把
--------------
本仓已有 Kotlin 侧 Contrast.contrastRatio 与 ThemeContrastGateTest，但它们只按
「token 对」断言，不带**字号**。同一个 RelaySuccess(#2E9E5B) 当状态点是合格的图形色
(3:1)，当 12sp 文字压白底只有 3.41:1 —— 低于 AA 的 4.5:1。历史缺陷正是「颜色对了、
字号没进判据」：状态文字用绿字压白底，所有 token 对测试全绿，真机上强光下读不出。
本门把字号纳入判据，并把 3.41:1 固化为**必须判红的回归用例**（量具变钝即门红）。

颜色值不在这里重复定义：foregroundToken/backgroundToken 从 design/design-spec.json 的
tokens.colors / tokens.colorsDark 解析（单一权威源）；只有回归用例用字面量颜色，
因为它是「历史那个坏值」的钉子，必须独立于 token 现状。

用法（工作目录 = 仓库根）：
    python3 tools/wcag-contrast-gate.py --check --root .
    python3 tools/wcag-contrast-gate.py --self-test
"""
import argparse
import json
import os
import sys
from typing import Any, Dict, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER_REL = "tools/wcag-text-usage.json"
SPEC_REL = "design/design-spec.json"
DEFAULT_THRESHOLD = {
    "small": 4.5, "large": 3.0, "largeRegularMinSp": 24, "largeBoldMinSp": 18,
}


def relative_luminance(hex_color: str) -> float:
    h = hex_color.strip().lstrip("#")
    if len(h) != 6:
        raise ValueError(f"颜色不是 6 位 hex：{hex_color!r}")
    channels = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast_ratio(a: str, b: str) -> float:
    la, lb = relative_luminance(a), relative_luminance(b)
    if la < lb:
        la, lb = lb, la
    return (la + 0.05) / (lb + 0.05)


def load_tokens(root: str) -> Dict[str, Dict[str, str]]:
    with open(os.path.join(root, SPEC_REL), encoding="utf-8") as fh:
        tokens = json.load(fh)["tokens"]
    return {"light": tokens["colors"], "dark": tokens["colorsDark"]}


def load_ledger(root: str) -> Dict[str, Any]:
    with open(os.path.join(root, LEDGER_REL), encoding="utf-8") as fh:
        return json.load(fh)


def resolve_color(entry: Dict[str, Any], field: str, tokens: Dict[str, Dict[str, str]],
                  aliases: Dict[str, str], default_theme: str = "light") -> str:
    """先认字面量 hex（回归用例），再认 token 名（账本里的常规用法）。"""
    literal = entry.get(field)
    if isinstance(literal, str) and literal.startswith("#"):
        return literal
    name = entry.get(field + "Token")
    if not isinstance(name, str):
        raise ValueError(f"{entry.get('id', '?')}: 缺 {field} 或 {field}Token")
    name = aliases.get(name, name)
    theme = entry.get("theme", default_theme)
    if theme not in tokens:
        raise ValueError(f"{entry.get('id', '?')}: 未知 theme {theme!r}")
    value = tokens[theme].get(name)
    if value is None:
        raise ValueError(f"{entry.get('id', '?')}: {theme} tokens 里没有 {name!r}（不许发明 token）")
    return value


def threshold_for(size_sp: float, weight: str, th: Dict[str, Any]) -> float:
    large = size_sp >= th["largeRegularMinSp"] or (weight == "bold" and size_sp >= th["largeBoldMinSp"])
    return float(th["large"] if large else th["small"])


def evaluate(entry: Dict[str, Any], tokens: Dict[str, Dict[str, str]], aliases: Dict[str, str],
             th: Dict[str, Any]) -> Dict[str, Any]:
    fg = resolve_color(entry, "foreground", tokens, aliases)
    bg = resolve_color(entry, "background", tokens, aliases)
    ratio = contrast_ratio(fg, bg)
    required = threshold_for(float(entry["sizeSp"]), entry.get("weight", "normal"), th)
    return {"id": entry.get("id", "?"), "fg": fg, "bg": bg, "ratio": ratio,
            "required": required, "pass": ratio >= required}


def check(root: str) -> int:
    ledger = load_ledger(root)
    tokens = load_tokens(root)
    aliases = ledger.get("tokenAliases", {})
    th = dict(DEFAULT_THRESHOLD)
    th.update(ledger.get("threshold", {}))

    failures = 0
    usage_count = 0
    for entry in ledger.get("usages", []):
        usage_count += 1
        try:
            result = evaluate(entry, tokens, aliases, th)
        except (ValueError, KeyError) as e:
            print(f"FAIL {entry.get('id', '?')} — {e}", file=sys.stderr)
            failures += 1
            continue
        if result["pass"]:
            print(f"  ok   {result['id']}: {result['ratio']:.2f}:1 ≥ {result['required']}"
                  f"  ({result['fg']} on {result['bg']}, {entry['sizeSp']}sp)")
        else:
            print(f"FAIL {result['id']}: {result['ratio']:.2f}:1 < {result['required']}"
                  f"  ({result['fg']} on {result['bg']}, {entry['sizeSp']}sp)", file=sys.stderr)
            failures += 1

    regressions = ledger.get("regressions", [])
    if not regressions:
        print("FAIL — 没有 regressions 回归用例：量具是否已变钝无从得知（空集不是通过）", file=sys.stderr)
        failures += 1
    for entry in regressions:
        try:
            result = evaluate(entry, tokens, aliases, th)
        except (ValueError, KeyError) as e:
            print(f"FAIL 回归用例 {entry.get('id', '?')} — {e}", file=sys.stderr)
            failures += 1
            continue
        band_ok = float(entry["minRatio"]) <= result["ratio"] <= float(entry["maxRatio"])
        if entry.get("expectFail") and not result["pass"] and band_ok:
            print(f"  ok   回归用例 {result['id']}: {result['ratio']:.2f}:1 如实判红"
                  f"（区间 {entry['minRatio']}–{entry['maxRatio']}）")
        else:
            print(f"FAIL 回归用例 {result['id']} 失效：算得 {result['ratio']:.2f}:1、"
                  f"判定 pass={result['pass']}、区间命中={band_ok} —— 量具被改钝或坏值被改掉了", file=sys.stderr)
            failures += 1

    if usage_count == 0:
        print("FAIL — 0 条文字用法被检查 ≠ 通过", file=sys.stderr)
        failures += 1
    if failures:
        print(f"FAIL — wcagContrastGate {failures} 项未通过", file=sys.stderr)
        return 1
    print(f"OK — {usage_count} 条文字用法全部达标，{len(regressions)} 条回归用例仍判红")
    return 0


def self_test() -> int:
    th = dict(DEFAULT_THRESHOLD)
    aliases = {"RelaySuccess": "online"}
    tokens = {"light": {"surface": "#FFFFFF", "online": "#2E9E5B", "onSurface": "#1A1C1A"}}
    failures = 0

    def show(name: str, ok: bool, detail: str) -> None:
        nonlocal failures
        if ok:
            print(f"  ok   {name} — {detail}")
        else:
            failures += 1
            print(f"  FAIL {name} — {detail}")

    # 反向 1：历史坏值必须判红（量具核心）。
    bad = evaluate({"id": "3.41", "foreground": "#2E9E5B", "background": "#FFFFFF", "sizeSp": 12},
                   tokens, aliases, th)
    show("12sp RelaySuccess 3.41:1 判红", not bad["pass"] and 3.40 <= bad["ratio"] <= 3.42,
         f"ratio={bad['ratio']:.4f}, required={bad['required']}")
    # 反向 2：同一颜色当 24sp 大字走 3:1 门槛，必须判绿（证明字号真的进了判据）。
    large = evaluate({"id": "large", "foreground": "#2E9E5B", "background": "#FFFFFF", "sizeSp": 24},
                     tokens, aliases, th)
    show("24sp 同色走大字门槛", large["pass"] and large["required"] == 3.0,
         f"ratio={large['ratio']:.4f}, required={large['required']}")
    # 反向 3：亮色 token 解析 + 良性用法必须过。
    good = evaluate({"id": "good", "foregroundToken": "onSurface", "backgroundToken": "surface",
                     "theme": "light", "sizeSp": 12}, tokens, aliases, th)
    show("良性小字通过", good["pass"] and good["ratio"] > 10,
         f"ratio={good['ratio']:.4f}")
    # 反向 4：alias 必须解析到真 token（RelaySuccess == online）。
    alias = evaluate({"id": "alias", "foregroundToken": "RelaySuccess", "backgroundToken": "surface",
                      "theme": "light", "sizeSp": 12}, tokens, aliases, th)
    show("RelaySuccess alias 解析", alias["fg"] == "#2E9E5B" and not alias["pass"],
         f"fg={alias['fg']}, ratio={alias['ratio']:.4f}")
    # 反向 5：账本引用不存在的 token 必须报错（不许静默回退到别的颜色）。
    try:
        evaluate({"id": "ghost", "foregroundToken": "NotAToken", "backgroundToken": "surface",
                  "theme": "light", "sizeSp": 12}, tokens, aliases, th)
        show("野 token 报红", False, "没抛错")
    except ValueError:
        show("野 token 报红", True, "ValueError")

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("wcagContrastGate 量具自检全过（3.41:1 仍判红、字号真的影响门槛）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="按账本逐条算对比度并判门槛")
    ap.add_argument("--self-test", action="store_true", help="量具自检：反向用例必须报红")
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
