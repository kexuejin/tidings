# P3-FOUNDATION 第 4 步 · 插件写权限受控（writeScope + 副作用代理面）· 真跑证据 · 2026-11-23

> 工作树 `refactor/ra-orch` @ `22923933`（复用 ra-orch，未新建 worktree、未下线原路径、
> 未合并 main、默认关、不接生产任务流）。本轮提交后的新 HEAD 见 §7 自检。
> 任务：把 port-invoke spec 里「高危写 forbidden」从协议声明落成实际强制，让插件进程只碰
> quest worktree；主仓 ff-only 合流 / SQLDelight 写 / 跨端通知 / 取消恢复留宿主代理。

---

## 1. 写范围声明（共享 schema + 每插件配置）

| 层 | 落地 |
|---|---|
| 共享 schema | `agent-contract/plugin-write-scope-spec.json`：声明字段（`worktreeOnly` + `allowedRoots`）、符号根白名单（`quest-worktree` / `artifacts`）、禁忌根模式名、跨平台能力表、受控写端口（`appendLedger`） |
| typed 对拍 | `agent-contract/plugin-write-scope-types.md`：`plugin-write-scope-types` 字段集块由 gate 逐项对拍，不另立取值域 |
| 每插件配置 | 仓库 13 份 manifest 各加一段 `writeScope: {worktreeOnly:true, allowedRoots:[...]}`；接新插件只改它自己那份 |
| 运行期投影 | `agentNode/.../plugins/WriteScopeProtocol.kt` 从 classpath 资源读同一份 spec（`:agent-contract` processResources 直接打包模块根文件，不复制第二份） |
| 清单形状 | `PluginWriteScope.kt` + `PluginManifest.writeScope` + `PluginRegistration` 注册期再校验一次；`KNOWN_TOP_LEVEL_KEYS` 与 `tools/plugin-manifest-gate.py` 同步加键 |
| 门禁 | `tools/plugin-write-scope-gate.py` + `:pluginWriteScopeGate` / `:pluginWriteScopeGateSelfTest`（三处登记见 §6） |

**高危端口不复制**：spec 的 `proxy.forbiddenPortsSource` 用引用指向
`plugin-port-invoke-spec.json#/portKinds/highRiskWrite/forbiddenPortNames`，gate 与 Kotlin
（`PortInvokeProtocol.forbiddenPorts`）都从那一份真源读；受控写端口与它不得有交集。

**路径注入面**：`allowedValues` 只许符号名（小写字母数字连字符），绝对路径 / `..` / 通配符 /
家目录 / 盘符由 `forbiddenPatterns` 逐条拒，门禁与注册入口两道 fail-closed。真实路径由宿主在
派单时注入（`WriteScopeProtocol.resolveRoot`），仓库里不写死个人路径。

---

## 2. 跨平台能力诚实表（不假绿）

| 探测结果 | `writeEnforcement` | 路径隔离是否强制 | 证据 |
|---|---|---|---|
| `SEATBELT`（macOS）+ 声明 worktree | `path-enforced` | 是（profile 文本级） | `seatbeltProfile(policy, writeScope)` 写 `(deny file-write*)` + `(allow file-write* (subpath "<worktree>"))` |
| `UNSHARE`（Linux） | `network-only` | **否** | unshare 只隔离网络（无 userns 时路径隔离做不了），记录 + warn |
| `UNAVAILABLE`（探活失败 / 无包装器） | `network-only` | **否** | 不 error 拦死（原 Kotlin 插件本就没路径隔离），但如实可见 |
| `SEATBELT` 但插件没声明 worktree | `network-only` | **否** | 没有可限制的路径就不称「已强制」 |

- 能力探测复用现有 `OsSandboxGuard.probe(osName=..., runCommand=...)`，**未另造探测机制**。
- `OsSandboxGuard.seatbeltProfile(policy, writeScope?)` 新增可选参数，**默认 null = 原行为逐字不变**
  （测试断言默认 profile 不含任何 `file-write` 规则）。`wrap` 同步加可选参数。
