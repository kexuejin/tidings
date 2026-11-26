#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""platformBoundaryGate：基础能力 vs super-agent 的能力边界守卫。

用户裁决（FINAL-PLAN §1 / §5）：我们只做基础能力——IM 协议 / 传输 / 存储 / 会话消息流 /
插件运行时 / 驱动契约 / bot 身份与消息通道。super-agent 大脑（工单编排 / 责任链 /
自愈循环 / 台账治理 / 规划推理）**一律做插件**，不进 Rust 核心与基础能力层。
不与 ds-bot / grok-bot / lobehub 比智力，比「平台稳、插件好接」。

这条裁决如果没有可判红的守卫，下一次 S3/S5 提交只要在 crates/ 里 import 一个
orchestration 类型、或写一句「自愈循环」，边界就已经破了而没有任何人报错。本门就是把
裁决变成构建期判据：扫生产源码（剥掉注释与字符串，只看活代码），命中禁止标识即红。

判据来源单一：`tools/platform-boundary-whitelist.json`（白名单 + 扫描根 + 禁止标识）。
测试源码明确排除——它们引用 orchestration 做装配守卫是正当的。

用法（工作目录 = 仓库根）：
    python3 tools/platform-boundary-gate.py --check --root .
    python3 tools/platform-boundary-gate.py --self-test --root .  # 注入变红、移除变绿、良性词不误拒
"""
import argparse
import json
import os
import re
import sys
import tempfile
from typing import Any, Dict, List, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_REL = "tools/platform-boundary-whitelist.json"


def load_config(root: str) -> Dict[str, Any]:
    path = os.path.join(root, CONFIG_REL)
    if not os.path.isfile(path):
        raise ValueError(f"边界判据缺失：{CONFIG_REL}（缺输入 = 没验到，不是通过）")
    with open(path, encoding="utf-8") as fh:
        cfg = json.load(fh)
    if not cfg.get("baseCapabilities") or not cfg.get("scanRoots"):
        raise ValueError("边界判据里 baseCapabilities / scanRoots 不能为空（空账本不是通过）")
    if not cfg.get("deniedMarkers"):
        raise ValueError("边界判据缺 deniedMarkers —— 空禁止集会让门禁永远绿")
    benign = cfg.get("benignCounterexamples")
    if not isinstance(benign, list) or not benign:
        raise ValueError("benignCounterexamples 缺失/为空 —— 良性例外是判据的一部分，缺输入不是通过")
    if not all(isinstance(w, str) and w.strip() for w in benign):
        raise ValueError("benignCounterexamples 里有空值/非字符串")
    return cfg


def is_rust_lifetime_at(text: str, i: int) -> bool:
    """`text[i] == "'"` 时判断这是 Rust 生命周期/标签，还是字符字面量的起点。

    CR-H4 假绿根因：过去所有 `'` 都被当字符字面量起点，于是 `fn f<'a>(x: &'a str)`
    里第一个 `'` 一路扫到第二个 `'`，**把两个生命周期之间的活代码整段吞掉**；
    注入的 orchestration import 放进函数体就扫不到。

    判据（Rust 词法）：生命周期是 `'` 后跟标识符（`[A-Za-z_][A-Za-z0-9_]*`，含 `'_`），
    且**不以 `'` 紧接结尾**——`'a'` 是字符字面量，`'a` 后跟空格/`>`/`,`/`:` 才是生命周期。
    转义形态 `'\\n'` / `'\\''` / `'\\u{...}'` 的第二字符是 `\\`，不会走到这里。
    """
    if i + 1 >= len(text):
        return False
    c = text[i + 1]
    if c == "_":
        j = i + 2
    elif c.isalpha():
        j = i + 1
        while j < len(text) and (text[j].isalnum() or text[j] == "_"):
            j += 1
    else:
        return False
    return j >= len(text) or text[j] != "'"


def strip_code(text: str) -> str:
    """剥掉注释与字符串字面量，保留行号（换行原样输出）。

    必须剥注释：AGENTS §4 的真实假绿形态就是「守卫被自己的注释绊倒」——
    app/domain/TeamPromptRouting.kt 的 KDoc 正当提到 orchestration 类型，若把注释
    当活代码扫，本门会一直红，等于没有本门。字符串同样剥掉：用户可见文案里的
    中文词不是依赖。Rust 的块注释支持嵌套，这里按深度处理。

    **Rust 生命周期不是字符字面量**（见 [is_rust_lifetime_at]）：误判会吞掉活代码，
    让门禁在最常见签名形状下静默放行——比永远红更危险。
    """
    out: List[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i)
            if j < 0:
                break
            i = j + 1
            out.append("\n")
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            depth = 1
            while i < n and depth > 0:
                if text[i:i + 2] == "/*":
                    depth += 1
                    i += 2
                elif text[i:i + 2] == "*/":
                    depth -= 1
                    i += 2
                else:
                    if text[i] == "\n":
                        out.append("\n")
                    i += 1
            continue
        # Kotlin 三引号字符串
        if text[i:i + 3] == '"""':
            j = text.find('"""', i + 3)
            if j < 0:
                break
            out.extend("\n" if ch == "\n" else "" for ch in text[i:j + 3])
            i = j + 3
            continue
        # Rust 原始字符串 r###"..."###
        raw = re.match(r'r(#+)"', text[i:])
        if raw:
            close = '"' + raw.group(1)
            j = text.find(close, i + raw.end())
            if j < 0:
                break
            out.extend("\n" if ch == "\n" else "" for ch in text[i:j + len(close)])
            i = j + len(close)
            continue
        if c == "r" and i + 1 < n and text[i + 1] == '"':
            j = text.find('"', i + 2)
            if j < 0:
                break
            out.extend("\n" if ch == "\n" else "" for ch in text[i:j + 1])
            i = j + 1
            continue
        # Rust 生命周期 / 标签：'a / 'static / '_ / 'outer: —— 原样保留活代码。
        # 必须放在字符字面量分支之前，否则两个生命周期之间的代码会被当字符串吞掉。
        if c == "'" and is_rust_lifetime_at(text, i):
            out.append(c)
            i += 1
            continue
        # 普通字符串 / 字符字面量（含转义）
        if c in ('"', "'"):
            quote = c
            i += 1
            while i < n:
                if text[i] == "\\":
                    i += 2
                    continue
                if text[i] == quote:
                    i += 1
                    break
                if text[i] == "\n":
                    out.append("\n")
                i += 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


