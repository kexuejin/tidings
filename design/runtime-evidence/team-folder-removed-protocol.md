# team folder 退场：批 1 · core 协议层（逐字段核实 + 反向验证）

> 裁决：用户明确「没用、全清」，并选定「全清，连协议字段（最彻底）」；接受两端同版本发布口径。
> 本文只覆盖 **core 协议层 + core 测试 + 本证据**。`app` / `composeApp` / `agentNode` 等属批 2/3，
> 本批没有改动它们（工作树 `refactor/ra-orch`，HEAD `d2ea5b82`，与 `main` 同步，未新建 worktree、未合并 main）。

## 1. 三个关键核实题（先答后动手）

### 题 1：team 专属字段除清单外还有别的消费者吗？

逐字段用 `git grep -n -w`（全仓生产 + 测试，排除其它 worktree）核实。**结论**：core 以外确实有大量
team 消费方（`app` 领域层、`composeApp` UI、`agentNode` 插件清单、`androidApp` 预览、
`desktop-native/ui`、`scripts/e2e`、历史设计文档），它们**全部是 team 概念本身**，按分工归批 2/3。
本批只处理 core 的消费者；跨模块因此处于「批 1 之后、批 2/3 之前」的不可编译中间态，
这是 §7.2 允许的切分，**不是本批的回归**。

只有两个字段需要特别判定：

- `name`：`VirtualAgentMember.name` 同时是 bot 席位的 `@` token（`GroupMeta.mentionedVirtualAgent`
  与 `seatsMatchingToken` 都用它），**保留**。
- `Limits.TEAM`：`CodecProfile.validateProfile` 仍用它校验**节点资料里的 `profile.team` 文本**，
  这是与团队席位无关的上游资料字段，**保留**（并在常量上加注说明，防后人误删）。
  `TEAM_ROLE` / `TEAM_MEMBERS_MAX` / `GROUP_MAX_TEAM_MEMBERS_TOTAL` 的消费者全是 team 名册/
  team 声明校验，随本批删除。

### 题 2：`EntityTypes.SINGLE` 还需要吗？

`entityType` 字段整体删除后，`SINGLE` / `TEAM` / `ALL` / `normalized` 在 core 内 0 消费者
（core 测试中的对拍用例同步删除）。agentNode 的 `PluginManifest.TYPE_SINGLE/TYPE_TEAM` 是
批 2/3 的跨模块消费者。按题目给的判据「字段整体删 ⇒ SINGLE/normalized 也删」，
**整个 `EntityTypes.kt` 删除**。

### 题 3：`TeamMemberInfo` 被非 team 代码引用吗？

core 内没有。`TeamMention.kt`、`TeamRosterValidation.kt` 是完全 team 专用的 core 文件，
其全部消费者（含 `TeamMemberDraft` / `TeamRosterIssue` 等）都在 app/composeApp 的 team 界面与写路径，
随文件一起删除。core 内唯一需要抢救的是 `TeamMention.kt` 里的 `seatsMatchingToken`：
它是 **bot @ 解析**的入口（`GroupMeta.mentionedVirtualAgent` 直接调用），判据与 team 无关，
已原样搬进 `GroupMeta.kt`（函数名、大小写归一、`name || agentId` 匹配一字未改）。

## 2. 逐字段删除清单

| 位置 | 删除内容 | 消费者核实 | 处置 |
|---|---|---|---|
| `GroupMeta.kt` `VirtualAgentMember` | `entityType: String`（默认 `"single"`） | core 内仅 `declarationFor`、`isTeam`、`CodecGroup` 编解码；跨模块全为 team | 删除 |
| 同上 | `teamMembers: List<TeamMemberInfo>` | core 内 `isTeam` / `CodecGroup` 校验+解码；跨模块全为 team 名册 | 删除 |
| 同上 | `teamId: String?` / `teamName: String?` | core 内仅 `CodecGroup` 校验+解码；跨模块为 team 档案投影 | 删除 |
| `GroupMeta.kt` | `data class TeamMemberInfo` | 见题 3 | 删除 |
| `GroupMeta.kt` | `val VirtualAgentMember.isTeam` | core 内只被 `TeamMention.kt` 用；跨模块全为 team 投影/UI | 删除 |
| `CodecGroup.kt` | `teamMembers` 形状校验、`teamMembersTotal`、`GROUP_MAX_TEAM_MEMBERS_TOTAL` 上限 | 只服务于已删字段 | 删除 |
| `CodecGroup.kt` | `teamSeatKeys` 去重（同 `(host,agentId)` 至多一条团队） | 只服务于已删字段 | 删除 |
| `CodecGroup.kt` | `entityType` / `teamId` / `teamName` 的形状校验与手写解码、`TeamMemberInfo` 解码 | 只服务于已删字段 | 删除 |
| `Limits.kt` | `TEAM_ROLE` / `TEAM_MEMBERS_MAX` / `GROUP_MAX_TEAM_MEMBERS_TOTAL` | 全为 team 名册/声明预算 | 删除 |
| `Limits.kt` | `TEAM` | **`CodecProfile` 仍在用** | **保留**（加注） |
| `EntityTypes.kt` | 整个文件（`SINGLE`/`TEAM`/`ALL`/`normalized`） | 见题 2 | 删除 |
| `TeamMention.kt` | 整个文件（team 组员/团队名/@ 解析）；`seatsMatchingToken` 搬入 `GroupMeta.kt` | 见题 3 | 删除+搬运 |
| `TeamRosterValidation.kt` | 整个文件（team 名册编辑期 DTO 与校验） | 全为 team 名册编辑 | 删除 |
| `GroupMerge.kt` | team 字样（KDoc/注释） | 注释 | 清除字样 |
| `GroupMerge.kt` | `memberMayRedeclareSelf` 分支 | **不是 team 专属**：普通成员的 bot 席位/工作区自声明主权走它，删了会让工作区授权被对端整帧拒收 | **保留**（见 §5） |

