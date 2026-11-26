# 批3·core P1 全量修复证据

> 依据：`design/runtime-evidence/IM-DEEP-REVIEW-2026-11-24B.md` §2 core（agent-160，0 P0 / 6 P1）。
> 工作树：`refactor/ra-orch` @ `27261463`（与 main 同步；批1/2 的 6 个 P0 已修）。未新建 worktree、未合并 main。
> 纪律：**先补能区分对错的测试（当前 bug 下红）→ 修 → 绿 → 回退到旧行为再验红**。只动这 6 条 + 测试 + 证据。

## 0. 基线与验证环境（诚实标注）

- 修改前跑 `./gradlew :core:jvmTest :agent-contract:test :agentNode:test --max-workers=1`（无 `--continue`）：
  `:core:jvmTest` **1130 tests / 10 failed**，全部是
  `DeviceTrustPolicyStoreTest`（4）+ `SecretlessPairingAdmissionTest`（6）的
  `UnsatisfiedLinkError: Unable to load library 'luciola_uniffi'` → `NoClassDefFoundError`。
  与本次 6 条无关；根因是本 worktree 的约定兄弟目录 `../RustBuild/cargo-target/release` 没有原生库。
- 按 `core/build.gradle.kts` 已经支持的显式入口补环境：
  `-PluciolaNativeDir=desktopApp/resources/common/native`（仓内自带、arm64、与 bindings 同版）。
  这两类用例**真跑且全绿**（4 + 6 = 10 条，0 failures / 0 skipped），不是跳过、不是放宽断言。
  下面所有全量读数都带这个参数；不带它时这 10 条仍是环境红，不是代码红。
- 门禁基线（修复后复跑）：`BUILD SUCCESSFUL`，77 actionable tasks（48 executed / 29 up-to-date）。
  `orchestratorCutoverGate` 按设计输出 **SKIP**（守卫对象已消失，需人签字退役/改指向）—— 这不是通过，
  也与本次 6 条无关，未改它。
- 八模块全量串行首次跑出 5 条红，其中 **2 条是本次改动引起的判据失配，已修正**（见 §3），
  另 **3 条在干净 HEAD 上同样红**（`git stash -u` 回退全部改动后逐条复跑确认）：
  `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（本机装了 agy，探测结果
  `AUTHENTICATED` 而非 `UNKNOWN`）、`OfflinePatchBundleTest.thePatchTravelsOverTheP2pFileChannelAndLandsByteForByte`
  （等 30s 未发生传完事件）、`LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （源码守卫对被删片段仍判绿）。三条都与本批 6 条无关，未改它们。

## 1. 新增判据与红→绿→红读数

新增 5 个测试文件、17 条用例：

| 文件 | 覆盖 |
|---|---|
| `core/src/commonTest/.../BotSenderIdNormalizationTest.kt` | P1-1 ① ② / P1-2（5 条） |
| `agentNode/src/test/.../plugins/PluginSenderIdentityDedupTest.kt` | P1-1 注册侧 ① ② ③（4 条） |
| `core/src/commonTest/.../AgentInvokeBuilderGuardTest.kt` | P1-3（3 条） |
| `core/src/commonTest/.../GroupTextTopicBudgetTest.kt` | P1-4（3 条） |
| `core/src/jvmTest/.../CoreP1SourceGuardTest.kt` | P1-5 / P1-6（2 条，源码级） |

**首次运行（修复前）**：core 新测试 13 条中 **10 failed**（另外 3 条是「合法形状仍可用」的对照，恒绿且
必须恒绿）；agentNode 新测试 **4 条全 failed**。没有一条因为编译不过而"假红"——编译通过、断言真实失败。

**修复后**：17 条全绿；`:core:jvmTest --tests "com.kapp.tenon.core.protocol.*"` 全绿；
`:agentNode:test --tests "...PluginSenderIdentityDedupTest"` 全绿。

**反向验证（逐条回退生产代码、跑对应测试、恢复）**：

