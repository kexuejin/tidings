#!/usr/bin/env bash
# B2 运行时调用矩阵采集（只读观测，不改生产代码）。
# 起本机已安装 Tenon.app 后台常驻 → JFR.profile 采样 → 典型 HTTP 场景 → dump → 收尾。
set -euo pipefail

JDK=/opt/homebrew/opt/openjdk@21/bin
APPDIR=/Applications/Tenon.app/Contents/app
# 打包产物是 jlink 运行时且不含 jdk.jfr（实测 JFR.start 报 Module jdk.jfr not found），
# 因此用同一组生产 jar + 同一 JVM 参数在完整 JDK 21 上 headless 启动，JFR 才可用。
launch_app() {
  exec "$JDK/java" -cp "$APPDIR/*" \
    -Dcompose.application.resources.dir="$APPDIR/resources" \
    -Dcompose.application.configure.swing.globals=true \
    -Dskiko.library.path="$APPDIR" \
    -Xms96m -Xmx384m -XX:MaxNewSize=32m -XX:+UseSerialGC -Xss512k \
    -XX:MaxMetaspaceSize=128m \
    com.kapp.tenon.desktop.MainKt --headless --background
}
OUT="${1:-design/runtime-evidence/b2-capture}"
DURATION="${2:-60}"
mkdir -p "$OUT"

echo "=== B2 采集元数据 ==="
echo "时间      : $(date '+%Y-%m-%d %H:%M:%S %z')"
echo "量具      : jcmd JFR.profile + jfr print（JDK 自带，不需额外安装）"
echo "jcmd      : $JDK/jcmd"
echo "被测产物  : $APPDIR 下生产 jar（完整 JDK headless 启动）"
echo "产物指纹  : $(find /Applications/Tenon.app/Contents/app -type f -name '*.jar' | LC_ALL=C sort | xargs cat | shasum -a 256 | awk '{print $1}')"
echo "采样时长  : ${DURATION}s"
echo "场景      : HTTP 控制面典型路由 + 空闲常驻（见下方 SCENARIO 日志）"

# 端口检查：占用则退出，绝不复用别人的实例读数。
if lsof -nP -iTCP:8788 -iTCP:18788 -sTCP:LISTEN 2>/dev/null | grep -q LISTEN; then
  echo "FATAL: 8788/18788 已被占用" >&2; exit 2
fi

launch_app >"$OUT/app.log" 2>&1 &
PID=$!
for i in $(seq 1 40); do
  if curl -fsS --max-time 2 http://127.0.0.1:8788/healthz >"$OUT/healthz.json" 2>/dev/null; then break; fi
  kill -0 "$PID" 2>/dev/null || { echo "FATAL: daemon exited" >&2; exit 3; }
  sleep 1
done
curl -fsS --max-time 2 http://127.0.0.1:8788/healthz >"$OUT/healthz.json"
echo "pid=$PID  healthz=$(cat "$OUT/healthz.json")"

JFR="$OUT/b2.jfr"
echo "--- 启动 JFR：jcmd $PID JFR.start name=b2 settings=profile duration=${DURATION}s filename=$JFR ---"
for attempt in 1 2 3 4 5; do
  "$JDK/jcmd" "$PID" JFR.start name=b2 settings=profile duration="${DURATION}s" filename="$JFR" >"$OUT/jfr-start.txt" 2>&1 && break
  echo "  attach retry $attempt" >&2
  sleep 2
done
cat "$OUT/jfr-start.txt"

# 典型场景：在采样窗口内反复触发控制面路由 + 空闲。
{
  echo "SCENARIO start $(date '+%H:%M:%S')"
  DEADLINE=$(( $(date +%s) + DURATION - 4 ))
  i=0
  while [ "$(date +%s)" -lt "$DEADLINE" ]; do
    i=$((i + 1))
    for path in /healthz / /v1/peers /v1/inbox /v1/bot/sessions /v1/plugins /v1/host/directories /v1/transfers; do
      curl -s -o /dev/null --max-time 2 "http://127.0.0.1:8788$path" || true
    done
    curl -s -o /dev/null --max-time 2 -X POST -H 'content-type: application/json' \
      -d '{"to":"","text":"b2-scenario"}' http://127.0.0.1:8788/v1/send || true
    curl -s -o /dev/null --max-time 2 -X POST -H 'content-type: application/json' \
      -d '{"to":"","sessionId":"b2","state":"busy"}' http://127.0.0.1:8788/v1/bot/session || true
    if [ $((i % 5)) -eq 0 ]; then echo "  round=$i t=$(date '+%H:%M:%S')"; sleep 2; fi
  done
  echo "SCENARIO end $(date '+%H:%M:%S') rounds=$i"
} >"$OUT/scenario.log" 2>&1 &
SCENARIO_PID=$!

sleep $((DURATION + 3))
echo "--- JFR 状态 ---"
"$JDK/jcmd" "$PID" JFR.check >"$OUT/jfr-check.txt" 2>&1
cat "$OUT/jfr-check.txt"

echo "--- 类直方图（支撑 footprint 拆解） ---"
"$JDK/jcmd" "$PID" GC.class_histogram >"$OUT/class-histogram.txt" 2>&1
echo "--- 堆信息 ---"
"$JDK/jcmd" "$PID" GC.heap_info >"$OUT/heap-info.txt" 2>&1

wait "$SCENARIO_PID" || true
kill "$PID" 2>/dev/null || true
wait "$PID" 2>/dev/null || true
echo "--- 采集完成，JFR 大小 ---"
ls -lh "$JFR"
echo "--- app log tail ---"
tail -8 "$OUT/app.log"
