# 插件写权限受控（P3-FOUNDATION 第 4 步）设计

> 工作树 `refactor/ra-orch`。默认关、不接生产任务流、不下线原路径、不合并 main。
> 机器可读真源：[`agent-contract/plugin-write-scope-spec.json`](../agent-contract/plugin-write-scope-spec.json)；
> typed 语义：[`agent-contract/plugin-write-scope-types.md`](../agent-contract/plugin-write-scope-types.md)。

## 1. 问题与承重事实

- 现有 `OsSandboxGuard` 只控制**网络**（`NetworkPolicy` AIR_GAPPED / LOOPBACK / OPEN），
  seatbelt profile 是 `(allow default)` + deny network；**不控制文件路径写权限**。
- 跨平台现实：macOS seatbelt 能做路径级限制；Linux `unshare` 只做网络隔离
  （无 userns / CAP_SYS_ADMIN 时路径隔离做不了）。必须能力可判定，能强制就强制，
  不能就明确报「未强制」——本仓 fail-closed 纪律不许假绿。
- spike blocker #3（Quest 有状态编排体外化）：主仓 ff-only 合流外授写权限破坏 fail-closed；
  SQLDelight 单写者必须宿主代理。port-invoke 契约已把高危写端口列为 `forbiddenPorts`，
  本步把「forbidden」从协议声明落成实际强制。

## 2. 共享 schema + 每插件配置

- 共享 schema：`plugin-write-scope-spec.json` 定义声明字段 / allowedRoots 白名单 /
  能力表 / 受控写端口；`plugin-write-scope-types.md` 是对拍投影。
- 每插件配置：每个 `manifest.json` 写 `writeScope: {worktreeOnly:true, allowedRoots:[...]}`。
  接新插件只改它自己的 manifest，不改 spec / 宿主代码 / gate。
- 构建期 `pluginWriteScopeGate` 校验 spec 结构 + spec↔typed 对拍 + 每插件声明
  （缺声明 / 野路径 / 越权根逐条红）；`pluginWriteScopeGateSelfTest` 是量具自检。

## 3. 宿主强制点

- macOS：`seatbeltProfile(policy, writeScope)` 在声明 worktree 时写
  `(deny file-write*)` + `(allow file-write* (subpath "<worktree>"))`，主仓不在放行路径内即拒写。
  只做 profile 文本级验证；本环境不跑真 `sandbox-exec`，不假称真机强制。
- Linux / unavailable：复用 `OsSandboxGuard.probe` 判定能力，`writeEnforcement=network-only`
  并 warn（不是 error 拦死，因为原 Kotlin 插件本就没路径隔离，但必须如实可见）。
- 高危写端口双保险：注册期拒（`registerTestPort` 已有）+ 运行期调用拒（本步在 `invoke`
  入口对 `forbiddenPorts` 硬拒 `BAD_REQUEST`）。

## 4. 副作用代理面（最小）

`HostEffectProxy`：插件经 port-invoke 请求受控写，宿主校验调用方 `writeScope` +
操作在白名单内才执行，全部记审计。本步只开一个 `appendLedger` 端口（内存台账，不碰真库），
证明机制可行；真 DB 写端口待灰度，不在本步开。

## 5. 诚实边界

默认关、不接生产、不下线原路径、不合并 main；Linux 仅网络隔离；
macOS 仅 profile 文本级验证；受控写只开一个内存台账端口；真 DB 写端口未开。
