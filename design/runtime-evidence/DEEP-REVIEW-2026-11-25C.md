# 深度 Code Review 第三轮（2026-11-25C）

> 用户"继续对代码做深度review"。基线 main @ 86dc9324（315 提交，刚做完 agent→bot 五批 + team 全清三批 + agent 残留清理五批 + review 修复六批）。四路并行（自动化底座 / 大换血悬空断链 / agentNode 控制面安全并发 / 测试替身与量具健康）+ 主 agent 亲自核实关键项。只读，未改任何文件。
> 不复述之前已修的问题。本轮重点：大换血后新引入的接缝 + 之前没深审的自动化底座/控制面安全/量具健康。

## 0. 结论速览

| 级别 | 数量 | 最严重 |
|---|---|---|
| P0 真 bug | 2 | 自动化"界面显示已派发、IM 一条消息没有"（静默丢失）；screen-diff 覆盖率静默丢失（门禁绿但没测到） |
| P0 量具失效 | 2（结构性） | kotlinFiles() 空转 / screen-diff ratchet 忽略键消失 |
| P1 | 20+ | PluginInstaller 的 deleteRecursively 违反 §2.8；port-invoke 运行期白名单缺失；写档位开关空转 |

## 1. P0 真 bug

### P0-1【自动化底座】runScheduleNow 的 `Ran` 与 IM 是否真写出消息脱钩
- `UserScheduleRunner.kt:46-52`：`fire.fire()` 返回 `Dispatched(sessionId,status)` 即 `Ran` + 推进运行态；`:133-147` fire port 只看 `executePluginTask` 的 sessionId 非空。
- `ControlPlanePluginGateway.kt:475-478` `onBotTaskEvents` 被 runCatching 吞，`Outcome.Rejected` 是 Unit 回调、结果丢弃；`DesktopMinimalHosting.kt:206-212` 对 Rejected 只 println。
- `BotMessageBridge.kt:76-89,102-149` 有大量 Rejected 分支（card 数≠1、版本不符、交互域外、字段缺失、正文空），任一命中 ⇒ 一条消息都不写。
- 场景：ping-bot 注入版本不符/缺字段 → 插件仍 emit finished → `executePluginTask` 返回 `(sessionId,"finished",null)` → UI 显示"已派发：finished"、IM 零消息、运行态推进（下次不补跑）。另 convId 纯手填不校验会话存在（AutomationSchedulesScreen:343-401），填错字符写进幽灵会话。
- 测试缺口：`BotImProductionSeamTest` 只钉 happy path 与桥层反向，没有一条把"桥拒绝"对拍"`runScheduleNow` 应返回非 Ran"。
- 修复方向：派单口拿到投影结论；桥拒绝时 fire port 返回 Failed；`executePluginTask` 不吞结论。

### P0-2【量具】designScreenDiffGate ratchet 忽略"键消失"，覆盖率可静默丢失
- `tools/design-screen-diff.py:1595-1608` ratchet 只遍历 `current.items()`，基线有、当前消失的键不参与判定；`:2082-2111` 不校验 rowCount/键数下限。
- 台账 `docs/plans/2026-10-10-relay-screen-pairing-ledger.md` 被 `.gitignore:3` 排除，改错/删行无 diff 可审。
- **已发生**：`dc96def8` 自述"补三屏后覆盖 70→73，之前 gate 一直绿但那 3 屏没被测到"——门禁绿 ≠ 测到了。反向操作（标已撤/删行）同样不会被判红，且不需 `--baseline --reason`（reason 纪律对"少测"失效）。

## 2. P0 结构性量具失效（当前未爆发）

### P0-1【量具】GuardSourceScan.kotlinFiles() 对不存在的根静默返回空列表
- `testsupport/.../GuardSourceScan.kt:217-226`：`if (!dir.isDirectory) emptyList()`，与同文件 :89-97 resolveDir() 的"遍历不存在目录=空集合=最常见假绿"自相矛盾。
- 纯反例守卫（两个根全丢即 vacuously green）：ToXSliceOnlyInTestsGuardTest、DeprecatedPhase4SymbolsGoneGuardTest、CarrierHoldTest；部分受影响 TeamToolRemovedGuardTest/CliDriverCoverageGuardTest。
- 315 提交大换血正是会触发扫描根改名/消失的改动类型。当前 4 个根仍有文件（167/33/113/85），未实际爆发。修法：缺失/空根报错，或加正例计数下限。