| 回退项 | 变红的测试 | 读数 |
|---|---|---|
| `slugForSenderId` 去掉内部 lowercase | `caseVariantsCollapseToOneSlug` / `theSenderSlugAndTheMemberSlugFollowTheSameCaseRule` | 2 failed |
| 注册去重改回 `slugForSenderId(原文)` | `registrationDedupCallsTheSameNormalizerAsTheFrameBuilder` | 1 failed |
| `of()` 去掉 host 冒号 + 长度 require | `aHostContainingAColon...` / `anOverlongHost...` | 2 failed |
| `agentInvokePayload` 去掉构造期互斥 | `aTaskCannotCarryActionOnlyFields` / `anActionCannotCarryTheTaskPrompt` | 2 failed |
| `groupTextPayload` 去掉 topic 截断 | `anOverlongTopicIsClampedToTheReceiverBudget` | 1 failed |
| 生产端四态改回字面量 | `agentStateValuesLiveInOnePublicDomainUsedByBothEnds` | 1 failed |
| KDoc 改回 UTF-8 字节理由 | `botSenderIdDocStatesTheActualReasonNotAnImaginedByteBudget` | 1 failed |

7 项全部在回退后变红，恢复后与回退前逐字一致（脚本临时换文件、跑完移回，未在仓库留下备份文件）。

**修订既有测试的两处判据锚（不是放宽断言）**：

- `app/src/jvmTest/.../EntitySpecParityGuardTest.messageAgentStateDomainMatchesSpec` 原来从
  `CodecMsg.kt` 的私有 `setOf` 字面量取四态；取值域提升为公共 `GroupAgentStates` 后，
  锚点迁到四个 `const val`，断言仍是「与 entity-spec.json 逐项相等」。
- `agentNode/src/test/.../PluginRegistrationTest.agentIdThatCannotBeSlugifiedIsRejected` 的旧输入
  `"纯中文名字没有ASCII"` **其实含 ASCII 字母**，在 lowercase 归一化修好后是合法 slug `ascii`；
  改成真正全非 ASCII 的 `"纯中文名字没有字母"`，断言（必须 400 拒绝）一字未动。

---

## 2. 逐条根因 / 判据 / 反向读数 / 诚实边界

### P1-1 双归一化函数致身份合并 / 误拒（最强）

- **根因**：`BotSenderId.of()` 先 `lowercase()` 再 `slugForSenderId`，而 `slugForSenderId` 自身遍历原文、
  `AgentMemberName.slug` 遍历 `s.lowercase()`；注册侧 `PluginManifest.validate` 又直接调
  `slugForSenderId(原文)`。三条路径两种规则：①`Dsh` → 注册 slug `sh`、`dsh` → `dsh`，判重放行，
  但 `of()` 两者都产出 `bot:<host>:dsh`，线上合成一个人；②`DSH` → 注册 slug 为空被
  `validateAgentId` 误拒，而 `of()` 产出合法 `dsh`；③混合大小写长名的注册 slug 短于发帧 slug，
  台账 agentKey 与线上字段漂移，表现为"授权明明在却点了没反应"。
- **修法**：`slugForSenderId` 内部 lowercase（兑现 KDoc 声称的「与 `AgentMemberName.slug` 同一套规则」）；
  新增 `BotSenderId.senderSlug()` 作为 `agentId → senderId 名字字段`的**唯一**归一化入口
  （lowercase → ASCII slug → 按 `MAX_AGENT_ID` 截断），`of()` 与注册去重都调它。
  `validateAgentId` 仍用未截断的 `slugForSenderId` 做空/超预算拒绝，保留既有
  `agentIdSlugLongerThanBudgetIsRejected` 判据（既有测试不回退）。
- **判据**：大小写变体判重、`DSH` 不再误拒、`of()` 合成同一身份的那一对在注册侧必须被拒；
  另加源码守卫钉住「注册去重不得再直接调 `slugForSenderId`」。
- **反向读数**：见上表前两行（2 + 1 failed）。
- **诚实边界**：本修复只保证**同一工作树内**注册侧与发帧侧同源；已注册进台账的历史 agentKey
  不会被自动迁移（历史数据不改写，与 bot 前缀硬切同一纪律）。跨版本共存时仍要求两端同版本。

### P1-2 `of()` 只约束 agentId 不约束 hostNodeId

- **根因**：`of()` 只 `require(host.isNotEmpty())`。host 超长时完整 senderId 超过
  `Limits.ID = 64`，接收侧 `isStr` 整帧拒收而发送侧无错误；host 含冒号时 `parse()` 用
  `substringBefore(':')` 切，`bot:host:evil:dsh` 被读成另一台机器的身份。
- **修法**：`of()` 入口新增 `MAX_HOST_ID = Limits.ID - 4 - 1 - MAX_AGENT_ID = 36`（UUID 长度），
  禁冒号 + 超预算 `require`，fail-closed 拒绝，不静默截断 host（host 是身份的一部分，
  截断会制造第二个"看起来合法"的身份）。
