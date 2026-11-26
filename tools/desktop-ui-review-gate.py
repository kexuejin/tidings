#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""desktopUiReviewGate：CR 前端修复的源码级守卫（reverse-verified）。

本轮 code review 在桌面 Web UI 抓到 4 类"跑不出来的 bug"——它们不会被 vite 构建
发现（esbuild 只转译不查类型），也不会被 CJK/CSS 门禁扫到：

  1. screens.ts 传输列表的 `.map(t => …)` 遮蔽 i18n 的 `t()` → 有数据时 TypeError；
  2. main.ts 切换会话只 refreshCards() 不 refresh() → 聊天永远空；
  3. main.ts 发送时丢掉 UI 选的 #topic → 主题过滤对用户选择无反应；
  4. main.ts 插件命令返回 ok 就显示"已启用/已安装" → 后端没落实也假成功（CR-H5）。

这些是"多处必须一致"的纪律，用源码级守卫钉住（AGENTS §4）。本门不读运行环境、
不依赖 node_modules；`--self-test` 用真实源码做良性输入，逐条注入旧行为验证必须报红。

用法（工作目录 = 仓库根）：
    python3 tools/desktop-ui-review-gate.py --check --root .
    python3 tools/desktop-ui-review-gate.py --self-test --root .
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from typing import Dict, List

SRC_REL = "desktop-native/ui/src"
NEW_I18N_KEYS = ("状态未变更（后端尚未落实）", "安装未生效（后端尚未落实）")


def function_body(src: str, signature: str) -> str:
    """按花括号配平取一个 class method 的 body；取不到返回空串。"""
    m = re.search(r"\b" + re.escape(signature) + r"\s*\([^)]*\)\s*\{", src)
    if m is None:
        return ""
    # 必须从参数表之后找 body 的 `{`：参数本身可能是 `detail: { id: string }`，
    # 从 m.start() 找会把对象类型的 `{` 当函数体，body 变成空串 → 守卫假红。
    opened = m.end() - 1
    depth = 0
    for i in range(opened, len(src)):
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
            if depth == 0:
                return src[opened + 1:i]
    return ""


def issues(sources: Dict[str, str]) -> List[str]:
    main = sources.get("main.ts", "")
    screens = sources.get("screens.ts", "")
    i18n = sources.get("i18n.ts", "")
    out: List[str] = []

    # 1) map 回调参数不得遮蔽 i18n 的 t()
    if re.search(r"this\.transfers\.map\(\s*t\s*=>", screens):
        out.append("screens.ts: 传输列表 .map(t => …) 遮蔽 i18n 的 t()，有数据时 TypeError")
    if re.search(r"private\s+setTheme\(\s*t\s*:", main):
        out.append("main.ts: setTheme(t) 遮蔽 i18n 的 t()，点主题按钮 TypeError")

    # 2) 切会话必须重新拉消息（refresh() 内部已含 refreshCards()）
    sel = re.search(r"@select-conversation=\"([^\"]*)\"", main)
    if not sel or "this.refresh()" not in sel.group(1):
        out.append("main.ts: select-conversation 未调用 this.refresh()，切换会话聊天永远空")

    # 3) #topic 必须过命令边界
    send = re.search(r"invoke\(\s*'cmd_send_message'\s*,\s*\{([^}]*)\}", main)
    if not send or "topic:" not in send.group(1):
        out.append("main.ts: cmd_send_message 未透传 topic，UI 选的 #主题被丢弃")

    # 4) 插件状态必须先回读真源再写成功文案（CR-H5）
    for name in ("onToggle", "onInstall"):
        body = function_body(main, name)
        if not body:
            out.append(f"main.ts: 找不到 {name}()")
            continue
        read_at = body.find("await this.refreshPlugins()")
        status_at = body.find("this.status =")
        if read_at < 0 or (status_at >= 0 and read_at > status_at):
            out.append(f"main.ts: {name}() 在回读插件列表前就写了成功状态（假成功）")

    # 5) 新增文案必须 ZH/EN 两态都有，缺一即回退中文 key
    for key in NEW_I18N_KEYS:
        if i18n.count(f"'{key}':") < 2:
            out.append(f"i18n.ts: 文案 `{key}` 未同时进入 ZH/EN 两表")

    return out


def load(base: str) -> Dict[str, str]:
    files = {}
    for name in ("main.ts", "screens.ts", "i18n.ts"):
        path = os.path.join(base, SRC_REL, name)
        if not os.path.isfile(path):
            raise ValueError(f"缺少源码 {SRC_REL}/{name}（缺输入 = 没验到）")
        with open(path, encoding="utf-8") as fh:
            files[name] = fh.read()
    return files


def mutate(src: Dict[str, str], name: str, old: str, new: str) -> Dict[str, str]:
    if old not in src[name]:
        raise ValueError(f"self-test 注入锚点不存在于 {name}: {old!r}")
    out = dict(src)
    out[name] = src[name].replace(old, new, 1)
    return out


def self_test(base: str) -> int:
    try:
        good = load(base)
    except (ValueError, OSError) as e:
        print(f"FAIL — self-test 读不到源码：{e}", file=sys.stderr)
        return 1
    failures = 0

    def show(name: str, want_bad: bool, got: List[str]) -> None:
        nonlocal failures
        ok = bool(got) == want_bad
        print(("  ok   " if ok else "  FAIL ") + name + " — " + (str(got) if got else "无命中"))
        if not ok:
            failures += 1

    def inj(label: str, file: str, old: str, new: str) -> None:
        show(label, True, issues(mutate(good, file, old, new)))

    show("当前源码放行", False, issues(good))
    inj("注入 map 参数遮蔽判红", "screens.ts", "this.transfers.map(row =>", "this.transfers.map(t =>")
    inj("注入 setTheme 遮蔽判红", "main.ts", "private setTheme(next:", "private setTheme(t:")
    inj("注入切会话不刷新判红", "main.ts",
        "this.selected = e.detail; void this.refresh();", "this.selected = e.detail; this.refreshCards();")
    inj("注入丢弃 topic 判红", "main.ts",
        "text: detail.text, topic: detail.topic }", "text: detail.text }")
    inj("注入插件假成功判红", "main.ts",
        "      await this.refreshPlugins();\n      const row = this.plugins.find", "      const row = this.plugins.find")
    inj("注入 i18n 缺 EN 文案判红", "i18n.ts",
        "'安装未生效（后端尚未落实）': 'Install not applied (backend has not implemented it yet)',", "")
    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("desktopUiReviewGate 量具自检全过（7 条反向注入逐条报红）")
    return 0


def check(base: str) -> int:
    try:
        sources = load(base)
    except (ValueError, OSError) as e:
        print(f"FAIL — desktopUiReviewGate 读不到判据：{e}", file=sys.stderr)
        return 1
    found = issues(sources)
    if found:
        for line in found:
            print("FAIL " + line, file=sys.stderr)
        return 1
    print("OK — 桌面 Web UI 的 4 类 CR 修复守卫齐备（遮蔽/刷新/topic/假成功）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--root", default=".")
    args = ap.parse_args()
    base = os.path.abspath(args.root)
    if args.self_test:
        return self_test(base)
    if args.check:
        return check(base)
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
