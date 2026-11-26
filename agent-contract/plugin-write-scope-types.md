# 插件写范围声明（writeScope）typed 语义

> 本文是 [design/PLUGIN-WRITE-SCOPE-SPEC.md](../design/PLUGIN-WRITE-SCOPE-SPEC.md) 的
> **人类可读 typed 语义真源**：讲清每个插件 manifest 的 `writeScope` 声明形状、allowedRoots
> 白名单、跨平台强制能力表，以及宿主副作用代理面的受控写端口。**机器可读的字段与取值只在
> [`plugin-write-scope-spec.json`](plugin-write-scope-spec.json) 里定义一次**，宿主与插件都从
> 那里投影，不许各自另立清单。下文 `plugin-write-scope-types` 代码块是字段集的**对拍投影**：
> `:pluginWriteScopeGate` 逐项比对它与 spec 的字段集，块内字段与 spec 不一致即红。
>
> 这是**共享 schema + 每插件配置**的可复制形态：spec 是唯一真源，每个插件只在自己的
> `manifest.json` 里写一段 `writeScope`；接新插件不改协议、不改宿主代码、不改 gate。
> 高危写端口（主仓 ff-only 合流 / SQLDelight 写 / 跨端通知 / 取消恢复）的唯一真源仍是
> `plugin-port-invoke-spec.json`，本契约只引用、不复制。

## 1. 字段集对拍块（由 gate 校验，不是第二取值域）

```plugin-write-scope-types
WriteScopeFields: worktreeOnly, allowedRoots
AllowedRoot: quest-worktree, artifacts
ForbiddenRootPattern: ABSOLUTE_PATH, PARENT_TRAVERSAL, WILDCARD, HOME_EXPANSION, WINDOWS_DRIVE
EnforcementKind: SEATBELT, UNSHARE, UNAVAILABLE
EnforcementValue: path-enforced, network-only
ControlledWritePort: appendLedger
```

改字段：先改 spec.json，再改本块，最后跑门禁。本块多余字段或漏字段都会被
`:pluginWriteScopeGate` 报红；spec 里多一个符号根名 / 多一个受控写端口而本块没跟上，同样报红。

## 2. 声明语义

- 插件 manifest 顶层新增 `writeScope` 对象，字段集恰好 `worktreeOnly` + `allowedRoots`；
  多一个键就是第二处定义协议，构建期门禁判红。
- `worktreeOnly` 必须为 `true` 才表示插件承诺只写 quest worktree。`false` / 缺省不是
  「放宽」，而是「未声明受控写权限」——运行期受控写代理面直接拒。
- `allowedRoots` 只能是 spec 点名的符号根名（`AllowedRoot`），不得是绝对路径、`..` 父目录
  穿越、通配符、家目录展开或盘符（`ForbiddenRootPattern`）。符号名到真实路径的映射由宿主在
  派单时注入，不写进仓库——不写死个人路径。
- **缺声明 = 红**：构建期门禁扫描每个 manifest，`writeScope` 缺失一律拒（`REJECT_FAIL_CLOSED`），
  不允许「看起来声明了写范围、宿主其实没强制」的静默状态。

## 3. 跨平台强制能力表（诚实，不假绿）

| 探测结果 | `writeEnforcement` | 是否强制路径隔离 | 说明 |
|---|---|---|---|
| `SEATBELT`（macOS） | `path-enforced` | 是 | 扩展 seatbelt profile：`(deny file-write*)` + 仅放行声明的 worktree 子路径 |
| `UNSHARE`（Linux） | `network-only` | **否** | unshare 只隔离网络；无 userns 时路径隔离做不了，如实标注并 warn |
| `UNAVAILABLE`（探活失败 / 无包装器） | `network-only` | **否** | 不 error 拦死（原 Kotlin 插件本无路径隔离），但如实可见 |

Linux / unavailable **不是 error 拦死**，但必须在插件注册 / 派单时记录 `writeEnforcement:
network-only` 并 warn。能力探测复用现有 `OsSandboxGuard.probe`，不另造一套。
**profile 文本级验证 ≠ 真机强制**：本环境不跑真 `sandbox-exec`，macOS 路径限制以 profile 文本断言为证。

## 4. 副作用代理面（host-side effect proxy）

- 插件经 `POST /v1/plugin/port-invoke` 请求一个**受控写**端口；宿主校验调用方插件的
  `writeScope` + 操作在操作白名单内（`ControlledWritePort`）才执行，全部记审计。
- 本步只开**一个**最小受控写端口 `appendLedger`：写内存台账，不碰真库。它证明代理机制可行，
  不是高危写端口的别名——`ControlledWritePort` 与 port-invoke spec 的 `forbiddenPortNames`
  不得有交集。
- 高危写端口（主仓 ff-only 合流 / SQLDelight 写 / 跨端通知 / 取消恢复）即便被注册，宿主在
  port-invoke 路由层也**硬拒**（fail-closed 双保险：注册期拒 + 运行期调用拒）。真 DB 写端口待灰度，
  本步不开。

## 5. 诚实边界

- 默认关闭、不接生产任务流、不下线原路径、不合并 main。
- 只验证 `appendLedger` 一个受控写端口（内存台账），真 DB 写端口未开。
- Linux 环境只有网络隔离，`writeEnforcement=network-only`，不假称路径已强制。
- 本契约不改变 port-invoke 协议的请求 / 响应信封、错误码与超时语义。