## 3. P1 真 bug / 明确风险（择要）

### agentNode 控制面（agent-191）
- **P1-4【血泪禁令】`PluginInstaller.kt:70/84/96` 三处 `deleteRecursively()`**——违反 AGENTS §2.8（真身事故：58ms 内掏空真实 HOME）。同仓 `WorktreeSandbox.deleteArtifactsSafely()`（NOFOLLOW walkFileTree）是正确范式。插件目录放软链→用户点重装/卸载即触发。**已亲自核实**。
- **P1-6 hook 注入池 check-then-act**：`ControlPlaneHookRoutes.kt:275-278` 先拷贝、释放锁、再 clear；feed 侧 add（:304-311）在两段之间插入的消息拿到 202 后被 clear 抹掉——"发送侧正常、接收侧什么都没有"的并发版。**已亲自核实**。
- P1-1 port-invoke 运行期 manifest 端口白名单没执行（spec 要求 REJECT_FAIL_CLOSED，validate() 不查 manifest.ports、invoke() 不校验调用方声明）——构建期门禁与运行期空档，等只读生产端口挂上即从无害变真漏。
- P1-2 port-invoke 超时只在 handler 返回后算（同步 handler 无中断）、callId 取消存在 remove/putIfAbsent 竞态、幂等只在途。
- P1-3 受控写端口从请求 args 读 pluginId 当 scope 索引（可借用他人 scope）——当前仅测试装配，潜伏。
- P1-5 四处台账无界增长（pluginEventCursors/hookCardCursors/hookInjectPool 键/ChannelOrchestrator locks+handled），长跑宿主线性涨内存。
- P2：注册端口冲突 TOCTOU、非流式响应无上限、BotGrants 锁内 notifyChanged、P2 记账被吞、鉴权出口码不一致。

### 自动化底座（agent-189）
- P1-1 timezone 是死数据：保存按用户时区算 nextRunAt，runner 重算用系统时区（:49/:79/:87），差 12 小时；测试全设同一时区没暴露。
- P1-2 写盘失败后内存状态不回滚（先 state= 后 persist，异常时 UI 报失败但列表出现任务，重启即丢）。
- P1-3 UI 保存无在途保护，快速双击生成两条不同 id 任务；失败回调仍无条件关表单丢内容。
- P1-4 "立即运行一次"无 in-flight/幂等，可并发派两个 bot 任务（真实 CLI 副作用/成本）。
- P1-5 autoFire 打开后失败无退避每拍重试（当前默认关，潜伏）；tick 内部用真实时钟而非注入 now。
- P1-6 文件持久化缺父目录 fsync（原子但非持久）；P1-7 convId 不校验会话存在、read-fail 后"重试"永远无效（缓存异常）。

### 大换血悬空断链（agent-190）
- **P1-1 写档位开关空转**（已亲自核实）：`strings.xml:758-761` 仍承诺"bot 改编制要不要问你"，两颗按钮还在画；但写路径 RosterTools/RosterWritePort/ControlPlaneToolRoutes 已在批5删除，`tier()` 唯一生产调用是 UI 读回显示（DesktopRosterWriteSection:23）——"直接执行"不控制任何行为。
- P1-2 员工档案整条链无 UI 消费者，守卫却把死链当 live 钉住（employeeProfileLedger/saveEmployeeProfile/EmployeeEditInput 全仓生产调用 0；AgentResidueDomainRemovedGuardTest:72-74 断言这些符号存在=live）——守卫能区分"删没删"、区分不了"通没通"。
- P1-3 原型仍画已删的团队折叠药丸：`relay.html:2083-2093` fixture 还有 `entityType:'team'`/teamMembers，`:2874-2878` 无条件画"团队 N"药丸；CSS .tag.team 仍在。带 reason 重投影的基线掩盖了这层残留。**已亲自核实**。
- P1-4 悬空 KDoc 把已删类型写成当前事实（DriverModelFlags 的 TeamExecution*、HostDirectoryStore 的 TeamExecutionStore、RosterWriteTier 的"agent 写编制授权"、DriverAuthUi 的工位端口、RelayController:1812 的 `agent:<self>:assistant` 三段形态、ACCEPTANCE:1251 的 CognitiveFlow）——staleCommentRefGate 只抓 X.kt:NN，裸符号名放行。
- P1-5 UI 英文硬编码 fallback 仍显示 "Agent"：WorkspaceGroupCreateDialog:485 `?: "Agent"`、SenderIdentity:251/299/441；CJK 门禁只管中文、parity 够不着英文。
- P1-6 Rust 控制面 `crates/control-plane/src/lib.rs:142-144` ROUTES 仍列三条已删 `/v1/bot/tools*`；TeamToolRemovedGuardTest 不扫 crates，断言绿。