def build_matcher(cfg: Dict[str, Any]) -> re.Pattern:
    marks = cfg["deniedMarkers"]
    all_marks = marks.get("packageImports", []) + marks.get("zhConcepts", []) + marks.get("symbols", [])
    if not all_marks:
        raise ValueError("deniedMarkers 是空的 —— 空禁止集 = 永远绿 = 假绿")
    return re.compile("|".join(re.escape(m) for m in sorted(all_marks, key=len, reverse=True)))


def scan_text(text: str, matcher: re.Pattern, label: str = "<text>") -> List[Tuple[str, int, str]]:
    hits: List[Tuple[str, int, str]] = []
    for line_no, line in enumerate(strip_code(text).splitlines(), 1):
        m = matcher.search(line)
        if m:
            hits.append((label, line_no, m.group()))
    return hits


def iter_sources(root: str, cfg: Dict[str, Any]) -> List[str]:
    ex_dirs = set(cfg.get("excludeDirs", []))
    ex_suffixes = tuple(cfg.get("excludeFilenameSuffixes", []))
    paths: List[str] = []
    for spec in cfg["scanRoots"]:
        base = os.path.join(root, spec["path"])
        if not os.path.isdir(base):
            # 扫描根不存在 = 没验到，不是通过（AGENTS §2.7 / domainComposeFreeGate 同纪律）
            raise ValueError(f"扫描根不存在：{spec['path']}（缺输入不能判通过）")
        exts = tuple(spec.get("extensions", [".kt", ".rs"]))
        count = 0
        for dp, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs if d not in ex_dirs and d != "build"]
            for f in files:
                if not f.endswith(exts) or f.endswith(ex_suffixes):
                    continue
                paths.append(os.path.relpath(os.path.join(dp, f), root))
                count += 1
        if count == 0:
            raise ValueError(f"扫描根 {spec['path']} 下 0 个生产源码文件 —— 空扫描不是通过")
    return sorted(set(paths))


def benign_issues(cfg: Dict[str, Any], matcher: re.Pattern) -> List[str]:
    """check() 真正读取良性例外：每个词按活代码过一遍 matcher。

    此前 benignCounterexamples 只在 self_test 里被复制成第二份字面量，check() 从不读取
    （A8）—— 有人把 `channelOrchestrator` 加进 deniedMarkers 时，check 会误报且没人发现
    判据自相矛盾。这里把「良性词必须不命中」变成硬判据，self_test 也从同一份 JSON 取词。
    """
    out: List[str] = []
    for word in cfg["benignCounterexamples"]:
        hits = scan_text(f"val v = {word}", matcher, "<benign-counterexample>")
        if hits:
            out.append(
                f"良性例外 {word!r} 被 deniedMarkers 命中：{[h[2] for h in hits]} —— "
                "禁止集过宽，应收紧禁止标识，不许把例外写成第二份定义"
            )
    return out


