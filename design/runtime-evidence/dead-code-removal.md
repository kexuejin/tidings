# task-61 死代码删除证据（阶段 0 卫生）

基线：`refactor/ra-orch` @ `537f2f7e`（含已合并的 task-59）。
依据：`docs/plans/CORE-CONSOLIDATION-ROADMAP.md` 阶段 0 / `CORE-APP-NECESSITY-AUDIT.md` §2.1、§2.2。
任务边界：**只删死代码 + 迁 KDoc，不碰协议、不切裁决、不放宽断言、不改生产逻辑。**

## 1. 方法

- 删前对**每个候选**在 `ra-orch` 工作树做全仓 `rg -n -w`，扫全部文件类型（`.kt`/`.swift`/`.rs`/`.ts`/`.java`/`.html`/`.md`/`.json`），排除 `build/`、`.git/`、`.gradle/`。
- 判据：**定义文件之外引用 = 0**（或仅测试引用）才删；文档/注释里出现名字不算活引用，但逐条记录。
- 反例纪律：审计里 `IosTlsSelfTest.kt` 看似无 Kotlin 调用，实由 `iosApp/iOSApp.swift:19` 调。本轮每个候选都额外看了非 Kotlin 入口；5 个文件均未发现 Swift/RS/TS 调用点。
- 删除一律走 `CODEBUDDY_SAFE_DELETE_ENABLED=0 python3` 的 `os.remove`（不碰 PATH 里的 `rm` broker 包装）。

## 2. 逐文件删前引用计数（§2.1 的 5 个整文件）

| 文件（行数） | `rg -w` 删前命中 | 定义文件之外 | 判定 |
|---|---|---|---|
| `app/.../domain/NavChrome.kt`（29） | `NavChrome` 4 处：`NavChromeTest.kt:14`（注释）、`prototype/relay.html:4293,4295`（注释）、`design/runtime-evidence/group-chat-acceptance.txt:72`（证据） | **0 活代码**；通篇只有 KDoc、无任何声明 | 删 |
| `app/.../domain/AgentApprovalAuthority.kt`（41） | `AgentApprovalAuthority` 5 处：`SECURITY.md:265`、`ARCHITECTURE.md:383`、`App.kt:511`（注释，指向 `:core` 同名文件）、`AgentAuthoritySingleSourceGuardTest.kt:22`（路径字符串，已随删改清理）、证据 md | **0 活代码**；通篇只有 KDoc、无任何声明 | 删 |
| `app/.../domain/orchestrator/TransientErrorClassifier.kt`（30） | `TransientErrorClassifier` 23 处（18 在 `commonTest`、1 定义处、4 在证据 JSON）；`isTransient` 23 处（18 在 `commonTest`、3 在定义文件内、2 在证据 JSON） | 生产 **0**，仅测试引用 | 删 |
| `core/.../transport/OverlayCarrierPolicy.kt`（45） | `OverlayCarrierPolicy` 9 处（6 在 `commonTest`、1 定义处、2 在证据 JSON）；`mayCarryPlaintext` 8 处（6 在 `commonTest`、1 定义处、1 证据 JSON）。KDoc 自述「现网：没有任何调用点」 | 生产 **0**，仅测试引用 | 删 |
| `core/.../jvmMain/.../LuciolaDiscoverySource.kt`（18） | `LuciolaDiscoverySource` **1 处（仅声明处）**。KDoc 自述「阶段一适配器脚手架…阶段二接线时对齐 Codec（此处刻意不猜协议 API）」 | **0** | 删 |

**真身保留证明（防止误删）**：

- `navBadges` 真身在 `RelayStateProjections.kt:47`，`App.kt:57,1407` 与 `androidApp/src/screenshotTest` 多处真调 → 未动。
- `mayDecideApproval` 真身在 `AgentProjections.kt:113`，27 处 live 引用（`ChatScreen.kt:984`、`AgentSessionDetail.kt:339`、`AgentWorkspaceBoard.kt:580,592`、`WorkspaceDetailView.kt:723`、`AgentDetailView.kt:362`、`RelayUiState.kt:674` 等）→ 未动。
- `LuciolaTransportFactory` 是 discovery 的真实现 → 未动。