测试同步：删除 3 个纯 team 测试文件（`TeamMentionTest` 8 例、`TeamNameMentionTest` 12 例、
`TeamRosterValidationTest` 15 例）；改写 5 个测试文件里依赖 team 字段的用例；core 测试数
`1143 → 1101`（-42，与删除/改写的用例数逐一对账）。**没有回退任何既有断言**：被删的是
「断言 team 存在」的用例，bot 身份/工作区/员工档案/帧预算/合并主权的断言全部保留。

## 3. 为什么工作区字段一个都没删

`VirtualAgentMember` 保留：`agentId` / `hostNodeId` / `name` / `allowedWorkspaces` /
`defaultWsId` / `employeeId` / `employeeName`。理由逐条：

- `agentId` + `hostNodeId` 是 bot 席位身份二元组，`GroupMeta.isVirtualAgent` / `hostNodeOf` 用它；
- `name` 是本群 `@` token，`mentionedVirtualAgent` / `seatsMatchingToken` 用它（题 1）；
- `allowedWorkspaces` / `defaultWsId` 是**机主授予本群的目录白名单与默认项**，路径不出宿主；
  工作区授权写路径（`handleAddGroupAgent` 等）依赖它们，删除等于让 bot 在错误目录跑命令；
- `employeeId` / `employeeName` 是员工档案引用与名字快照，与 team 无关。

`CodecGroup.validateGroup` 对这些保留字段的校验（`agentId` / `hostNodeId` / `name` /
`allowedWorkspaces` / `defaultWsId` / `employeeId` / `employeeName`）**逐条原样保留**。
`GROUP_MAX_VIRTUAL_AGENTS` 也保留（它管 bot 席位条数，与 team 无关）。

## 4. 「未知键忽略、非整帧拒收」口径的证明

`CodecGroup.validateGroup` 的核心纪律**没有被改写成严格白名单**：

1. 文件头与函数 KDoc 明写「没有字段白名单，多一个键不会整帧丢弃」；
2. `virtualAgents` 段的三条「不加严」注释保留并改成新口径：team 键就是未知键，
   连 `entityType` 是不是字符串都不再看；
3. **正向钉**：`CodecGroupVirtualAgentsValidationTest.aLegacyTeamDeclarationIsIgnoredNotRejected`
   手写一条旧端 info 帧（`entityType:"team"` + `teamMembers` + `teamId` + `teamName`），
   断言 `validateGroup == true` 且 `decodeGroupInfo` 能取回席位与 `defaultWsId`；
4. **加强钉**：`malformedLegacyTeamKeysAreIgnoredToo` 把四个旧键分别写成数字/字符串/布尔/对象，
   断言仍放行 —— 这是「未知键忽略」与「严格白名单」的分水岭；
5. `GroupInfoVirtualAgentsRoundTripTest.anOldShapeDeclarationStillDecodesWithoutTheRemovedKeys`
   在编码产物上手工加回 `role`/`wsId`/team 键，断言仍能解码；
6. **反向验证（做过了）**：临时在 `validateGroup` 插入 `if (a.containsKey("entityType")) return false`
   后，第 3/4 条两条测试立刻变红（`14 tests completed, 2 failed`）；删除临时代码后恢复全绿。
   证明这两条测试确实在测「不拒收」，不是假绿。

> 这与「把白名单改严以硬切旧端」是**两件事**：后者会拒收一切带未知键的帧（包括未来新增键），
> 本批明确不做。两端同版本发布的代价如实写在 §6。

## 5. 一个如实保留：`GroupMerge` 的自声明主权分支

