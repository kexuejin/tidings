# Debug 数据隔离与插件 token 路径修复（review 批次2）

> 范围：仅修 `agentNode` review §2 P1-1（Debug token 路径错配）与 P1-2（多份台账落 Release 目录），
> 对应 AGENTS §2.9「默认保护正式环境数据」硬纪律。
> 工作树：`refactor/ra-orch` @ `5ff847b0`（与 main 同步），未新建 worktree、未合并 main。
> 不改 bot 桥 / agent-contract 契约 / 判据层 Rust-Tauri 栈 / 大脑已清路由 / 生产 decider。

## 1. 根因与证据链

### 1.1 token 路径错配（P1-1）

- `PluginHost.start()` 用**装配传进来的** `dataDirectory` 备 token：
  `agentNode/src/main/kotlin/com/kapp/tenon/agent/plugins/PluginHost.kt:74`
  `PluginTokenGate.ensureTokenFile(dataDirectory)` → `PluginTokenGate.kt:87-103` 写在
  `<dataDir>/plugins/plugin-token`；并把内容注入插件 env `TENON_PLUGIN_TOKEN`（`PluginHost.kt:139-145`）。
- 控制面却没接这道门：`DesktopMinimalHosting.sync_once` 的 `ControlPlane(...)` 未传 `pluginTokenGate`
  （原 `DesktopMinimalHosting.kt:152-162`），于是走 `ControlPlane.kt:169`
  `PluginTokenGate.fromEnvironment()` → `PluginTokenGate.kt:73` 的文件参数默认
  `defaultTokenFile()` → `PluginTokenGate.kt:77` → `HostDirs.default()`（Release 目录）。
- 结果：Debug 下插件拿 `<Debug>/plugins/plugin-token` 的 token 注册，控制面拿 Release 那份比对，
  全部 503/401，bot 桥零调用。两端读的不是同一份文件——教科书式「测试绿但链路死」。

### 1.2 台账落 Release 目录（P1-2）

`ControlPlane.kt` 的所有落盘字段默认值最终都经 `HostDirs.default()`（`PluginTokenGate.kt:112-122`，
无 flavor 后缀，`return File(base, "榫卯 Tenon")`）。完整清单如下——**比 review 列的 6 处更多**：

| # | 字段 | 默认值行 | 落到 HostDirs.default() 的路径 |
|---|---|---|---|
| 1 | `grants` | `ControlPlane.kt:118` | `defaultGrantFile()` → `ControlPlane.kt:751-752` → `agent-grants.json` |
| 2 | `toolApprovals` | `ControlPlane.kt:126` | `defaultToolApprovalFile()` → `ControlPlane.kt:762-763` → `agent-tool-approvals.json` |
| 3 | `hostDirectoryStore` | `ControlPlane.kt:132` | `HostDirectoryStore.defaultFile()` → `HostDirectoryStore.kt:366` → `host-directories.json` |
| 4 | `conversationLedger` | `ControlPlane.kt:134` | `SessionConversationLedger.defaultFile()` → `SessionConversationLedger.kt:121` → `session-conversations.json` |
| 5 | `execPolicies` | `ControlPlane.kt:157` | `File(defaultGrantFile().parentFile, "agent-exec-policies.json")` |
| 6 | `pluginTokenGate` | `ControlPlane.kt:169` | `fromEnvironment()` → `PluginTokenGate.kt:77` → `<Release>/plugins/plugin-token` |
| 7 | `pluginStateManager` | `ControlPlane.kt:205` | `PluginStateManager(defaultGrantFile().parentFile)` |
| 8 | `pluginsDir` | `ControlPlane.kt:206` | `File(defaultGrantFile().parentFile, "plugins")` |
| 9 | `rosterWritePolicy` | `ControlPlane.kt:219` | `RosterWritePolicy(File(defaultGrantFile().parentFile, "roster-write.json"))` |

修复前 `DesktopMinimalHosting.syncOnce()` 只显式传了 #1/#5/#7/#8（grants / execPolicies /
pluginStateManager / pluginsDir），**漏 #2/#3/#4/#6/#9 五项**。Debug 的 `controller.dataDirectory`
带 `AppFlavor.DEBUG_DATA_DIR_SUFFIX`（`AppFlavor.kt:49/68`，值为 `" Debug"`），由
`DesktopPlatform.kt:144-153` 的 `defaultDataDirectory(flavor)` 拼出；`HostDirs.default()` 永远是
无后缀那份。于是 Debug 装配读改的是 Release 生产台账。

