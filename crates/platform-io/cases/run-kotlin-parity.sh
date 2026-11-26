#!/usr/bin/env bash
# 本机 Kotlin 对拍工具（不是门禁）。用法与判据见同目录 README.md。
# 只有明确需要在这台机器上复核时才运行；普通 cargo test 不会碰它。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../.."   # crates/
exec cargo test -p tenon-platform-io \
  detector_matches_kotlin_capture_on_this_machine -- --ignored --nocapture
