// SPDX-License-Identifier: GPL-3.0-only

import type { ProjectConfig } from "./project-store.ts";
import type { SkillDefinition } from "./prompt-store.ts";
import type { TaskLane, TaskRunRecord } from "./state-store.ts";
import {
  decodeAvatar,
  getTemplatePreview,
  GUIDE_BOT_ID,
  ROLE_TEMPLATES,
  TEAM_TEMPLATES,
  TEMPLATE_CATEGORIES,
  type PendingProposal,
  type RoleProfile,
  type RoleTemplateDefinition,
  type TeamProfile,
  type TeamTemplateDefinition,
  type TemplateCategory,
} from "./team-store.ts";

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

export interface A2uiHostGroupOption {
  groupId: string;
  name: string;
  seatedBotIds: string[];
}

export type StudioViewMode = "home" | "create" | "templates" | "edit_role" | "edit_team";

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

export function encodeUnifiedModelKey(runner: string, provider?: string, model?: string): string {
  const r = runner.trim();
  const p = (provider ?? "").trim();
  const m = (model ?? "").trim();
  if (!r && !p && !m) return "";
  if (r && p && m) return `${r}::${p}::${m}`;
  if (r && m) return `${r}::${m}`;
  if (p && m) return `::${p}::${m}`;
  return r || m;
}

function buildUnifiedModelOptions(
  agentCatalog: A2uiAgentOption[],
  globalDefaultLabel: string,
  currentValue?: string,
  currentFallbackLabel?: string,
): Array<{ value: string; label: string }> {
  const opts: Array<{ value: string; label: string }> = [
    { value: "", label: `默认 · ${globalDefaultLabel}` },
  ];
  const seen = new Set<string>([""]);
  for (const a of agentCatalog) {
    if (a.models.length === 0) {
      if (!seen.has(a.runner)) {
        seen.add(a.runner);
        opts.push({ value: a.runner, label: a.label });
      }
      continue;
    }
    for (const m of a.models) {
      const val = `${a.runner}::${m.value}`;
      if (!seen.has(val)) {
        seen.add(val);
        const prefix = a.label.replace(/\s*\([^)]*\)$/, "").trim();
        opts.push({ value: val, label: `${prefix} · ${m.label}` });
      }
    }
  }
  if (currentValue && !seen.has(currentValue)) {
    opts.push({ value: currentValue, label: currentFallbackLabel || currentValue });
  }
  return opts;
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
    components.push(
      { id: "stop_row", component: "Row", children: ["btn_stop"] },
      { id: "btn_stop", component: "Button", label: "中断协作", actionId: "stop_pipeline", tone: "danger" },
    );
    rootChildren.push("stop_row");
  } else if (params.readyToMergeRunId) {
    components.push(
      { id: "merge_row", component: "Row", children: ["btn_merge", "btn_retry", "btn_archive"] },
      { id: "btn_merge", component: "Button", label: `合并到 ${params.baseBranch || "main"}`, actionId: `merge_task:${params.readyToMergeRunId}`, tone: "primary" },
      { id: "btn_retry", component: "Button", label: "退回返工", actionId: `retry_task:${params.readyToMergeRunId}`, tone: "default" },
      { id: "btn_archive", component: "Button", label: "仅归档", actionId: `archive_task:${params.readyToMergeRunId}`, tone: "muted" },
    );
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
    components.push(
      { id: "root", component: "Card", title: `新角色草案 · @${r.roleId} (${r.displayName})`, avatar: r.avatar, tone, badge, badgeTone: tone, children: rootChildren },
      { id: "meta_grid", component: "Grid", columns: 2, children: ["kv_id", "kv_av", "kv_iso", "kv_team"] },
      { id: "kv_id", component: "KeyValue", label: "定位", value: r.title },
      { id: "kv_av", component: "KeyValue", label: "头像", value: `${av.emoji} ${av.colorName}` },
      { id: "kv_iso", component: "KeyValue", label: "代码隔离", value: r.isolation === "worktree" ? "独立 Worktree 分支" : "纯会话" },
      { id: "kv_team", component: "KeyValue", label: "加入团队", value: r.targetTeamId ? r.targetTeamId : "独立角色" },
      { id: "desc", component: "Text", text: r.description, style: "body" },
    );
    rootChildren.push("meta_grid", "desc");
  } else if (prop.kind === "team" && prop.teamDraft) {
    const t = prop.teamDraft;
    components.push(
      { id: "root", component: "Card", title: `新团队草案 · ${t.name}`, avatar: t.avatar, tone, badge, badgeTone: tone, children: rootChildren },
      { id: "tdesc", component: "Text", text: t.description, style: "body" },
    );
    const allMembers = [t.leader, ...t.members];
    const memberCards: string[] = [];
    allMembers.forEach((m, idx) => {
      const cid = `pm_${idx}`;
      const bid = `pmb_${idx}`;
      memberCards.push(cid);
      components.push(
        { id: cid, component: "Card", title: `@${m.roleId} · ${m.displayName}`, avatar: m.avatar, tone: idx === 0 ? "primary" : "muted", badge: idx === 0 ? "Leader" : m.isolation === "worktree" ? "Worktree" : "成员", badgeTone: idx === 0 ? "primary" : "muted", children: [bid] },
        { id: bid, component: "Text", text: `${m.title}：${m.description}`.slice(0, 120), style: "caption", tone: "muted" },
      );
    });
    components.push({ id: "mgrid", component: "Grid", columns: 2, children: memberCards });
    rootChildren.push("tdesc", "mgrid");
  }

  if (params.resultNote) {
    components.push({ id: "res_note", component: "Callout", tone: status === "confirmed" ? "success" : "muted", text: params.resultNote });
    rootChildren.push("res_note");
  }

  if (isPending) {
    components.push(
      { id: "act_row", component: "Row", children: ["btn_ok", "btn_no"] },
      { id: "btn_ok", component: "Button", label: prop.kind === "team" ? "确认组建团队并上线" : "确认创建并上线", actionId: `confirm_proposal:${prop.proposalId}`, tone: "primary" },
      { id: "btn_no", component: "Button", label: "放弃", actionId: `dismiss_proposal:${prop.proposalId}`, tone: "muted" },
    );
    rootChildren.push("act_row");
  }

  return [
    { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: params.surfaceId, components } },
  ];
}

// ---------------------------------------------------------------------------
// Shared Orca-style Minimal Create & Split-Pane Template Gallery Builders
// ---------------------------------------------------------------------------