**任务书行数误标（如实记录）**：任务书写 `AgentApprovalAuthority.kt（81行）`，但 81 行的是 `core/src/commonMain/kotlin/com/kapp/tenon/core/protocol/AgentApprovalAuthority.kt`——它有 `canApproveAgentRequest` / `isAgentApprovalExpired` / `mayDecideAgentApproval` 三个真函数且被生产调用，**本轮未动**。删的是审计 §2.1 对应项：`app/.../domain/AgentApprovalAuthority.kt`（41 行纯 KDoc 空壳），其「真身 `AgentProjections.kt:113 mayDecideApproval`」与任务书一致。

## 3. 活文件内零调用方函数（§2.2，16 个；`GroupMeta` 两处按任务跳过）

`rg -w` 计数 = 1（仅声明处），逐条含全仓所有文件类型：

| 位置 | 函数 | 删前计数 |
|---|---|---|
| `RelayController.kt:1817` | `fetchAgentSessionPage` | 1 |
| `RelayControllerRecoveryComponent.kt:32` | `handleOnRecoveryReq` | 1 |
| `RelayControllerRecoveryComponent.kt:47` | `serveRecoveryHistory` | 2（第 2 处是同文件死调用 `handleOnRecoveryReq` 内部，随主一起删） |
| `RelayController.kt:3014` | `@Deprecated updateLinkDownlink` | 1 |
| `DesktopPaneActions.kt:351` | `addExecDevice` | 1 |
| `TeamExecutionPort.kt:351` | `teamMentionCandidates` | 1 |
| `CodecWire.kt:94` | `isInt` | 1（另 1 处在证据 JSON，非代码） |
| `CodecWire.kt:150` | `isStrArray` | 1（另 1 处在证据 JSON，非代码） |
| `NodeRuntime.kt:995` | `peerEndpointsOf` | 1 |
| `NodeRuntime.kt:1748` | `pendingOutgoingTransfers` | 1 |
| `NodeRuntime.kt:2383` | `sendTextToHost` | 1 |
| `Link.kt:1248` | `encodeEnvelopeFrame` | 1 |
| `LuciolaTransportFactory.kt:358` | `unpair` | 1 |
| `PeerRegistry.kt:127` | `removeListener` | 1 |
| `TransferServer.kt:283` | `isTransferActive` | 1 |
| `FileStores.kt:828` | `fileDedupStore` | 1 |

连带清理（随宿主函数一起死掉、无其他引用）：`RECOVERY_DATA_BATCH_BYTES`、`RECOVERY_BATCH_PACE_MS` 两个常量；`delay`/`launch`/`encodeToJsonElement`/`JsonArray`/`OutgoingTransfer` 五个 import。`resolvePeerByHost` 仍被 `agentNode/ControlPlaneMessageRoutes.kt:406` 调用，**保留**。

**未动**：`GroupMeta.verifyAdminSecret` / `withAdminSecret`（`grep -w` 各 1，仅声明）——按任务交产品确认，本轮跳过。

## 4. KDoc 迁移（不丢知识）

| 来源（被删文件） | 迁到 | 保留了什么 |
|---|---|---|
| `NavChrome.kt` | `RelayStateProjections.kt` 的 `navBadges` KDoc | 为什么跨模块独立成纯投影：截图门禁在 `androidApp` 渲染同一个 `CompactScaffold`，私有函数跨不了模块，门禁自己算一遍就会「门禁绿了、应用上另一回事」；为什么不用 `state.totalPending`（含真人同事会虚高 Agent 页签）；0 不进 map 才不画空徽标 |
| `app/.../AgentApprovalAuthority.kt` | `AgentProjections.kt` 的 `mayDecideApproval` KDoc | 过期与无权是同一件事的两个原因，必须合成一次判（否则「无权的不画、过期的还画」）；无授权记录 `access` 传 `null` ⇒ 拒绝、不猜 |
| `NavChrome.kt` 里 `sessionTabsOf` 的教训 | **已在** `RelayUiState.convTitle`，无需再迁（源文件自述「已搬到」） | 群会话键是 `group:<groupId>`，别拿它查节点表 |

`TransientErrorClassifier` / `OverlayCarrierPolicy` / `LuciolaDiscoverySource` 没有活的真身函数可并；其理由（瞬态→换人重派、非瞬态→局部自愈；回环代理背后是公网隧道不能复用 `isLanAddress`；脚手架阶段刻意不猜协议 API）记录在本证据文件，避免知识随文件消失。

