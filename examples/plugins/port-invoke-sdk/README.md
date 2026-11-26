# Port-Invoke SDK（Python 共享模板）

P3-FOUNDATION 的进程外插件 → 宿主**反向有返回值调用**客户端。这是**共享模板**：协议样板
（信封 / callId / Bearer token / 超时 / 结果解码）只写在这一份文件里，插件作者**永远不复制**它。

契约的机器唯一真源是 `agent-contract/plugin-port-invoke-spec.json`；SDK 在运行时读它的
`schemaVersion` / `errorCodes.values` / `timeout.maxMs` / `requestEnvelope.fields`，自己不另立
第二份字段清单或错误码枚举。

## 接一个新插件只有三步

1. **引入模块** —— 把 `port_invoke_client.py` 放在插件能 import 到的地方（仓库内可 import，
   打包时连同插件一起带上），然后：

   ```python
   from port_invoke_client import PortInvokeHost, PortInvokeError
   host = PortInvokeHost()   # 自动读 TENON_CONTROL_URL / TENON_PLUGIN_TOKEN
   ```

2. **调 call_port** —— 端口名与入参就是全部业务代码：

   ```python
   result = host.call_port("sum", {"a": 20, "b": 22})
   # -> {"sum": 42}
   ```

3. **处理 error** —— 失败一律是 `PortInvokeError`，带 spec 错误码，绝不伪装成成功：

   ```python
   try:
       result = host.call_port("gate", {"questId": "q-1"})
   except PortInvokeError as e:
       if e.code == "CANCELLED":
           ...
       elif e.code == "TIMEOUT":
           ...
       elif e.code == "PORT_NOT_DECLARED":
           ...
       elif e.code == "UNAUTHORIZED":
           ...
       else:
           ...   # BAD_REQUEST / PORT_EXECUTION_FAILED
   ```

就这三步。加插件、加只读端口**只改 manifest 的 `ports` 与上面的业务调用**——不需要再写
UUID、信封、HTTP、超时解析。`examples/plugins/port-invoke-e2e/` 是跑通全部链路的最小示例。

## 端口白名单写在 manifest

端口白名单引用名只写在插件 `manifest.json` 的 `ports` 数组，例如 `["ping", "echo", "sum"]`。
`ports` **不得**夹带 `argv` / `env` / `sandbox` / `probe` / `credential` / `token` 等运行期驱动
字段（那是第二处定义宿主事实，`pluginManifestDriverRefGate` 会拒）。未声明 / 未注册的端口调用
由宿主 fail-closed 返回 `PORT_NOT_DECLARED`；SDK 不预置一份"合法端口"清单。

## 环境变量

| 变量 | 来源 | 作用 |
|---|---|---|
| `TENON_CONTROL_URL` | PluginHost 自动注入 | 宿主回环地址（`http://127.0.0.1:<port>`） |
| `TENON_PLUGIN_TOKEN` | PluginHost 自动注入 | 共享 Bearer token；也是注册凭据，旧插件只靠它 |
| `TENON_PORT_INVOKE_TOKEN` | 可选，注册回执签发 | per-plugin Bearer（优先）；让宿主解析真实调用方 pluginId，执行 manifest 端口白名单与受控写 scope |
| `TENON_PORT_INVOKE_SPEC` | 可选覆盖 | 显式指定契约 JSON 路径 |
| `TENON_PORT_INVOKE_ROOT` | 可选覆盖 | 指定仓库根，再拼 `agent-contract/plugin-port-invoke-spec.json` |

前两个由宿主拉起插件时注入，插件作者不用设置。`TENON_PORT_INVOKE_TOKEN` 从注册成功的回执
`portInvokeToken` 字段取（`PortInvokeHost.port_token_from_registration(resp)`），**只放进程内存、
不落盘**；没设置时 SDK 自动回退到共享 `TENON_PLUGIN_TOKEN`，既有插件不用改。后两个只在契约
不在默认相对位置时覆盖。请求信封字段集不变，`pluginId` 不在信封里，也不从 `args` 读。

## 诚实边界

- 只覆盖「插件调宿主端口并等返回值」这一层；NDJSON 任务事件流保持不动。
- `timeoutMs` **不夹紧**：超宿主硬上限由宿主按契约返回 `TIMEOUT`（fail-closed，不静默截断）。
- SDK 不实现跨进程协程取消；`callId` 与 `CANCELLED` 只是协议层关联，真实取消链由宿主实现。
- 只调用宿主注册过的端口；本仓库当前只注册测试端口 `ping` / `echo` / `sum`，生产端口未注册。