function buildMinimalCreateView(params: {
  surfaceId: string;
  createKind: "role" | "team";
  teams: TeamProfile[];
  agentCatalog: A2uiAgentOption[];
  globalDefaultLabel: string;
  notice: string;
}): unknown[] {
  const isTeam = params.createKind === "team";
  const modelOptions = buildUnifiedModelOptions(params.agentCatalog, params.globalDefaultLabel);
  const dataModel: Record<string, unknown> = {
    createKind: params.createKind,
    quickAvatar: isTeam ? 6 : 24, // 茶青🦊 for team, 湖蓝🐼 for role
    quickAvatarImage: "",
    quickName: "",
    quickBrief: "",
    quickModelKey: "",
    quickTargetTeamId: "",
    quickAutoGroup: true,
    quickRoleId: "",
    quickWorktree: false,
    quickReviewGate: false,
    quickPrompt: "",
  };

  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  // Clean header bar inside the centered 560dp modal card (matching Prototype View ① & Orca Screenshot 3)
  const cardKids: string[] = ["cr_head", "cr_av", "cr_brief", "cr_bottom_grid", "cr_adv_col", "cr_foot"];
  components.push(
    { id: "cr_head", component: "Row", align: "between", children: ["cr_back", "cr_mode_row"] },
    { id: "cr_back", component: "Button", label: "← 返回", actionId: "open_studio_home", tone: "default" },
    { id: "cr_mode_row", component: "Row", children: ["cr_mode_role", "cr_mode_team"] },
    { id: "cr_mode_role", component: "Button", label: "单个角色", actionId: "open_create_role", tone: !isTeam ? "primary" : "default" },
    { id: "cr_mode_team", component: "Button", label: "协作团队", actionId: "open_create_team", tone: isTeam ? "primary" : "default" },
    {
      id: "cr_av",
      component: "AvatarPicker",
      label: "",
      bindingPath: "quickAvatar",
      defaultAvatar: dataModel.quickAvatar,
      imageBindingPath: "quickAvatarImage",
      defaultImagePath: "",
      previewName: isTeam ? "新团队" : "新角色",
      nameBindingPath: "quickName",
      namePlaceholder: isTeam ? "团队名称（留空自动生成）" : "名称（留空自动生成）",
      nameDefaultValue: "",
    },
    {
      id: "cr_brief",
      component: "TextInput",
      label: "",
      bindingPath: "quickBrief",
      placeholder: isTeam
        ? "这支团队负责什么（一句话即可，系统自动配 Leader、成员与自治调度）"
        : "它是谁，负责做什么（一句话即可）",
      multiline: true,
      minLines: 3,
    },
    {
      id: "cr_bottom_grid",
      component: "Grid",
      columns: 2,
      children: [isTeam ? "cr_autogrp" : "cr_team_sel", "cr_model_sel"],
    },
    ...(isTeam
      ? [
          {
            id: "cr_autogrp",
            component: "Switch",
            label: "创建后自动建团队专属群",
            bindingPath: "quickAutoGroup",
            defaultChecked: true,
          },
        ]
      : [
          {
            id: "cr_team_sel",
            component: "Select",
            label: "加入团队",
            bindingPath: "quickTargetTeamId",
            options: [
              { value: "", label: "独立角色（不归属团队）" },
              ...params.teams.map((t) => ({ value: t.teamId, label: `${t.name} (@${t.leaderRoleId})` })),
            ],
            defaultValue: "",
          },
        ]),
    {
      id: "cr_model_sel",
      component: "Select",
      label: "智能体与模型",
      bindingPath: "quickModelKey",
      options: modelOptions,
      defaultValue: "",
    },
    {
      id: "cr_adv_col",
      component: "Collapsible",
      title: "高级选项（可选：自定义 ID / Prompt / 隔离策略）",
      defaultExpanded: false,
      children: isTeam ? ["cr_adv_prompt"] : ["cr_adv_id", "cr_adv_iso", "cr_adv_rev", "cr_adv_prompt"],
    },
    ...(!isTeam
      ? [
          { id: "cr_adv_id", component: "TextInput", label: "自定义 @ID（英文小写，留空自动推断）", bindingPath: "quickRoleId", placeholder: "例如：ui-dev" },
          { id: "cr_adv_iso", component: "Switch", label: "独立 Git Worktree 隔离（写代码角色建议开启）", bindingPath: "quickWorktree", defaultChecked: false },
          { id: "cr_adv_rev", component: "Switch", label: "设为独立审查关卡（PASS / REJECT 自动返工）", bindingPath: "quickReviewGate", defaultChecked: false },
        ]
      : []),
    {
      id: "cr_adv_prompt",
      component: "TextInput",
      label: "补充指令 / System Prompt（可选）",
      bindingPath: "quickPrompt",
      placeholder: "留空将自动生成专业提示词并叠加自治调度协议…",
      multiline: true,
      minLines: 2,
    },
    { id: "cr_foot", component: "Row", align: "end", children: ["cr_tpl_btn", "cr_submit"] },
    { id: "cr_tpl_btn", component: "Button", label: "⊞ 模板", actionId: "open_templates", tone: "default" },
    {
      id: "cr_submit",
      component: "Button",
      label: isTeam ? "创建团队" : "创建",
      actionId: "quick_create_instant",
      tone: "primary",
    },
    {
      id: "cr_card",
      component: "Card",
      title: isTeam ? "新建协作团队" : "新建智能体",
      maxWidth: "modal",
      tone: "default",
      children: cardKids,
    },
  );
  rootChildren.push("cr_card");

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: params.surfaceId, components } },
    { updateDataModel: { surfaceId: params.surfaceId, value: dataModel } },
  ];
}