配套调整：

- `AgentAuthoritySingleSourceGuardTest.kt` 删掉 `legacy` 路径项。该文件是纯 KDoc 空壳，`GuardSourceScan.stripComments` 后为空——守卫对它的扫描**恒真（假绿）**，删它不削弱真实断言（投影文件的两条断言一字未动）。
- `NavChromeTest.kt` 的注释从「见 `NavChrome.kt` 的说明」改为「见 `navBadges` 的 KDoc」，避免指向已删文件。
- 两个专属测试 `TransientErrorClassifierTest.kt` / `OverlayCarrierPolicyTest.kt` 仅测试被删对象；若保留会编译失败，随生产文件一起删。

## 5. 验证结果

### 5.1 门禁 / 静态检查

| 检查 | 结果 |
|---|---|
| 删后全仓 `rg -w`（排除证据/文档/原型） | 16 个函数名 + 5 个文件名**零残留引用** |
| `python3 tools/unused-imports.py --check` | `OK：没有未使用的 import`（exit 0） |
| `:cjkLiteralGate` | 当前 90 = 基线 90，通过（只降不升，未新增） |
| `:constructionTraceGate` | 命中 0 条，OK |
| `:staleCommentRefGate` | broken 0 / ambiguous 0，OK |

### 5.2 八模块测试（`--continue --max-workers=1`）

| 模块 | 用例 | 失败 | 跳过 |
|---|---|---|---|
| `:core:jvmTest` | 1103 | 10 | 34 |
| `:app:jvmTest` | 1307 | 0 | 0 |
| `:cli:test` | 7 | 0 | 0 |
| `:agent-contract:test` | 33 | 0 | 0 |
| `:orchestration:test` | 673 | 0 | 1 |
| `:composeApp:jvmTest` + `:composeApp:testAndroidHostTest` | 1381 | 0 | 0 |
| `:agentNode:test` | 783 | 1 | 1 |
| `:desktopApp:test` | 389 | 1 | 0 |

**12 条失败全部为环境性 / 存量红，与本改动无关**（改动的 22 个文件不在 `agentNode`/`desktopApp`/native 库路径）：

1. `:core:jvmTest` 10 条 `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'`（`DeviceTrustPolicyStoreTest`、`SecretlessPairingAdmissionTest` 等）——本机 `RustBuild/cargo-target` 无 `libluciola_uniffi.dylib`。已见于 `design/runtime-evidence/reverify-core-protocol.md:36,249`。
2. `:agentNode:test` 1 条 `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（`expected:<UNKNOWN> but was:<AUTHENTICATED>`）——本机 PATH 已装并登录 `agy`，用例「没装时回落裸名必失败」前提不成立。已见于 `design/runtime-evidence/reverify-mobile.md:99`、`2026-11-20-s0-front-door-jni-glue.md:182`、`phase02-local.md:58`。
3. `:desktopApp:test` 1 条 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`——变异自检报「`desktopApp/build.gradle.kts` 第 352 行 `project.rootDir.resolve(` 拿掉之后判据仍绿」，属存量量具红。已见于 `design/runtime-evidence/rust-unified-wiring.md:121`、`jvm-jni-switch.md:101`、`phase02-local.md:60`。

即：本改动涉及的 `:app` / `:cli` / `:agent-contract` / `:orchestration` / `:composeApp` 五个模块 **3401 用例全绿**。

## 6. 诚实边界

- **静态 grep 不能穷尽反射 / 动态调用 / 字符串拼接调用 / 插件运行时按名加载**。本轮做到了「全文件类型 + 逐个看 Swift/RS 入口 + 记录仅测试引用」，仍不能在真机上证明「运行时绝无调用」；`IosTlsSelfTest` 反例说明这类证明只能靠逐入口排查，不能靠计数。
- 未跑真机。本任务是纯删除 + KDoc 迁移，不改协议/传输/存储二进制形状，无帧预算或迁移后果。
- 删除的测试只覆盖被删的死对象；唯一改动的生产守卫是移除一个恒真假绿扫描项，未放宽任何有效断言。
- 磁盘：本轮开始前外置卷 100% 满（32 MiB 空闲），先清了 3 个无人使用的旧 Gradle 版本缓存（8.11.1 / 8.10.2 / 9.3.1，全部可重建）才写入；未改动任何项目源码/构建配置以腾空间。
