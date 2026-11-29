# port-invoke per-plugin 身份最小方案：根因、落地与反向读数

> 工作树：`refactor/ra-orch`（HEAD 起点 `7f213f15`，与 main 同 SHA）。不新建 worktree、不合并 main。
> 本文件是新证据；历史证据（含各 `p3f-*` 与 `DEEP-REVIEW` 的 §6）一字未改。

## 1. 根因：鉴权只回答「是不是插件」，不回答「是哪个插件」

- `PluginTokenGate` 只有一把共享 `TENON_PLUGIN_TOKEN`（env 或 0600 的 `plugins/plugin-token`），
  `matches` 只做常时比较、没有 token→pluginId 映射；`presentedPluginToken` 只从 Bearer /
  X-Tenon-Token 读 token。所以 port-invoke 鉴权通过后，运行期拿不到真实调用方。
- 由此两处判据一直**潜伏而非生效**：
  1. `agent-contract/plugin-port-invoke-spec.json` 的 `manifestPorts.undeclaredPolicy = REJECT_FAIL_CLOSED`
     需要「该调用方 manifest 的 ports」，但没有身份 ⇒ 生产路由只能传 null，白名单退化为
     「handler 是否注册」。
  2. `HostEffectProxy` 按 pluginId 取 writeScope，而 `PluginPortRegistry.registerControlledWritePort`
     的默认 `callerPluginIdOf` 从 `args["pluginId"]` 读——那是插件自报「我是谁」，可借用他人
     scope。受控写端口**只在 `HostEffectProxyTest` 装配、生产未挂**，所以是潜伏缺陷。
- 批 4 已留 `callerDeclaredPorts` / `callerPluginIdOf` 接缝，但「身份来源」一直是空的。

## 2. 方案取舍：为什么不改封闭信封

| 选项 | 结论 | 理由 |
|---|---|---|
| 往 requestEnvelope 加 `pluginId` | **否决** | spec `requestEnvelope.fields` 是封闭字段集：多一个键就是第二处定义协议，破坏 Kotlin / Python / Rust 三栈 parity；对端严格白名单会整帧拒收。 |
| 从 `args["pluginId"]` 读身份 | **否决** | args 是端口入参、可伪造，等于让插件给自己授权；这正是本次修掉的潜伏缺陷。 |
| 从 HTTP 源端口 / 会话推断 | **否决** | 源端口是临时端口，与插件自己的 IPC 端口无关，无法可靠映射到 pluginId。 |
| **注册回执签发 per-plugin token** | **采用** | 不改信封、不新造鉴权体系（同一 Bearer 槽），把身份放进已鉴权的上下文；token→pluginId 在宿主内存维护，注销即吊销。 |

落地接入点（file:symbol）：

- `agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginTokenGate.kt`
  `issuePerPluginToken` / `revokePerPluginToken` / `resolvePortCaller` / `PortCaller`。
  token = SecureRandom 32 字节 hex，只活内存；`resolvePortCaller` 先认共享 token（兼容），
  再逐条常时比较已签发 token（不短路、不泄漏前缀长度）；无/错/已吊销 → `Rejected`。
- `ControlPlanePluginGateway.pluginRegister` 在**已鉴权**的注册回执里返回 `portInvokeToken`；
  `pluginUnregister` 成功即 `revokePerPluginToken`。共享 token 文件仍由 `ensureTokenFile` 0600 管理，
  per-plugin token 没有文件，因此没有新落盘面。
- `ControlPlanePortInvokeRoutes.pluginPortInvoke`：`resolvePortCaller` → `Identified` 时到
  `plugins.get(pluginId)` 取 `manifest.ports` 作为白名单，并把真实 pluginId 传进
  `portRegistry.invoke(parsed, declared, callerPluginId)`；台账查不到即 401。
- `PluginPortRegistry.invoke` / `registerControlledWritePort`：受控写 handler 首参改为宿主解析的
  pluginId，`args["pluginId"]` 路径删除；无身份时 UNAUTHORIZED fail-closed，不进代理、不记审计。
  普通测试端口 handler 签名与 `registerTestPort` 不变。