## 2. 修法

`desktopApp/src/main/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHosting.kt:158-181`：

1. `pluginTokenGate = PluginTokenGate.fromFile(File(pluginsDir, "plugin-token"))`（:166/181），
   与 `PluginHost` 的 `pluginsDir` 同源。插件从 env 拿到的 token 由 `ensureTokenFile` 写在同一文件，
   控制面也从它读——一个真相，不会各读一份。
2. 四个漏传台账全部用 `dataDir` 显式构造（:160-163）：
   `agent-tool-approvals.json` / `host-directories.json` / `session-conversations.json` / `roster-write.json`，
   并在 `ControlPlane(...)` 调用里显式传 `toolApprovals` / `hostDirectoryStore` /
   `conversationLedger` / `rosterWritePolicy`（:174-178）。
3. 原已显式传的 grants / execPolicies / pluginStateManager / pluginsDir 保持不变。
4. P0-1 的 `created.start()`（:211）未动。

### 2.1 源守卫的一处误报修正

`DesktopMinimalHostingAssemblyTest.kt` 的「编排大脑没有混进最小装配」用一个裸子串 `"Ledger"`
当台账治理标记。agentNode 的 `SessionConversationLedger` 是控制面本来就持有的 session→conv
绑定表，不是编排台账；本次修复必须显式构造它，于是误报。把这一个宽泛子串换成删除前
orchestration 模块里真实存在的 8 个具名台账类（`GroupForwardLedger` / `AgentHealthLedger` /
`AutoMergeRiskShadowLedger` / `BotShadowLedger` / `PitfallLedger` / `SessionExemptLedger` /
`TicketPatchLedger` / `TicketShadowLedger`），标记从 1 个变 8 个，**只会更严不会更松**；
`com.kapp.tenon.orchestration` import 检查保留不变。

## 3. 测试与确定断言

新增 `desktopApp/src/test/kotlin/com/kapp/tenon/desktop/hosting/DesktopMinimalHostingDataIsolationTest.kt`：

- 夹具把 `user.home` 指到临时沙箱并设置/还原收在独立函数里，`defaultDataDirectory(AppFlavor.Debug)`
  与 `defaultDataDirectory(AppFlavor.Release)` 因此在沙箱内分别得到带 `" Debug"` 后缀和不带后缀的两目录；
  即便反向验证把显式传参去掉，也不会碰真机 Release 数据。
- 真起 `DesktopMinimalHosting`，等跟随循环挂上控制面（轮询 `controlPlanePort > 0`，有界观测窗），
  然后从**装配实际产出的对象**（反射取 `plane` 及各 store 的 `file` 字段）读落盘路径，而不是读文本：
  - 六个台账 `grants` / `toolApprovals` / `hostDirectoryStore` / `conversationLedger` /
    `execPolicies` / `rosterWritePolicy` 的 `file.absolutePath` 必须逐一等于
    `File(debugDataDir, <对应文件名>).absolutePath`；
  - `pluginStateManager` 的 `dataDirectory` == `<Debug>/plugins-state.json`；
  - `pluginsDir` == `<Debug>/plugins`；
  - `pluginTokenGate.tokenFile` == `<Debug>/plugins/plugin-token`，且门闸 `isConfigured()` 为真，
    物理 token 文件存在（`PluginHost.start()` 真写的）；
  - 每条路径同时断言「在 Debug 目录下」且「不在 Release 目录下」。
- 再真写一次六个台账（`setPolicy` / `remember` / `setTier` / `register` / `record` / `set`），
  断言六个 `.json` 都真出现在 Debug 目录，Release 沙箱目录的前后文件清单完全相等（零新增）。

## 4. 反向验证（真跑，不是文本守卫）

