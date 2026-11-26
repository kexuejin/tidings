#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# P3-FOUNDATION 第 4 步 writeScope + 副作用代理面的一键应用与验证入口：
#   1) spec 唯一真源门禁 + 量具反向注入自检（缺输入即红，不 SKIP）
#   2) 新写范围 / 代理面测试 + 既有 port-invoke 面测试不回退
# 工作目录取脚本所在仓库根，不写死个人路径。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
./gradlew :pluginWriteScopeGate :pluginWriteScopeGateSelfTest \
  :agentNode:test --tests '*WriteScopeEnforcementTest' --tests '*HostEffectProxyTest' \
  --tests '*PortInvokeHostRouteTest' --tests '*OsSandboxGuardTest' --console=plain
