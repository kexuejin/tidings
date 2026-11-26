#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# P0 通用 bot 契约的一键应用与验证入口：
#   1) spec 唯一真源门禁 + 量具反向注入自检（缺输入即红，不 SKIP）
#   2) 真 python ping-bot 经 /v1/plugin/task 的 command→pong→inline→callback 闭环 spike
# 工作目录取脚本所在仓库根，不写死个人路径。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
./gradlew :botContractGate :botContractGateSelfTest --console=plain
./gradlew :agentNode:test --tests '*PingBotContractSpikeTest' --console=plain