- 路径先 fail-closed 校验（绝对、无引号/换行、无 `..`）再落 profile，挡 profile 注入与越权根。
- **诚实边界**：本环境不跑真 `sandbox-exec`。macOS 路径限制只有 **profile 文本级断言**
  （worktree 放行、主仓无放行），**未跑真沙箱、不假称真机强制**。

---

## 3. 高危写端口双保险 + 受控写代理面

**三道收口（同一份 forbiddenPorts 真源）**：

1. 解析层 `PortInvokeProtocol.parse()`：高危端口 → `BAD_REQUEST`（上一轮已有）；
2. 注册层 `PluginPortRegistry.registerTestPort()`：高危端口连「显式登记」都拒（上一轮已有）；
3. **本步新增运行期** `PluginPortRegistry.invoke()` 入口硬拒：即便手构一个 `Parsed.Request`、
   或未来误注册了 handler，只要端口落在 `forbiddenPorts` 就返回 `BAD_REQUEST`。
   四个端口（`ffOnlyMerge` / `sqlDelightWrite` / `crossDeviceNotify` / `cancelResume`）逐条真跑拒。

**受控写代理（最小）**：`HostEffectProxy`：
- 插件经 port-invoke 请求受控写；宿主校验**调用方插件的 writeScope**（从宿主注册表读，绝不读请求
  args 里插件自填的 scope）+ 操作在 `controlledWritePorts` 白名单内才执行；
- 本步只开一个 `appendLedger` 端口，写**内存台账**（`ledger()`），不碰真库 / 不碰主仓；
- **全部记审计**（`auditLog()`）：允许与 5 类拒绝（非白名单 / 缺声明 / worktreeOnly=false /
  根越域 / 根未授予）都留 `AuditEntry`；
- `registerControlledWritePort()` 是**显式装配**：默认 `PluginPortRegistry()` 仍只注册
  `echo/ping/sum`，既有断言不回退。

---

## 4. 真跑读数（judge criteria）

