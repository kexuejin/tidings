# agentNode 定位核实 + 大脑残留发现（2026-11-24）

> 用户追问"agentNode 的定位"。只读核实，未改代码。HEAD de17a581（5ff847b0 直接子，仅多一份审计文档，agentNode 代码一致）。

## 1. agentNode 的定位（结论：底座，但里面藏着大脑残留）

agentNode 实际做三件事，**定位本身是 IM 底座的一部分**：
1. **本地控制面（HTTP）**：ControlPlane.kt 注册 30+ 回环路由——`/v1/plugin/*`（派单/注册/端口）、`/v1/agent/session|grant|approval|event|channel|hook|*`（bot 会话/授权/通道）、`/v1/messages|inbox|peers|pairing`。
2. **插件运行时**：drivers/ + plugins/（CLI 驱动、PluginHost、PluginRegistry、token 门闸、NDJSON、port-invoke）——愿景核心"万能插件宿主"。
3. **bot 身份与消息通道**：AgentSessionRegistry/AgentGrantStore/AgentToolApprovalStore 等——baseCapabilities 明列能力。

依赖干净：只依赖 core + agent-contract（+testsupport），不依赖 app/composeApp，是可被宿主装配的独立能力块。

## 2. 关键发现：agentNode 内有未清完的大脑残留（成簇、测试自证假绿）

B1 删了 orchestration 模块，但以下 A 类编排逻辑留在 agentNode（逐条 file:line 见 agent-152 报告，此处摘要）：

| 类 | 语义 | 生产消费者 |
|---|---|---|
| DelegationPlan.kt | 规划/组队委派（DelegationParser.parseAuto、REVIEW_KEYWORD 归类、默认组队配置解析） | 0（仅测试 + 自引用） |
| EscalatingStepDecider.kt | 自愈/升级决策（快/慢路径、needsLeader、返工封顶） | 0（仅 10 处测试） |
| ReviewPipeline.kt | 评审管线+自愈循环（PASS/REJECT 解析、打回+轮次+熔断、advance 四态） | 3 文件，但整个簇生产 0 构造 |
| ReviewerAudit.kt | 评审治理/审计（三权分立第三权；:68 仍引用已删的 orchestration/src/） | 1 文件（StageChain 内），同样只在测试实例化 |
| 连带 StepDecider.kt / StageChain.kt | 决策器接口 + 单向责任链执行体（StageChainRunner） | 生产 0 构造，全靠测试自证 |

判定：按用户判据"宿主出现具体智能/编排/业务逻辑即违背愿景"，这批是**未清完的大脑残留**，且是"生产 0 构造 + 测试自证"的假绿（审计 A4 同型）。

**重要背景（不能贸然删）**：B1 证据 b1-orchestration-removed.md:44 白纸黑字——CLI 测试改造时"保留 agentNode 的 StageChainRunner 无 UI 建链验收"。即这批是 **B1 有意保留**，不是漏删。删除前须先决定"无 UI 建链验收"改成什么形态。

## 3. 两个良性/需裁决项（不要列进大脑清理）

- **ChannelOrchestrator.kt**：B 类良性。语义只是 bot 通道的幂等接收/租约/回执/执行（whitelist benignCounterexamples 列它为良性例外，**语义正确**）；但生产 0 实例化、0 入口调用（`offerToChannelOrchestrator` 无调用点，最小装配未注入）——是"从未启用的 bot 通道"，非大脑。接线启用 or 删除需人裁决（B1 已选 null 降级）。
- **InboxInjectionTrace.kt**：C/B 类诊断台账（只做归因、不重算策略，明确"硬画在线绿灯就是假绿"）；ControlPlane.kt:144 生产实例化、InboxRoutes 有生产写入，snapshot() 暂无消费者。不违背愿景，接线 or 删除需人裁决。

## 4. 边界白名单核对（机制缺口）

- `benignCounterexamples` 含 channelOrchestrator 语义正确；但 `tools/platform-boundary-gate.py` 的 check() 只用 deniedMarkers，**从不读取 benignCounterexamples**（后者只在 self_test 里被复制成字面量）——它不是可执行白名单。
- **真正缺口**：scanRoots（platform-boundary-whitelist.json:49-55）只有 crates/agent-contract/core/app，**不含 agentNode/src/main**——上述 A 类残留门禁永远扫不到，Gate 全绿不代表宿主干净。审计文档 ARCHITECTURE-FOLLOWUP-2026-11-24.md:71 已列此项为需人裁决边界。

## 5. 需用户裁决（未擅自做）

1. **B1 有意保留的编排簇是否现在清掉**？选项：(a) 清（连 StageChain/StepDecider/DelegationPlan/评审簇 + 自证测试一起删，CLI"无 UI 建链验收"改为 bot 桥验收）；(b) 保留（承认 agentNode 内允许编排残留，与愿景口径放松）；(c) 先不动，等真机验证这批是否还被需要。
2. **ChannelOrchestrator / InboxInjectionTrace**：接线启用 or 删除（B1 已选 null 降级，保持现状也是一种选择）。
3. **是否把 agentNode/src/main 纳入 platformBoundaryGate 扫描根**：若纳入需真正对接 benign 例外，否则 bot 桥命名可能误报。

诚实边界：全程静态读码，未跑构建；"生产构造数"不同 grep 口径有差异（宽模式 4/1/2/0/3/0，严模式多为 0），删除前须用编译器/调用图精确确认无生产消费者。
