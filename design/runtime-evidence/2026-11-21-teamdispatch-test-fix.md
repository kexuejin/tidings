# TeamDispatchTwoNodeTest 回归修复（task-49）证据

> 分支 `refactor/teamdispatch-test-fix`（基于主线 `5976837f`）。
> 独立验收发现 3 条 FAIL（基线绿、P0 重构红），根因与用户裁决均已核实：
> **改测试构造，废弃旧纯文本派单**，不改 P0 安全判据、不放宽断言。

## 1. 根因

`TeamDispatchTwoNodeTest` 三条用例用 `sendToGroup(groupId, "@coder fix the login timeout")`
——纯文本、**无 agentIntent**，期望触发团队派单。P0 给 `shouldTriggerAgent` 加了
`if (!hasAgentIntent) return false`（防"闲聊 @bot 也真跑 bash"，群成员=可达性非授权），
于是这条旧兼容路径不再触发 ⇒ 基线绿、重构红。

当前产品派活是显式的：`ChatScreen.kt` 只有 `intentSelection != null` 才走
`onSendWithIntent` 带 intent 发送。所以**测试与产品语义不符**，不是实现回归。

## 2. 改动（只改发送形状）

- 新增 `dispatchIntent()` 测试夹具：`buildJsonObject { agentId = "dsh-lead"; wsId = "ws-1" }`
  ——与 `teamSeat()` 的席位 agentId 与 `defaultWsId` 一致，走
  `RelayControllerAgentInvokeComponent.handleInboundAgentIntent` 的席位解析路径。
- 三处发送改为
  `sendToGroup(groupId, "@coder fix the login timeout", agentIntent = dispatchIntent())`。
- 更新两处过时注释（"旧发送端纯文本兼容" → "显式派活帧"）。
- **没有改** `shouldTriggerAgent` / 任何被测 orchestration 实现 / 任何断言。

## 3. 真判据保持（逐条核对 diff）

| 原判据 | 是否保留 |
|---|---|
| 只有目标宿主 A 执行；B/C 的 `onAgentPrompt` 录制器**恒空**（有界负观测窗） | ✅ 逐字未动 |
| blocked 卡**全群可见**：A 落库 + B 真收到（两个量分开断言） | ✅ 逐字未动 |
| 未配置 ⇒ blocked 卡、无 working 卡 | ✅ 逐字未动 |
| 未授权 ⇒ "not authorized" 拒绝卡，且发送者 B 真收到、无 working 卡 | ✅ 逐字未动 |
| 多宿主下只有席位宿主派单（C 收到广播卡不算派单） | ✅ 逐字未动 |

`git diff` 只有 import 2 行、helper 10 行、3 处发送调用各 1 行、注释 2 处——断言零改动。

## 4. 验证

```
$ ./gradlew :orchestration:test --tests '*TeamDispatchTwoNodeTest*' --rerun-tasks
BUILD SUCCESSFUL
testsuite tests="3" skipped="0" failures="0" errors="0"   (3/3 绿，真跑非缓存)
```

八模块测试 `--continue --max-workers=1`：仅已知环境性失败——
`core` 10 条（`libluciola_uniffi.dylib` 本机未 stage）、
`agentNode:AgyAuthProbeTest` 1 条（本机未装 agy）。
**无新增 FAIL**，与用户给的例外清单一致。

## 5. 诚实边界

- 本任务只把测试发送形状对齐产品语义；"无 intent 的 @ 仍不执行"由 P0 的
  `mentionWithoutAgentIntentNeverWakesTheExecutor` 用例守，本测试不重复验证它。
- 未改 agentIntent 判据本体，未给 `hasAgentIntent` 加默认值（缺参仍编译不过）。
- 真机/跨端未跑；本证据是 JVM 层协议回环（真 UDP/TCP 端口）的 3/3 读数。
