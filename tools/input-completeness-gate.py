#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""inputCompletenessGate：0 即失败的输入完备硬门。

判据只有一条，但它是本仓反复踩过的假绿形态：
  **声明过的输入 count=0 必须 error，不是『0 张参考图互异』那种空集通过。**

现场：`render-preview.py --dup` 在参考图目录不存在时打印
`OK — 0 张参考图两两互异（无重复）` 并返回 0 —— 量具在跑、集合也相等，
但一个字节都没验到。同类形态还有「0 个设计稿逐条对齐」「0 条台账全部有归宿」。
本门把「缺输入」变成显式错误码 `empty-input`，并给每个输入带上为什么它是前置条件。

两个边界（stage-gates §1 闸2）：
  * 账本里**声明**的输入为空 ⇒ error（本门的主判据）；
  * 账本本身缺失 / 一条输入都没声明 ⇒ 也是 error —— 空账本不是通过。
  * 外部环境（真机/网络/密钥）拿不到 ⇒ 不在这里判，交给依赖它的门禁分级上报。

用法（工作目录 = 仓库根）：
    python3 tools/input-completeness-gate.py --check --root .
    python3 tools/input-completeness-gate.py --self-test
"""
import argparse
import glob
import json
import os
import sys
import tempfile
from typing import Any, Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_REL = "tools/input-completeness.json"


def load_config(root: str) -> Dict[str, Any]:
    with open(os.path.join(root, CONFIG_REL), encoding="utf-8") as fh:
        return json.load(fh)


def count_input(root: str, entry: Dict[str, Any]) -> int:
    """单个输入的存在性计数。kind=file 是 0/1；kind=glob 是匹配数。"""
    pattern = entry["path"]
    path = pattern if os.path.isabs(pattern) else os.path.join(root, pattern)
    if entry.get("kind", "file") == "glob":
        return len(glob.glob(path, recursive=True))
    return 1 if os.path.isfile(path) else 0


def require_nonempty(paths: List[str], label: str) -> None:
    """给其它工具复用的守卫：空输入抛 ValueError（消息即错误码 empty-input）。"""
    if not paths:
        raise ValueError(f"empty-input: {label} 的输入为 0 —— 不是『0 项互异/对齐』通过")


def check(root: str) -> int:
    try:
        config = load_config(root)
    except (OSError, json.JSONDecodeError) as e:
        print(f"FAIL — 读不了输入完备账 {CONFIG_REL}：{e}", file=sys.stderr)
        return 1
    entries = config.get("inputs", [])
    if not entries:
        print("FAIL — 输入完备账里 0 条声明：空账本不是通过", file=sys.stderr)
        return 1

    failures = 0
    for entry in entries:
        label = entry.get("id", entry.get("path", "?"))
        try:
            count = count_input(root, entry)
        except KeyError as e:
            print(f"FAIL {label} — 账本条目缺字段 {e}", file=sys.stderr)
            failures += 1
            continue
        if count == 0:
            print(f"FAIL {label} [empty-input] — 输入为空：{entry.get('path')}。"
                  f"{entry.get('why', '缺输入必须 error，不是通过')}", file=sys.stderr)
            failures += 1
        else:
            print(f"  ok   {label}: {count} 项输入在位")
    if failures:
        print(f"FAIL — inputCompletenessGate {failures} 项输入为空", file=sys.stderr)
        return 1
    print(f"OK — {len(entries)} 项前置输入全部非空")
    return 0


def self_test() -> int:
    failures = 0

    def show(name: str, ok: bool, detail: str) -> None:
        nonlocal failures
        if ok:
            print(f"  ok   {name} — {detail}")
        else:
            failures += 1
            print(f"  FAIL {name} — {detail}")

    # 反向 1：空列表必须抛 empty-input（这正是 render-preview --dup 的 0 张假绿形态）。
    try:
        require_nonempty([], "参考图")
        show("0 张参考图判红", False, "没抛错（空集被放行了）")
    except ValueError as e:
        show("0 张参考图判红", "empty-input" in str(e), str(e))

    # 反向 2：有 1 张时必须放行（证明守卫不是在永远报红）。
    try:
        require_nonempty(["a.png"], "参考图")
        show("1 张参考图放行", True, "非空输入未误拒")
    except ValueError as e:
        show("1 张参考图放行", False, str(e))

    # 反向 3：真实文件系统上的空目录 count=0（不是靠内存列表装样子）。
    with tempfile.TemporaryDirectory() as tmp:
        entry = {"id": "tmp", "path": os.path.join(tmp, "*.png"), "kind": "glob"}
        show("空目录 glob=0", count_input(os.sep, entry) == 0, "空目录匹配数为 0")
        with open(os.path.join(tmp, "one.png"), "wb") as fh:
            fh.write(b"\x89PNG")
        show("有图 glob=1", count_input(os.sep, entry) == 1, "一张图匹配数为 1")

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("inputCompletenessGate 量具自检全过（空输入必红、非空不误拒）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="校验账本里每项前置输入非空")
    ap.add_argument("--self-test", action="store_true", help="量具自检：空输入必须报红")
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
