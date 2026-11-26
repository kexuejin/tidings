# rust-anything 迁移 orchestration 第 7 单元 extractAgentPrompt：如实跳过（2026-11-21）

## 结论：工具不支持 `Set<String>` 参数，本单元不迁（不硬凑）

`app/src/commonMain/kotlin/com/kapp/tenon/domain/RelayController.kt` 的
`extractAgentPrompt(text: String, agentKinds: Set<String>): String` 满足「签名全基本类型」
之外的例外：它的第二个参数是 **`Set<String>`**。rust-anything 2.1.0 的 bridge 明确拒绝集合
类型，**没有生成任何 crate**，因此无法进入 record → port.rs → build → diff → gate 闭环。

## 实测读数（不是推断）

| 步骤 | 结果 |
|---|---|
| 最小副本 | `/private/tmp/ra-extract-agent-prompt`，包 `com.kapp.tenon.domain`，把目标函数连同私有依赖 |
| | `agentMentionRegex(Set<String>)`、`mentionAllRegex`、`MENTION_ALL_TOKENS=setOf("所有人","all")` |
| | 一并复制（都是纯逻辑/常量），目标函数改 `public`。 |
| `kotlinc src/main/kotlin -d probe.jar` | **exit 0**（副本本身编译通过，证明不是复制出错）。 |
| `analyze . --lang kotlin` | readiness **81** / exports **1** / parse_errors **None** —— analyze 层能识别函数。 |
| `bridge . ... --name extract-agent-prompt` | **exit 2，无 crate 生成**，stderr 原文： |
| | `error: every export of \`src/main/kotlin/com/kapp/tenon/domain/\` must stay in Kotlin: extractAgentPrompt (uses \`Set\`, an unordered collection)` |

## 为什么不硬凑

工具拒绝的理由是 **`Set` 是无序集合**：无法为它确定性地生成边界用例，diff 也就不可复现。
绕过办法（把参数换成 `List<String>` / `Array<String>`，或加一个 List 重载再委派给 Set 版本）
都会**改变函数签名**，交付的就不是原函数的移植，而是另一个函数——这正是任务判据禁止的
「硬凑」。因此如实停在 bridge 这一关，不落到 `crates/`、不写 port.rs、不伪造用例数。

## 若要迁它的正当路径（留给后续，不在本次范围）

1. 由 rust-anything 上游支持 `Set`（有序化/确定性用例生成）后再迁；或
2. 由产品侧决定把 `agentKinds` 的对外签名改为有序类型（`List`/`SortedSet`）并同步所有调用方与
   `isMentioningAgent` / `mentionedAgentKeys` 等同族签名——那是独立的 API 变更，需单独评审，
   不属于「纯函数迁移」。

## 影响

crates 工作区、Cargo.toml members、evidence 索引均无本单元产物；`shouldForwardAgentEventToGroup`
与 `eventDiagnosticLine` 两个单元的迁移与提交不受影响。
