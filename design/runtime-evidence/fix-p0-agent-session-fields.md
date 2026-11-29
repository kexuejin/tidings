# P0-2 修复证据：`agent-session` 的 `gitBranch` / `segmentId` 全链路断在发送侧

> 日期：2026-11-24。基线：`refactor/ra-orch` @ `9e5d9a5d`（与 `main` 同步，未合 main、未新建 worktree）。
> 任务来源：`design/runtime-evidence/CORE-CODE-REVIEW-2026-11-24.md` §1 P0-2。
> 范围：只修这一条断链；未动 bot 桥 / chain 路由 / 编排残留 / 判据层 Rust。

## 1. 结论

发送链已打通：两个键从控制面请求体（或移动端域层入口）→ codec payload → 投递层 → 线上帧，
接收侧 `agentSessionFrom` 能读回，WorkspaceBar 有值可显示。两键进了 `AGENT_SESSION_EXPECTED_KEYS`，
并按界校验，不会吃满未知键预算导致整帧拒收。旧版假绿测试已替换为真实编解码往返，另加源码守卫
钉住每一层的函数签名。

**重要核实修正**：review 文档对截断点的描述有一处不准 —— 它写「`Codec.kt:151-163` 的
`agentSessionPayload(...)` 参数列表止于 `origin`，无 gitBranch/segmentId」，但当前 HEAD（以及
review 自己的基线 `9e5d9a5d`）的 `Codec.kt:165-166` / `CodecAgent.kt:434-453` **早就带这两参并把它们
写进 payload**（`git log -S gitBranch` 显示从初始骨架 `8df483e8` 就有）。真正的断链在
`NodeOutbound.sendAgentSession` 及其所有上游：它们止于 `blank` / `wsPath`，从不把这两个值传给 codec。
本次因此**没有改 codec 的两个 builder 签名**（它们已正确），只补白名单/校验/投递链/测试。
如实记录，不为对齐 review 文本而制造一次多余的签名改动。

## 2. 字段来源核实（关键）

| 环节 | 现状（修前核实） | 处置 |
|---|---|---|
| `AgentSessionPayload` data class | `Payloads.kt:286-289` **已定义**两键 | 无需改 |
| Codec builder | `Codec.kt:165-166` / `CodecAgent.kt:434-453` **已接收并写入** | 无需改签名；补白名单与校验 |
| 接收侧投影 | `ChatInteractions.kt:277-278` **已读**两键（`text()` 键在场才覆盖） | 无需改 |
| UI | `WorkspaceBar.kt:49,90-96` **已显示** `gitBranch`（非空才出分支行） | 无需改 |
| **值从哪来** | `ControlPlaneAgentRoutes` / `ControlPlaneHookRoutes` 原先**不读**这两键；`antigravity-tenon-hook.py`、`agent_relay_bridge_template.py`、`verify-dsh-workspace-session.py`、`run-live-dsh-flow.py` 全都**不发**这两键；全仓除测试夹具外无任何生产者 | 两条 route 补「请求体有就读、没有就 null」的透传；**不在生产侧猜/造值** |

诚实边界：仓库内**没有**这两个值的真实生产者。唯一可用来源是对端宿主经回环控制面 POST
`/v1/agent/session` 或 `/v1/agent/hook/session` 的请求体（二者都是自由 JSON，外部宿主可以带上来）。
本次把这条入口接通了，但**真机要看到分支行，仍需要宿主侧脚本在请求体里带真实的 `gitBranch` /
`segmentId`**——例如 Antigravity hook 脚本目前只发 `conversationId` / `wsPaths` / `title`，不会发分支名。
没有在 hook 路由里从 `wsPath` 反推分支：那等于编造事实（一个路径推不出可靠分支名），违反「只修断链、
不造空值」的约束。这一点不是本次能单方面闭合的，需要宿主侧配合；管道本身已可用且可测。

因此没有按「上游无字段来源」报 blocker：来源通道存在（控制面请求体），且已在两端 route 接通；
只是在仓库内的现有调用方里暂时没有值可传，这是如实可见的边界，不是靠空值传递掩盖的假修。

## 3. 全链路改动

每层新参数都给默认值 `null`，现有调用点一行不改即可编译（已由 `:app` / `:agentNode` 编译验证）。