- SDK：`examples/plugins/port-invoke-sdk/port_invoke_client.py` 增 `TENON_PORT_INVOKE_TOKEN`
  （优先）与 `port_token_from_registration(resp)`，缺省回退 `TENON_PLUGIN_TOKEN`。
- spec / typed / design 只补**身份来源说明**：`transport.auth/note`、`ownership.designSource`、
  `manifestPorts.note`、`errorCodes.note`，types.md §8、design §2.6。字段集/取值域/信封一字未改；
  `:pluginPortInvokeGate` 56 条坏注入仍逐条红（见 §5）。

## 3. 兼容路径（明确口径，不造假绿）

| 调用方凭据 | 鉴权 | 身份 | 端口白名单 | 受控写 |
|---|---|---|---|---|
| 注册回执签发的 per-plugin token | 通过 | `Identified(pluginId)` | 按该插件 manifest `ports` 执行 `REJECT_FAIL_CLOSED` | 按真实 pluginId 取 writeScope；args 自报无效 |
| 只持共享 `TENON_PLUGIN_TOKEN`（既有插件） | 通过 | `LegacyShared`（无身份） | 降级：维持既有「只按注册 handler 收口」，不享受 per-plugin 白名单 | 无身份 ⇒ fail-closed；且受控写端口生产未挂，不是现存能力回退 |
| 无 token / 错 token / token 指向未注册插件 | 401 `UNAUTHORIZED` | `Rejected` | 不进解析 | 不进执行 |

兼容是**有意降级**而不是假装有身份：E2E 插件与 `PortInvokeE2ETest` 不改一行仍全绿，
证明既有共享 token 插件没被破坏。`ControlPlane.portCallerDeclaredPortsOf` 显式覆盖接缝默认
仍为 null——不是伪造一个身份来源冒充已接线；生产身份只有 token 一条源。

## 4. 反向钉（注回旧行为 → 红，恢复 → 绿）

| # | 注回的旧行为 | 红的判据（真跑读数） | 恢复后 |
|---|---|---|---|
| ① 未声明端口真拒绝 | `val declared = portCallerDeclaredPortsOf?.invoke(exchange)`（丢掉 `identityDeclaredPorts`） | `PortInvokeDeclaredPortsGuardTest.perPluginTokenEnforcesDeclaredPortsThroughRealRoute` **FAILED**，`java.lang.AssertionError at ...:154`（期望 `PORT_NOT_DECLARED`，实际 echo 照常成功） | 绿 |
| ② 伪造 args pluginId 借 scope | `controlled((args["pluginId"]) ?: 权威 id, args)` | `ControlledWriteCallerIdentityGuardTest` **4 tests / 3 failed**：`authoritativeIdentityOverridesSelfReportedPluginIdInArgs:54`、`selfReportedScopeInArgsNeverGrantsAccess:95`、`productionCodeNeverReadsIdentityFromArgs`（源码守卫也抓到 args 身份读取） | 绿 |
| ③ 无身份/无效 token 真拒绝 | `resolvePortCaller` 注回「非空 token 一律 `LegacyShared`」 | `PortInvokeDeclaredPortsGuardTest.missingInvalidAndRevokedTokensAreRejected` **FAILED**，`AssertionError at ...:182`（错 token 拿到 200 而非 401） | 绿 |

每条注入都用备份文件恢复后再跑一次绿；恢复后源码 grep `REVERSE:` 0 命中，工作树只留预期改动。
这些不是「断言了不可区分的东西」：① 断言的是 spec 错误码而非「请求失败」，② 断言审计里的
真实 pluginId 与 verdict，③ 断言 HTTP 401 与 `UNAUTHORIZED` 错误码。

## 5. 真跑读数

