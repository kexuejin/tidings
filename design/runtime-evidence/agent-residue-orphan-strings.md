# agent 残留清理批 1：strings.xml 孤儿文案键（2026-11-25）

> 工作树：`.agents/worktrees/refactor/ra-orch`，分支 `refactor/ra-orch`，基线 HEAD `86dc9324`（与 main 同 HEAD，未新建 worktree、未合并 main）。
> 范围：**只删**中英 `composeResources/*/strings.xml` 里死簇中零消费方的 `<string>` 键；不改任何 Kotlin、原型、门禁基线或其它资源。

## 0. 结论

| 项 | 数量 |
|---|---|
| 审计 A-1 估算的孤儿键 | 186（估算口径，见 §2） |
| 真实脚本扫描：全仓 strict 消费方 = 0 的键 | 512 |
| 其中落在 A-1 死簇前缀里 | 203 |
| 死簇中 strict=0 但被 e2e/guard 脚本**按名字字面提及**而跳过 | 3（`screen_agents` / `agent_title` / `team_roster_badge`） |
| **实际删除（中英成对）** | **200 键 / 每语言 200 行 / 共 400 行** |
| 删除后每语言键数 | 1830（删除前 2030） |
| 中英键集是否完全相等 | 是（删除前后都相等） |

门禁与测试结果见 §5：与删键直接相关的门禁/测试全绿；另有 4 条红为本机既存环境问题（缺 native dylib / 缺参考 PNG），已用干净 HEAD 重跑证明与本批无关。

## 1. 孤儿键清单生成方法（可复现）

### 1.1 判据

1. 解析两份 `strings.xml` 的 `<string name="X">`（本仓两份文件均只有 `string`，无 `plurals`/`string-array`），得到键集。
2. 扫描**当前工作树**的全部 `.kt` 源（含 `jvmTest` 等测试源），**排除** `.agents/worktrees/**`（旧分支）与一切 `build/` 产物。
3. 对每个键统计两类消费方：
   - **strict**：`Res.string.X`（访问器）或 `"X"`（精确字符串字面量，覆盖源码守卫测试按名字引用键的写法）。
   - **broad**（保守兜底）：`X` 作为完整单词出现在 `.kt`、或 `tools/*.py|*.kts|*.gradle` 等门禁/配置源里。用于捕捉「按名字引用键但写法不在 strict 两种之内」的情况，命中即**跳过不删**。
4. `strings.xml` 自身不作为消费方（它们是定义，不是使用）。
5. 只把 **strict=0 且 broad=0 且键名属于 A-1 死簇前缀族** 的键列为删除候选。中英同键成对删。

### 1.2 A-1 死簇前缀族（来自审计文档 `AGENT-RESIDUE-AUDIT-2026-11-25.md` §A-1）

`screen_agents`、`agent_title`、`desktop_view_agents`、`desktop_menu_agents`、`agent_detail_*`、`workspace_detail_*`、`agent_team_*`、`team_profile_*`、`team_roster_*`、`agent_employee_*`、`agent_profile_*`、`agent_approval_*`、`agent_queue_*`、`agent_runs_*`、`agent_empty_*`、`agent_onboarding_*`。

> 注：`desktop_view_agents` 虽名字在这族里，但它**有** `Res.string` 消费方，因此属于批 2 改值范围，本批不删；实际删掉的桌面导航键是同族中 strict=0 的 `desktop_menu_agents`。

### 1.3 扫描脚本核心逻辑（在 `/tmp` 临时运行，未入库）