| 反向操作 | 结果 | 失败点 |
|---|---|---|
| 去掉五个显式传参（toolApprovals / hostDirectoryStore / conversationLedger / rosterWritePolicy / pluginTokenGate），恢复修复前装配 | **红**（exit 1） | `toolApprovals 落盘路径错配 expected: …榫卯 Tenon[ Debug]/agent-tool-approvals.json but was: …榫卯 Tenon[]/agent-tool-approvals.json` |
| 只去掉 `pluginTokenGate` 一个传参 | **红**（exit 1） | `token 门闸与控制面插件目录不指向同一文件 expected: …[ Debug]/plugins/plugin-token but was: …[]/plugins/plugin-token` |
| 恢复完整修复 | **绿**（exit 0） | `tests="1" failures="0"` |

证明测的是路径隔离本身，不是「源码里有这几个字」。

## 5. 门禁结果（诚实标注）

| 检查 | 结果 |
|---|---|
| `:desktopApp:test`（194 用例） | 本批新增用例全绿；**1 条既有环境红**：`LuciolaNativeDirResolutionTest` —— 它自检 `desktopApp/build.gradle.kts` 的 `project.rootDir.resolve(` 移除后判据仍绿，与本批改动无关，标为非本批 |
| `:agentNode:test`（839 用例，1 skipped） | **1 条既有环境红**：`AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown` —— 本机真的存在 agy 导致 `AUTHENTICATED`（期望 `UNKNOWN`），与本批改动无关，标为非本批 |
| `:cjkLiteralGate` | 通过，51 = 基线 51，无新增 |
| `:constructionTraceGate` | 通过，命中 0 |
| `:staleCommentRefGate` | 通过，broken 0 / ambiguous 0 |
| `:envDependentTestGate` | 通过，A/B 类 0（沙箱 home 的写入与还原已收进独立函数，断言附近不读环境） |
| `python3 tools/unused-imports.py --check` | 通过 |
| `:testStabilityGate` | **既有环境红，非本批**：它跑的是 `:core:jvmTest :app:jvmTest`（3 轮全失败），10 条失败全在 `core` 的 `DeviceTrustPolicyStoreTest` / `SecretlessPairingAdmissionTest`，根因 `NoClassDefFoundError` → `ExceptionInInitializerError` at `NativeLibrary.java`（原生库加载环境问题）。本批改动只在 `desktopApp`，这两个模块不参与该门禁，且本批未改任何测试替身/并发代码 |

没有重刷任何基线，没有放宽任何断言（唯一改动的守卫见 §2.1，方向是收紧）。

## 6. 构造期 fail-fast 的评估（建议，未改）

**建议后续做，但本批不改 `ControlPlane` 默认值。** 这些默认值继续存在，未来新装配仍可能静默回退
Release 目录；最稳的是把 #1–#5、#7–#9 的默认参数去掉、要求装配方显式传 `dataDir`。影响面：
全仓 24 个文件 / 约 26 处 `ControlPlane(...)` 调用（绝大多数是 agentNode 单测）依赖这些默认值，
其中 `PluginRegistrationTest` 的 file 模式还**故意**测 `fromEnvironment()` 默认文件读取；
一次性改成必传会牵动大量测试与契约语义，与本批「只修 Debug 隔离」的范围不符。
替代的轻量护栏是运行期测试（§3）：装配路径一旦漏传就红。是否把默认值改必传，
留待人评估全量调用点后单独一批决定。

## 7. 诚实边界

- 未跑真机：本批是 JVM 单测 + 门禁级验证；Debug 桌面端实际启动后插件能否注册成功、
  bot 桥能否真投影消息，需真机回归（与 review §4 的边界一致）。
- `HostDirs.default()` 本身未改；它的语义仍是 Release 用户数据目录，只是生产装配不再依赖它。
- `pluginTokenGate` 用 `fromFile` 而非 `fromEnvironment`：host 进程的 `TENON_PLUGIN_TOKEN`
  env 若被人为设置，控制面不再拿它当期望 token——这是刻意的，因为 token 真源是 host 写入的
  `<dataDir>/plugins/plugin-token`，插件子进程也拿该文件内容；两端必须同源。
- 沙箱 home 通过系统属性实现，测试在 `@AfterTest` 还原；Gradle 测试 JVM 内顺序执行，
  不存在与同 JVM 其他测试的竞态。