function buildTemplateGalleryView(params: {
  surfaceId: string;
  category: "all" | TemplateCategory;
  searchQuery: string;
  selectedTemplateId: string;
  notice: string;
}): unknown[] {
  const allTemplates: Array<
    | { kind: "team"; tpl: TeamTemplateDefinition }
    | { kind: "role"; tpl: RoleTemplateDefinition }
  > = [
    ...TEAM_TEMPLATES.map((tpl) => ({ kind: "team" as const, tpl })),
    ...ROLE_TEMPLATES.map((tpl) => ({ kind: "role" as const, tpl })),
  ];

  const q = params.searchQuery.trim().toLowerCase();
  const filtered = allTemplates.filter(({ tpl }) => {
    if (params.category !== "all" && tpl.category !== params.category) return false;
    if (!q) return true;
    return tpl.name.toLowerCase().includes(q) || tpl.tagline.toLowerCase().includes(q) || tpl.templateId.toLowerCase().includes(q);
  });
  const selectedEntry =
    filtered.find((x) => x.tpl.templateId === params.selectedTemplateId) ??
    filtered[0] ??
    allTemplates[0];

  const dataModel: Record<string, unknown> = {
    tplSearch: params.searchQuery,
  };
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  // Top bar: Back on left, Blank Create on right (matching Prototype View ② & Orca Screenshot 1)
  components.push(
    { id: "tg_top", component: "Row", align: "between", children: ["tg_back", "tg_blank"] },
    { id: "tg_back", component: "Button", label: "← 返回", actionId: "open_studio_home", tone: "default" },
    { id: "tg_blank", component: "Button", label: "+ 空白新建", actionId: "open_create_role", tone: "primary" },
  );
  rootChildren.push("tg_top");

  // Search bar + category filter row
  const catBtnIds: string[] = [];
  for (const cat of TEMPLATE_CATEGORIES) {
    const cid = `tgc_${cat.id}`;
    const count = cat.id === "all" ? allTemplates.length : allTemplates.filter((x) => x.tpl.category === cat.id).length;
    catBtnIds.push(cid);
    components.push({
      id: cid,
      component: "Button",
      label: `${cat.label} (${count})`,
      actionId: `set_template_category:${cat.id}`,
      tone: params.category === cat.id ? "primary" : "default",
    });
  }
  components.push(
    { id: "tg_srow", component: "Row", children: ["tg_sinp", "tg_sbtn"] },
    { id: "tg_sinp", component: "TextInput", label: "", bindingPath: "tplSearch", placeholder: "搜索模板（如：研发、审查、产品、写作…）", defaultValue: params.searchQuery },
    { id: "tg_sbtn", component: "Button", label: "搜索", actionId: "search_templates", tone: "default" },
    { id: "tg_cats", component: "Row", children: catBtnIds },
  );
  rootChildren.push("tg_srow", "tg_cats");

  // Left column: sleek clickable compact rows (click row to preview on right; only 1 "使用" button on selected row!)
  const listKids: string[] = [];
  if (filtered.length === 0) {
    components.push({ id: "tg_empty", component: "Text", text: "没有匹配的模板，换个关键词或点右上角「+ 空白新建」。", style: "caption", tone: "muted" });
    listKids.push("tg_empty");
  } else {
    filtered.slice(0, 10).forEach((item, idx) => {
      const t = item.tpl;
      const isSel = t.templateId === selectedEntry.tpl.templateId;
      const rid = `tgi_${idx}`;
      const tid = `tgit_${idx}`;
      const rowKids: string[] = [tid];
      listKids.push(rid);
      components.push({ id: tid, component: "Text", text: t.tagline.slice(0, 64), style: "caption", tone: "muted" });
      if (isSel) {
        const useRow = `tgir_${idx}`;
        const useBtn = `tgiu_${idx}`;
        rowKids.push(useRow);
        components.push(
          { id: useRow, component: "Row", align: "end", children: [useBtn] },
          {
            id: useBtn,
            component: "Button",
            label: "使用",
            actionId: item.kind === "team" ? `apply_template:${t.templateId}` : `apply_role_template:${t.templateId}`,
            tone: "primary",
          },
        );
      }
      components.push({
        id: rid,
        component: "Card",
        title: t.name,
        avatar: t.avatar,
        compact: true,
        actionId: `select_template:${t.templateId}`,
        tone: isSel ? "primary" : "default",
        badge: item.kind === "team" ? `${1 + item.tpl.team.members.length} 人团队` : "单角色",
        badgeTone: isSel ? "primary" : "muted",
        children: rowKids,
      });
    });
  }
  components.push({ id: "tg_left", component: "Column", children: listKids });

  // Right column: rich live preview of selected template (matching Orca split-pane preview)
  const preview = getTemplatePreview(selectedEntry.tpl);
  const incKids: string[] = [];
  preview.includes.slice(0, 4).forEach((inc, idx) => {
    const kid = `tgp_inc_${idx}`;
    incKids.push(kid);
    components.push({
      id: kid,
      component: "KeyValue",
      label: `${inc.icon} ${inc.title}`,
      value: inc.subtitle.slice(0, 68),
    });
  });

  const detailKids: string[] = ["tgp_desc", "tgp_use_btn", "tgp_chat", "tgp_first_h", "tgp_first_t", ...incKids];
  components.push(
    { id: "tgp_desc", component: "Text", text: selectedEntry.tpl.tagline, style: "body" },
    {
      id: "tgp_use_btn",
      component: "Button",
      label: selectedEntry.kind === "team" ? "使用该团队模板并上线" : "使用该角色模板并上线",
      actionId:
        selectedEntry.kind === "team"
          ? `apply_template:${selectedEntry.tpl.templateId}`
          : `apply_role_template:${selectedEntry.tpl.templateId}`,
      tone: "primary",
    },
    {
      id: "tgp_chat",
      component: "Callout",
      tone: "muted",
      title: `${preview.previewBot} · 群聊示例`,
      text: preview.previewText,
    },
    { id: "tgp_first_h", component: "Text", text: "它首先会做什么", style: "caption", tone: "muted" },
    { id: "tgp_first_t", component: "Text", text: preview.firstDo, style: "body" },
    {
      id: "tg_right",
      component: "Card",
      title: selectedEntry.tpl.name,
      avatar: selectedEntry.tpl.avatar,
      tone: "primary",
      badge: selectedEntry.kind === "team" ? "团队模板" : "角色模板",
      badgeTone: "primary",
      children: detailKids,
    },
  );

  components.push({ id: "tg_split", component: "Grid", columns: 2, children: ["tg_left", "tg_right"] });
  rootChildren.push("tg_split");

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId: params.surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId: params.surfaceId, components } },
    { updateDataModel: { surfaceId: params.surfaceId, value: dataModel } },
  ];
}

