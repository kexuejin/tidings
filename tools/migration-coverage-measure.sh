#!/usr/bin/env bash
# S6 混合常驻内存量具（只读）：对指定 pid 采样 RSS / macOS physical footprint。
# 不启动、不终止任何进程；实例由取证命令自己拉起和收尾。
set -euo pipefail

SELF_SHA="$(shasum -a 256 "$0" | awk '{print $1}')"
PID=""
SAMPLES=3
INTERVAL=5
OUT="-"
LABEL="process"

while [ $# -gt 0 ]; do
  case "$1" in
    --pid) PID="$2"; shift 2 ;;
    --samples) SAMPLES="$2"; shift 2 ;;
    --interval) INTERVAL="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

[ -n "$PID" ] || { echo "--pid required" >&2; exit 2; }
kill -0 "$PID" 2>/dev/null || { echo "pid $PID not running" >&2; exit 2; }

report() {
  echo "=================================================================="
  echo " S6 混合常驻内存采样"
  echo "=================================================================="
  echo "时间      : $(date '+%Y-%m-%d %H:%M:%S %z')"
  echo "量具 sha256: $SELF_SHA"
  echo "标签      : $LABEL"
  echo "pid       : $PID"
  echo "命令行    : $(ps -o command= -p "$PID" | sed 's/^ *//')"
  echo "采样      : $SAMPLES 点 / 间隔 ${INTERVAL}s（只读，不改进程状态）"
  echo "口径      : RSS=ps -o rss=（含共享页，只适合同机横向比）"
  echo "            footprint=vmmap -summary 的 macOS 口径（含 GPU/IOSurface）"
}

sample() {
  local i="$1"
  local rss_kb rss_mb fp
  rss_kb="$(ps -o rss= -p "$PID" 2>/dev/null | tr -d ' ' || echo 0)"
  [ -n "$rss_kb" ] || rss_kb=0
  rss_mb="$(awk -v k="$rss_kb" 'BEGIN{printf "%.1f", k/1024}')"
  fp="$(vmmap -summary "$PID" 2>/dev/null | awk '/Physical footprint:/ {print $3; exit}')"
  [ -n "$fp" ] || fp="n/a"
  echo "  [$i/$SAMPLES] RSS=${rss_mb}M  footprint=${fp}"
}

{
  report
  echo "---- samples ----"
  i=1
  while [ "$i" -le "$SAMPLES" ]; do
    sample "$i"
    [ "$i" -lt "$SAMPLES" ] && sleep "$INTERVAL"
    i=$((i + 1))
  done
  echo "---- end ----"
} > "$OUT"

[ "$OUT" = "-" ] || cat "$OUT"