```python
WORD_RE   = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
ACCESS_RE = re.compile(r"Res\.string\.([A-Za-z_][A-Za-z0-9_]*)")
LITERAL_RE= re.compile(r'"([A-Za-z_][A-Za-z0-9_]*)"')

# 单遍索引：文件 -> token 集合 / accessor 集合 / 字面量集合
for p in files:                       # 排除 .agents/worktrees、build、strings.xml 自身
    t = open(p).read()
    for tok in WORD_RE.findall(t):    token_idx[p].add(tok)
    if p.endswith(".kt"):
        access.update(ACCESS_RE.findall(t))
        literal.update(LITERAL_RE.findall(t))

orphan = (k not in access and k not in literal      # strict=0
          and k not in any_token_index              # broad=0
          and any(match(k, fam) for fam in A1_FAMILIES))
```

删除脚本逐行定位 `<string name="X"> … </string>` 块，写入前校验「每个目标键在中英各出现且仅出现一次」「删除后中英键集仍相等」，否则拒绝写入；写入后再用 `ET.parse` 验证 XML 合法。

## 2. 计数口径：186 与 200 的差异（诚实说明）

- 审计文档写「186 个」，是审计 subagent 的**估算**（其 §4 自述「所有『零消费者』经全仓 grep 核实」，未给出可复现脚本与清单）。
- 本次用 §1 的真实脚本扫描：strict=0 共 **512** 键；按 §1.2 的死簇前缀族筛出 **203** 键；再按 §1.1-3 的按名引用保守规则跳过 3 键 → **实际删除 200**。
- 无法用任何自然前缀组合复现 186；按 lead 裁决，**判据是「零消费方」这个硬事实，不是估算数字**，因此以脚本结果为准。
- 512 中另有 **295** 个 strict=0 且 broad=0 的键落在 `automation_*` / `driver_*` / `exec_*` / `hub_*` / `self_*` / `common_never` 等非 agent 死簇里，**不在本批范围，一律不碰**。

## 3. 中英对齐证明

| | 删除前 | 删除后 |
|---|---|---|
| `values/strings.xml` 键数 | 2030（唯一 2030） | **1830**（唯一 1830） |
| `values-en/strings.xml` 键数 | 2030（唯一 2030） | **1830**（唯一 1830） |
| 两文件键集是否相等 | 是 | **是** |

- `git diff --stat`：两个文件各 200 行删除，共 400 行，0 行新增。
- 逐行检查：删掉的 400 行**全部**是 `<string name="…">…</string>`；没有删除注释、空行或其它元素。
- `designLocaleParityGate` 是集合棘轮（只报「比基线新出现」的缺失/多余/含 CJK/空串键）；成对删键使集合变小，不会退化。

## 4. 消费方 = 0 的证据与反向验证

### 4.1 抽查（strict 口径：`Res.string.X` 或 `"X"`，全仓 .kt，排除旧 worktree/build）

| 键 | 删除前 HEAD 中英是否都在 | strict 消费方 | 工作树删除后是否还在 |
|---|---|---|---|
| `agent_approval_title` | 是 | **0** | 否 |
| `team_roster_button` | 是 | **0** | 否 |
| `workspace_detail_empty_title` | 是 | **0** | 否 |
| `agent_team_title` | 是 | **0** | 否 |

审计抽查的另两个名字：`screen_agents` / `agent_title` 的 strict 消费方也确认为 0，但二者在 `scripts/e2e/e2e_agent.py` 的文档字符串里被按名字提及，按 §1.1-3 保守规则**跳过未删**。审计抽查的 `team_roster_title` 这个名字**在资源里根本不存在**（中英 HEAD 均无此键；相近的真键是 `team_detail_roster_title`，它不在 A-1 死簇前缀族里，本批也未删）。

### 4.2 反向验证（本批核心判据）

对每个抽查键，从 `git show HEAD:<strings.xml>` 读取**删除前**内容，确认键确实存在于中英两份；再对**未改动的 .kt 源码**用同一判据扫描，得到 0 命中；再确认工作树中键已消失。等价于「从 git 恢复一个已删孤儿键并重扫」——因为 Kotlin 源码一字未改，恢复前后消费方集合相同，均为 0。

原始输出见会话日志；结论摘录：