### 量具健康（agent-192）
- P1-1 重投影证据失真：`e416f453` commit 声称"0 added"，实测 +9 键（automation 两屏被借 team-folder 那次重投影吸收，没在理由里说）——新键是新覆盖非放宽，但按 commit message 复核会得错误结论。其余三次重投影逐键诚实。
- P1-2 UnusedImportsGateGuardTest 只查工具源码里有没有那几个字符串（文本钉），不剥注释、无注入未用 import 要求判红的行为探针、无扫描数下限。
- P1-3 固定文件清单守卫覆盖缺口（TeamFolderRemovedUiGuardTest 15 文件、CliDriverCoverageGuardTest 4 文件）——当前无残留，新文件长出符号抓不到。
- P1-4 两处判据落在编解码半路：ExternalAgentChatGuardTest 直接 Envelope→handleOnInbound 不过 decodeTcp；AgentInvokeBuilderGuardTest ACTION 合法帧无线级证据。

## 4. 已覆盖非问题（逐项核实，不重复投入）
- bot 身份跨层一致（main 亲自核实）：AGENT_SENDER_PREFIX=`bot:`、MAX_AGENT_ID=64-4-36-1=23、MAX_HOST_ID 校验在、ConvId 会话键 `bot:`、生产 `agent:` 硬编码仅 1 处历史 crash 注释。
- 控制面鉴权与有界读与 SECURITY.md 一致（回环放行是明文设计、8MiB 有界读全覆盖、超限 413、高危写端口三重拒绝、共享状态线程安全）。
- 自动化 fail-closed 属实（autoFireEnabled 生产 0 处 true、tick 生产 0 调用、UI 唯一触发口、三道注册/在线/白名单门）。
- cron 解析、存储损坏 fail-closed、权限原子写 happy path、生命周期无泄漏、commonMain 端口投影、九分支结果映射——均核实属实。
- 量具 self-test 全部真注入真判红（12 gate 实跑）；测试替身 CAS 原子、用 CompletableDeferred 而非固定 delay；env 扫描 A/B 类 0；新守卫多数有正例/非空下限。
- strings 删键后无 Kotlin 引用（中英键集 1811 逐键相等）；老 settings.json 的删字段 ignoreUnknownKeys 覆盖；team 协议字段未知键容忍；旧 agent: 数据走未知成员不崩；MCP/路由删除无残留调用。

## 5. 建议优先级（待用户裁决，本轮只报不改）
1. **P0-1 自动化静默丢失**——本仓最贵缺陷形态，且是用户可见的"成功假象"；补桥结论对拍测试后修派单口。
2. **P0-2 + P0-1(量具)** screen-diff 覆盖率下限 + kotlinFiles 空转——"门禁绿但没测到"的结构性病，正是本仓反复栽的坑。
3. **P1-4 deleteRecursively**——有真实破坏性（掏空 HOME），改动小（换 NOFOLLOW 遍历，仓内已有范式）。
4. **P1-6 hook 竞态 + P1-1 port 白名单 + P1-1 写档位空转**——一处锁合并 / 运行期校验 / 撤掉空转开关。
5. 其余 P1 按域分批，基线红（luciola dylib/AgyAuthProbe/LuciolaNativeDirResolution/dupFrame 0 图）如实保留不掩盖。

## 6. 诚实边界
全程静态只读；未跑真机、未改任何文件；工作树未跟踪的 `design/BOT-BASE-AND-MCP-PLUGIN-ARCHITECTURE.md`（另一工作线）未纳入 review。所有"已亲自核实"项由主 agent 逐行读码确认，其余由四路 subagent 给 file:line + 消费方证据。