def check(root: str) -> int:
    try:
        cfg = load_config(root)
        matcher = build_matcher(cfg)
        sources = iter_sources(root, cfg)
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(f"FAIL — platformBoundaryGate 输入/判据不可用：{e}", file=sys.stderr)
        return 1

    problems = benign_issues(cfg, matcher)
    if problems:
        for line in problems:
            print("FAIL " + line, file=sys.stderr)
        return 1

    hits: List[Tuple[str, int, str]] = []
    for rel in sources:
        with open(os.path.join(root, rel), encoding="utf-8", errors="replace") as fh:
            hits.extend(scan_text(fh.read(), matcher, rel))

    print(f"扫描 {len(sources)} 个生产源码文件（根：{', '.join(s['path'] for s in cfg['scanRoots'])}）")
    print("基础能力白名单：" + ", ".join(c["id"] for c in cfg["baseCapabilities"]))
    if hits:
        for rel, line_no, mark in hits:
            print(f"FAIL {rel}:{line_no} 越界标识 {mark!r} —— super-agent 能力不进基础层", file=sys.stderr)
        print(f"FAIL — platformBoundaryGate 命中 {len(hits)} 处 orchestration 越界", file=sys.stderr)
        return 1
    print(
        f"OK — 基础能力层无 orchestration 越界（super-agent 一律做插件；"
        f"{len(cfg['benignCounterexamples'])} 条良性例外逐条不命中）"
    )
    return 0