```
===== agent_approval_title =====
[zh] pre-deletion (git HEAD) contains key: True
[zh] working tree contains key: False
[en] pre-deletion (git HEAD) contains key: True
[en] working tree contains key: False
[kt] consumers of Res.string.agent_approval_title or "agent_approval_title": 0
OK — pre-deletion key existed in both locales, post-deletion gone, consumers=0
```

`team_roster_button` / `workspace_detail_empty_title` / `agent_team_title` 三键同样得到 `consumers=0` 且中英 HEAD 存在、工作树消失。

## 5. 门禁与测试（ra-orch 工作树，删除后）

命令：`./gradlew <AGENTS §1 全部门禁 + 八个测试任务 + §1 末尾七个 UI 门禁> --continue --max-workers=1`（完整日志在会话 `/tmp/full-verify-orphans.log`）。

### 5.1 与本批直接相关、全部绿

- `python3 tools/design-locale-parity.py --root . --check` → `values-en: 缺失 0 · 多余 0 · 含中文 0 · 空串 0` / `OK — 多语言对账无退化`。
- `:designLocaleParityGate`、`:designScreenDiffGate`、`:designIconGate`、`:designStateSlotGate`、`:designSpecDrift`、`:designTokenUsageGate`、`:designFormPairingGate`、`:designPreviewPairingGate` → 全绿（删除资源键不影响这些门禁）。
- `:composeApp:jvmTest`、`:composeApp:testAndroidHostTest` → 全绿，无新增失败。
- `python3 tools/unused-imports.py --check` → `OK：没有未使用的 import。`（本批未新增 import）
- `python3 tools/check-design-palette.py --css-vars` → 原型与桌面 Web UI 全绿。
- 其余门禁（`:cjkLiteralGate`、`:constructionTraceGate`、`:staleCommentRefGate`、`:domainComposeFreeGate`、`:commonJvmApiGate`、`:envDependentTestGate`、`:jlinkModulesGate`、driver/plugin/brain/bot/port/write-scope/adapter 各 gate 与 self-test、`:receivePersistenceGate`、`:wcagContrastGate`、`:inputCompletenessGate`、`:stageGateSelfTest`、platform/topic/entity/orchestrator 各 gate 与 self-test、`:designConvergeGate`）→ 全绿。

### 5.2 4 条红：删除前既存的本机环境问题，与本批无关（已反向证明）

| 任务 | 失败 | 判为既存的证据 |
|---|---|---|
| `:core:jvmTest` | 10 failed，`SecretlessPairingAdmissionTest` 等 `NoClassDefFoundError … NativeLibrary.java:325` | 本机 `RustBuild/cargo-target/release/*.dylib` 不存在；早于本批的 `/tmp/baseline-core.log`、`/tmp/final-tests-2.log` 有**同一组**失败 |
| `:agentNode:test` | 1 failed，`AgyAuthProbeTest.kt:202` | 用 `git stash` 回到干净 HEAD（2030 键）重跑，`/tmp/baseline-two-tests.log` 仍是 `723 tests completed, 1 failed, 1 skipped`、同一条失败 |
| `:desktopApp:test` | 1 failed，`LuciolaNativeDirResolutionTest.kt:123` | 同一干净 HEAD 重跑仍是 `200 tests completed, 1 failed`、同一条失败（native 目录解析依赖本机产物） |
| `:designDupFrameGate` | `FAIL — 0 张参考图：androidApp/src/screenshotTestDebug/reference 下没有任何 PNG` | 本机该目录无 PNG；早于本批的 `/tmp/batch4-full-gates.log` 同一红，且这是门禁刻意「空集不通过」的正确行为 |

- 基线重跑之后用 `git stash pop` 恢复，两份 `strings.xml` 的 sha256 与备份逐字节一致（`values` = `1a5d0bc6…`，`values-en` = `0a1252bb…`），键数仍为 1830/1830。
- `:designDpDebtGate` 为既存 SKIP（台账产物 `docs/plans/2026-10-11-relay-dp-debt-ledger.md` 不存在，门禁按设计打印「这不是通过」），本批未改该产物。
- **没有为了让门禁变绿重刷任何基线。**

