# Port-Invoke E2E 插件

跑通 `插件 → 宿主 port-invoke → 宿主端口注册表 → 响应 → 插件消费 → NDJSON card` 整条真链路的
最小示例。它复用 `../port-invoke-sdk/port_invoke_client.py`，本目录**没有任何信封 / UUID /
Bearer / 超时 / 响应解析代码**——那些都在共享 SDK 里。

`manifest.json` 的 `ports` 只声明测试端口 `["ping", "echo", "sum"]`。生产端口不在此列、宿主也
未注册。`prompt` 选择场景：

| prompt | 结果 |
|---|---|
| `all`（默认）/ `ping` / `echo` / `sum` | 调对应端口，吐 `ok=true` 的 card，result 逐字段可核对 |
| `wild-port` | 调未注册端口 → `PORT_NOT_DECLARED` 错误 card |
| `no-token` | 空 token → SDK 本地 fail-closed 的 `UNAUTHORIZED` 错误 card |
| `wrong-token` | 错 token → 宿主 401 `UNAUTHORIZED` 错误 card |
| `timeout` | `timeoutMs = maxMs + 1` → 宿主 `TIMEOUT` 错误 card |

宿主侧对拍见 `agentNode/src/test/.../PortInvokeE2ETest.kt`；读数与诚实边界见
`design/runtime-evidence/p3f-port-invoke-sdk-e2e.md`。