1. `core/.../protocol/Limits.kt`：新增 `AGENT_GIT_BRANCH = 200`、`AGENT_SEGMENT_ID = 64`。
2. `core/.../protocol/CodecAgent.kt`：
   - 两键加入 `AGENT_SESSION_EXPECTED_KEYS`（追加在 `origin` / `blank` 之后，与 `Payloads.kt` 声明序一致）；
   - `validateAgentSession` 对两键按界校验（空串/超长整帧拒），控制面自检 `decodeTcp` 复用同一判据。
3. `core/.../session/NodeOutbound.kt`：`sendAgentSession(..., gitBranch, segmentId)`，写进
   `Codec.agentSessionPayload(...)`。与 `updatedAt` / `origin` / `blank` 同档，**不跟 `withWs`（aws1）门控**
   —— 它们是会话自身的事实，不是工作区身份；且 codec 预算内旧端会忽略这两键、不会拒帧。
4. `core/.../session/NodeRuntime.kt` → `app/.../RelayControllerAgentComponent.kt` →
   `app/.../RelayController.kt`：逐层加参并透传。
5. `agentNode/.../ControlPlaneAgentRoutes.kt`：`POST /v1/agent/session` 从请求体读两键，
   同时传给自检用的 `Codec.agentSessionPayload` 和真正发送的 `runtime.sendAgentSession`。
6. `agentNode/.../ControlPlaneHookRoutes.kt`：`POST /v1/agent/hook/session` 从请求体读两键并透传。

### expected keys 与长度上限为什么必须一起改

`validateAgentSession` 用 `tolerantKeys`（`CodecWire.kt:126-144`）：未知键个数 ≤ `Limits.UNKNOWN_KEYS_MAX = 8`、
未知键 UTF-8 总长 ≤ `Limits.UNKNOWN_KEY_BYTES_MAX = 1024`，超限**整帧拒收**。`agent-session` 是尽力而为帧，
拒收没有可见错误，手机端整条会话消失。所以只补发送不补白名单，会在「宿主顺便又多带几个未来键」时
把预算吃满。两键满打满算 `200 + 64 + 键名 ≈ 280 B`，即便发给旧接收端（当未知键）也远在 1024 B 内。

**兼容性（AGENTS §2.2）**：新增两个协议键。发给**旧接收端**时不会被整帧拒（预算内忽略），但旧端不会
显示分支/分段；要端到端生效（新键被识别并出现在 UI）**收发两端必须同版本发布**。不采用单端上线口径。

## 4. 假绿测试怎么改的

- 旧 `WorkspaceBarTest.kt:25-39` 直接 `Json.decodeFromString<AgentSessionPayload>(jsonElement.toString())`，
  绕过 `Codec.encode` / `decodeTcp` / `validateAgentSession` / `sendAgentSession` —— 帧到不了对端也全绿。
  现改为 `payload → Codec.encode(makeEnvelope(...)) → Codec.decodeTcp → 断言解码后载荷里两键逐字在场`，
  并断言 `DecodeResult.Ok`（即真的过了入站校验，而不只是 JSON 里有这个键）。
- 新增 `app/src/jvmTest/.../AgentSessionFieldsWireTest.kt`（5 条）：
  1. `gitBranchAndSegmentIdSurviveEncodeDecodeTcpAndAgentSessionFrom` —— 完整往返 + `agentSessionFrom` 读回；
  2. `absentFieldsStayNullAfterFullRoundTrip` —— 缺键不猜，既有行为不变；
  3. `overlongBranchIsRejectedByReceiverCodec` —— 超长分支名整帧拒；
  4. `twoFieldsDoNotConsumeTheReceiverUnknownKeyBudget` —— 额外塞满 8 个未来键，若两键没进白名单则
     10 > 8 整帧拒（这是 P1 同源风险的行为级钉子）；
  5. `sendAgentSessionSignatureCarriesBothFields` —— 源码守卫，用 `GuardSourceScan.stripComments` +
     `parenBlockAfter` 对 NodeOutbound / NodeRuntime / RelayController / RelayControllerAgentComponent /
     Codec / CodecAgent 逐个取真实函数签名，断言含 `gitBranch` 与 `segmentId`；两条控制面 route 断言
     从请求体读取两键。`parenBlockAfter` 只取括号内容，注释里正当提到函数名不会绊倒守卫。