## 6. 诚实边界（本批不碰的东西）

- **按名引用跳过的 3 键**：`screen_agents`、`agent_title`（`scripts/e2e/e2e_agent.py:459-460` 文档字符串）、`team_roster_badge`（`scripts/e2e/e2e_team_roster.py:52` 注释）。它们 strict=0，但按 §1.1-3 算作被按名引用，留待后续批次裁决。
- **带 agent 字样但有消费方的键（批 2 改值范围）共 61 个**，本批一个未删，例如 `conv_filter_agents`、`common_agent`、`chat_group_agents_ready`、`tool_approvals_agent(s)`、`desktop_tray_agent_running/stopped`、`set_more_notif_agent`、`nav_breadcrumb_subagent`、`agent_session_state_*`、`chat_agent_*`、`group_member_agent_badge`、`workspace_member_section_agents` 等。完整名单：`agent_action_denied_notice, agent_artifact_no_file, agent_count_items, agent_detail_missing_body, agent_detail_ws_session_count, agent_employee_scope_rejected, agent_event_thinking_only_fallback, agent_host_sleeping_banner, agent_interrupt_btn, agent_invoke_action_fallback_local, agent_invoke_action_retry, agent_invoke_timeout_title, agent_not_completed_notice, agent_session_load_more, agent_session_load_more_busy, agent_session_state_archived, agent_session_state_busy, agent_session_state_done, agent_session_state_error, agent_session_state_idle, agent_session_untitled, agent_state_banner_failed, agent_tag_no_match_title, agent_thought_process, agent_thought_process_elapsed, agent_thought_thinking, agent_unavailable_notice, banner_agent_ack_not_confirmed, banner_agent_ack_send_failed, cabinet_agent_artifacts_hint, cabinet_agent_artifacts_no_ws, cabinet_agent_artifacts_title, chat_agent_delegated_by_tag, chat_agent_dispatch_failed, chat_agent_dispatch_failed_bare, chat_agent_mention_ambiguous, chat_agent_not_authorized, chat_agent_request_grant, chat_group_agents_ready, common_agent, conv_filter_agents, conv_inbox_ws_row_agent_none, conv_inbox_ws_row_agent_sessions, desktop_tray_agent_running, desktop_tray_agent_stopped, desktop_view_agents, group_member_agent_badge, nav_breadcrumb_subagent, r2_shell_empty_agent_sub, r2_shell_empty_agent_title, set_more_notif_agent, set_more_notif_agent_sub, subagent_empty_output, subagent_intervene_action, subagent_intervene_synced, subagent_output_title, subagent_thought_title, tool_approvals_agent, tool_approvals_all_agents, workspace_agent_section_sessions, workspace_member_section_agents`
- **非 agent 死簇的 295 个零消费方键**（`automation_*` / `driver_*` / `exec_*` / `hub_*` / `self_*` 等）不碰。
- 只删 `<string>` 元素；被删段落附近的分节注释**原样保留**（最小 diff，避免无关改动）；注释不是资源键，不参与 parity。
- 扫描/删除/反向验证脚本在 `/tmp` 临时运行，**未入库**；方法已在 §1 完整写出，可复现。
- 未改 Kotlin、原型、门禁基线、`tools/*`，未刷任何基线，未 merge main。

## 7. 提交

删除与证据是同一个 commit（「一件事一 commit」），落在 `refactor/ra-orch` 分支；提交信息见 `git log -1`。提交后自检：本条只含 3 个文件（两份 `strings.xml` + 本证据），`tools/` 下 apply 脚本与门禁 py、Kotlin、原型、门禁基线均未改动，仍与 HEAD 的父提交一致。