| 判据 | 命令 / 结果 |
|---|---|
| 写范围 gate 反向注入逐条红 | `python3 tools/plugin-write-scope-gate.py --self-test` → **35/35 坏注入判红，4 条良性放行**（含：缺声明 / 野路径绝对路径 / 父目录穿越 / 通配符 / 越权根 `main-repo` / worktreeOnly=false / 能力表把 Linux 记成已强制 / 受控写与高危交集 / 文档对拍漂移） |
| 写范围 gate 真源校验 | `python3 tools/plugin-write-scope-gate.py --check --root .` → 通过：**13 份 manifest** 声明逐条过、2 符号根 / 3 档能力 / 1 受控写端口与 4 高危端口无交集 |
| macOS profile 路径限制断言 | `WriteScopeEnforcementTest` **7 tests / 0 failed**：worktree 放行、主仓无放行、默认无 file-write、注入/穿越路径抛错、跨平台能力表（固定 os 参数模拟）、network-only warn |
| 高危端口运行期拒 + 代理面 | `HostEffectProxyTest` **9 tests / 0 failed**：4 个高危端口运行期拒、代理正常写台账、经注册表往返、5 类越权拒 + 审计、Linux network-only warn 不拦死、注册入口越权根拒、单一源交集自检 |
| Kotlin 反向验证（AGENTS §4） | 把 profile 的 `(deny file-write*)` 改成 `(allow file-write*)` → `seatbeltProfileRestrictsWritesToWorktreeAndDeniesMainRepo` **FAILED**；把 invoke 的 forbidden 判断改成 `false &&` → `forbiddenPortIsRejectedAtInvokeEvenWithHandConstructedRequest` **FAILED**；两处恢复后均重跑 **BUILD SUCCESSFUL**。临时改动未入库 |
| apply 脚本 | `bash tools/plugin-write-scope-apply.sh` → **BUILD SUCCESSFUL**（gate + self-test + 4 组测试） |
| 相关门禁 | `:pluginWriteScopeGate :pluginWriteScopeGateSelfTest :pluginManifestDriverRefGate :pluginManifestSelfTest :pluginPortInvokeGate :pluginPortInvokeGateSelfTest :pluginAdapterGate :pluginAdapterGateSelfTest :cjkLiteralGate :constructionTraceGate :staleCommentRefGate :envDependentTestGate :agent-contract:test --continue` → **BUILD SUCCESSFUL**（13/13 任务通过；CJK 90=90 持平、注释门禁 0 命中、环境依赖 A/B 类 0） |
| 既有测试不回退 | `:agentNode:test --continue` → **846 tests / 1 failed / 1 skipped**；唯一红是 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`。**同一工作树 stash 掉本轮全部改动后在干净 `22923933` 单跑同一条仍 FAILED**（`which agy` 返回已登录可执行文件，该用例假设未安装）—— pre-existing 环境依赖红，本轮未放宽断言、未改该用例；stash 已 pop、`git status` 与 stash 前逐字一致 |

---

## 5. 三处同源 + 证据 + 自检

新门禁 `:pluginWriteScopeGate` / `:pluginWriteScopeGateSelfTest` 已在**三处**登记：
`AGENTS.md §1 门禁清单 + §2.1 门禁表`、`README.md 质量门禁与验证`、`.github/workflows/ci.yml`。
Gradle 入口 `tools/plugin-write-scope-gate.gradle.kts` 由根 `build.gradle.kts` `apply(from=...)` 引入；
一键脚本 `tools/plugin-write-scope-apply.sh` 与门禁 py 同提交（提交后 §7 核对在 HEAD）。
未新增第四处副本。

---

## 6. 诚实边界（不夸大）

- **默认关 / 不接生产 / 不下线原路径 / 不合并 main**：`appendLedger` 只能经显式装配进入注册表，
  默认面仍是三个测试端口；`/v1/plugin/task` 原派单路由不变。
- **真 DB 写端口未开**：只有内存台账 `appendLedger` 一个受控写端口证明机制可行；SQLDelight 写、
  ff-only 合流、跨端通知、取消恢复四个高危端口仍 forbid、仍留宿主，待灰度授权另立。
- **Linux 仅网络隔离**：`writeEnforcement=network-only` 如实记录并 warn，不假称路径已强制。
- **macOS 仅 profile 文本级验证**：断言 generated profile 文本，未跑真 `sandbox-exec`；真机强制
  需要后续在真 macOS 上执行沙箱命令并验证写入被拒。
- **能力探测复用**：没有新增探测代码；`Wrap` 的 writeScope 参数为可选，默认维持原网络策略行为。
- **优先级不变**：没有放宽任何断言、没有重刷基线、没有删用例；未新增第三方依赖；未新增生产中文文案；
  未写死个人路径（测试里用 `/synthetic/quest-worktree` 合成绝对路径）。

---

## 7. 提交后完整性自检（在 HEAD 上执行）

```bash
git show --stat HEAD                                      # 本轮文件全部出现在提交
git cat-file -e HEAD:tools/plugin-write-scope-apply.sh && echo apply-at-HEAD
git cat-file -e HEAD:tools/plugin-write-scope-gate.py && echo gate-py-at-HEAD
git cat-file -e HEAD:tools/plugin-write-scope-gate.gradle.kts && echo gate-gradle-at-HEAD
git cat-file -e HEAD:agent-contract/plugin-write-scope-spec.json && echo spec-at-HEAD
git cat-file -e HEAD:agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/HostEffectProxy.kt && echo proxy-at-HEAD
git cat-file -e HEAD:design/runtime-evidence/p3f-write-scope-proxy.md && echo evidence-at-HEAD
git status --short                                        # 工作树干净（无漏 add）
```