- **判据**：`of("host:evil", "dsh")` 与 `of("h".repeat(80), "dsh")` 必须抛；36 字符 host 仍可用。
- **反向读数**：2 failed（见上表第三行）。
- **诚实边界**：36 是"UUID + 23 字符 agentId"的预算推导；若将来 nodeId 形态改变，
  必须同时重算 `MAX_HOST_ID` / `MAX_AGENT_ID`，不能只放宽其中一处。

### P1-3 `agentInvokePayload` 无构造期互斥

- **根因**：`validateInvoke` 对 `op=task` 禁 action 字段、`op=action` 禁 `prompt`，但构造器照拼不误，
  能产出"每个接收端都拒收"的帧；对照 `CodecChannel.channelPayload` 与
  `CodecMsg.groupTextPayload` 都有构造期 `require`。
- **修法**：builder 改块体，加 `require(op in InvokeOps.ALL)` 与按 op 的互斥 `require`，
  判据文字与 `validateInvoke` 同源；合法两态的既有用例（`AgentInvokeCodecTest`、`payloadBuildersProduceParsableJson`）保持绿。
- **判据**：task 带 action 字段 / action 带 prompt 必须当场抛；两种合法形状仍产出过入站校验的帧。
- **反向读数**：2 failed（见上表第四行）。
- **诚实边界**：只守这一条构造路径。手写 `JsonObject` 绕过 builder 的调用方仍可由接收侧拒绝；
  本轮未改 `validateInvoke` 的取值域。

### P1-4 `groupTextPayload` topic 发送侧预算（latent）

- **根因**：构造侧只 `takeIf { isNotBlank && !startsWith("#") }`，接收侧按
  `Limits.AGENT_CHANNEL_TAG = 32` 拒超长；当前无生产调用方传 topic，但 `topicWireGate` 把它当扩展点。
- **修法**：在同一个 `takeIf` 之后追加 `?.take(Limits.AGENT_CHANNEL_TAG)`，与接收侧**同一份常量**
  （两端都按 Kotlin `String.length` 即 UTF-16 码元计），保留 gate 锚定的 `topic?.takeIf { ... startsWith("#") }`
  原文，未改协议键、未改白名单、未改优先级。
- **判据**：33+ 字符 topic 收敛到 32 且过入站校验；32 边界原样保留；`#` 前缀仍整键省略。
- **反向读数**：1 failed（见上表第五行）。
- **诚实边界**：选择**截断**而非拒绝，与 `NodeOutbound.clampGroupText` 同一取向；代价是超长 topic
  的尾部语义丢失。若产品要求"主题不可被截"，应改协议取值域并走两端同版本发布，不在本批内决定。

### P1-5 agentState 四态生产端/校验端各写一份

- **根因**：`CodecMsg` 的 `GROUP_AGENT_STATES` 是私有字面量，`AssistantQuestNotice.toProtocolAgentState()`
  另写 `blocked`/`completed`/`failed` 三份字面量（只有 active 复用常量）。`const val` 编译期内联，
  运行期看不出两处是否同源；取值域漂移不会被编译期发现。
- **修法**：提升 `core` 公共 `object GroupAgentStates`（四个 `const val` + `ALL`），
  校验端与生产端共引用；`QUEST_AGENT_STATE_ACTIVE` 改引用 `GroupAgentStates.ACCEPT`。
  `entity-spec.json` 的 Kotlin 投影锚点从旧私有 `setOf` 迁到公共常量（`mode=matches`），
  `entitySpecSelfTest` 的注入从"少一态"改为"改一态"，**没有删用例、没有放宽判据**。
- **判据**：源码守卫钉住四态只定义一次、两端都引用；`entitySpecParityGate` 仍逐项对拍四态。
- **反向读数**：1 failed（见上表第六行）；门禁注入 `Kotlin agentState 改一态判红` 实测输出
  `spec=['accept','blocked','completed','failed'] kotlin=['accept','blocked','completed','done']` → 红。
- **诚实边界**：`toAgentCardState()` 的 `working/...` 四态是**另一套**（端侧卡片展示态），
  不在本条取值域内，未动；Rust/TS 三栈投影未改（它们对拍的是 TaskCard 状态，不是 agentState）。

### P1-6 BotSenderId KDoc 理由写错

