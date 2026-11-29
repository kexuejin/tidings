# Batch A1 遗留门禁债清理

## 1. 背景与边界

Batch A1（commit `1b6a2785`）删除了 agent / workspace 9 屏 Compose 实现与截图夹具，但设计侧同步没做完：`design/design-spec.json` 仍声明已删屏与指向已删文件的锚点，形态配对基线没记账，一条生产引用的文案被误删。本提交只处理这些**遗留的 spec / 基线 / strings**，不碰插件管理 UI、bot 桥、编排主体，不合并 main。

## 2. 逐条判断与修复

### 2.1 design/design-spec.json（人工逐条删，保留仍有效的能力）

| 条目 | 判断 | 处置 |
|---|---|---|
| `screens[id=agents]`（AgentConsole 顶屏） | A1 把 AppNavItems 从五页签删到四，`AgentConsoleScreen.kt` 等实现已删 | 删除整条 |
| `componentSpecs.components[AgentApprovalCards]` | `file` 指向已删 `feature/agents/AgentApprovalCards.kt` | 删除整条 |
| 其余 5 个组件的 `screens` 里的 `'agents'`（DesktopInspectorPane / CommonWidgets / AvatarPalette / AppButtons / PressableSurface） | 组件与文件都还在，只是列了一个不存在的屏；`design-spec-project` 明确校验「screens 引用不存在的屏」 | 只删这一格引用，**组件本体全部保留** |
| `stateSlots.perScreen.agents`、`screenPrefixes.agents`、`renderTargets.mapping.agents` | 全是为已删顶屏服务 | 整块删除 |
| `stateSlots.vocabulary[agent_offline]` | 只被 `perScreen.agents` 使用；A1 后无消费方 | 删除 |
| `implementationAnchors` 中 `agents/error`、`agents/loading` 两条 | `file` 都指向已删 `AgentConsoleScreen.kt`，正则永远无法命中 | 删除两条；其余 9 条锚点（chat / settings / cabinet / conversations / remote-view）全部保留 |
| `tokens.usage.groups.colors.secondary.first` | 指向已删 `AgentExecutionConfigDialog.kt:415`；`tokens.usage` 是**投影段**，不是人工书写段 | 不手改；跑 `:designSpecProject` 重投影，现在指向仍存在的 `feature/chat/AgentCards.kt:1390`，状态从 enforced 改为 pending（如实：该色 token 当前的唯一证据来自卡片而非配置弹窗） |
| 通用颜色 token、仍存在的组件（AgentCards / AgentContextCapsule / ToolApprovalsSection 等）、chat/conversations 里的 agent 语义 | 都是**仍在的 IM 核心设计能力** | 一律不动 |

合计：删除 1 屏、1 组件、5 处组件屏引用、1 个词表槽、2 条锚点，重投影 token 使用面。写完 `:designSpecDrift` 从 14 条问题变 0：

```
[design-spec-project] OK — tokens 与代码逐键一致；书写段引用完整（18 个组件规格、39 个状态槽、6 个门禁）
```

### 2.2 基线（全部走带理由的记账入口，未裸刷、未放宽判据）

| 基线 | 动作 | 理由 |
|---|---|---|
| `design-state-slot-baseline.json` | `:designStateSlotBaseline -PslotBaselineReason="..."` | A1 删了 agents 顶屏，其 5 个 `agents|*` 覆盖单元随屏退休；`shrunkUnits` 与 `shrunkReason` 已写进基线。重记后 62/62 覆盖、`tiers` 为空（当前所有缺口都已覆盖） |
| `design-form-pairing-baseline.json` | `:designFormPairingBaseline -PformPairingBaselineReason="..."` | A1 删了 `DeskAgentPaneExpandedPreview` / `AgentsLongTextPhonePreview` / `AgentsSessionPickPhonePreview` / `WorkspaceDetailPhonePreview`，台账仍按旧帧名对账；4 条 `[unknown]` 作为 A1 遗留登记，理由写入基线 |
| `design-preview-pairing-baseline.json` | `:designPreviewPairingBaseline -PpairingBaselineReason="..."` | A1 当时已把对应配对项从基线退休；本次重记结果条目零变化，只刷新时间戳与理由，确认剩余 119 条只覆盖仍存在的屏 |
| `design-screen-diff-baseline.json` | **不动** | A1 已在该基线记过账（commit message 明确「取值条目退休」）。剩余 7 条 agent 键全是 `__error__` 标记；用 `--screen m-agents --screen d-agents` 实跑确认当前签名仍产出「落点不存在：feature/agents/AgentConsoleScreen.kt」，把它们从基线删掉会立刻变成「新增」而判红 —— 它们是原型仍有该屏、代码已删的诚实记录，不是可以退休的旧值。 |

