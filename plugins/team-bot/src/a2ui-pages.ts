// SPDX-License-Identifier: GPL-3.0-only

import type { ProjectConfig } from "./project-store.ts";
import type { SkillDefinition } from "./prompt-store.ts";
import type { TaskLane, TaskRunRecord } from "./state-store.ts";
import {
  decodeAvatar,
  GUIDE_BOT_ID,
  STARTER_TEAM_BRIEFS,
  TEAM_TEMPLATES,
  type PendingProposal,
  type RoleProfile,
  type TeamProfile,
} from "./team-store.ts";

export interface A2uiHostGroupOption {
  groupId: string;
  name: string;
  seatedBotIds: string[];
}

export const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";

export interface A2uiAgentOption {
  key: string;
  runner: string;
  provider: string;
  label: string;
  models: Array<{
    value: string;
    model: string;
    label: string;
    favorite: boolean;
  }>;
}

export interface A2uiResolvedExec {
  runner: string;
  provider?: string;
  model?: string;
  displayLabel: string;
  inherited: boolean;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function isHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return raw.startsWith("http://") || raw.startsWith("https://");
}

function roleAvatarImageProp(role: RoleProfile | null | undefined): Record<string, unknown> {
  if (!role) return {};
  return {
    avatar: role.avatar,
    ...(role.avatarFilePath ? { avatarImage: role.avatarFilePath } : {}),
  };
}

export function buildPipelineProgressA2ui(params: {
  surfaceId: string;
  phase: string;
  progress: number;
  tone: "primary" | "success" | "warning" | "danger";
  summary: string;
  projectName?: string | null;
  teamName?: string | null;
  branch?: string | null;
  diffSummary?: string | null;
  readyToMergeRunId?: string | null;
  baseBranch?: string;
  running?: boolean;
}): unknown[] {
  const components: Array<Record<string, unknown>> = [
    {
      id: "root",
      component: "Card",
      title: params.teamName ? `${params.teamName} · 协作进度` : "Team Bot 协作进度",
      tone: params.tone,
      badge: params.phase,
      badgeTone: params.tone,
      children: ["meta_row", "prog", "summary"],
    },
    {
      id: "meta_row",
      component: "Row",
      children: params.projectName ? ["proj_badge"] : ["scratch_badge"],
    },
    ...(params.projectName
      ? [{ id: "proj_badge", component: "Badge", label: `项目 · ${params.projectName}`, tone: "muted" }]
      : [{ id: "scratch_badge", component: "Badge", label: "无项目（纯对话）", tone: "muted" }]),
    {
      id: "prog",
      component: "Progress",
      value: Math.max(0, Math.min(100, params.progress)),
      label: `${params.phase} (${Math.max(0, Math.min(100, params.progress))}%)`,
    },
    { id: "summary", component: "Text", text: params.summary.slice(0, 500), style: "body" },
  ];

  const rootChildren = components[0].children as string[];
  if (params.branch) {
    components.push({ id: "branch_kv", component: "KeyValue", label: "分支", value: params.branch });
    rootChildren.push("branch_kv");
  }
  if (params.diffSummary) {
    components.push({
      id: "diff_block",
      component: "CodeBlock",
      language: "diff",
      code: params.diffSummary.slice(0, 1400),
    });
    rootChildren.push("diff_block");
  }
  if (params.running) {
    components.push({
      id: "stop_row",
      component: "Row",
      children: ["btn_stop"],
    });
    components.push({
      id: "btn_stop",
      component: "Button",
      label: "中断协作",
      actionId: "stop_pipeline",
      tone: "danger",
    });
    rootChildren.push("stop_row");
  } else if (params.readyToMergeRunId) {
    components.push({
      id: "merge_row",
      component: "Row",
      children: ["btn_merge", "btn_retry", "btn_archive"],
    });
    components.push({
      id: "btn_merge",
      component: "Button",
      label: `合并到 ${params.baseBranch || "main"}`,
      actionId: `merge_task:${params.readyToMergeRunId}`,
      tone: "primary",
    });
    components.push({
      id: "btn_retry",
      component: "Button",
      label: "退回返工",
      actionId: `retry_task:${params.readyToMergeRunId}`,
      tone: "default",
    });
    components.push({
      id: "btn_archive",
      component: "Button",
      label: "仅归档",
      actionId: `archive_task:${params.readyToMergeRunId}`,
      tone: "muted",
    });
    rootChildren.push("merge_row");
  }

  return [
    { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: params.surfaceId, components } },
  ];
}

export function buildProposalConfirmationA2ui(params: {
  surfaceId: string;
  proposal: PendingProposal;
  stateOverride?: "confirmed" | "dismissed";
  resultNote?: string;
}): unknown[] {
  const prop = params.proposal;
  const status = params.stateOverride ?? prop.status;
  const isPending = status === "pending";
  const badge = status === "confirmed" ? "已上线" : status === "dismissed" ? "已放弃" : "待确认上线";
  const tone = status === "confirmed" ? "success" : status === "dismissed" ? "muted" : "primary";

  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];

  if (prop.kind === "role" && prop.roleDraft) {
    const r = prop.roleDraft;
    const av = decodeAvatar(r.avatar);
    components.push({
      id: "root",
      component: "Card",
      title: `新角色草案 · @${r.roleId} (${r.displayName})`,
      avatar: r.avatar,
      tone,
      badge,
      badgeTone: tone,
      children: rootChildren,
    });
    components.push({
      id: "meta_grid",
      component: "Grid",
      columns: 2,
      children: ["kv_id", "kv_av", "kv_iso", "kv_team"],
    });
    components.push({ id: "kv_id", component: "KeyValue", label: "定位", value: r.title });
    components.push({ id: "kv_av", component: "KeyValue", label: "头像", value: `${av.emoji} ${av.colorName}` });
    components.push({
      id: "kv_iso",
      component: "KeyValue",
      label: "代码隔离",
      value: r.isolation === "worktree" ? "独立 Worktree 分支" : "纯会话（不改仓库）",
    });
    components.push({
      id: "kv_team",
      component: "KeyValue",
      label: "加入团队",
      value: r.targetTeamId ? r.targetTeamId : "独立角色（稍后可编入团队）",
    });
    components.push({ id: "desc", component: "Text", text: r.description, style: "body" });
    components.push({
      id: "prompt_col",
      component: "Collapsible",
      title: "查看生成的 System Prompt",
      defaultExpanded: false,
      children: ["prompt_txt"],
    });
    components.push({ id: "prompt_txt", component: "Text", text: r.basePrompt.slice(0, 600), style: "caption", tone: "muted" });
    rootChildren.push("meta_grid", "desc", "prompt_col");
  } else if (prop.kind === "team" && prop.teamDraft) {
    const t = prop.teamDraft;
    components.push({
      id: "root",
      component: "Card",
      title: `新团队草案 · ${t.name}`,
      avatar: t.avatar,
      tone,
      badge,
      badgeTone: tone,
      children: rootChildren,
    });
    components.push({ id: "tdesc", component: "Text", text: t.description, style: "body" });
    const allMembers = [t.leader, ...t.members];
    const memberCards: string[] = [];
    allMembers.forEach((m, idx) => {
      const cid = `pm_${idx}`;
      const bid = `pmb_${idx}`;
      memberCards.push(cid);
      components.push({
        id: cid,
        component: "Card",
        title: `@${m.roleId} · ${m.displayName}`,
        avatar: m.avatar,
        tone: idx === 0 ? "primary" : "muted",
        badge: idx === 0 ? "Leader" : m.isolation === "worktree" ? "Worktree" : "成员",
        badgeTone: idx === 0 ? "primary" : "muted",
        children: [bid],
      });
      components.push({
        id: bid,
        component: "Text",
        text: `${m.title}：${m.description}`.slice(0, 120),
        style: "caption",
        tone: "muted",
      });
    });
    components.push({ id: "mgrid", component: "Grid", columns: 2, children: memberCards });
    rootChildren.push("tdesc", "mgrid");
  }

  if (params.resultNote) {
    components.push({
      id: "res_note",
      component: "Callout",
      tone: status === "confirmed" ? "success" : "muted",
      text: params.resultNote,
    });
    rootChildren.push("res_note");
  }

  if (isPending) {
    components.push({
      id: "act_row",
      component: "Row",
      children: ["btn_ok", "btn_no"],
    });
    components.push({
      id: "btn_ok",
      component: "Button",
      label: prop.kind === "team" ? "确认组建团队并上线" : "确认创建并上线",
      actionId: `confirm_proposal:${prop.proposalId}`,
      tone: "primary",
    });
    components.push({
      id: "btn_no",
      component: "Button",
      label: "放弃",
      actionId: `dismiss_proposal:${prop.proposalId}`,
      tone: "muted",
    });
    rootChildren.push("act_row");
  }

  return [
    { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: params.surfaceId, components } },
  ];
}