- **根因**：KDoc 声称长度预算按 UTF-8 字节推导，实际 `CodecWire.strOrNull` 用 `s.length`（UTF-16 码元）。
  错误理由会让后来的人按错误方向放宽归一化。
- **修法**：KDoc 改成真实理由：归一化成 ASCII 是为了①消掉 `parse` 的冒号歧义、②与
  `AgentMemberName.slug` 同一规则，并明确 `Limits.ID` 按 UTF-16 码元计；
  同步修正 `BotSenderIdShapeTest` 的同源误导性注释（测试本体未改，仍按 UTF-8 字节做更保守自检）。
- **判据**：源码守卫禁 KDoc 再出现错误的字节理由，并要求写明码元/冒号/`AgentMemberName.slug`。
- **反向读数**：1 failed（见上表第七行）。
- **诚实边界**：纯文档修复，不影响任何运行时判据；`BotSenderIdShapeTest` 的断言保持原样。

---

## 3. 验证命令与读数汇总

- `./gradlew :core:jvmTest --tests "com.kapp.tenon.core.protocol.*" :agentNode:test --tests "...PluginSenderIdentityDedupTest" --max-workers=1`
  → `BUILD SUCCESSFUL`；17 条新增用例全绿，既有 protocol 用例全绿。
- 门禁全集（35 个任务，`--continue`）：`BUILD SUCCESSFUL`；其中
  `topicWireGate` = `OK — topic 在白名单、校验禁 #、两端对拍测试齐备`，
  `topicWireGateSelfTest` 8 项全 ok，`entitySpecParityGate` = `OK — 三栈实体字段/取值域逐项一致`，
  `entitySpecSelfTest` 7 项全 ok（含迁移后的 agentState 注入）。
- `python3 tools/unused-imports.py --check` → OK；`python3 tools/check-design-palette.py --css-vars` → OK。
- 八模块全量串行（`:core:jvmTest :app:jvmTest :cli:test :agent-contract:test :composeApp:jvmTest
  :composeApp:testAndroidHostTest :agentNode:test :desktopApp:test --continue --max-workers=1`，带原生库参数）：
  见 §4「提交后自检」追加的最终读数。

## 4. 全量读数与提交后自检

八模块全量串行（带原生库参数）复跑读数：

| 模块任务 | tests | failures | skipped |
|---|---:|---:|---:|
| `:core:jvmTest` | 1143 | 0 | 0 |
| `:app:jvmTest` | 1330 | 0 | 0 |
| `:cli:test` | 6 | 0 | 0 |
| `:agent-contract:test` | 30 | 0 | 0 |
| `:composeApp:jvmTest` | 816 | 0 | 0 |
| `:composeApp:testAndroidHostTest` | 412 | 0 | 0 |
| `:agentNode:test` | 718 | 1 | 1 |
| `:desktopApp:test` | 194 | 1 | 0 |

合计 4649 条。唯一 2 条红是 §0 里钉住的干净 HEAD 基线红（`AgyAuthProbeTest` 的环境探测、
`LuciolaNativeDirResolutionTest` 的源码守卫脆弱性），未改；`OfflinePatchBundleTest` 的首轮 30s
超时在复跑中自行转绿（低频轮换型脆弱用例，本批未碰它）。本批新增 17 条与受影响的既有判据全绿。

推送前四条自检（本批提交完成后执行）：

1. **增量身份扫描**：`git diff origin/main..HEAD` 命中一堆形如 `UNAUTHORIZED` 的常量名，
   按 §7.0 属噪声过滤器、逐条过目；限定本批提交后无 `/Users/` `/Volumes/` 私路径、
   无家网段 / IPv6 GUA。剩下的 `[A-Z0-9]{12}` 是合成测试 UUID `1111…1111`
   与证据文字里的 `AUTHENTICATED`，均非真机身份。
2. **提交邮箱**：`kexuejin <168250+kexuejin@users.noreply.github.com>`（noreply ✓）。
3. **被忽略却已入库**：`git ls-files | git check-ignore` 无输出（0 条 ✓）。
4. **依赖可解析性**：`settings.gradle.kts` / `gradle/libs.versions.toml` 中
   `mavenLocal|SNAPSHOT` 无命中（不绑定本机私有仓 ✓）。

未推送（本批只提交）；门禁与测试结论不依赖本机私有产物，唯一环境参数是仓内自带的
原生库目录，已在 §0 标明。