清单里提到「`GroupMerge.kt:190` 的 team 相关合并分支」。逐个核实后，**该分支本体不是 team 专属**：
`memberMayRedeclareSelf` 允许普通成员改写 `hostNodeId == 自己` 的那条声明；注释明确记载
工作区授权（`handleAddGroupAgent` / `handleRemoveGroupAgent`）由普通成员保存时走的正是这条路。
删掉它 ⇒ bot 工作区授权被每个对端以 `member-may-only-invite` 整帧拒收（发送侧显示已保存、
接收侧什么都没有，AGENTS §3 那类静默丢失）。因此**只清掉注释里的 team 字样，分支原样保留**，
并在注释里写明「不是 team 专属，删掉会让 bot 工作区授权失效」。这是按硬约束「若某字段删了会让
bot 席位/工作区失效，如实报 blocker 不硬删」做的判定，不是漏删。
`GroupMergeSelfDeclarationTest` 的 14 条用例（主权增/删/改、foreign 动不得、顺序不敏感、
rev 与角色矩阵不绕过）全部保留，其中「MemberMayTurnItsOwnSeatIntoATeam」改为
「MemberMayChangeItsOwnSeatWorkspace」—— 断言对象换成工作区，覆盖不降反升。

## 6. 两端同版本口径

`group` 帧没有字段白名单（`CodecGroup` 的既有裁决），所以本批删字段后的实际行为是：

- **新端收到旧端帧**（带 `entityType` / `teamMembers` / `teamId` / `teamName`）：整帧照收，
  team 键按未知键忽略，bot 席位与工作区照常落库（§4 的正向/加强钉）；
- **旧端收到新端帧**：新端不再产出 team 键，字段比旧端期望的少，旧端仍按可选字段处理；
- 但 `GroupMerge` 的合并语义与席位声明的可信集合变了，所以**仍按两端同版本发布**，
  不宣称单端可灰度。这与本仓「加可选键 = 两端必须同版本」是同一条纪律的反向应用。

## 7. 验证读数（不造假绿）

**执行**：`./gradlew ... --max-workers=1`，工作树 `refactor/ra-orch`。

| 项 | 基线（改前） | 改后 | 说明 |
|---|---|---|---|
| `:core:jvmTest` | 1143 tests / 10 failed / 34 skipped | 1101 tests / 10 failed / 34 skipped | 同一组 10 条 native 失败，见下 |
| `:entitySpecParityGate` | 绿 | 绿 | 三栈实体字段/取值域逐项一致 |
| `:entitySpecSelfTest` | 绿 | 绿 | 10 条注入逐条报红 |
| `:cjkLiteralGate` | 51 = 基线 51 | 51 = 基线 51 | 无新增硬编码中文 |
| `:constructionTraceGate` | 0 命中 | 0 命中 | 注释无日期/IP/私人路径/模型名 |
| `:staleCommentRefGate` | 0 broken | 0 broken | 无腐坏的行号引用 |
| `:commonJvmApiGate` | 绿 | 绿 | 697 个 common 文件，0 处 JVM 专有 API |
| `python3 tools/unused-imports.py --check` | OK | OK | 无未使用 import |
| 反向钉临时注入 | — | 2 条红 → 恢复后绿 | 见 §4-6 |

**基线红（如实标注，非本批引入）**：10 条失败全部来自缺失 luciola 原生库，
`UnsatisfiedLinkError` / `NoClassDefFoundError`（`NativeLibrary.java` 初始化失败）：
`DeviceTrustPolicyStoreTest` 4 条（`switchingPersistsAcrossInstances` /
`garbageAlreadyOnDiskFallsBackToVerify` / `defaultsToVerifyWhenNothingWasEverSaved` /
`unknownValueIsRejectedInsteadOfSilentlyNormalized`）、
`SecretlessPairingAdmissionTest` 6 条（`whitelistRefusesAndDoesNotEvenOpenTheWindow` /
`defaultPolicyAsksTheHumanAndNeverTrustsSilently` / `alreadyTrustedPeerSkipsTheWholeFlow` /
`autoTrustsOnlyPrivateAddresses` / `approvalMakesTheNextRetrySucceed` /
`rejectionDropsTheRequestWithoutTrusting`）。Gradle 配置期也打印
`:core luciola 原生库未找到 —— 依赖真引擎的用例将被跳过（不是失败）`。
补齐方式：`TENON_LUCIOLA_NATIVE=<cargo-target/release 或 debug>`；本批不改校验、不拿未校验
dylib 补绿。

另有一次全量跑出现 `LinkK1Test.thePhoneOpensALinkAndTheHostDownlinksTextOverIt` 超时
（观测预算类偶发）；该用例单独重跑绿、第二次全量跑未再出现，故未计入持续失败
（第二次全量跑仍是上表的 10 条 native 基线红）。

**悬空引用核实**：`git grep` 全 core 后，team 符号仅剩 §4 反向钉的 JSON fixture 与说明性注释
（9 处），无代码引用；生产侧 0 处。跨模块残留（app/composeApp/agentNode/androidApp/desktop-native/
脚本/文档）按分工由批 2/3 清理，本批未触碰。