// ---------------------------------------------------------------------------
// 1. Board Page (Zero-role direct onboarding OR Clean 4-Lane Kanban)
// ---------------------------------------------------------------------------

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
  studioView: StudioViewMode;
  createKind: "role" | "team";
  templateCategory: "all" | TemplateCategory;
  templateSearch: string;
  selectedTemplateId: string;
  agentCatalog: A2uiAgentOption[];
  globalDefaultLabel: string;
  resolveExec: (role: RoleProfile) => A2uiResolvedExec;
}): unknown[] {
  const surfaceId = "team-bot-board";

  // In zero-role mode, allow clicking "+ 新建" or "模板库" right inside the default nav tab!
  if (params.roles.length === 0) {
    if (params.studioView === "create") {
      return buildMinimalCreateView({
        surfaceId,
        createKind: params.createKind,
        teams: params.teams,
        agentCatalog: params.agentCatalog,
        globalDefaultLabel: params.globalDefaultLabel,
        notice: params.notice,
      });
    }
    if (params.studioView === "templates") {
      return buildTemplateGalleryView({
        surfaceId,
        category: params.templateCategory,
        searchQuery: params.templateSearch,
        selectedTemplateId: params.selectedTemplateId,
        notice: params.notice,
      });
    }

    const components: Array<Record<string, unknown>> = [];
    const rootChildren: string[] = [];
    if (params.notice) {
      components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
      rootChildren.push("notice");
    }

    const latestProp = params.pendingProposals[0];
    if (latestProp) {
      const pAv = latestProp.kind === "team" ? latestProp.teamDraft?.avatar : latestProp.roleDraft?.avatar;
      components.push(
        { id: "pending_prop_card", component: "Card", title: "待确认聊天草案", ...(typeof pAv === "number" ? { avatar: pAv } : {}), tone: "primary", badge: "待确认", badgeTone: "primary", children: ["pp_sum", "pp_btns"] },
        { id: "pp_sum", component: "Text", text: latestProp.summary.slice(0, 200), style: "body" },
        { id: "pp_btns", component: "Row", children: ["pp_ok", "pp_no"] },
        { id: "pp_ok", component: "Button", label: "确认上线", actionId: `confirm_proposal:${latestProp.proposalId}`, tone: "primary" },
        { id: "pp_no", component: "Button", label: "放弃", actionId: `dismiss_proposal:${latestProp.proposalId}`, tone: "muted" },
      );
      rootChildren.push("pending_prop_card");
    }

    const totalTpls = TEAM_TEMPLATES.length + ROLE_TEMPLATES.length;
    components.push(
      {
        id: "onboard_hero",
        component: "Card",
        title: "开始使用 Team Bot · 组建你的第一个智能体或团队",
        ...roleAvatarImageProp(params.guide),
        tone: "primary",
        badge: "零角色引导",
        badgeTone: "primary",
        children: ["ob_intro", "ob_acts"],
      },
      {
        id: "ob_intro",
        component: "Text",
        text: "只需选一个卡通头像、写一句话说明它做什么，或从模板库挑一套开箱即用。也可以在聊天里直接 @guide 边聊边招角色。",
        style: "body",
      },
      { id: "ob_acts", component: "Row", children: ["ob_new_role", "ob_new_team", "ob_open_tpls"] },
      { id: "ob_new_role", component: "Button", label: "+ 新建智能体", actionId: "open_create_role", tone: "primary" },
      { id: "ob_new_team", component: "Button", label: "+ 新建协作团队", actionId: "open_create_team", tone: "default" },
      { id: "ob_open_tpls", component: "Button", label: `⊞ 浏览模板库 (${totalTpls})`, actionId: "open_templates", tone: "default" },
    );
    rootChildren.push("onboard_hero");

    // 3 Featured quick-start team templates (1-click launch!)
    const featuredIds: string[] = [];
    for (const tpl of TEAM_TEMPLATES.slice(0, 3)) {
      const cid = `ft_${tpl.templateId}`;
      const tid = `ftt_${tpl.templateId}`;
      const bid = `ftb_${tpl.templateId}`;
      featuredIds.push(cid);
      components.push(
        { id: cid, component: "Card", title: tpl.name, avatar: tpl.avatar, tone: "default", badge: `${1 + tpl.team.members.length} 人团队`, badgeTone: "muted", children: [tid, bid] },
        { id: tid, component: "Text", text: tpl.tagline, style: "caption", tone: "muted" },
        { id: bid, component: "Button", label: "一键启用", actionId: `apply_template:${tpl.templateId}`, tone: "primary" },
      );
    }
    components.push({ id: "ft_grid", component: "Grid", columns: 3, children: featuredIds });
    rootChildren.push("ft_grid");

    components.push({ id: "root", component: "Column", children: rootChildren });
    return [
      { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId, components } },
      { updateDataModel: { surfaceId, value: {} } },
    ];
  }

  // NORMAL 4-LANE KANBAN BOARD (focused strictly on tasks)
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];
  const dataModel: Record<string, unknown> = {
    newTitle: "",
    newPrompt: "",
    newAfterNeeds: "",
    newTeamId: params.teamFilter || params.teams[0]?.teamId || "",
    newProjectId: params.projectFilter && params.projectFilter !== "__scratch__" ? params.projectFilter : "",
  };

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  const roleById = new Map<string, RoleProfile>([
    [GUIDE_BOT_ID, params.guide],
    ...params.roles.map((r) => [r.roleId, r] as const),
  ]);

  // Compact filter row
  if (params.teams.length > 0) {
    const tChips: string[] = ["tf_all"];
    components.push({ id: "tf_all", component: "Button", label: `全部团队 (${params.teams.length})`, actionId: "filter_team:", tone: params.teamFilter === "" ? "primary" : "default" });
    for (const t of params.teams.slice(0, 5)) {
      const fid = `tf_${t.teamId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      tChips.push(fid);
      components.push({ id: fid, component: "Button", label: t.name.slice(0, 14), actionId: `filter_team:${t.teamId}`, tone: params.teamFilter === t.teamId ? "primary" : "default" });
    }
    components.push({ id: "team_filter_row", component: "Row", children: tChips });
    rootChildren.push("team_filter_row");
  }

  // Quick create task collapsible
  const teamSelectOpts = params.teams.map((t) => ({ value: t.teamId, label: `${t.name} (@${t.leaderRoleId})` }));
  const projectSelectOpts = [
    { value: "", label: "不指定项目（纯对话 / 由 Leader 自动推断）" },
    ...params.projects.map((p) => ({ value: p.id, label: `${p.name} (${p.baseBranch})` })),
  ];
  const compChildren: string[] = [];
  if (teamSelectOpts.length > 0) {
    components.push({ id: "nt_team", component: "Select", label: "负责团队", bindingPath: "newTeamId", options: teamSelectOpts, defaultValue: dataModel.newTeamId });
    compChildren.push("nt_team");
  }
  components.push(
    { id: "nt_proj", component: "Select", label: "目标项目（可选）", bindingPath: "newProjectId", options: projectSelectOpts, defaultValue: dataModel.newProjectId },
    { id: "nt_title", component: "TextInput", label: "任务标题（可选）", bindingPath: "newTitle", placeholder: "例如：新增用户引导卡片与单测" },
    { id: "nt_after", component: "TextInput", label: "前置依赖（可选，如 N-1）", bindingPath: "newAfterNeeds", placeholder: "等待前置需求完成后自动启动，多个用逗号分隔" },
    { id: "nt_prompt", component: "TextInput", label: "需求描述", bindingPath: "newPrompt", placeholder: "输入详细需求，Leader 将闭环自治调度执行…", multiline: true, minLines: 2 },
    { id: "nt_btns", component: "Row", children: ["nt_run", "nt_queue"] },
    { id: "nt_run", component: "Button", label: "立即派单执行", actionId: "create_and_run_task", tone: "primary" },
    { id: "nt_queue", component: "Button", label: "仅加入待规划", actionId: "create_backlog_task", tone: "default" },
  );
  compChildren.push("nt_proj", "nt_title", "nt_after", "nt_prompt", "nt_btns");
  components.push({ id: "composer_col", component: "Collapsible", title: "+ 新建任务（选团队 / 项目直接派单）", defaultExpanded: false, children: compChildren });
  rootChildren.push("composer_col");

  const filteredTasks = params.tasks.filter((t) => {
    if (params.teamFilter && t.teamId !== params.teamFilter) return false;
    if (params.projectFilter === "__scratch__") return !t.projectPath;
    if (params.projectFilter) return t.projectId === params.projectFilter;
    return true;
  });

  const lanes: Array<{ key: TaskLane; title: string; empty: string }> = [
    { key: "backlog", title: "待规划", empty: "暂无待规划任务" },
    { key: "developing", title: "执行中", empty: "当前无执行中任务" },
    { key: "review", title: "审查 / 待合并", empty: "当前无待审查或待合并任务" },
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
        const metaKids: string[] = [`${pfx}_b`];
        const badgeText =
          t.verdict === "READY_TO_MERGE"
            ? "待人工合并"
            : t.verdict === "WAITING_DEP"
              ? "等待前置"
              : t.verdict === "STALLED"
                ? "已停滞"
                : t.verdict === "INTERRUPTED"
                  ? "重启中断"
                  : t.verdict || `@${t.roleId}`;
        const badgeTone =
          t.verdict === "READY_TO_MERGE" || t.verdict === "STALLED" || t.verdict === "INTERRUPTED"
            ? "warning"
            : t.verdict === "WAITING_DEP"
              ? "primary"
              : t.verdict === "PASS" || t.verdict === "MERGED" || t.verdict === "DONE"
                ? "success"
                : t.verdict?.includes("FAIL") || t.verdict?.includes("HALT")
                  ? "danger"
                  : "muted";
        components.push({ id: `${pfx}_b`, component: "Badge", label: badgeText, tone: badgeTone });
        if (t.needCode) {
          components.push({ id: `${pfx}_nd`, component: "Badge", label: `#${t.needCode}`, tone: "muted" });
          metaKids.push(`${pfx}_nd`);
        } else if (t.ticketCode) {
          components.push({ id: `${pfx}_tk`, component: "Badge", label: `#${t.ticketCode}`, tone: "muted" });
          metaKids.push(`${pfx}_tk`);
        }
        if (t.projectName) {
          components.push({ id: `${pfx}_pr`, component: "Badge", label: t.projectName.slice(0, 12), tone: "primary" });
          metaKids.push(`${pfx}_pr`);
        }
        components.push(
          { id: `${pfx}_m`, component: "Text", text: `${t.hops} 步 · ${formatClock(t.updatedAt)}`, style: "caption", tone: "muted" },
          { id: `${pfx}_mr`, component: "Row", children: [...metaKids, `${pfx}_m`] },
        );
        cardKids.push(`${pfx}_mr`);
        if (t.summary) {
          components.push({ id: `${pfx}_s`, component: "Text", text: t.summary.slice(0, 140), style: "caption" });
          cardKids.push(`${pfx}_s`);
        }
        if (t.diffSummary && t.verdict === "READY_TO_MERGE") {
          components.push(
            { id: `${pfx}_dc`, component: "Collapsible", title: "查看 Diff 预览", defaultExpanded: false, children: [`${pfx}_db`] },
            { id: `${pfx}_db`, component: "CodeBlock", language: "diff", code: t.diffSummary.slice(0, 700) },
          );
          cardKids.push(`${pfx}_dc`);
        }
        if (isHttpUrl(t.externalRef)) {
          components.push({ id: `${pfx}_lk`, component: "Link", label: "查看 T3 线程", url: t.externalRef, subtitle: t.branch || undefined });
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
          components.push(
            { id: `${pfx}_mg`, component: "Button", label: "合并到基线", actionId: `merge_task:${t.runId}`, tone: "primary" },
            { id: `${pfx}_rt`, component: "Button", label: "退回返工", actionId: `retry_task:${t.runId}`, tone: "default" },
            { id: `${pfx}_ar`, component: "Button", label: "仅归档", actionId: `archive_task:${t.runId}`, tone: "muted" },
          );
          actKids.push(`${pfx}_mg`, `${pfx}_rt`, `${pfx}_ar`);
        }
        if (actKids.length > 0) {
          components.push({ id: `${pfx}_arow`, component: "Row", children: actKids });
          cardKids.push(`${pfx}_arow`);
        }
        components.push({ id: pfx, component: "Card", title: t.title.slice(0, 42), ...roleAvatarImageProp(ownerRole), tone: t.verdict === "READY_TO_MERGE" ? "warning" : "default", children: cardKids });
        lChildren.push(pfx);
      });
    }
    const lid = `lane_${lane.key}`;
    laneIds.push(lid);
    components.push({ id: lid, component: "Card", title: `${lane.title} (${filteredTasks.filter((t) => t.lane === lane.key).length})`, tone: "muted", children: lChildren });
  }

  components.push(
    { id: "kanban_grid", component: "Grid", columns: 2, children: laneIds },
    { id: "board_foot", component: "Row", children: ["btn_refresh_board", "btn_clear_done"] },
    { id: "btn_refresh_board", component: "Button", label: "刷新看板", actionId: "refresh_board", tone: "default" },
    { id: "btn_clear_done", component: "ConfirmAction", label: "清理已完成", confirmPrompt: "清除所有已完成和历史异常记录。", actionId: "clear_done_tasks", tone: "danger" },
  );
  rootChildren.push("kanban_grid", "board_foot");

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId, components } },
    { updateDataModel: { surfaceId, value: dataModel } },
  ];
}