export function buildBoardPageSurface(params: {
  guide: RoleProfile;
  roles: RoleProfile[];
  teams: TeamProfile[];
  projects: ProjectConfig[];
  tasks: TaskRunRecord[];
  pendingProposals: PendingProposal[];
  activeJobsByBot: Set<string>;
  teamFilter: string;
  projectFilter: string;
  notice: string;
  resolveExec: (role: RoleProfile) => A2uiResolvedExec;
}): unknown[] {
  const surfaceId = "team-bot-board";
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];
  const dataModel: Record<string, unknown> = {
    aiTeamBrief: "",
    newTitle: "",
    newPrompt: "",
    newTeamId: params.teamFilter || params.teams[0]?.teamId || "",
    newProjectId: params.projectFilter && params.projectFilter !== "__scratch__" ? params.projectFilter : "",
  };

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  // Pending proposals banner at top so user can confirm right on the board too.
  const latestProp = params.pendingProposals[0];
  if (latestProp) {
    const pChildren: string[] = [];
    const title =
      latestProp.kind === "team" && latestProp.teamDraft
        ? `待确认团队草案 · ${latestProp.teamDraft.name}`
        : latestProp.roleDraft
          ? `待确认角色草案 · @${latestProp.roleDraft.roleId} (${latestProp.roleDraft.displayName})`
          : "待确认草案";
    const avatar =
      latestProp.kind === "team" ? latestProp.teamDraft?.avatar : latestProp.roleDraft?.avatar;
    components.push({
      id: "pending_prop_card",
      component: "Card",
      title,
      ...(typeof avatar === "number" ? { avatar } : {}),
      tone: "primary",
      badge: "AI 草案待确认",
      badgeTone: "primary",
      children: pChildren,
    });
    components.push({ id: "pp_sum", component: "Text", text: latestProp.summary.slice(0, 200), style: "body" });
    components.push({ id: "pp_btns", component: "Row", children: ["pp_ok", "pp_no"] });
    components.push({
      id: "pp_ok",
      component: "Button",
      label: latestProp.kind === "team" ? "确认组建团队并上线" : "确认创建角色并上线",
      actionId: `confirm_proposal:${latestProp.proposalId}`,
      tone: "primary",
    });
    components.push({
      id: "pp_no",
      component: "Button",
      label: "放弃草案",
      actionId: `dismiss_proposal:${latestProp.proposalId}`,
      tone: "muted",
    });
    pChildren.push("pp_sum", "pp_btns");
    rootChildren.push("pending_prop_card");
  }

  // ZERO-ROLE COLD-START ONBOARDING EXPERIENCE
  if (params.roles.length === 0) {
    components.push({
      id: "onboard_hero",
      component: "Card",
      title: `欢迎来到 Team Bot · 与 @${GUIDE_BOT_ID} 一起从零组建团队`,
      ...roleAvatarImageProp(params.guide),
      tone: "primary",
      badge: "零角色引导",
      badgeTone: "primary",
      children: ["ob_intro", "ob_tip"],
    });
    components.push({
      id: "ob_intro",
      component: "Text",
      text: "当前尚未创建自定义角色。你可以用一句话让 AI 直接组建带 Leader 的专属团队，或一键套用精选模板，也可以在群聊 / 单聊里直接 @guide 对话，边聊边招兵买马。",
      style: "body",
    });
    components.push({
      id: "ob_tip",
      component: "Callout",
      tone: "muted",
      title: "对话式建队示例",
      text: "在聊天里发送：@guide 帮我组建一个全栈研发团队，或者 @guide 帮我招一个 Android Compose 工程师，头像用狐狸",
    });
    rootChildren.push("onboard_hero");

    // AI one-sentence team generator right on onboarding board (with clickable starter chips)
    const starterBtnIds: string[] = [];
    for (const preset of STARTER_TEAM_BRIEFS) {
      const pid = `ob_st_${preset.id}`;
      starterBtnIds.push(pid);
      components.push({
        id: pid,
        component: "Button",
        label: `✨ ${preset.label}`,
        actionId: `ai_starter_team:${preset.id}`,
        tone: "default",
      });
    }
    components.push({
      id: "ob_ai_card",
      component: "Card",
      title: "AI 一句话智能建队（自动配 Leader、成员、头像与自治调度协议）",
      tone: "default",
      badge: "推荐",
      badgeTone: "success",
      children: ["ob_ai_input", "ob_ai_row", "ob_starter_row"],
    });
    components.push({
      id: "ob_ai_input",
      component: "TextInput",
      label: "描述你想组建的团队或目标场景",
      bindingPath: "aiTeamBrief",
      placeholder: "例如：独立开发全栈团队，包含技术负责人、移动端开发和 QA 测试",
      multiline: true,
      minLines: 2,
    });
    components.push({
      id: "ob_ai_row",
      component: "Row",
      children: ["ob_ai_team_btn", "ob_ai_role_btn"],
    });
    components.push({
      id: "ob_ai_team_btn",
      component: "Button",
      label: "AI 生成完整团队",
      actionId: "ai_generate_team",
      tone: "primary",
    });
    components.push({
      id: "ob_ai_role_btn",
      component: "Button",
      label: "仅生成单个角色",
      actionId: "ai_generate_role",
      tone: "default",
    });
    components.push({
      id: "ob_starter_row",
      component: "Row",
      children: starterBtnIds,
    });
    rootChildren.push("ob_ai_card");

    // 3 Curated Team Templates
    const tplIds: string[] = [];
    for (const tpl of TEAM_TEMPLATES) {
      const cid = `tpl_${tpl.templateId}`;
      const tid = `tpl_t_${tpl.templateId}`;
      const bid = `tpl_b_${tpl.templateId}`;
      tplIds.push(cid);
      components.push({
        id: cid,
        component: "Card",
        title: tpl.name,
        avatar: tpl.avatar,
        tone: "default",
        badge: `${1 + tpl.team.members.length} 位角色`,
        badgeTone: "muted",
        children: [tid, bid],
      });
      components.push({ id: tid, component: "Text", text: tpl.tagline, style: "caption", tone: "muted" });
      components.push({
        id: bid,
        component: "Button",
        label: "一键启用该团队",
        actionId: `apply_template:${tpl.templateId}`,
        tone: "primary",
      });
    }
    components.push({ id: "tpl_grid", component: "Grid", columns: 3, children: tplIds });
    rootChildren.push("tpl_grid");

    components.push({ id: "root", component: "Column", children: rootChildren });
    return [
      { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId, components } },
      { updateDataModel: { surfaceId, value: dataModel } },
    ];
  }

  // NORMAL MULTI-TEAM KANBAN BOARD
  const roleById = new Map<string, RoleProfile>([
    [GUIDE_BOT_ID, params.guide],
    ...params.roles.map((r) => [r.roleId, r] as const),
  ]);

  // 1. Team filter pills (when >= 1 teams exist)
  if (params.teams.length > 0) {
    const tChips: string[] = ["tf_all"];
    components.push({
      id: "tf_all",
      component: "Button",
      label: `全部团队 (${params.teams.length})`,
      actionId: "filter_team:",
      tone: params.teamFilter === "" ? "primary" : "default",
    });
    for (const t of params.teams.slice(0, 5)) {
      const fid = `tf_${t.teamId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      tChips.push(fid);
      components.push({
        id: fid,
        component: "Button",
        label: t.name.slice(0, 14),
        actionId: `filter_team:${t.teamId}`,
        tone: params.teamFilter === t.teamId ? "primary" : "default",
      });
    }
    components.push({ id: "team_filter_row", component: "Row", children: tChips });
    rootChildren.push("team_filter_row");
  }

  // 2. Role stations for active team (or all custom roles up to 6)
  const selectedTeam = params.teamFilter ? params.teams.find((t) => t.teamId === params.teamFilter) ?? null : null;
  const stationRoles = selectedTeam
    ? [selectedTeam.leaderRoleId, ...selectedTeam.memberRoleIds]
        .map((id) => roleById.get(id))
        .filter((r): r is RoleProfile => Boolean(r))
    : params.roles.slice(0, 6);

  const stationIds: string[] = [];
  for (const role of stationRoles) {
    const eff = params.resolveExec(role);
    const busy = params.activeJobsByBot.has(role.roleId);
    const isLeader = selectedTeam ? selectedTeam.leaderRoleId === role.roleId : role.isLeader;
    const cid = `st_${role.roleId}`;
    const mid = `stm_${role.roleId}`;
    const bid = `stb_${role.roleId}`;
    stationIds.push(cid);
    components.push({
      id: cid,
      component: "Card",
      title: `@${role.roleId} · ${role.displayName}`,
      ...roleAvatarImageProp(role),
      tone: busy ? "primary" : "default",
      badge: busy ? "● 执行中" : isLeader ? "★ Leader" : "● 空闲",
      badgeTone: busy ? "primary" : isLeader ? "success" : "muted",
      children: [mid, bid],
    });
    components.push({ id: mid, component: "Text", text: `${role.title} · ${eff.displayLabel}`, style: "caption", tone: "muted" });
    components.push({
      id: bid,
      component: "Badge",
      label: role.isolation === "worktree" ? "Worktree 隔离" : eff.inherited ? "跟随默认模型" : "独立模型",
      tone: eff.inherited ? "muted" : "primary",
    });
  }
  components.push({
    id: "stations_grid",
    component: "Grid",
    columns: Math.min(3, Math.max(1, stationIds.length)),
    children: stationIds,
  });
  rootChildren.push("stations_grid");

  // 3. Project filter pills
  if (params.projects.length > 0) {
    const pChips: string[] = ["pf_all", "pf_none"];
    components.push({
      id: "pf_all",
      component: "Button",
      label: "全部项目",
      actionId: "filter_project:",
      tone: params.projectFilter === "" ? "primary" : "default",
    });
    components.push({
      id: "pf_none",
      component: "Button",
      label: "无项目",
      actionId: "filter_project:__scratch__",
      tone: params.projectFilter === "__scratch__" ? "primary" : "default",
    });
    for (const p of params.projects.slice(0, 4)) {
      const fid = `pf_${p.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      pChips.push(fid);
      components.push({
        id: fid,
        component: "Button",
        label: p.name.slice(0, 14),
        actionId: `filter_project:${p.id}`,
        tone: params.projectFilter === p.id ? "primary" : "default",
      });
    }
    components.push({ id: "proj_filter_row", component: "Row", children: pChips });
    rootChildren.push("proj_filter_row");
  }

  // 4. Quick create task collapsible
  const teamSelectOpts = params.teams.map((t) => ({
    value: t.teamId,
    label: `${t.name} (Leader @${t.leaderRoleId})`,
  }));
  const projectSelectOpts = [
    { value: "", label: "不指定项目（无目录纯对话 / 由 Leader 推断）" },
    ...params.projects.map((p) => ({ value: p.id, label: `${p.name} (${p.baseBranch})` })),
  ];
  const compChildren: string[] = [];
  if (teamSelectOpts.length > 0) {
    components.push({
      id: "nt_team",
      component: "Select",
      label: "负责团队（由该团队 Leader 自动拆解调度）",
      bindingPath: "newTeamId",
      options: teamSelectOpts,
      defaultValue: dataModel.newTeamId,
    });
    compChildren.push("nt_team");
  }
  components.push(
    {
      id: "nt_proj",
      component: "Select",
      label: "所属项目（可选）",
      bindingPath: "newProjectId",
      options: projectSelectOpts,
      defaultValue: dataModel.newProjectId,
    },
    { id: "nt_title", component: "TextInput", label: "任务标题（可选）", bindingPath: "newTitle", placeholder: "例如：新增用户引导卡片与单测" },
    { id: "nt_prompt", component: "TextInput", label: "需求描述", bindingPath: "newPrompt", placeholder: "输入详细需求，Leader 将自动派单执行并同步群聊…", multiline: true, minLines: 2 },
    { id: "nt_btns", component: "Row", children: ["nt_run", "nt_queue"] },
    { id: "nt_run", component: "Button", label: "立即派单执行", actionId: "create_and_run_task", tone: "primary" },
    { id: "nt_queue", component: "Button", label: "仅加入待规划", actionId: "create_backlog_task", tone: "default" },
  );
  compChildren.push("nt_proj", "nt_title", "nt_prompt", "nt_btns");
  components.push({
    id: "composer_col",
    component: "Collapsible",
    title: "+ 新建任务（选团队 / 选项目，直接派单并同步群聊）",
    defaultExpanded: false,
    children: compChildren,
  });
  rootChildren.push("composer_col");

  // 5. 4-Lane Kanban Grid (2x2 for crisp readability within 24 KiB budget)
  const filteredTasks = params.tasks.filter((t) => {
    if (params.teamFilter && t.teamId !== params.teamFilter) return false;
    if (params.projectFilter === "__scratch__") return !t.projectPath;
    if (params.projectFilter) return t.projectId === params.projectFilter;
    return true;
  });

  const lanes: Array<{ key: TaskLane; title: string; empty: string }> = [
    { key: "backlog", title: "待规划 / 排队", empty: "暂无待规划任务" },
    { key: "developing", title: "执行中", empty: "当前无执行中任务" },
    { key: "review", title: "审查 / 待确认", empty: "当前无待审查或待合并任务" },
    { key: "done", title: "已完成 / 异常", empty: "暂无已完成记录" },
  ];

  const laneIds: string[] = [];
  for (const lane of lanes) {
    const laneTasks = filteredTasks.filter((t) => t.lane === lane.key).slice(0, 3);
    const lChildren: string[] = [];
    if (laneTasks.length === 0) {
      const eid = `emp_${lane.key}`;
      components.push({ id: eid, component: "Text", text: lane.empty, style: "caption", tone: "muted" });
      lChildren.push(eid);
    } else {
      laneTasks.forEach((t, idx) => {
        const pfx = `tk_${lane.key}_${idx}`;
        const ownerRole = roleById.get(t.roleId);
        const cardKids: string[] = [];
        const metaKids: string[] = [];
        const badgeText = t.verdict === "READY_TO_MERGE" ? "待人工合并" : t.verdict || `@${t.roleId}`;
        const badgeTone =
          t.verdict === "READY_TO_MERGE" ? "warning"
          : t.verdict === "PASS" || t.verdict === "MERGED" || t.verdict === "DONE" ? "success"
          : t.verdict?.includes("FAIL") || t.verdict?.includes("HALT") ? "danger"
          : "muted";
        components.push({
          id: `${pfx}_b`,
          component: "Badge",
          label: badgeText,
          tone: badgeTone,
        });
        metaKids.push(`${pfx}_b`);
        if (t.teamName) {
          components.push({ id: `${pfx}_tm`, component: "Badge", label: t.teamName.slice(0, 10), tone: "muted" });
          metaKids.push(`${pfx}_tm`);
        }
        if (t.projectName) {
          components.push({ id: `${pfx}_pr`, component: "Badge", label: t.projectName.slice(0, 12), tone: "primary" });
          metaKids.push(`${pfx}_pr`);
        }
        components.push({
          id: `${pfx}_m`,
          component: "Text",
          text: `${t.hops}/${t.maxHops} 棒 · ${formatClock(t.updatedAt)}`,
          style: "caption",
          tone: "muted",
        });
        metaKids.push(`${pfx}_m`);
        components.push({ id: `${pfx}_mr`, component: "Row", children: metaKids });
        cardKids.push(`${pfx}_mr`);

        if (t.summary) {
          components.push({ id: `${pfx}_s`, component: "Text", text: t.summary.slice(0, 140), style: "caption" });
          cardKids.push(`${pfx}_s`);
        }
        if (t.diffSummary && t.verdict === "READY_TO_MERGE") {
          components.push({
            id: `${pfx}_dc`,
            component: "Collapsible",
            title: "查看代码 Diff 预览",
            defaultExpanded: false,
            children: [`${pfx}_db`],
          });
          components.push({ id: `${pfx}_db`, component: "CodeBlock", language: "diff", code: t.diffSummary.slice(0, 700) });
          cardKids.push(`${pfx}_dc`);
        }
        if (t.timeline.length > 0) {
          const tlText = t.timeline
            .slice(-4)
            .map((e) => `${formatClock(e.at)} ${e.actor}: ${e.summary.slice(0, 48)}`)
            .join("\n");
          components.push({
            id: `${pfx}_tl`,
            component: "Collapsible",
            title: `交接时间线 (${t.timeline.length} 步)`,
            defaultExpanded: false,
            children: [`${pfx}_tlt`],
          });
          components.push({ id: `${pfx}_tlt`, component: "Text", text: tlText, style: "caption", tone: "muted" });
          cardKids.push(`${pfx}_tl`);
        }
        if (isHttpUrl(t.externalRef)) {
          components.push({
            id: `${pfx}_lk`,
            component: "Link",
            label: "查看 T3 线程",
            url: t.externalRef,
            subtitle: t.branch || undefined,
          });
          cardKids.push(`${pfx}_lk`);
        }

        const actKids: string[] = [];
        if (lane.key === "backlog") {
          components.push({ id: `${pfx}_go`, component: "Button", label: "派单执行", actionId: `dispatch_task:${t.runId}`, tone: "primary" });
          actKids.push(`${pfx}_go`);
        } else if (lane.key === "developing") {
          components.push({ id: `${pfx}_st`, component: "Button", label: "中断", actionId: `stop_task:${t.runId}`, tone: "danger" });
          actKids.push(`${pfx}_st`);
        } else if (lane.key === "review" && t.verdict === "READY_TO_MERGE") {
          components.push({ id: `${pfx}_mg`, component: "Button", label: "合并到基线", actionId: `merge_task:${t.runId}`, tone: "primary" });
          components.push({ id: `${pfx}_rt`, component: "Button", label: "退回返工", actionId: `retry_task:${t.runId}`, tone: "default" });
          components.push({ id: `${pfx}_ar`, component: "Button", label: "仅归档", actionId: `archive_task:${t.runId}`, tone: "muted" });
          actKids.push(`${pfx}_mg`, `${pfx}_rt`, `${pfx}_ar`);
        } else if (lane.key === "review") {
          components.push({ id: `${pfx}_ap`, component: "Button", label: "确认完成", actionId: `approve_task:${t.runId}`, tone: "primary" });
          components.push({ id: `${pfx}_rt`, component: "Button", label: "重跑", actionId: `retry_task:${t.runId}`, tone: "default" });
          actKids.push(`${pfx}_ap`, `${pfx}_rt`);
        }
        if (actKids.length > 0) {
          components.push({ id: `${pfx}_arow`, component: "Row", children: actKids });
          cardKids.push(`${pfx}_arow`);
        }

        components.push({
          id: pfx,
          component: "Card",
          title: t.title.slice(0, 42),
          ...roleAvatarImageProp(ownerRole),
          tone: t.verdict === "READY_TO_MERGE" ? "warning" : "default",
          children: cardKids,
        });
        lChildren.push(pfx);
      });
    }
    const lid = `lane_${lane.key}`;
    laneIds.push(lid);
    components.push({
      id: lid,
      component: "Card",
      title: `${lane.title} (${filteredTasks.filter((t) => t.lane === lane.key).length})`,
      tone: "muted",
      children: lChildren,
    });
  }

  components.push({ id: "kanban_grid", component: "Grid", columns: 2, children: laneIds });
  rootChildren.push("kanban_grid");

  components.push({
    id: "board_foot",
    component: "Row",
    children: ["btn_refresh_board", "btn_clear_done"],
  });
  components.push({ id: "btn_refresh_board", component: "Button", label: "刷新看板", actionId: "refresh_board", tone: "default" });
  components.push({ id: "btn_clear_done", component: "ConfirmAction", label: "清理已完成", confirmPrompt: "将清除所有已完成与历史异常任务记录。", actionId: "clear_done_tasks", tone: "danger" });
  rootChildren.push("board_foot");

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId, components } },
    { updateDataModel: { surfaceId, value: dataModel } },
  ];
}

