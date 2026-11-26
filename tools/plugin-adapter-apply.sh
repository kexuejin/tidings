#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# P1 「任意 CLI → 插件」模板的一键应用与验证入口：
#   1) 模板/schema/driver 引用/adapter 无硬编码门禁 + 量具反向注入自检（缺输入即红）
#   2) 真 python adapter 插件经 /v1/plugin/task 的 CLI→流式回执→完成闭环 spike
# 工作目录取脚本所在仓库根，不写死个人路径。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
./gradlew :pluginAdapterGate :pluginAdapterGateSelfTest --console=plain
./gradlew :agentNode:test --tests '*CliAdapterTemplateSpikeTest' --console=plain