// ---------------------------------------------------------------------------
// 2. Studio Page (Single-Focus Orca-Style Views: Home / Create / Templates / Edit)
// ---------------------------------------------------------------------------

export function buildStudioPageSurface(params: {
  guide: RoleProfile;
  roles: RoleProfile[];
  teams: TeamProfile[];
  groups?: A2uiHostGroupOption[];
  pendingProposals: PendingProposal[];
  studioView: StudioViewMode;
  createKind: "role" | "team";
  templateCategory: "all" | TemplateCategory;
  templateSearch: string;
  selectedTemplateId: string;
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

  if (params.studioView === "create") {
    return buildMinimalCreateView({
      surfaceId,
      createKind: params.createKind,
      teams: params.teams,
      agentCatalog: params.agentCatalog,
      globalDefaultLabel: params.globalDefaultLabel,
      notice: params.notice,
    });
  }

  if (params.studioView === "templates") {
    return buildTemplateGalleryView({
      surfaceId,
      category: params.templateCategory,
      searchQuery: params.templateSearch,
      selectedTemplateId: params.selectedTemplateId,
      notice: params.notice,
    });
  }

  // --- Single-Focus Edit Role View ---
  if (params.studioView === "edit_role") {
    const allEditable = [params.guide, ...params.roles];
    const currentRole = allEditable.find((r) => r.roleId === params.selectedRoleId) ?? params.roles[0] ?? params.guide;
    const effExec = params.resolveExec(currentRole);
    const currentModelVal = encodeUnifiedModelKey(currentRole.runner, currentRole.provider, currentRole.model);
    const modelOptions = buildUnifiedModelOptions(params.agentCatalog, params.globalDefaultLabel, currentModelVal, effExec.displayLabel);

    const dataModel: Record<string, unknown> = {
      roleDisplayName: currentRole.displayName,
      roleTitle: currentRole.title,
      roleDesc: currentRole.description,
      roleAvatar: currentRole.avatar,
      roleAvatarImage: currentRole.avatarFilePath ?? "",
      roleUnifiedModel: currentModelVal,
      roleIsolation: currentRole.isolation === "worktree",
      roleReviewGate: Boolean(currentRole.reviewGate),
      rolePrompt: currentRole.basePrompt,
    };
    for (const sk of params.allSkills) {
      dataModel[`sk_${sk.id}`] = currentRole.enabledSkills.includes(sk.id);
    }

    const components: Array<Record<string, unknown>> = [];
    const rootChildren: string[] = [];
    if (params.notice) {
      components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
      rootChildren.push("notice");
    }

    components.push(
      { id: "er_top", component: "Row", children: ["er_back"] },
      { id: "er_back", component: "Button", label: "← 返回列表", actionId: "open_studio_home", tone: "default" },
    );
    rootChildren.push("er_top");

    const skillSwitches: string[] = [];
    for (const sk of params.allSkills.slice(0, 6)) {
      const sid = `rsk_${sk.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
      skillSwitches.push(sid);
      components.push({ id: sid, component: "Switch", label: sk.name, bindingPath: `sk_${sk.id}`, defaultChecked: currentRole.enabledSkills.includes(sk.id) });
    }

    const actionBtns: string[] = ["btn_save_role"];
    components.push({ id: "btn_save_role", component: "Button", label: "保存并同步", actionId: `save_role_profile:${currentRole.roleId}`, tone: "primary" });
    if (!currentRole.isBuiltinGuide) {
      components.push({ id: "btn_del_role", component: "ConfirmAction", label: "删除角色", confirmPrompt: `确认删除 @${currentRole.roleId}？该 Bot 将立即下线。`, actionId: `delete_role:${currentRole.roleId}`, tone: "danger" });
      actionBtns.push("btn_del_role");
    }

    components.push(
      {
        id: "role_avatar_picker",
        component: "AvatarPicker",
        label: "",
        bindingPath: "roleAvatar",
        defaultAvatar: currentRole.avatar,
        imageBindingPath: "roleAvatarImage",
        defaultImagePath: currentRole.avatarFilePath ?? "",
        previewName: currentRole.displayName,
        nameBindingPath: "roleDisplayName",
        namePlaceholder: "角色名称",
        nameDefaultValue: currentRole.displayName,
      },
      { id: "role_model_sel", component: "Select", label: "智能体与模型", bindingPath: "roleUnifiedModel", options: modelOptions, defaultValue: currentModelVal },
      { id: "role_desc_in", component: "TextInput", label: "它是谁，负责做什么", bindingPath: "roleDesc", defaultValue: currentRole.description, multiline: true, minLines: 2 },
      {
        id: "er_adv",
        component: "Collapsible",
        title: "高级配置（System Prompt / Worktree / 审查关卡 / Skills）",
        defaultExpanded: false,
        children: ["role_title_in", "role_iso_sw", "role_rev_sw", "role_prompt_in", "role_skills_grid"],
      },
      { id: "role_title_in", component: "TextInput", label: "角色定位", bindingPath: "roleTitle", defaultValue: currentRole.title },
      { id: "role_iso_sw", component: "Switch", label: "独立 Git Worktree 分支隔离", bindingPath: "roleIsolation", defaultChecked: currentRole.isolation === "worktree" },
      { id: "role_rev_sw", component: "Switch", label: "设为独立审查关卡（PASS / REJECT 自动返工）", bindingPath: "roleReviewGate", defaultChecked: Boolean(currentRole.reviewGate) },
      { id: "role_prompt_in", component: "TextInput", label: "System Prompt", bindingPath: "rolePrompt", defaultValue: currentRole.basePrompt, multiline: true, minLines: 4 },
      { id: "role_skills_grid", component: "Grid", columns: 2, children: skillSwitches },
      { id: "role_save_row", component: "Row", align: "end", children: actionBtns },
      {
        id: "role_editor_card",
        component: "Card",
        title: `编辑角色 · @${currentRole.roleId}`,
        maxWidth: "modal",
        tone: "default",
        badge: effExec.displayLabel,
        badgeTone: effExec.inherited ? "muted" : "primary",
        children: ["er_top", "role_avatar_picker", "role_desc_in", "role_model_sel", "er_adv", "role_save_row"],
      },
    );
    rootChildren.pop();
    rootChildren.push("role_editor_card");
    components.push({ id: "root", component: "Column", children: rootChildren });
    return [
      { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId, components } },
      { updateDataModel: { surfaceId, value: dataModel } },
    ];
  }

  // --- Single-Focus Edit Team View ---
  if (params.studioView === "edit_team") {
    const currentTeam = params.teams.find((t) => t.teamId === params.selectedTeamId) ?? params.teams[0] ?? null;
    if (currentTeam) {
      const hostGroups = params.groups ?? [];
      const roleOpts = params.roles.map((r) => ({ value: r.roleId, label: `@${r.roleId} · ${r.displayName}` }));
      const dataModel: Record<string, unknown> = {
        editTeamName: currentTeam.name,
        editTeamDesc: currentTeam.description,
        editTeamLeaderId: currentTeam.leaderRoleId,
        editTeamMembersCsv: currentTeam.memberRoleIds.join(", "),
        editTeamMaxSteps: String(currentTeam.maxSteps ?? 6),
        editTeamTargetGroupId: hostGroups[0]?.groupId ?? "",
      };
      const components: Array<Record<string, unknown>> = [];
      const rootChildren: string[] = [];
      if (params.notice) {
        components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
        rootChildren.push("notice");
      }
      components.push(
        { id: "et_top", component: "Row", children: ["et_back"] },
        { id: "et_back", component: "Button", label: "← 返回列表", actionId: "open_studio_home", tone: "default" },
      );
      rootChildren.push("et_top");

      const teamKids: string[] = ["et_grid", "et_mgrid", "et_desc", "et_actions"];
      components.push(
        { id: "et_grid", component: "Grid", columns: 2, children: ["et_name", "et_leader"] },
        { id: "et_name", component: "TextInput", label: "团队名称", bindingPath: "editTeamName", defaultValue: currentTeam.name },
        { id: "et_leader", component: "Select", label: "团队 Leader（自治调度）", bindingPath: "editTeamLeaderId", options: roleOpts, defaultValue: currentTeam.leaderRoleId },
        { id: "et_mgrid", component: "Grid", columns: 2, children: ["et_members", "et_steps"] },
        { id: "et_members", component: "TextInput", label: "成员角色 ID（逗号分隔）", bindingPath: "editTeamMembersCsv", defaultValue: currentTeam.memberRoleIds.join(", ") },
        { id: "et_steps", component: "TextInput", label: "自治步数上限（2~12）", bindingPath: "editTeamMaxSteps", defaultValue: String(currentTeam.maxSteps ?? 6) },
        { id: "et_desc", component: "TextInput", label: "团队职责说明", bindingPath: "editTeamDesc", defaultValue: currentTeam.description },
        { id: "et_actions", component: "Row", children: ["et_save", "et_mkgrp", "et_del"] },
        { id: "et_save", component: "Button", label: "保存团队", actionId: `save_team:${currentTeam.teamId}`, tone: "primary" },
        { id: "et_mkgrp", component: "Button", label: "一键建团队专属群", actionId: `create_team_group:${currentTeam.teamId}`, tone: "default" },
        { id: "et_del", component: "ConfirmAction", label: "解散团队", confirmPrompt: `仅解散团队「${currentTeam.name}」，成员角色会保留。`, actionId: `delete_team:${currentTeam.teamId}`, tone: "danger" },
      );
      if (hostGroups.length > 0) {
        const teamBotIds = [currentTeam.leaderRoleId, ...currentTeam.memberRoleIds];
        components.push(
          { id: "et_grp_row", component: "Row", children: ["et_grp_sel", "et_grp_btn"] },
          {
            id: "et_grp_sel",
            component: "Select",
            label: "拉整支团队进入已有群聊",
            bindingPath: "editTeamTargetGroupId",
            options: hostGroups.map((g) => ({
              value: g.groupId,
              label: `${g.name}（已入驻 ${teamBotIds.filter((id) => g.seatedBotIds.includes(id)).length}/${teamBotIds.length}）`,
            })),
            defaultValue: dataModel.editTeamTargetGroupId,
          },
          { id: "et_grp_btn", component: "Button", label: "拉整队进该群", actionId: `seat_team_in_group:${currentTeam.teamId}`, tone: "primary" },
        );
        teamKids.push("et_grp_row");
      }
      components.push({ id: "et_card", component: "Card", title: `管理团队 · ${currentTeam.name}`, avatar: currentTeam.avatar, tone: "default", children: teamKids });
      rootChildren.push("et_card");
      components.push({ id: "root", component: "Column", children: rootChildren });
      return [
        { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
        { updateComponents: { surfaceId, components } },
        { updateDataModel: { surfaceId, value: dataModel } },
      ];
    }
  }

  // --- Default Clean Home List View (ZERO cluttered inline forms!) ---
  const components: Array<Record<string, unknown>> = [];
  const rootChildren: string[] = [];
  const hostGroups = params.groups ?? [];
  const dataModel: Record<string, unknown> = {
    editTeamTargetGroupId: hostGroups[0]?.groupId ?? "",
  };

  if (params.notice) {
    components.push({ id: "notice", component: "Callout", tone: "primary", text: params.notice });
    rootChildren.push("notice");
  }

  const totalTpls = TEAM_TEMPLATES.length + ROLE_TEMPLATES.length;
  components.push(
    { id: "home_top", component: "Row", align: "between", children: ["hm_title_t", "hm_top_acts"] },
    { id: "hm_title_t", component: "Text", text: params.roles.length > 0 ? `我的团队 (${params.teams.length}) · 角色 (${params.roles.length})` : "开始组建智能体团队", style: "title" },
    { id: "hm_top_acts", component: "Row", children: ["btn_open_tpls", "btn_new_role", "btn_new_team"] },
    { id: "btn_open_tpls", component: "Button", label: `⊞ 模板库 (${totalTpls})`, actionId: "open_templates", tone: "default" },
    { id: "btn_new_role", component: "Button", label: "+ 新建", actionId: "open_create_role", tone: "primary" },
    { id: "btn_new_team", component: "Button", label: "+ 新建团队", actionId: "open_create_team", tone: "default" },
  );
  rootChildren.push("home_top");

  const latestProp = params.pendingProposals[0];
  if (latestProp) {
    const pAv = latestProp.kind === "team" ? latestProp.teamDraft?.avatar : latestProp.roleDraft?.avatar;
    components.push(
      { id: "studio_prop", component: "Card", title: "待确认聊天草案", ...(typeof pAv === "number" ? { avatar: pAv } : {}), tone: "primary", badge: "等待确认", badgeTone: "primary", children: ["sp_sum", "sp_row"] },
      { id: "sp_sum", component: "Text", text: latestProp.summary.slice(0, 240), style: "body" },
      { id: "sp_row", component: "Row", children: ["sp_ok", "sp_no"] },
      { id: "sp_ok", component: "Button", label: "确认上线", actionId: `confirm_proposal:${latestProp.proposalId}`, tone: "primary" },
      { id: "sp_no", component: "Button", label: "放弃", actionId: `dismiss_proposal:${latestProp.proposalId}`, tone: "muted" },
    );
    rootChildren.push("studio_prop");
  }

  // Empty state: crisp 1-click prompt
  if (params.roles.length === 0) {
    components.push(
      {
        id: "empty_home",
        component: "Card",
        title: "还没有智能体角色",
        ...roleAvatarImageProp(params.guide),
        tone: "default",
        badge: "@guide 在线",
        badgeTone: "muted",
        children: ["eh_txt"],
      },
      { id: "eh_txt", component: "Text", text: "点上方「+ 新建角色」选头像写一句话即可创建，或点「⊞ 模板库」从 14 套开箱模板一键启用。", style: "body" },
    );
    rootChildren.push("empty_home");
    components.push({ id: "root", component: "Column", children: rootChildren });
    return [
      { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      { updateComponents: { surfaceId, components } },
      { updateDataModel: { surfaceId, value: dataModel } },
    ];
  }

  // Section 1: My Teams (clean 2-column cards with instant Group actions!)
  if (params.teams.length > 0) {
    const teamCardIds: string[] = [];
    const roleMap = new Map(params.roles.map((r) => [r.roleId, r]));
    params.teams.slice(0, 6).forEach((t, idx) => {
      const cid = `hm_t_${idx}`;
      const memberStr = [t.leaderRoleId, ...t.memberRoleIds]
        .map((id) => {
          const r = roleMap.get(id);
          return r ? `${decodeAvatar(r.avatar).emoji}@${r.roleId}` : `@${id}`;
        })
        .join("  ");
      const btnIds = [`hm_tg_${idx}`, `hm_te_${idx}`];
      const cardKids = [`hm_tm_${idx}`, `hm_ta_${idx}`];
      teamCardIds.push(cid);
      components.push(
        { id: `hm_tm_${idx}`, component: "Text", text: `${memberStr} · 自治上限 ${t.maxSteps} 步`, style: "caption", tone: "muted" },
        { id: `hm_tg_${idx}`, component: "Button", label: "一键建团队专属群", actionId: `create_team_group:${t.teamId}`, tone: "primary" },
        { id: `hm_te_${idx}`, component: "Button", label: "管理", actionId: `open_edit_team:${t.teamId}`, tone: "default" },
      );
      if (hostGroups.length > 0) {
        btnIds.splice(1, 0, `hm_ts_${idx}`);
        components.push({ id: `hm_ts_${idx}`, component: "Button", label: "拉整队进该群", actionId: `seat_team_in_group:${t.teamId}`, tone: "default" });
      }
      components.push(
        { id: `hm_ta_${idx}`, component: "Row", children: btnIds },
        { id: cid, component: "Card", title: t.name, avatar: t.avatar, tone: "default", badge: `Leader @${t.leaderRoleId}`, badgeTone: "success", children: cardKids },
      );
    });
    if (hostGroups.length > 0) {
      components.push({
        id: "hm_grp_pick",
        component: "Select",
        label: "快速拉群目标",
        bindingPath: "editTeamTargetGroupId",
        options: hostGroups.map((g) => ({ value: g.groupId, label: g.name })),
        defaultValue: dataModel.editTeamTargetGroupId,
      });
      rootChildren.push("hm_grp_pick");
    }
    components.push({ id: "hm_teams_grid", component: "Grid", columns: Math.min(2, teamCardIds.length), children: teamCardIds });
    rootChildren.push("hm_teams_grid");
  }

  // Section 2: All Roles (clean 2-column cards — zero form clutter!)
  const roleCardIds: string[] = [];
  params.roles.slice(0, 10).forEach((r, idx) => {
    const eff = params.resolveExec(r);
    const cid = `hm_r_${idx}`;
    roleCardIds.push(cid);
    const metaKids = [`hm_rm_${idx}`];
    components.push({ id: `hm_rm_${idx}`, component: "Badge", label: eff.displayLabel.slice(0, 24), tone: eff.inherited ? "muted" : "primary" });
    if (r.isolation === "worktree") {
      components.push({ id: `hm_rw_${idx}`, component: "Badge", label: "Worktree", tone: "muted" });
      metaKids.push(`hm_rw_${idx}`);
    } else if (r.reviewGate) {
      components.push({ id: `hm_rv_${idx}`, component: "Badge", label: "审查关卡", tone: "muted" });
      metaKids.push(`hm_rv_${idx}`);
    }
    components.push(
      { id: `hm_rd_${idx}`, component: "Text", text: (r.description || r.title).slice(0, 72), style: "caption", tone: "muted" },
      { id: `hm_rr_${idx}`, component: "Row", children: [...metaKids, `hm_re_${idx}`] },
      { id: `hm_re_${idx}`, component: "Button", label: "编辑", actionId: `open_edit_role:${r.roleId}`, tone: "default" },
      { id: cid, component: "Card", title: `@${r.roleId} · ${r.displayName}`, ...roleAvatarImageProp(r), tone: "default", badge: r.isLeader ? "Leader" : undefined, badgeTone: "success", children: [`hm_rd_${idx}`, `hm_rr_${idx}`] },
    );
  });
  components.push({ id: "hm_roles_grid", component: "Grid", columns: 2, children: roleCardIds });
  rootChildren.push("hm_roles_grid");

  // Compact footer (reset)
  components.push(
    { id: "hm_foot", component: "Row", children: ["btn_edit_guide", "btn_reset_zero"] },
    { id: "btn_edit_guide", component: "Button", label: "编辑 @guide 向导", actionId: `open_edit_role:${GUIDE_BOT_ID}`, tone: "default" },
    { id: "btn_reset_zero", component: "ConfirmAction", label: "清空重建", confirmPrompt: "将移除当前所有自定义角色与团队，仅保留默认向导 @guide。", actionId: "reset_to_zero_roles", tone: "danger" },
  );
  rootChildren.push("hm_foot");

  components.push({ id: "root", component: "Column", children: rootChildren });
  return [
    { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
    { updateComponents: { surfaceId, components } },
    { updateDataModel: { surfaceId, value: dataModel } },
  ];
}

// ---------------------------------------------------------------------------
// 3. Projects Page
// ---------------------------------------------------------------------------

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
    components.push({ id: "proj_notice", component: "Callout", title: "状态提示", text: params.notice, tone: "success" });
  } else {
    rootChildren.push("proj_hint");
    components.push({ id: "proj_hint", component: "Callout", title: "项目一等公民（不绑死角色与群聊）", text: "在任意会话里用 #项目名 或自然语言提及项目，Leader 自动识别并按项目隔离线程。", tone: "muted" });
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
        { id: `prpanel_${p.id}`, component: "Column", children: [`pr_path_${p.id}`, `pr_grid_${p.id}`, `pr_aliases_${p.id}`, `pr_agents_${p.id}`, `pr_inst_${p.id}`, `pr_acts_${p.id}`] },
        { id: `pr_path_${p.id}`, component: "KeyValue", label: "本地目录", value: p.path },
        { id: `pr_grid_${p.id}`, component: "Grid", columns: 2, children: [`pr_name_${p.id}`, `pr_branch_${p.id}`] },
        { id: `pr_name_${p.id}`, component: "TextInput", label: "项目名称", bindingPath: `proj_${p.id}_name`, defaultValue: p.name },
        { id: `pr_branch_${p.id}`, component: "TextInput", label: "默认基线分支", bindingPath: `proj_${p.id}_branch`, defaultValue: p.baseBranch },
        { id: `pr_aliases_${p.id}`, component: "TextInput", label: "聊天别名（逗号分隔）", bindingPath: `proj_${p.id}_aliases`, defaultValue: p.aliases.join(", ") },
        { id: `pr_agents_${p.id}`, component: "Switch", label: "自动读取仓库 AGENTS.md / CLAUDE.md", bindingPath: `proj_${p.id}_agents_md`, defaultChecked: p.autoReadAgentsMd },
        { id: `pr_inst_${p.id}`, component: "TextInput", label: "项目专属规则（可选）", bindingPath: `proj_${p.id}_instructions`, defaultValue: p.instructions, multiline: true, minLines: 2 },
        { id: `pr_acts_${p.id}`, component: "Row", children: [`pr_del_${p.id}`, `pr_save_${p.id}`] },
        { id: `pr_del_${p.id}`, component: "ConfirmAction", label: "移出列表", confirmPrompt: `仅从列表移出「${p.name}」（不删本地文件），确认？`, actionId: `delete_project:${p.id}`, tone: "danger" },
        { id: `pr_save_${p.id}`, component: "Button", label: "保存项目", actionId: `save_project:${p.id}`, tone: "primary" },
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
    { id: "add_project_drawer", component: "Collapsible", title: "+ 添加本地仓库项目", defaultExpanded: projects.length === 0, children: ["inp_new_proj_path", "new_proj_grid", "inp_new_proj_aliases", "sw_new_proj_agents", "inp_new_proj_inst", "new_proj_acts"] },
    { id: "inp_new_proj_path", component: "TextInput", label: "本地仓库绝对路径", bindingPath: "new_project_path", placeholder: "/Users/yourname/code/my-project", defaultValue: "" },
    { id: "new_proj_grid", component: "Grid", columns: 2, children: ["inp_new_proj_name", "inp_new_proj_branch"] },
    { id: "inp_new_proj_name", component: "TextInput", label: "项目名称（可选）", bindingPath: "new_project_name", placeholder: "留空自动取目录名", defaultValue: "" },
    { id: "inp_new_proj_branch", component: "TextInput", label: "默认基线分支", bindingPath: "new_project_branch", defaultValue: "main" },
    { id: "inp_new_proj_aliases", component: "TextInput", label: "聊天别名（可选）", bindingPath: "new_project_aliases", placeholder: "例如：主仓, 客户端", defaultValue: "" },
    { id: "sw_new_proj_agents", component: "Switch", label: "自动读取 AGENTS.md / CLAUDE.md", bindingPath: "new_project_agents_md", defaultChecked: true },
    { id: "inp_new_proj_inst", component: "TextInput", label: "项目专属规则（可选）", bindingPath: "new_project_instructions", defaultValue: "", multiline: true, minLines: 2 },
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