### 2.3 strings（A1 误删，已恢复）

`git show 1b6a2785 -- .../values*/strings.xml` 证实 A1 同时删掉了 `values` 与 `values-en` 的 `orchestration_revision_supersedes_card`。生产代码 `orchestration/.../HostCardActions.kt` 仍调用 `controller.uiTexts.revisionSupersedesCard()`，`RelayUiTexts` 也仍声明该桥，所以守卫 `HealSteeringWiringGuardTest.supersededCardHintIsLocalizedInBothLocales` 红。按原措辞恢复两语言词条。

边界：当前该桥的默认实现仍返回空串，全仓没有读这条资源的实际装配；恢复词条让守卫恢复诚实契约，不等于横幅文案已在运行时接上（那是另一个切片）。

### 2.4 量具 bug（不放宽断言）

`tools/design-state-slot-report.py` 原先把「基线缺 `tiers` 键」与「`tiers` 为空集合」混为一谈：A1 删掉唯一一个 `unimplemented` 槽后，重记出的空 `tiers` 被误判成「旧基线」，门禁永久红。改成只判**键是否存在**（`if "tiers" not in baseline`），降级断言 `downgraded = before_t - now_t` 原样不动 —— 缺键仍红、真降级仍红，只有「当前没有任何缺口档位」这一合法状态被放行。

## 3. 真跑读数

修复后（同一工作树、同一轮 `--continue`）：

| 检查 | 结果 |
|---|---|
| `:designSpecDrift` | **绿** — 18 组件 / 39 状态槽 / 6 门禁引用完整 |
| `:designStateSlotGate` | **绿** — 62/62 覆盖，0 缺口档位降级 |
| `:designFormPairingGate` | **绿** — 基线 4 条，当前 4 条，无退化 |
| `:orchestration:test` | **绿**（含 `HealSteeringWiringGuardTest` 全绿） |
| `:orchestration:compileKotlin` | **绿** |
| `:composeApp:jvmTest` / `:app:jvmTest` | **绿** — 1214 / 1310 tests，0 failures（strings 改动未破坏对账测试） |
| `:orchestration:test` | **绿** — 680 tests，0 failures，1 skipped |

**仍红且未动（非 A1 遗留或环境缺件，逐条说明）**

| 门禁 | 真实原因 |
|---|---|
| `:designScreenDiffGate` | 3 组 `font-weight|proto` 新增 500（d-home-more / d-nodes / d-settings）。A1 自己的基线理由已写明「在干净 HEAD 上已红（ledger 存量漂移），本批不接受、已从基线剔除」—— 属 A1 **之前**的历史债。按「不刷无关基线」不动；量具对 M3 按钮继承字重有已知口径洞（工具注释「第五十一个洞」），也不是 A1 引入 |
| `:designIconGate` | 基线最后一次写入在 `5eeabe4d`，当前设计源 sha 已变；消费率 283/304 (93.1%) → 294/316 (93.0%)。该工具**没有 `--reason` 参数**，重基线等于裸刷，按纪律不跑；记为此前的存量漂移 |
| `:designDupFrameGate` | `androidApp/src/screenshotTestDebug/reference/` 下 0 张 PNG（参考图是生成物，未随 worktree 提供）。空集通过被量具正确拒绝；补参考图需截图流水线，不属本次 A1 清理 |
| `design-state-slot-report.py --self-test` | 一条 `Desk` 单 Pane 帧归属断言失败；用 `git show HEAD:` 的原版脚本实跑同样失败，证明与本次改动无关（未注册为 Gradle 门禁） |

## 4. 诚实边界

- 只动了 A1 遗留的 spec / 基线 / 一条 strings / 一处量具 bug；没有放宽任何断言、没有删仍存在屏的条目、没有把历史债刷进基线。
- `designScreenDiffBaseline` 与 icon 基线仍保留旧债，是不愿用「重记」掩盖红；主干这两道门在本次修复后**仍然红**，需由相应责任批次或截图流水线处理。
- 没有恢复任何已删 agent UI，也没有改动插件管理 UI 与 bot→IM 生产接线。
