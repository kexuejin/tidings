#!/usr/bin/env python3
"""B2 JFR 解析：从真实采样提取 com.kapp.tenon.* 的栈帧/分配热点。

用法：python3 tools/runtime-matrix-parse.py <b2.jfr> <out.json>
只调用 JDK 自带 `jfr print`，不修改被测进程。
"""
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

JFR = Path(sys.argv[1])
OUT = Path(sys.argv[2])
JDK_JFR = "/opt/homebrew/opt/openjdk@21/bin/jfr"
EVENTS = "ExecutionSample,ObjectAllocationSample,ThreadPark,NativeMethodSample"

raw = subprocess.run([JDK_JFR, "print", "--events", EVENTS, str(JFR)],
                     capture_output=True, text=True, check=True).stdout

events = []
current = None
for line in raw.splitlines():
    if re.match(r"^jdk\.[A-Za-z]+ \{$", line):
        if current: events.append(current)
        current = {"kind": line.split(".")[1].split(" ")[0], "lines": []}
    elif current is not None:
        if line == "}":
            events.append(current)
            current = None
        else:
            current["lines"].append(line)

FRAME = re.compile(r"^\s+(com\.kapp\.tenon\.[\w.$]+)\(")

alloc_by_class = Counter()
weight_by_class = defaultdict(float)
exec_by_frame = Counter()
thread_kinds = Counter()

for ev in events:
    lines = ev["lines"]
    obj = None
    weight = 0.0
    thread = ""
    frames = []
    for l in lines:
        if "objectClass = com.kapp.tenon." in l:
            obj = l.split("objectClass = ", 1)[1].split(" ", 1)[0]
        if "weight =" in l:
            m = re.search(r"weight = ([\d.]+) ([KMG]?B)", l)
            if m:
                weight = float(m.group(1)) * {"B": 1, "KB": 1e3, "MB": 1e6, "GB": 1e9}[m.group(2)]
        if "eventThread =" in l:
            thread = l.split('"')[1] if '"' in l else ""
        m = FRAME.match(l)
        if m: frames.append(m.group(1))
    if ev["kind"] == "ObjectAllocationSample":
        if obj:
            alloc_by_class[obj] += 1
            weight_by_class[obj] += weight
        for f in frames[:8]:
            exec_by_frame[f] += 1
    elif ev["kind"] == "ExecutionSample":
        for f in frames[:8]:
            exec_by_frame[f] += 1
    if thread: thread_kinds[thread.split("-")[0]] += 1

summary = subprocess.run([JDK_JFR, "summary", str(JFR)], capture_output=True, text=True, check=True).stdout
raw_counts = dict(re.findall(r"jdk\.([\w]+)\s+(\d+)", summary))

result = {
    "jfr": str(JFR),
    "raw_event_counts": raw_counts,
    "events_parsed": len(events),
    "allocation_top_classes": [
        {"class": c, "samples": n, "weight_mb": round(weight_by_class[c] / 1e6, 2)}
        for c, n in alloc_by_class.most_common(60)
    ],
    "kotlin_frames_top": exec_by_frame.most_common(80),
    "thread_groups": thread_kinds.most_common(30),
}
OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(f"events={len(events)} allocation samples={sum(alloc_by_class.values())} distinct classes={len(alloc_by_class)}")
for row in result["allocation_top_classes"][:12]: print(f"  {row['samples']:4d} {row['weight_mb']:8.2f}MB  {row['class']}")