- 「`agentSessionFrom` 读回」的断言放在 `:app` 的 jvmTest 而不是 `WorkspaceBarTest`：该函数是 `:app` 的
  `internal`，`:composeApp` 跨模块看不到；为它放宽可见性或复制一个假的投影函数都是错误取舍。
  UI 侧那份负责真编解码与像素入口，两者合起来覆盖完整链路。

## 5. 真跑读数

**定向测试**（`--rerun-tasks`，JUnit XML 实测）：
- `:app:jvmTest AgentSessionFieldsWireTest` — tests=5, skipped=0, failures=0, errors=0
- `:composeApp:jvmTest WorkspaceBarTest` — tests=2, skipped=0, failures=0, errors=0
- `:core:jvmTest CodecTest` — tests=29, skipped=0, failures=0, errors=0

**八模块全量**（`--continue --max-workers=1`，`TENON_LUCIOLA_NATIVE` 指向仓库内 native 库）：
- `:core:jvmTest` 1127 / `:app:jvmTest` 1315 / `:cli:test` 7 / `:agent-contract:test` 30 /
  `:composeApp:jvmTest` 1212 —— 全部 0 failure。
- `:agentNode:test` 与 `:desktopApp:test` 各有 1 条红：
  `AgyAuthProbeTest.missingAgyFallsBackToBareNameAndStartFailureIsUnknown`（探针把本机 agy 判成 AUTHENTICATED，
  期望 UNKNOWN）与 `LuciolaNativeDirResolutionTest.everyCriticalFragmentIsRemovalSensitive`
  （`desktopApp/build.gradle.kts:351` 的片段移除敏感性自检失败）。
  **两条都不是回归**：把本改动 `git stash` 后在干净 HEAD 上重跑，同一批失败原样复现；两条都不读本次改动的
  任何文件（前者探测环境 CLI，后者读 `desktopApp/build.gradle.kts`，本次未动）。按纪律未跳过、未刷基线。

**门禁**：AGENTS §1 列出的 36 条 Gradle 门禁全绿（含 `topicWireGate` / `topicWireGateSelfTest` /
`cjkLiteralGate` / `constructionTraceGate` / `staleCommentRefGate` / `commonJvmApiGate` 等），
BUILD SUCCESSFUL；`python3 tools/unused-imports.py --check` = OK；
`python3 tools/check-design-palette.py --css-vars` = OK（原型与桌面 Web UI 双双通过）。

**反向验证**（把旧行为放回去，看新测试变红，再恢复）：
1. 从 `AGENT_SESSION_EXPECTED_KEYS` 删掉两键 → `twoFieldsDoNotConsumeTheReceiverUnknownKeyBudget` 变红
   （AssertionError at line 99）。
2. 把整条发送链（6 个文件）的参数与透传全部回退 → `sendAgentSessionSignatureCarriesBothFields` 变红
   （AssertionError at line 124）；逐层回退时还会在编译期直接报「No parameter with name 'gitBranch' found」，
   说明链条确实逐节接通、不是靠默认值空转。
3. 从 `CodecAgent.agentSessionPayload` 构造器调用里删掉 `gitBranch = gitBranch` / `segmentId = segmentId`
   → `gitBranchAndSegmentIdSurviveEncodeDecodeTcpAndAgentSessionFrom` 变红。
三次均恢复后全绿。

## 6. 诚实边界

- 全程静态 + JVM 单测 + 门禁，**未跑真机**；真机上 WorkspaceBar 是否出现分支行，还依赖宿主侧把真实
  `gitBranch` / `segmentId` 放进控制面请求体（见 §2）。
- `agent-session` 是尽力而为帧，本修复不给它增加 ACK / 重传语义；「帧发出去了」不等于「用户看到了」。
- 新增两键属于协议字段扩展；旧端不会整帧拒收，但不会识别这两键。两端同版本发布才能端到端生效。
- 未改 `Codec.kt` / `CodecAgent.agentSessionPayload` 签名、`Payloads.kt` data class、接收侧投影与 UI
  显示代码 —— 这些环节本来就正确（见 §1 / §2），不为对齐 review 文本制造多余改动。