- `:agentNode:test --max-workers=1`：**740 tests / 1 failed / 1 skipped**。唯一红是已登记的
  `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（本机 `agy` 已鉴权，
  `expected:<UNKNOWN> but was:<AUTHENTICATED>`），与本批零交集、用例未改。
- 八模块不回退（`:core:jvmTest :app:jvmTest :cli:test :agent-contract:test :composeApp:jvmTest
  :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1`）：
  合计 **4420 tests / 12 failed / 35 skipped**，三条失败全是既有基线：
  `:core` 1101 / 10 failed / 34 skipped（luciola dylib 缺失，`DeviceTrustPolicyStoreTest` /
  `SecretlessPairingAdmissionTest`）；`:agentNode` 同上 `AgyAuthProbeTest`；`:desktopApp` 203 /
  1 failed（`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`）。
  其余五模块（app 1139 / cli 6 / agent-contract 27 / composeApp 1204 / Android host）0 红。
  基线登记见 `design/runtime-evidence/LOCAL-VERIFICATION-2026-11-26.md` 与
  `DEEP-REVIEW-2026-11-25C.md §5`。
- 门禁全集（AGENTS §1 的 33 个任务 + `--continue`）：**BUILD SUCCESSFUL，76 actionable tasks**。
  含 `:pluginPortInvokeGate` / `:pluginPortInvokeGateSelfTest`（56/56 坏注入逐条红）、
  `:pluginWriteScopeGate*`、`:platformBoundaryGate*`、`:topicWireGate*`、`:entitySpec*`。
  `:orchestratorCutoverGate` 仍是已登记的诚实 SKIP（守卫对象消失，**不是通过**，未退役/未改指向）。
  `tools/unused-imports.py --check` 与 `tools/check-design-palette.py --css-vars` 均 OK。
- 控制面 800 行硬门禁：注册回执加字段后 `ControlPlanePluginGateway.kt` 曾到 806 行触发
  `ControlPlaneRouteSplitTest` 红；压缩注释回 800 行后恢复绿（未放宽门禁、未重刷基线）。
- 推送前自检（本工作树无 `origin/main` ref，改用同 SHA 的基点 `7f213f15`）：
  ① 增量里大写长串命中全是 `UNAUTHORIZED` 常量/错误码，逐条看过，无序列号 / 个人路径 / 内网 IP；
  ② 提交邮箱 `noreply.github.com`；③ 被忽略但已 tracked 文件 0；④ 无 mavenLocal / SNAPSHOT。

## 6. 诚实边界

- **生产端口仍待灰度注册**：`PluginPortRegistry` 默认只装 `ping` / `echo` / `sum`；`runTask` /
  `runGateChecks` / `autoMergeDecider` / 任何写端口都没有挂上这条面。本文证明的是身份来源与
  执行点生效，**不宣称生产编排已外移、不宣称高危写已开放**。
- **受控写端口只在测试装配**（`HostEffectProxyTest` / `ControlledWriteCallerIdentityGuardTest`），
  生产未挂；本次修的是潜伏缺陷，共享 token 兼容路径下受控写 fail-closed。
- **per-plugin token 生命周期**：只在宿主内存，重启即失效、重注册重领；不写盘/不入库/不进日志。
  注销会吊销，路由另核对台账（双保险）。这是本机回环 + 同用户信任域内的身份归属机制，
  不是对「同用户有意攻击者」的防护（见 SECURITY.md 的既有口径）。
- **超时仍非真超时**：handler 同步、无中断点，`elapsedMs > timeoutMs` 只在返回后判负；沿用
  `PluginPortRegistry` KDoc 的既有诚实边界，本次未改。
- 未跑真机；未合并 main；未改 bot 身份 / wire key / 取值域 / 判据层 Rust 逻辑 / 生产 decider。
  历史证据 §6 未改写。

## 7. 提交（一件事一 commit）

1. `f1a78d79 feat(plugins): port-invoke 注册签发 per-plugin token（内存 token→pluginId，兼容共享 token）`
   —— 凭据层：`PluginTokenGate` + 注册回执/注销吊销 + SDK env + spec/types/design 身份说明 + 4 条凭据反向钉。
2. `5e4a61cf fix(plugins): port-invoke 用鉴权身份执行端口白名单与受控写 scope`
   —— 执行层：路由 + registry + 行为/源码反向钉 + 三条「注回旧行为→红」读数。

后续如需把生产端口挂上这条面、或让 E2E 插件主动使用 `portInvokeToken`，是独立的第二件事，
需灰度授权与人签字，不在本批。
