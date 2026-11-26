#!/usr/bin/env python3
"""B0 只读预研：枚举 core/app/agent-contract 的 object 内方法并按 P/S/X 分类。

用法（仓库根）：python3 design/runtime-evidence/b0-enumerate-object-methods.py [--json OUT]

判据（可复核）：
  X = 本质有状态/协程/IO：签名含 suspend/Flow/coroutine，或函数体出现平台 IO、
      时钟、随机数、可变状态写入、反射、并发原语、collect/emit 等。
  S = 有状态但可隔离：函数体引用本 object 的 const val / val 成员（取值域/常量表），
      可把状态作为参数传入改造成纯函数。
  P = 纯函数：无上述信号，参数入结果出（字符串/集合/数值/JSON 变换）。

脚本只读取源码，不修改任何文件；输出带文件:行号与符号名，供人工抽检。
"""
import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE_DIRS = [
    "core/src/commonMain", "core/src/jvmSharedMain", "core/src/jvmMain",
    "app/src/commonMain", "agent-contract/src/main",
]

X_SIGNALS = [
    "suspend", "Flow<", "coroutine", "withContext", "delay(", "launch", "Mutex",
    "Atomic", "currentTimeMillis", "System.", "File(", "RandomAccessFile", "readText",
    "writeText", "Socket", "Datagram", "HttpServer", "java.", "synchronized",
    "runBlocking", "yield(", "StateFlow", "collect", "emit(", "nowMillis",
    "currentTime", "Instant", "Random", "uuid", "newId(", "openFile", "mkdir",
    "delete(", "rename", "InputStream", "OutputStream", "dispatch", "Channel<",
]

FUN_RE = re.compile(
    r"\b(?:(?:private|internal|public|protected|override|open|inline|operator|tailrec|suspend|expect|actual)\s+)*"
    r"fun\s+(?:<[^>]*>\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\("
)
VAL_RE = re.compile(r"\b(?:private\s+|internal\s+|public\s+|const\s+)*val\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::|=)")


def mask(src: str) -> str:
    """把注释与字符串替换成等长空白，保留行列号。Kotlin 块注释可嵌套。"""
    out = list(src)
    i, n = 0, len(src)
    while i < n:
        if src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j): out[k] = " "
            i = j
        elif src.startswith("/*", i):
            depth, j = 1, i + 2
            while j < n and depth:
                if src.startswith("/*", j): depth += 1; j += 2
                elif src.startswith("*/", j): depth -= 1; j += 2
                else: j += 1
            for k in range(i, j): out[k] = " "
            i = j
        elif src.startswith('"""', i):
            j = src.find('"""', i + 3)
            j = n if j < 0 else j + 3
            for k in range(i, j): out[k] = " "
            i = j
        elif src[i] == '"':
            j = i + 1
            while j < n:
                if src[j] == "\\": j += 2; continue
                if src[j] == '"': j += 1; break
                j += 1
            for k in range(i, min(j, n)): out[k] = " "
            i = j
        else:
            i += 1
    return "".join(out)


def matching_brace(s: str, start: int) -> int:
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "{": depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0: return i
    return len(s) - 1


def member_names(body: str) -> set[str]:
    return set(VAL_RE.findall(body))


def classify(sig: str, body: str, members: set[str]) -> tuple[str, list[str]]:
    signals = [x for x in X_SIGNALS if x in sig or x in body]
    if signals:
        return "X", signals[:4]
    used = sorted({m for m in members if re.search(r"\b" + re.escape(m) + r"\b", body)})
    if used:
        return "S", used[:4]
    return "P", []


ALL_SYMBOLS: set[str] = set()


def scan_file(path: Path) -> list[dict]:
    src = path.read_text(encoding="utf-8", errors="replace")
    s = mask(src)
    rows: list[dict] = []
    # 找 object 声明（含 companion object），允许继承列表与类型参数。
    for m in re.finditer(r"\b(?:companion\s+)?object\s+([A-Za-z_][A-Za-z0-9_]*)?", s):
        open_brace = s.find("{", m.end())
        if open_brace < 0: continue
        # 只把紧随其后的 { 当对象体（跨越 supertype 列表最多 200 字符）。
        if open_brace - m.end() > 220: continue
        close = matching_brace(s, open_brace)
        obj_name = m.group(1) or "<companion>"
        body = s[open_brace + 1:close]
        members = member_names(body)
        # 只取对象体一层的方法（跳过嵌套 object/class 的内部）。
        depth = 0
        i = 0
        while i < len(body):
            c = body[i]
            if c == "{": depth += 1
            elif c == "}":
                depth -= 1
            if depth == 0 and (c.isalpha() or c == "_"):
                fm = FUN_RE.match(body, i)
                if fm:
                    name = fm.group(1)
                    # 函数体：表达式体到换行/分号，块体到配对花括号。
                    after = fm.end()
                    while after < len(body) and body[after] in " \t": after += 1
                    if after < len(body) and body[after] == "{":
                        end = matching_brace(body, after)
                        fbody = body[after + 1:end]
                    else:
                        nl = body.find("\n", after)
                        fbody = body[after:nl if nl >= 0 else len(body)]
                    sig = body[i:fm.end()]
                    mods = [w for w in ("private", "internal", "protected", "override", "suspend", "inline", "operator") if re.search(r"\b" + w + r"\b", sig)]
                    cls, evidence = classify(sig, fbody, members)
                    calls = sorted({name2 for name2 in ALL_SYMBOLS if re.search(r"\b" + re.escape(name2) + r"\s*\(", fbody) and name2 != name})
                    line = src[: m.start() + open_brace + 1 + i].count("\n") + 1
                    rows.append({
                        "file": str(path.relative_to(ROOT)),
                        "line": line,
                        "object": obj_name,
                        "symbol": name,
                        "class": cls,
                        "modifiers": mods,
                        "calls": calls[:12],
                        "evidence": evidence,
                    })
                    i = fm.end()
                    continue
            i += 1
    return rows


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default="")
    args = ap.parse_args()
    rows: list[dict] = []
    for d in SOURCE_DIRS:
        for p in sorted((ROOT / d).rglob("*.kt")):
            rows.extend(scan_file(p))
    ALL_SYMBOLS.update(r["symbol"] for r in rows)
    for r in rows:
        # 二次扫描太重；calls 在单遍里已尽力收集（ALL_SYMBOLS 当时只含已扫文件）。
        pass
    counts = {c: sum(1 for r in rows if r["class"] == c) for c in "PSX"}
    result = {"counts": counts, "total": len(rows), "methods": rows}
    if args.json:
        Path(args.json).write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(f"object methods total={len(rows)}  P={counts['P']} S={counts['S']} X={counts['X']}")
    for cls in "PSX":
        print(f"--- {cls} samples ---")
        for r in [x for x in rows if x["class"] == cls][:12]:
            print(f"  {r['file']}:{r['line']} {r['object']}.{r['symbol']}  {r['evidence']}")


if __name__ == "__main__":
    main()