def self_test(root: str) -> int:
    # 判据与良性清单都从真源 JSON 读，不再在 self_test 里复制第二份字面量（A8）。
    try:
        cfg = load_config(root)
    except (ValueError, OSError, json.JSONDecodeError) as e:
        print(f"FAIL — self-test 读不到判据：{e}", file=sys.stderr)
        return 1
    matcher = build_matcher(cfg)
    failures = 0

    def show(name: str, ok: bool, detail: str) -> None:
        nonlocal failures
        if ok:
            print(f"  ok   {name} — {detail}")
        else:
            failures += 1
            print(f"  FAIL {name} — {detail}")

    def expect_red(name: str, code: str) -> None:
        got = scan_text(code, matcher, "inject.rs")
        show(name, bool(got), f"命中 {[h[2] for h in got]}")

    def expect_green(name: str, code: str) -> None:
        got = scan_text(code, matcher, "benign.rs")
        show(name, not got, f"命中 {[h[2] for h in got]}" if got else "无命中")

    # 闸 1/5：注入假 orchestration 依赖必须红。
    expect_red("注入 Rust 包依赖变红", "use com::kapp::tenon::orchestration::TeamPlanCompiler;")
    expect_red("注入 Kotlin import 变红", "import com.kapp.tenon.orchestration.TicketVerification")
    expect_red("注入中文概念变红", "let x = 工单编排; // 自愈循环")
    # 移除注入后必须绿（不是永远红）。
    expect_green("移除注入后变绿", "let x = 会话编排;")

    # CR-H4 反向注入：带生命周期的签名里，越界 import 在两个 ' 之间。
    # 修复前 strip_code 把 'a … 'a 整段当字符字面量吞掉，这里会假绿。
    expect_red(
        "生命周期函数体内注入 orchestration import 变红",
        "pub fn f<'a>(x: &'a str) -> &'a str {\n"
        "    use com::kapp::tenon::orchestration::TeamPlanCompiler;\n"
        "    let g: fn(&'a str) -> &'a str = h;\n"
        "    x\n}\n",
    )
    expect_red(
        "静态生命周期 + 中文概念注入变红",
        "fn f<'static>(x: &'static str) { let y = 台账治理; }\n",
    )
    # 良性：字符字面量仍须被剥掉，生命周期与标签不能被当字符串吞活代码。
    expect_green("字符字面量里的禁止词不误拒", "let c = '工'; let tab = '\\t'; let q = '\\'';")
    expect_green(
        "生命周期/标签签名良性不误拒",
        "fn f<'a>(x: &'a str) -> &'a str { 'outer: loop { break 'outer; } }\n",
    )

    # 注释/字符串里的正当出现不许误拒（AGENTS §4 的假绿形态：守卫被注释绊倒）。
    expect_green("注释里的 orchestration 不误拒",
                 "// import com.kapp.tenon.orchestration.TeamPlanCompiler\n/* 工单编排 */\nlet y = 1;")
    expect_green("字符串里的概念不误拒", 'val s = "工单编排 自愈循环"')

    # 良性 Counterexample：从 JSON 单一源取词，check() 也读同一份；逐条不误拒。
    benign = cfg["benignCounterexamples"]
    for word in benign:
        expect_green(f"良性词不误拒: {word}", f"val v = {word}")
    show("check() 的良性例外判据不误拒", not benign_issues(cfg, matcher),
         str(benign_issues(cfg, matcher)[:2]) or "无命中")
    # bot 桥的真实命名形态（含 channelOrchestrator / BotSenderId / botRpc）不得误报。
    expect_green(
        "bot 桥命名不误报",
        "val bridge = channelOrchestrator\nval id = BotSenderId.of(host, agent)\nval rpc = botRpc\n",
    )

    # 文件系统级：临时目录里注入 → 红；删掉那行 → 绿（证明扫描根遍历与剥注释真的接上了）。
    with tempfile.TemporaryDirectory() as tmp:
        os.makedirs(os.path.join(tmp, "crates", "tenon-core", "src"))
        f = os.path.join(tmp, "crates", "tenon-core", "src", "lib.rs")
        with open(f, "w", encoding="utf-8") as fh:
            fh.write("// 正常核心代码\npub fn decode() {}\nuse com::kapp::tenon::orchestration::TeamPlanCompiler;\n")
        cfg_fs = {
            "scanRoots": [{"path": "crates", "extensions": [".rs"]}],
            "excludeDirs": [], "excludeFilenameSuffixes": [],
            "deniedMarkers": {"packageImports": ["com::kapp::tenon::orchestration"],
                              "zhConcepts": [], "symbols": []},
        }
        m_fs = build_matcher(cfg_fs)
        srcs = iter_sources(tmp, cfg_fs)
        got = []
        for rel in srcs:
            with open(os.path.join(tmp, rel), encoding="utf-8") as fh:
                got.extend(scan_text(fh.read(), m_fs, rel))
        show("文件级注入变红", bool(got), str(got))
        with open(f, "w", encoding="utf-8") as fh:
            fh.write("// 正常核心代码\npub fn decode() {}\n")
        got2 = []
        for rel in srcs:
            with open(os.path.join(tmp, rel), encoding="utf-8") as fh:
                got2.extend(scan_text(fh.read(), m_fs, rel))
        show("文件级移除变绿", not got2, str(got2))

    # A8：新增的四条生产根必须在判据里，且逐条注入真编排都要红、移除都要绿。
    # 旧扫描根漏掉它们时，这段自检直接失败 —— 覆盖洞不会以「0 命中」冒充通过。
    added = ["app/src/jvmMain", "agentNode/src/main", "bot-im/src/main", "desktopApp/src/main"]
    roots_in_cfg = {s["path"] for s in cfg["scanRoots"]}
    for rel in added:
        show(f"扫描根包含 {rel}", rel in roots_in_cfg, f"当前根={sorted(roots_in_cfg)}")
    with tempfile.TemporaryDirectory() as tmp:
        cfg_added = {
            "scanRoots": [s for s in cfg["scanRoots"] if s["path"] in added],
            "excludeDirs": cfg.get("excludeDirs", []),
            "excludeFilenameSuffixes": cfg.get("excludeFilenameSuffixes", []),
            "deniedMarkers": cfg["deniedMarkers"],
            "benignCounterexamples": cfg["benignCounterexamples"],
        }
        m_added = build_matcher(cfg_added)
        by_root: Dict[str, str] = {}
        for s in cfg_added["scanRoots"]:
            d = os.path.join(tmp, s["path"])
            os.makedirs(d, exist_ok=True)
            f = os.path.join(d, "Probe.kt")
            with open(f, "w", encoding="utf-8") as fh:
                fh.write("class Probe\n")
            by_root[s["path"]] = f
        srcs = iter_sources(tmp, cfg_added)
        show("四新增根可被遍历", len(srcs) == len(added), f"srcs={srcs}")

        def hits_in_new_roots() -> List[Tuple[str, int, str]]:
            got: List[Tuple[str, int, str]] = []
            for rel in srcs:
                with open(os.path.join(tmp, rel), encoding="utf-8") as fh:
                    got.extend(scan_text(fh.read(), m_added, rel))
            return got

        for rel in added:
            f = by_root[rel]
            with open(f, "w", encoding="utf-8") as fh:
                fh.write("import com.kapp.tenon.orchestration.TeamPlanCompiler\nclass Probe\n")
            hits = hits_in_new_roots()
            show(f"{rel} 注入编排依赖变红", any(h[0].startswith(rel + os.sep) for h in hits), f"命中={hits[:2]}")
            with open(f, "w", encoding="utf-8") as fh:
                fh.write("class Probe\n")
        got3 = hits_in_new_roots()
        show("四新增根移除注入后变绿", not got3, f"命中={got3[:2]}")

    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("platformBoundaryGate 量具自检全过（注入变红、移除变绿、注释与良性词不误拒）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="扫基础能力层生产源码，越界即红")
    ap.add_argument("--self-test", action="store_true", help="量具自检：反向注入必须红、移除必须绿")
    ap.add_argument("--root", default=".", help="仓库根，默认当前目录")
    args = ap.parse_args()
    if args.self_test:
        return self_test(os.path.abspath(args.root))
    if args.check:
        return check(os.path.abspath(args.root))
    print("请给 --check 或 --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