export function buildStudioPageSurface(params: {
  guide: RoleProfile;
  roles: RoleProfile[];
  teams: TeamProfile[];
  groups?: A2uiHostGroupOption[];
  pendingProposals: PendingProposal[];
  selectedRoleId: string;
  selectedTeamId: string;
  allSkills: SkillDefinition[];
  agentCatalog: A2uiAgentOption[];
  globalDefaultLabel: string;
  autoReadRepoAgentsMd: boolean;
  notice: string;
  resolveExec: (role: RoleProfile) => A2uiResolvedExec;
}): unknown[] {
  const surfaceId = "team-bot-studio";
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];

  const allEditableRoles = [params.guide, ...params.roles];
  const currentRole =
    allEditableRoles.find((r) => r.roleId === params.selectedRoleId) ??
    params.roles[0] ??
    params.guide;
  const currentTeam = params.teams.find((t) => t.teamId === params.selectedTeamId) ?? params.teams[0] ?? null;

  const currentAgentKey = currentRole.runner
    ? `${currentRole.runner}::${currentRole.provider ?? ""}`
    : "";
  const currentModelKey = currentRole.model
    ? `${currentRole.provider ?? ""}::${currentRole.model}`
    : "";

  const dataModel: Record<string, unknown> = {
    aiBrief: "",
    aiTargetTeamId: currentTeam?.teamId ?? "",
    editRoleId: currentRole.roleId,
    roleDisplayName: currentRole.displayName,
    roleTitle: currentRole.title,
    roleDesc: currentRole.description,
    roleAvatar: currentRole.avatar,
    roleAvatarImage: currentRole.avatarFilePath ?? "",
    roleIsolation: currentRole.isolation === "worktree",
    roleReviewGate: Boolean(currentRole.reviewGate),
    roleAgentKey: currentAgentKey,
    roleModelKey: currentModelKey,
    rolePrompt: currentRole.basePrompt,
    autoReadRepoAgentsMd: params.autoReadRepoAgentsMd,
    newRoleId: "",
    newRoleName: "",
    newRoleTitle: "",
    newRoleDesc: "",
    newRoleAvatar: 24,
    newRoleWorktree: false,
    newTeamName: "",
    newTeamDesc: "",
    newTeamLeaderId: params.roles[0]?.roleId ?? "",
    newTeamMembersCsv: params.roles.slice(1).map((r) => r.roleId).join(", "),
    newTeamWorkflow: "leader_auto",
    editTeamName: currentTeam?.name ?? "",
    editTeamDesc: currentTeam?.description ?? "",
    editTeamLeaderId: currentTeam?.leaderRoleId ?? "",
    editTeamMembersCsv: currentTeam?.memberRoleIds.join(", ") ?? "",
    editTeamWorkflow: currentTeam?.workflowMode ?? "leader_auto",
    editTeamMaxSteps: String(currentTeam?.maxSteps ?? 6),
    editTeamTargetGroupId: params.groups?.[0]?.groupId ?? "",
    newSkillName: "",
    newSkillContent: "",
  };
  for (const sk of params.allSkills) {
    dataModel[`sk_${sk.id}`] = currentRole.enabledSkills.includes(sk.id);
  }

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  // 1. AI Smart Role / Team Generator Card + Pending Proposal Confirmation
  const aiChildren: string[] = ["ai_brief"];
  components.push({
    id: "ai_brief",
    component: "TextInput",
    label: "一句话描述想生成的角色或团队",
    bindingPath: "aiBrief",
    placeholder: "例如：招一个专注 Android Compose UI 的角色（狐狸头像），或组建一支产品设计团队",
    multiline: true,
    minLines: 2,
  });
  if (params.teams.length > 0) {
    components.push({
      id: "ai_target_team",
      component: "Select",
      label: "生成单角色时自动加入团队（可选）",
      bindingPath: "aiTargetTeamId",
      options: [
        { value: "", label: "暂不加入团队（作为独立角色）" },
        ...params.teams.map((t) => ({ value: t.teamId, label: t.name })),
      ],
      defaultValue: dataModel.aiTargetTeamId,
    });
    aiChildren.push("ai_target_team");
  }
  components.push({
    id: "ai_btn_row",
    component: "Row",
    children: ["btn_ai_role", "btn_ai_team", "btn_tpl_dev", "btn_tpl_pm"],
  });
  components.push({ id: "btn_ai_role", component: "Button", label: "AI 生成角色", actionId: "ai_generate_role", tone: "primary" });
  components.push({ id: "btn_ai_team", component: "Button", label: "AI 组建团队", actionId: "ai_generate_team", tone: "primary" });
  components.push({ id: "btn_tpl_dev", component: "Button", label: "+ 研发模板", actionId: "apply_template:dev-delivery", tone: "default" });
  components.push({ id: "btn_tpl_pm", component: "Button", label: "+ 产品模板", actionId: "apply_template:product-design", tone: "default" });
  aiChildren.push("ai_btn_row");
  components.push({
    id: "ai_gen_card",
    component: "Card",
    title: "AI 智能创建角色与团队",
    tone: "default",
    badge: "预览确认后上线",
    badgeTone: "success",
    children: aiChildren,
  });
  rootChildren.push("ai_gen_card");

  const latestProp = params.pendingProposals[0];
  if (latestProp) {
    const pTitle =
      latestProp.kind === "team" && latestProp.teamDraft
        ? `待确认团队 · ${latestProp.teamDraft.name}`
        : latestProp.roleDraft
          ? `待确认角色 · @${latestProp.roleDraft.roleId} (${latestProp.roleDraft.displayName})`
          : "待确认草案";
    const pAv = latestProp.kind === "team" ? latestProp.teamDraft?.avatar : latestProp.roleDraft?.avatar;
    components.push({
      id: "studio_prop",
      component: "Card",
      title: pTitle,
      ...(typeof pAv === "number" ? { avatar: pAv } : {}),
      tone: "primary",
      badge: "等待确认",
      badgeTone: "primary",
      children: ["sp_sum", "sp_row"],
    });
    components.push({ id: "sp_sum", component: "Text", text: latestProp.summary.slice(0, 260), style: "body" });
    components.push({ id: "sp_row", component: "Row", children: ["sp_ok", "sp_no"] });
    components.push({ id: "sp_ok", component: "Button", label: "确认创建并上线", actionId: `confirm_proposal:${latestProp.proposalId}`, tone: "primary" });
    components.push({ id: "sp_no", component: "Button", label: "放弃", actionId: `dismiss_proposal:${latestProp.proposalId}`, tone: "muted" });
    rootChildren.push("studio_prop");
  }

  // 2. Teams Management Card
  const teamSectionChildren: string[] = [];
  if (params.teams.length === 0) {
    components.push({
      id: "no_teams_txt",
      component: "Text",
      text: "尚未组建团队。可用上方 AI 一键建队、套用模板，或在下方手动组建团队并指定 Leader。",
      style: "caption",
      tone: "muted",
    });
    teamSectionChildren.push("no_teams_txt");
  } else {
    const tPickBtns: string[] = [];
    for (const t of params.teams.slice(0, 6)) {
      const bid = `st_pick_t_${t.teamId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      tPickBtns.push(bid);
      components.push({
        id: bid,
        component: "Button",
        label: t.name.slice(0, 14),
        actionId: `select_studio_team:${t.teamId}`,
        tone: currentTeam?.teamId === t.teamId ? "primary" : "default",
      });
    }
    components.push({ id: "team_pick_row", component: "Row", children: tPickBtns });
    teamSectionChildren.push("team_pick_row");

    if (currentTeam) {
      const roleOpts = params.roles.map((r) => ({ value: r.roleId, label: `@${r.roleId} · ${r.displayName}` }));
      const hostGroups = params.groups ?? [];
      components.push(
        { id: "et_grid", component: "Grid", columns: 2, children: ["et_name", "et_leader"] },
        { id: "et_name", component: "TextInput", label: "团队名称", bindingPath: "editTeamName", defaultValue: currentTeam.name },
        { id: "et_leader", component: "Select", label: "团队 Leader（闭环自治调度）", bindingPath: "editTeamLeaderId", options: roleOpts, defaultValue: currentTeam.leaderRoleId },
        { id: "et_mgrid", component: "Grid", columns: 2, children: ["et_members", "et_steps"] },
        { id: "et_members", component: "TextInput", label: "团队成员 ID（逗号分隔）", bindingPath: "editTeamMembersCsv", placeholder: "例如：coder, reviewer", defaultValue: currentTeam.memberRoleIds.join(", ") },
        { id: "et_steps", component: "TextInput", label: "自治调度步数上限（2~12）", bindingPath: "editTeamMaxSteps", defaultValue: String(currentTeam.maxSteps ?? 6) },
        { id: "et_desc", component: "TextInput", label: "团队定位说明", bindingPath: "editTeamDesc", defaultValue: currentTeam.description },
        { id: "et_actions", component: "Row", children: ["et_save", "et_mkgrp", "et_del"] },
        { id: "et_save", component: "Button", label: "保存团队", actionId: `save_team:${currentTeam.teamId}`, tone: "primary" },
        { id: "et_mkgrp", component: "Button", label: "一键建团队专属群", actionId: `create_team_group:${currentTeam.teamId}`, tone: "default" },
        { id: "et_del", component: "ConfirmAction", label: "解散团队", confirmPrompt: `仅解散团队「${currentTeam.name}」，成员角色本身会保留。`, actionId: `delete_team:${currentTeam.teamId}`, tone: "danger" },
      );
      teamSectionChildren.push("et_grid", "et_mgrid", "et_desc", "et_actions");

      if (hostGroups.length > 0) {
        const teamBotIds = [currentTeam.leaderRoleId, ...currentTeam.memberRoleIds];
        components.push(
          { id: "et_grp_row", component: "Row", children: ["et_grp_sel", "et_grp_btn"] },
          {
            id: "et_grp_sel",
            component: "Select",
            label: "拉整支团队进入已有群聊",
            bindingPath: "editTeamTargetGroupId",
            options: hostGroups.map((g) => {
              const seatedCount = teamBotIds.filter((id) => g.seatedBotIds.includes(id)).length;
              return { value: g.groupId, label: `${g.name}（已入驻 ${seatedCount}/${teamBotIds.length}）` };
            }),
            defaultValue: dataModel.editTeamTargetGroupId,
          },
          { id: "et_grp_btn", component: "Button", label: "拉整队进该群", actionId: `seat_team_in_group:${currentTeam.teamId}`, tone: "primary" },
        );
        teamSectionChildren.push("et_grp_row");
      }
    }
  }

  if (params.roles.length > 0) {
    const roleOpts = params.roles.map((r) => ({ value: r.roleId, label: `@${r.roleId} · ${r.displayName}` }));
    components.push(
      {
        id: "new_team_col",
        component: "Collapsible",
        title: "+ 手动组建新团队",
        defaultExpanded: false,
        children: ["nt_name", "nt_leader", "nt_members", "nt_desc", "nt_create_btn"],
      },
      { id: "nt_name", component: "TextInput", label: "新团队名称", bindingPath: "newTeamName", placeholder: "例如：增长运营团队" },
      { id: "nt_leader", component: "Select", label: "指定 Leader", bindingPath: "newTeamLeaderId", options: roleOpts, defaultValue: dataModel.newTeamLeaderId },
      { id: "nt_members", component: "TextInput", label: "成员角色 ID（逗号分隔）", bindingPath: "newTeamMembersCsv", placeholder: "例如：analyst, writer" },
      { id: "nt_desc", component: "TextInput", label: "团队职责描述", bindingPath: "newTeamDesc", placeholder: "描述这个团队负责什么类型的任务" },
      { id: "nt_create_btn", component: "Button", label: "创建团队", actionId: "create_team", tone: "primary" },
    );
    teamSectionChildren.push("new_team_col");
  }

  components.push({
    id: "teams_card",
    component: "Card",
    title: `团队编组 (${params.teams.length})`,
    tone: "default",
    children: teamSectionChildren,
  });
  rootChildren.push("teams_card");

  // 3. Unified Role Profile Studio (Avatar + Identity + Model + Prompt + Skills)
  const roleSwitchBtns: string[] = [];
  for (const r of allEditableRoles.slice(0, 8)) {
    const bid = `sr_${r.roleId}`;
    roleSwitchBtns.push(bid);
    components.push({
      id: bid,
      component: "Button",
      label: r.isBuiltinGuide ? `@${r.roleId} 向导` : `@${r.roleId}`,
      actionId: `select_studio_role:${r.roleId}`,
      tone: currentRole.roleId === r.roleId ? "primary" : "default",
    });
  }
  components.push({ id: "role_switch_row", component: "Row", children: roleSwitchBtns });

  // Agent -> Model 2-level options
  const agentOptions: Array<{ value: string; label: string }> = [
    { value: "", label: `跟随全局默认（${params.globalDefaultLabel}）` },
    ...params.agentCatalog.map((a) => ({ value: a.key, label: a.label })),
  ];
  const modelOptions: Array<{ value: string; label: string; group?: string }> = [
    { value: "", label: "跟随智能体默认模型" },
  ];
  const seenModelVals = new Set<string>();
  for (const a of params.agentCatalog) {
    for (const m of a.models) {
      if (!seenModelVals.has(m.value)) {
        seenModelVals.add(m.value);
        modelOptions.push({ value: m.value, label: m.label, group: a.key });
      }
    }
  }
  if (currentModelKey && !seenModelVals.has(currentModelKey)) {
    modelOptions.push({ value: currentModelKey, label: currentRole.model ?? currentModelKey, group: currentAgentKey || undefined });
  }

  const skillSwitches: string[] = [];
  for (const sk of params.allSkills.slice(0, 8)) {
    const sid = `rsk_${sk.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    skillSwitches.push(sid);
    components.push({
      id: sid,
      component: "Switch",
      label: sk.builtin ? sk.name : `${sk.name}（自定义）`,
      bindingPath: `sk_${sk.id}`,
      defaultChecked: currentRole.enabledSkills.includes(sk.id),
    });
  }

  const roleEditorKids: string[] = [
    "role_switch_row",
    "role_avatar_picker",
    "role_id_grid",
    "role_desc_in",
    "role_model_grid",
    "role_iso_sw",
    "role_rev_sw",
    "role_prompt_in",
    "role_skills_grid",
    "role_save_row",
  ];
  components.push(
    {
      id: "role_avatar_picker",
      component: "AvatarPicker",
      label: `角色头像（@${currentRole.roleId} · 聊天气泡与看板同步生效）`,
      bindingPath: "roleAvatar",
      defaultAvatar: currentRole.avatar,
      imageBindingPath: "roleAvatarImage",
      defaultImagePath: currentRole.avatarFilePath ?? "",
      previewName: currentRole.displayName,
    },
    { id: "role_id_grid", component: "Grid", columns: 2, children: ["role_name_in", "role_title_in"] },
    { id: "role_name_in", component: "TextInput", label: "显示名称", bindingPath: "roleDisplayName", defaultValue: currentRole.displayName },
    { id: "role_title_in", component: "TextInput", label: "角色定位", bindingPath: "roleTitle", defaultValue: currentRole.title },
    { id: "role_desc_in", component: "TextInput", label: "职责描述（供 Leader 识别分工）", bindingPath: "roleDesc", defaultValue: currentRole.description },
    { id: "role_model_grid", component: "Grid", columns: 2, children: ["role_agent_sel", "role_model_sel"] },
    { id: "role_agent_sel", component: "Select", label: "智能体引擎", bindingPath: "roleAgentKey", options: agentOptions, defaultValue: currentAgentKey },
    { id: "role_model_sel", component: "Select", label: "模型（按智能体联动过滤）", bindingPath: "roleModelKey", options: modelOptions, defaultValue: currentModelKey, filterByPath: "roleAgentKey" },
    { id: "role_iso_sw", component: "Switch", label: "启用独立 Git Worktree 分支隔离（写代码角色建议开启）", bindingPath: "roleIsolation", defaultChecked: currentRole.isolation === "worktree" },
    { id: "role_rev_sw", component: "Switch", label: "设为独立审查关卡（输出 PASS / REJECT 结论并触发自动返工）", bindingPath: "roleReviewGate", defaultChecked: Boolean(currentRole.reviewGate) },
    { id: "role_prompt_in", component: "TextInput", label: "System Prompt", bindingPath: "rolePrompt", defaultValue: currentRole.basePrompt, multiline: true, minLines: 4 },
    { id: "role_skills_grid", component: "Grid", columns: 2, children: skillSwitches },
  );

  const roleActionBtns: string[] = ["btn_save_role"];
  components.push({ id: "btn_save_role", component: "Button", label: "保存角色档案（实时同步 Bot 与头像）", actionId: `save_role_profile:${currentRole.roleId}`, tone: "primary" });
  if (!currentRole.isBuiltinGuide) {
    components.push({
      id: "btn_del_role",
      component: "ConfirmAction",
      label: "删除该角色",
      confirmPrompt: `确认删除 @${currentRole.roleId}（${currentRole.displayName}）？该 Bot 将立即下线。`,
      actionId: `delete_role:${currentRole.roleId}`,
      tone: "danger",
    });
    roleActionBtns.push("btn_del_role");
  }
  components.push({ id: "role_save_row", component: "Row", children: roleActionBtns });

  const effExec = params.resolveExec(currentRole);
  components.push({
    id: "role_editor_card",
    component: "Card",
    title: `角色档案 · @${currentRole.roleId} (${currentRole.displayName})`,
    ...roleAvatarImageProp(currentRole),
    tone: "default",
    badge: effExec.displayLabel,
    badgeTone: effExec.inherited ? "muted" : "primary",
    children: roleEditorKids,
  });
  rootChildren.push("role_editor_card");

  // 4. Manual Create Role + Reset to Zero-Role Guide Mode
  components.push(
    {
      id: "new_role_col",
      component: "Collapsible",
      title: "+ 手动新建角色",
      defaultExpanded: false,
      children: ["nr_grid", "nr_desc", "nr_av", "nr_iso", "nr_btn"],
    },
    { id: "nr_grid", component: "Grid", columns: 2, children: ["nr_id", "nr_name"] },
    { id: "nr_id", component: "TextInput", label: "角色 ID（英文小写，用于 @）", bindingPath: "newRoleId", placeholder: "例如：ui-dev" },
    { id: "nr_name", component: "TextInput", label: "显示名称", bindingPath: "newRoleName", placeholder: "例如：界面工程师" },
    { id: "nr_desc", component: "TextInput", label: "职责描述", bindingPath: "newRoleDesc", placeholder: "描述该角色擅长的领域与工作职责" },
    { id: "nr_av", component: "AvatarPicker", label: "选择角色头像", bindingPath: "newRoleAvatar", defaultAvatar: 24, previewName: "新角色" },
    { id: "nr_iso", component: "Switch", label: "需要独立 Worktree 改代码", bindingPath: "newRoleWorktree", defaultChecked: false },
    { id: "nr_btn", component: "Button", label: "创建并上线 Bot", actionId: "create_manual_role", tone: "primary" },
  );
  rootChildren.push("new_role_col");

  if (params.roles.length > 0) {
    components.push({
      id: "studio_footer",
      component: "Row",
      children: ["btn_reset_zero"],
    });
    components.push({
      id: "btn_reset_zero",
      component: "ConfirmAction",
      label: "清空所有角色（回到零角色引导态）",
      confirmPrompt: "将移除当前所有自定义角色与团队，仅保留默认引导官 @guide。",
      actionId: "reset_to_zero_roles",
      tone: "danger",
    });
    rootChildren.push("studio_footer");
  }

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId, components } },
    { updateDataModel: { surfaceId, value: dataModel } },
  ];
}

export function buildProjectsPageSurface(params: {
  projects: ProjectConfig[];
  notice: string;
}): unknown[] {
  const projects = params.projects;
  const dataModel: Record<string, unknown> = {
    new_project_path: "",
    new_project_name: "",
    new_project_aliases: "",
    new_project_branch: "main",
    new_project_instructions: "",
    new_project_agents_md: true,
  };
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];

  if (params.notice) {
    rootChildren.push("proj_notice");
    components.push({
      id: "proj_notice",
      component: "Callout",
      title: "状态提示",
      text: params.notice,
      tone: "success",
    });
  } else {
    rootChildren.push("proj_hint");
    components.push({
      id: "proj_hint",
      component: "Callout",
      title: "项目一等公民（不绑死角色、团队与群聊）",
      text: "在任意 1:1 或群聊里使用 #项目名 / #别名 或自然语言提及项目，团队 Leader 会自动识别并按项目隔离线程；不提项目时默认无目录纯对话。",
      tone: "muted",
    });
  }

  if (projects.length > 0) {
    const projTabs: Array<{ id: string; label: string; child: string }> = [];
    for (const p of projects.slice(0, 8)) {
      dataModel[`proj_${p.id}_name`] = p.name;
      dataModel[`proj_${p.id}_aliases`] = p.aliases.join(", ");
      dataModel[`proj_${p.id}_branch`] = p.baseBranch;
      dataModel[`proj_${p.id}_instructions`] = p.instructions;
      dataModel[`proj_${p.id}_agents_md`] = p.autoReadAgentsMd;

      projTabs.push({ id: `prtab_${p.id}`, label: p.name, child: `prpanel_${p.id}` });
      components.push(
        {
          id: `prpanel_${p.id}`,
          component: "Column",
          children: [
            `pr_path_${p.id}`,
            `pr_grid_${p.id}`,
            `pr_aliases_${p.id}`,
            `pr_agents_${p.id}`,
            `pr_inst_${p.id}`,
            `pr_acts_${p.id}`,
          ],
        },
        { id: `pr_path_${p.id}`, component: "KeyValue", label: "本地目录", value: p.path },
        { id: `pr_grid_${p.id}`, component: "Grid", columns: 2, children: [`pr_name_${p.id}`, `pr_branch_${p.id}`] },
        { id: `pr_name_${p.id}`, component: "TextInput", label: "项目名称", bindingPath: `proj_${p.id}_name`, defaultValue: p.name },
        { id: `pr_branch_${p.id}`, component: "TextInput", label: "默认基线分支（合并目标）", bindingPath: `proj_${p.id}_branch`, defaultValue: p.baseBranch },
        { id: `pr_aliases_${p.id}`, component: "TextInput", label: "聊天别名（逗号分隔，用于 #别名 或自然语言识别）", bindingPath: `proj_${p.id}_aliases`, placeholder: "例如：榫卯, tenon, 移动端", defaultValue: p.aliases.join(", ") },
        { id: `pr_agents_${p.id}`, component: "Switch", label: "执行时自动读取仓库根目录 AGENTS.md / CLAUDE.md", bindingPath: `proj_${p.id}_agents_md`, defaultChecked: p.autoReadAgentsMd },
        { id: `pr_inst_${p.id}`, component: "TextInput", label: "项目专属规则 / 补充说明（可选）", bindingPath: `proj_${p.id}_instructions`, placeholder: "例如：运行 pnpm test 验收，禁止改动 migrations/", defaultValue: p.instructions, multiline: true, minLines: 3 },
        { id: `pr_acts_${p.id}`, component: "Row", children: [`pr_del_${p.id}`, `pr_save_${p.id}`] },
        { id: `pr_del_${p.id}`, component: "ConfirmAction", label: "移出列表", confirmPrompt: `仅从项目列表移出「${p.name}」（不删除本地文件），确认？`, actionId: `delete_project:${p.id}`, tone: "danger" },
        { id: `pr_save_${p.id}`, component: "Button", label: "保存项目配置", actionId: `save_project:${p.id}`, tone: "primary" },
      );
    }
    rootChildren.push("projects_card");
    components.push(
      { id: "projects_card", component: "Card", title: `已关联项目（${projects.length}）`, children: ["projects_tabs"] },
      { id: "projects_tabs", component: "Tabs", tabs: projTabs },
    );
  }

  rootChildren.push("add_project_drawer", "proj_footer_acts");
  components.push(
    {
      id: "add_project_drawer",
      component: "Collapsible",
      title: "+ 添加本地仓库项目（自动注册到 T3 Code）",
      defaultExpanded: projects.length === 0,
      children: ["inp_new_proj_path", "new_proj_grid", "inp_new_proj_aliases", "sw_new_proj_agents", "inp_new_proj_inst", "new_proj_acts"],
    },
    { id: "inp_new_proj_path", component: "TextInput", label: "本地仓库绝对路径", bindingPath: "new_project_path", placeholder: "/Users/yourname/code/my-project", defaultValue: "" },
    { id: "new_proj_grid", component: "Grid", columns: 2, children: ["inp_new_proj_name", "inp_new_proj_branch"] },
    { id: "inp_new_proj_name", component: "TextInput", label: "项目名称（留空自动取目录名）", bindingPath: "new_project_name", placeholder: "my-project", defaultValue: "" },
    { id: "inp_new_proj_branch", component: "TextInput", label: "默认基线分支", bindingPath: "new_project_branch", defaultValue: "main" },
    { id: "inp_new_proj_aliases", component: "TextInput", label: "聊天别名（逗号分隔，可选）", bindingPath: "new_project_aliases", placeholder: "例如：主仓, 客户端", defaultValue: "" },
    { id: "sw_new_proj_agents", component: "Switch", label: "自动读取仓库 AGENTS.md / CLAUDE.md", bindingPath: "new_project_agents_md", defaultChecked: true },
    { id: "inp_new_proj_inst", component: "TextInput", label: "项目专属规则（可选）", bindingPath: "new_project_instructions", placeholder: "测试命令、代码规范等…", defaultValue: "", multiline: true, minLines: 2 },
    { id: "new_proj_acts", component: "Row", children: ["btn_add_proj"] },
    { id: "btn_add_proj", component: "Button", label: "添加项目", actionId: "add_project", tone: "primary" },
    { id: "proj_footer_acts", component: "Row", children: ["btn_sync_proj"] },
    { id: "btn_sync_proj", component: "Button", label: "同步 T3 Code 项目", actionId: "sync_projects", tone: "muted" },
  );

  components.unshift({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId: "team-bot-projects", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: "team-bot-projects", components } },
    { updateDataModel: { surfaceId: "team-bot-projects", value: dataModel } },
  ];
}
