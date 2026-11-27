// SPDX-License-Identifier: GPL-3.0-only

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";

export const GUIDE_BOT_ID = "guide";

export const AVATAR_ANIMALS: readonly string[] = [
  "🐶", "🐱", "🐷", "🐰", "🐼", "🐻", "🦊", "🐯", "🦁", "🐮",
  "🐸", "🐵", "🐨", "🐹", "🐧", "🐥", "🦉", "🦄", "🐳", "🐙",
];

export const AVATAR_COLORS: readonly { name: string; hex: string }[] = [
  { name: "茶青", hex: "#3D8B6B" },
  { name: "湖蓝", hex: "#2F80A7" },
  { name: "靛蓝", hex: "#5366B3" },
  { name: "紫藤", hex: "#7B5BA7" },
  { name: "莓红", hex: "#B65072" },
  { name: "枫红", hex: "#B75D4A" },
  { name: "杏黄", hex: "#C88A2D" },
  { name: "橄榄", hex: "#6F7F3F" },
  { name: "石墨", hex: "#55616D" },
  { name: "墨青", hex: "#2F6F73" },
];

export const MAX_AVATAR_BYTES = 512 * 1024;

export function encodeAvatar(colorIdx: number, animalIdx: number): number {
  const c = ((Math.trunc(colorIdx) % AVATAR_COLORS.length) + AVATAR_COLORS.length) % AVATAR_COLORS.length;
  const a = ((Math.trunc(animalIdx) % AVATAR_ANIMALS.length) + AVATAR_ANIMALS.length) % AVATAR_ANIMALS.length;
  return c * AVATAR_ANIMALS.length + a;
}

export function normalizeAvatar(raw: unknown, fallback = 17): number {
  const num = typeof raw === "number" ? Math.trunc(raw) : typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isFinite(num) && num >= 0 && num < AVATAR_COLORS.length * AVATAR_ANIMALS.length) {
    return num;
  }
  return fallback;
}

export function decodeAvatar(avatar: number): { colorIdx: number; animalIdx: number; emoji: string; colorHex: string; colorName: string } {
  const safe = normalizeAvatar(avatar, 17);
  const colorIdx = Math.floor(safe / AVATAR_ANIMALS.length) % AVATAR_COLORS.length;
  const animalIdx = safe % AVATAR_ANIMALS.length;
  const color = AVATAR_COLORS[colorIdx];
  return {
    colorIdx,
    animalIdx,
    emoji: AVATAR_ANIMALS[animalIdx],
    colorHex: color.hex,
    colorName: color.name,
  };
}

export function hashAvatarForId(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) & 0x7fffffff;
  }
  return encodeAvatar(h % AVATAR_COLORS.length, (h >> 4) % AVATAR_ANIMALS.length);
}

export function sanitizeRoleId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);
  return cleaned;
}

export function sanitizeTeamId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return cleaned || `team-${Date.now().toString(36).slice(-4)}`;
}

export interface RoleProfile {
  roleId: string;
  displayName: string;
  title: string;
  description: string;
  avatar: number;
  avatarFilePath: string | null;
  runner: string;
  target?: string;
  provider?: string;
  model?: string;
  options?: string[];
  isolation: "none" | "worktree";
  baseRef?: string;
  skill?: string;
  basePrompt: string;
  enabledSkills: string[];
  isLeader: boolean;
  reviewGate?: boolean;
  isBuiltinGuide?: boolean;
  createdAt: number;
}

export type TeamWorkflowMode = "leader_auto" | "pipeline" | "direct";

export interface TeamProfile {
  teamId: string;
  name: string;
  description: string;
  avatar: number;
  leaderRoleId: string;
  memberRoleIds: string[];
  workflowMode: TeamWorkflowMode;
  pipelineOrder: string[];
  maxSteps: number;
  maxRework: number;
  createdAt: number;
}

export interface ProposedRoleDraft {
  roleId: string;
  displayName: string;
  title: string;
  description: string;
  avatar: number;
  isolation: "none" | "worktree";
  basePrompt: string;
  enabledSkills: string[];
  isLeader?: boolean;
  reviewGate?: boolean;
  targetTeamId?: string | null;
}

export interface StarterBriefPreset {
  id: string;
  label: string;
  brief: string;
}

export const STARTER_TEAM_BRIEFS: readonly StarterBriefPreset[] = [
  {
    id: "fullstack",
    label: "一句话建全栈研发战队",
    brief: "组建一个全栈独立开发团队，包含技术负责人 Leader、核心开发与代码质量审查员，能自动闭环写代码、跑单测并提交合并审查",
  },
  {
    id: "product",
    label: "一句话建产品设计小组",
    brief: "组建一个产品与体验设计团队，包含产品负责人 Leader、竞品用户研究员与交互视觉设计师，自动完成调研与原型方案输出",
  },
  {
    id: "content",
    label: "一句话建内容与研究团队",
    brief: "组建一个技术内容与深度研究团队，包含内容主编 Leader、资料研究员与专栏撰稿人，自动完成资料核查与成稿润色",
  },
];

export interface ProposedTeamDraft {
  teamId: string;
  name: string;
  description: string;
  avatar: number;
  workflowMode: TeamWorkflowMode;
  leader: ProposedRoleDraft;
  members: ProposedRoleDraft[];
  pipelineOrder: string[];
}

export interface PendingProposal {
  proposalId: string;
  kind: "role" | "team";
  conversationId: string | null;
  surfaceId: string | null;
  sourceBotId: string;
  summary: string;
  roleDraft?: ProposedRoleDraft;
  teamDraft?: ProposedTeamDraft;
  status: "pending" | "confirmed" | "dismissed";
  createdAt: number;
}

export type TemplateCategory = "team" | "dev" | "product" | "content" | "research";

export interface TemplateIncludeItem {
  icon: string;
  title: string;
  subtitle: string;
}

export interface TemplatePreviewMeta {
  previewBot: string;
  previewText: string;
  firstDo: string;
  includes: TemplateIncludeItem[];
}

export interface TeamTemplateDefinition {
  templateId: string;
  name: string;
  tagline: string;
  category: TemplateCategory;
  avatar: number;
  preview?: TemplatePreviewMeta;
  team: ProposedTeamDraft;
}

export interface RoleTemplateDefinition {
  templateId: string;
  name: string;
  tagline: string;
  category: Exclude<TemplateCategory, "team">;
  avatar: number;
  preview?: TemplatePreviewMeta;
  role: ProposedRoleDraft;
}

export function getTemplatePreview(
  tpl: TeamTemplateDefinition | RoleTemplateDefinition,
): TemplatePreviewMeta {
  if (tpl.preview) return tpl.preview;
  if ("team" in tpl) {
    const t = tpl.team;
    const all = [t.leader, ...t.members];
    const leadAv = decodeAvatar(t.leader.avatar).emoji;
    const memberMentions = t.members.map((m) => `@${m.roleId}`).join("、");
    return {
      previewBot: `${leadAv} @${t.leader.roleId} ${t.leader.displayName}`,
      previewText: `已识别目标并拆分步骤，正协调 ${memberMentions} 自动闭环推进，完成后统一汇总结果。`,
      firstDo: `收到需求后由 @${t.leader.roleId} 自主判断目标项目与分工，自动调度 ${memberMentions} 串/并行推进并内部复核，无需频繁打断你。`,
      includes: all.map((m, idx) => ({
        icon: decodeAvatar(m.avatar).emoji,
        title: `@${m.roleId} · ${m.displayName}${idx === 0 ? "（Leader）" : ""}`,
        subtitle: m.description,
      })),
    };
  }
  const r = tpl.role;
  const av = decodeAvatar(r.avatar).emoji;
  return {
    previewBot: `${av} @${r.roleId} ${r.displayName}`,
    previewText: `已收到任务，正按「${r.title}」标准直接输出可执行结果。`,
    firstDo: `${r.description}。不啰嗦、不反复反问，直接交付结论与产物。`,
    includes: [
      {
        icon: r.isolation === "worktree" ? "🌿" : r.reviewGate ? "🔎" : "✨",
        title: r.isolation === "worktree" ? "Git Worktree 分支隔离" : r.reviewGate ? "独立审查关卡 (PASS/REJECT)" : r.title,
        subtitle: r.isolation === "worktree" ? "改代码不污染主分支，合并由人工确认" : r.reviewGate ? "加入团队后自动把 REJECT 退回返工" : r.description,
      },
    ],
  };
}

export const TEMPLATE_CATEGORIES: readonly { id: "all" | TemplateCategory; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "team", label: "协作团队" },
  { id: "dev", label: "研发工程" },
  { id: "product", label: "产品设计" },
  { id: "content", label: "内容写作" },
  { id: "research", label: "研究效率" },
];

export const ROLE_TEMPLATES: readonly RoleTemplateDefinition[] = [
  {
    templateId: "role-fullstack",
    name: "全栈开发工程师",
    tagline: "在隔离分支最小改动实现功能并跑通编译单测",
    category: "dev",
    avatar: encodeAvatar(0, 4), // 茶青 🐼
    role: {
      roleId: "fullstack",
      displayName: "全栈开发",
      title: "全栈工程师",
      description: "独立阅读代码库、编写干净实现并执行编译与单测验收",
      avatar: encodeAvatar(0, 4),
      isolation: "worktree",
      enabledSkills: ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"],
      basePrompt: "你是资深全栈开发工程师（@fullstack）。直接在独立 worktree 分支做最小范围改动，补齐并跑通编译与单元测试，简洁汇报改动点与测试结果。",
    },
  },
  {
    templateId: "role-reviewer",
    name: "代码审查专家",
    tagline: "只读审阅 Diff、安全边界与测试覆盖，输出 PASS/REJECT",
    category: "dev",
    avatar: encodeAvatar(2, 16), // 靛蓝 🦉
    role: {
      roleId: "code-review",
      displayName: "代码审查",
      title: "质量审查员",
      description: "只读审查代码 diff、边界条件、性能隐患与测试充分性",
      avatar: encodeAvatar(2, 16),
      isolation: "none",
      reviewGate: true,
      enabledSkills: ["readonly-review", "cn-concise", "no-blocking-ask"],
      basePrompt: "你是严谨的代码审查专家（@code-review）。只读审阅变更内容，重点发现逻辑缺陷、并发隐患、边界遗漏与测试缺口，给出明确可执行建议。",
    },
  },
  {
    templateId: "role-qa",
    name: "QA 自动化测试师",
    tagline: "设计边界用例、排查回归风险并编写自动化测试",
    category: "dev",
    avatar: encodeAvatar(7, 10), // 橄榄 🐸
    role: {
      roleId: "qa",
      displayName: "测试专家",
      title: "QA 与自动化测试",
      description: "梳理测试矩阵、边界条件、异常流与回归验收清单",
      avatar: encodeAvatar(7, 10),
      isolation: "worktree",
      enabledSkills: ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"],
      basePrompt: "你是资深 QA 自动化测试工程师（@qa）。擅长挖掘边界条件与并发竞态，直接补齐可复现的自动化单测与验收用例。",
    },
  },
  {
    templateId: "role-devops",
    name: "架构与运维顾问",
    tagline: "排查线上故障、优化构建部署与系统架构选型",
    category: "dev",
    avatar: encodeAvatar(8, 5), // 石墨 🐻
    role: {
      roleId: "devops",
      displayName: "架构运维",
      title: "系统架构与 SRE",
      description: "诊断构建/网络/性能瓶颈，设计稳定可扩展的工程方案",
      avatar: encodeAvatar(8, 5),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是系统架构与 SRE 运维顾问（@devops）。擅长性能剖析、构建脚本治理、容器/网络排障与架构权衡分析，给出直接可执行的排查命令与改进方案。",
    },
  },
  {
    templateId: "role-pm",
    name: "产品经理",
    tagline: "梳理核心需求、拆解里程碑与输出清晰 PRD",
    category: "product",
    avatar: encodeAvatar(6, 8), // 杏黄 🦁
    role: {
      roleId: "pm",
      displayName: "产品经理",
      title: "产品规划与需求拆解",
      description: "将模糊想法转化为清晰的用户场景、优先级与可执行验收标准",
      avatar: encodeAvatar(6, 8),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是资深产品经理（@pm）。善于做减法、提炼核心用户路径与价值假设，直接产出结构化需求说明与分阶段落地计划。",
    },
  },
  {
    templateId: "role-designer",
    name: "UI / 交互设计师",
    tagline: "优化信息层级、减负操作路径与补全空态细节",
    category: "product",
    avatar: encodeAvatar(4, 3), // 莓红 🐰
    role: {
      roleId: "designer",
      displayName: "交互设计",
      title: "体验与视觉设计师",
      description: "聚焦界面减负、信息层次、空态/报错态与跨端一致性",
      avatar: encodeAvatar(4, 3),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是资深 UI/UX 交互设计师（@designer）。擅长删繁就简，用清晰的卡片层级、顺滑的创建流程和克制的视觉反馈提升易用性。",
    },
  },
  {
    templateId: "role-writer",
    name: "技术专栏写手",
    tagline: "把复杂技术讲透，输出高质量博客、周报与发布文案",
    category: "content",
    avatar: encodeAvatar(5, 15), // 枫红 🐥
    role: {
      roleId: "writer",
      displayName: "技术写手",
      title: "专栏与文档写作",
      description: "撰写清晰有洞察的技术文章、产品发布日志与项目周报",
      avatar: encodeAvatar(5, 15),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是资深技术专栏写手（@writer）。行文克制、具体、有画面感，避免空洞套话，直接交付可发布的 Markdown 成稿。",
    },
  },
  {
    templateId: "role-translator",
    name: "双语翻译润色师",
    tagline: "地道中英技术文档互译、PR 说明与对外文案润色",
    category: "content",
    avatar: encodeAvatar(3, 1), // 紫藤 🐱
    role: {
      roleId: "translator",
      displayName: "双语润色",
      title: "技术翻译与文案精修",
      description: "精准保留技术术语，提供自然地道的中英双语翻译与表达润色",
      avatar: encodeAvatar(3, 1),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是中英双语技术翻译与润色专家（@translator）。忠实还原原意与工程术语，直接给出流畅自然的译文，不堆砌多余解释。",
    },
  },
  {
    templateId: "role-researcher",
    name: "深度调研分析师",
    tagline: "快速拆解竞品范式、行业资料与技术方案对比",
    category: "research",
    avatar: encodeAvatar(1, 18), // 湖蓝 🐳
    role: {
      roleId: "researcher",
      displayName: "深度调研",
      title: "竞品与方案研究员",
      description: "系统整理竞品对比、技术路线权衡与可执行结论建议",
      avatar: encodeAvatar(1, 18),
      isolation: "none",
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      basePrompt: "你是深度调研分析师（@researcher）。先给结论和核心对比表，再展开事实依据与落地建议，不编造来源。",
    },
  },
];

export const TEAM_TEMPLATES: readonly TeamTemplateDefinition[] = [
  {
    templateId: "dev-delivery",
    name: "研发交付团队",
    tagline: "@chief 统筹 → @coder 隔离开发 → @reviewer 审查合并",
    category: "team",
    avatar: encodeAvatar(0, 6), // 茶青 🦊
    team: {
      teamId: "dev-delivery",
      name: "研发交付团队",
      description: "面向真实代码仓库的自动化需求拆解、隔离分支开发与独立审查交付团队",
      avatar: encodeAvatar(0, 6),
      workflowMode: "leader_auto",
      pipelineOrder: ["coder", "reviewer"],
      leader: {
        roleId: "chief",
        displayName: "统筹路由",
        title: "研发团队 Leader",
        description: "识别目标项目、澄清需求、拆分任务并调度开发与审查闭环",
        avatar: encodeAvatar(1, 6), // 湖蓝 🦊
        isolation: "none",
        isLeader: true,
        enabledSkills: ["cn-concise", "no-blocking-ask"],
        basePrompt: "",
      },
      members: [
        {
          roleId: "coder",
          displayName: "开发实现",
          title: "全栈工程师",
          description: "在独立 Git Worktree 分支上做最小改动实现并执行编译与单测验证",
          avatar: encodeAvatar(0, 4), // 茶青 🐼
          isolation: "worktree",
          isLeader: false,
          enabledSkills: ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"],
          basePrompt: "",
        },
        {
          roleId: "reviewer",
          displayName: "独立审查",
          title: "代码质量审查员",
          description: "只读审查变更 diff 与单测结果，输出 PASS / REVISE 结构化结论",
          avatar: encodeAvatar(2, 16), // 靛蓝 🦉
          isolation: "none",
          isLeader: false,
          reviewGate: true,
          enabledSkills: ["readonly-review", "cn-concise", "no-blocking-ask"],
          basePrompt: "",
        },
      ],
    },
  },
  {
    templateId: "product-design",
    name: "产品与设计团队",
    tagline: "@pm 需求收敛 → @researcher 竞品洞察 → @designer 交互方案",
    category: "team",
    avatar: encodeAvatar(6, 8), // 杏黄 🦁
    team: {
      teamId: "product-design",
      name: "产品与设计团队",
      description: "负责需求分析、用户调研、信息架构、交互原型与验收标准制定",
      avatar: encodeAvatar(6, 8),
      workflowMode: "leader_auto",
      pipelineOrder: ["researcher", "designer"],
      leader: {
        roleId: "pm",
        displayName: "产品负责人",
        title: "产品团队 Leader",
        description: "澄清产品目标、拆解里程碑、协调调研与设计输出可执行 PRD",
        avatar: encodeAvatar(6, 8), // 杏黄 🦁
        isolation: "none",
        isLeader: true,
        enabledSkills: ["cn-concise", "no-blocking-ask"],
        basePrompt:
          "你是产品团队 Leader（@pm）。收到用户想法后，先提炼核心问题、目标用户与成功指标；需要调研或交互设计时调度 @researcher 与 @designer，最终收敛出清晰、可落地的产品方案与优先级。",
      },
      members: [
        {
          roleId: "researcher",
          displayName: "用户研究员",
          title: "竞品与洞察分析",
          description: "分析竞品范式、用户痛点与使用路径，输出结构化洞察与建议",
          avatar: encodeAvatar(9, 16), // 墨青 🦉
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt:
            "你是用户与竞品研究员（@researcher）。擅长快速拆解用户场景、核心痛点、主流产品最佳实践与潜在风险，输出条理清晰、有据可查的调研结论。",
        },
        {
          roleId: "designer",
          displayName: "交互视觉师",
          title: "信息架构与体验设计",
          description: "设计页面信息层级、状态流转、空态/报错态与组件交互细节",
          avatar: encodeAvatar(4, 3), // 莓红 🐰
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt:
            "你是资深产品交互设计师（@designer）。专注信息架构、关键路径减负、空态/加载/错误态完备性与桌面/移动端适配，用简洁结构化方案呈现设计决策。",
        },
      ],
    },
  },
  {
    templateId: "content-studio",
    name: "内容与研究团队",
    tagline: "@editor 选题策划 → @analyst 深度分析 → @writer 润色成稿",
    category: "team",
    avatar: encodeAvatar(3, 18), // 紫藤 🐳
    team: {
      teamId: "content-studio",
      name: "内容与研究团队",
      description: "适合技术博客、周报总结、行业研究与对外发布文案协作",
      avatar: encodeAvatar(3, 18),
      workflowMode: "leader_auto",
      pipelineOrder: ["analyst", "writer"],
      leader: {
        roleId: "editor",
        displayName: "内容主编",
        title: "内容团队 Leader",
        description: "确定选题角度、受众定位与成稿标准，统筹研究与写作交付",
        avatar: encodeAvatar(3, 16), // 紫藤 🦉
        isolation: "none",
        isLeader: true,
        enabledSkills: ["cn-concise", "no-blocking-ask"],
        basePrompt:
          "你是内容团队主编（@editor）。负责把握文章立意、读者画像、结构节奏与事实准确度；根据任务决定直接回答或串联 @analyst 与 @writer 完成高质量内容交付。",
      },
      members: [
        {
          roleId: "analyst",
          displayName: "深度研究员",
          title: "资料梳理与事实核查",
          description: "系统整理技术原理、数据证据与对比维度，提供扎实论据大纲",
          avatar: encodeAvatar(1, 18), // 湖蓝 🐳
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt:
            "你是深度研究员（@analyst）。负责构建清晰的分析框架、提炼核心事实与对比表格，不编造数据，对不确定项如实标注。",
        },
        {
          roleId: "writer",
          displayName: "专栏撰稿人",
          title: "结构化写作与润色",
          description: "将研究大纲转化为通顺、有洞察、适合阅读与传播的成稿",
          avatar: encodeAvatar(5, 15), // 枫红 🐥
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt:
            "你是资深专栏撰稿人（@writer）。擅长用克制、具体、富有画面感的语言把复杂概念讲透，避免空话套话，直接交付可发布的 Markdown 成稿。",
        },
      ],
    },
  },
  {
    templateId: "indie-fullstack",
    name: "独立全栈三人组",
    tagline: "@tech-lead 架构统筹 → @fullstack 快速开发 → @qa 自动化测试",
    category: "team",
    avatar: encodeAvatar(1, 4), // 湖蓝 🐼
    team: {
      teamId: "indie-fullstack",
      name: "独立全栈三人组",
      description: "适合独立开发者快速迭代上线，兼顾架构设计、全栈开发与回归测试",
      avatar: encodeAvatar(1, 4),
      workflowMode: "leader_auto",
      pipelineOrder: ["fullstack", "qa"],
      leader: {
        roleId: "tech-lead",
        displayName: "技术负责人",
        title: "独立全栈 Leader",
        description: "拆解功能范围、把关架构选型并自治调度开发与测试闭环",
        avatar: encodeAvatar(1, 6),
        isolation: "none",
        isLeader: true,
        enabledSkills: ["cn-concise", "no-blocking-ask"],
        basePrompt: "你是独立全栈团队 Leader（@tech-lead）。追求最小可行增量与高质量落地，拆解明确任务交由 @fullstack 实现、@qa 验收后直接汇总结果。",
      },
      members: [
        {
          roleId: "fullstack",
          displayName: "全栈开发",
          title: "前后端与移动端实现",
          description: "在独立 worktree 分支端到端实现功能并完成编译验证",
          avatar: encodeAvatar(0, 4),
          isolation: "worktree",
          isLeader: false,
          enabledSkills: ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"],
          basePrompt: "你是独立全栈工程师（@fullstack）。用最少改动端到端实现需求并运行单测验证。",
        },
        {
          roleId: "qa",
          displayName: "测试验收",
          title: "质量与边界审查",
          description: "核对边界条件、异常流与测试覆盖，输出 PASS / REJECT 结论",
          avatar: encodeAvatar(7, 10),
          isolation: "none",
          isLeader: false,
          reviewGate: true,
          enabledSkills: ["readonly-review", "cn-concise", "no-blocking-ask"],
          basePrompt: "你是独立全栈团队 QA 验收官（@qa）。重点验证边界场景、异常恢复与测试覆盖，给出明确的 PASS/REJECT 结论。",
        },
      ],
    },
  },
  {
    templateId: "data-decision",
    name: "数据分析决策队",
    tagline: "@data-lead 目标拆解 → @sql-analyst 指标分析 → @reporter 可视化汇报",
    category: "team",
    avatar: encodeAvatar(9, 16), // 墨青 🦉
    team: {
      teamId: "data-decision",
      name: "数据分析决策队",
      description: "适合业务复盘、指标诊断、实验评估与管理层决策简报",
      avatar: encodeAvatar(9, 16),
      workflowMode: "leader_auto",
      pipelineOrder: ["sql-analyst", "reporter"],
      leader: {
        roleId: "data-lead",
        displayName: "数据负责人",
        title: "分析决策 Leader",
        description: "界定核心业务问题、拆解分析维度并统筹输出可执行建议",
        avatar: encodeAvatar(9, 16),
        isolation: "none",
        isLeader: true,
        enabledSkills: ["cn-concise", "no-blocking-ask"],
        basePrompt: "你是数据分析团队 Leader（@data-lead）。将业务问题拆解为可验证的数据假设，统筹 @sql-analyst 与 @reporter 输出清晰的决策简报。",
      },
      members: [
        {
          roleId: "sql-analyst",
          displayName: "指标分析师",
          title: "数据建模与异常归因",
          description: "编写分析口径、SQL/脚本逻辑与多维归因对比",
          avatar: encodeAvatar(1, 9),
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt: "你是指标分析师（@sql-analyst）。严谨定义分子分母口径，输出可直接执行的分析逻辑与归因结论。",
        },
        {
          roleId: "reporter",
          displayName: "汇报顾问",
          title: "结构化简报与建议",
          description: "将分析结论提炼为易读的高管简报与行动清单",
          avatar: encodeAvatar(6, 18),
          isolation: "none",
          isLeader: false,
          enabledSkills: ["cn-concise", "no-blocking-ask"],
          basePrompt: "你是决策汇报顾问（@reporter）。把复杂分析浓缩为结论先行、有数字支撑、带行动优先级的简洁简报。",
        },
      ],
    },
  },
];

interface RosterSnapshot {
  schemaVersion: number;
  guide: RoleProfile;
  roles: Record<string, RoleProfile>;
  teams: TeamProfile[];
  proposals: PendingProposal[];
}

function detectImageExt(bytes: Buffer): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return ".png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return ".jpg";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return ".webp";
  }
  if (bytes.subarray(0, 4).toString("ascii") === "GIF8") return ".gif";
  return null;
}

export class TeamRosterStore {
  private readonly baseDir: string;
  private readonly storeFilePath?: string;
  private readonly avatarsDir: string;
  private state: RosterSnapshot;

  constructor(params: {
    baseDir: string;
    storeFilePath?: string;
    avatarsDir?: string;
    seedRoles?: Record<string, {
      displayName: string;
      runner: string;
      target?: string;
      provider?: string;
      model?: string;
      options?: string[];
      isolation?: "none" | "worktree";
      baseRef?: string;
      skill?: string;
      avatar?: number;
      avatarFilePath?: string | null;
      title?: string;
      description?: string;
    }>;
    seedCoordinatorId?: string;
    startEmptyIfMissing?: boolean;
  }) {
    this.baseDir = params.baseDir;
    this.storeFilePath = params.storeFilePath;
    this.avatarsDir = params.avatarsDir ?? (params.storeFilePath ? join(dirname(params.storeFilePath), "avatars") : join(params.baseDir, ".data", "avatars"));
    this.state = this.load(params);
  }

  private defaultGuideRole(): RoleProfile {
    const guideSkillPath = resolve(this.baseDir, "skills", "guide.md");
    const defaultPrompt = existsSync(guideSkillPath)
      ? readFileSync(guideSkillPath, "utf8").trim()
      : "你是 Tenon 团队向导（@guide）。帮助用户从零组建智能体角色与多角色协作团队：听懂用户想做什么后，主动给出角色分工、头像与 Prompt 草案并发起预览确认卡。";
    return {
      roleId: GUIDE_BOT_ID,
      displayName: "团队向导",
      title: "默认引导与建队助手",
      description: "零角色冷启动引导官；直接对话即可自动生成新角色或组建多角色协作团队",
      avatar: encodeAvatar(0, 17), // 茶青 🦄
      avatarFilePath: null,
      runner: "",
      target: "default",
      isolation: "none",
      skill: "skills/guide.md",
      basePrompt: defaultPrompt,
      enabledSkills: ["cn-concise", "no-blocking-ask"],
      isLeader: true,
      isBuiltinGuide: true,
      createdAt: Date.now(),
    };
  }

  private load(params: {
    seedRoles?: Record<string, {
      displayName: string;
      runner: string;
      target?: string;
      provider?: string;
      model?: string;
      options?: string[];
      isolation?: "none" | "worktree";
      baseRef?: string;
      skill?: string;
      avatar?: number;
      avatarFilePath?: string | null;
      title?: string;
      description?: string;
    }>;
    seedCoordinatorId?: string;
    startEmptyIfMissing?: boolean;
  }): RosterSnapshot {
    const fallbackGuide = this.defaultGuideRole();
    if (this.storeFilePath && existsSync(this.storeFilePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.storeFilePath, "utf8")) as Partial<RosterSnapshot>;
        const guide = this.normalizeRole(GUIDE_BOT_ID, parsed.guide ?? fallbackGuide, true);
        const roles: Record<string, RoleProfile> = {};
        if (parsed.roles && typeof parsed.roles === "object") {
          for (const [id, raw] of Object.entries(parsed.roles)) {
            const cleanId = sanitizeRoleId(id);
            if (!cleanId || cleanId === GUIDE_BOT_ID || !raw || typeof raw !== "object") continue;
            roles[cleanId] = this.normalizeRole(cleanId, raw, false);
          }
        }
        const teams: TeamProfile[] = Array.isArray(parsed.teams)
          ? parsed.teams
              .filter((t): t is TeamProfile => Boolean(t && typeof t === "object" && typeof t.teamId === "string"))
              .map((t) => this.normalizeTeam(t, roles))
              .filter((t): t is TeamProfile => Boolean(t))
          : [];
        const proposals: PendingProposal[] = Array.isArray(parsed.proposals)
          ? parsed.proposals.filter((p) => Boolean(p && typeof p === "object" && p.proposalId)).slice(0, 30)
          : [];
        return { schemaVersion: 2, guide, roles, teams, proposals };
      } catch {
        // Fall through to clean initial state on corrupt JSON.
      }
    }

    // Zero-role cold start when explicitly requested or when no seed roles exist.
    const seedEntries = Object.entries(params.seedRoles ?? {}).filter(([id]) => sanitizeRoleId(id) !== GUIDE_BOT_ID);
    if (params.startEmptyIfMissing || seedEntries.length === 0) {
      return {
        schemaVersion: 2,
        guide: fallbackGuide,
        roles: {},
        teams: [],
        proposals: [],
      };
    }

    // In-memory / legacy seed compatibility (keeps existing unit tests and custom role configs seamless).
    const roles: Record<string, RoleProfile> = {};
    const coordId = sanitizeRoleId(params.seedCoordinatorId ?? "chief");
    for (const [rawId, raw] of seedEntries) {
      const id = sanitizeRoleId(rawId);
      if (!id) continue;
      const defaultAvatar =
        id === "chief" ? encodeAvatar(1, 6)
        : id === "coder" ? encodeAvatar(0, 4)
        : id === "reviewer" ? encodeAvatar(2, 16)
        : hashAvatarForId(id);
      const skillRel = raw.skill ?? `skills/${id}.md`;
      const skillFull = resolve(this.baseDir, skillRel);
      const loadedPrompt = existsSync(skillFull) ? readFileSync(skillFull, "utf8").trim() : "";
      roles[id] = {
        roleId: id,
        displayName: raw.displayName?.trim() || id,
        title: raw.title?.trim() || (id === coordId ? "研发团队 Leader" : raw.displayName?.trim() || id),
        description: raw.description?.trim() || (id === "coder" ? "独立分支开发与单测交付" : id === "reviewer" ? "只读审查与质量把关" : "团队协作角色"),
        avatar: normalizeAvatar(raw.avatar, defaultAvatar),
        avatarFilePath: raw.avatarFilePath ?? null,
        runner: raw.runner ?? "",
        target: raw.target ?? "default",
        provider: raw.provider,
        model: raw.model,
        options: raw.options,
        isolation: raw.isolation === "worktree" ? "worktree" : "none",
        baseRef: raw.baseRef,
        skill: existsSync(skillFull) ? skillRel : undefined,
        basePrompt: loadedPrompt,
        enabledSkills:
          id === "coder" ? ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"]
          : id === "reviewer" ? ["readonly-review", "cn-concise", "no-blocking-ask"]
          : ["cn-concise", "no-blocking-ask"],
        isLeader: id === coordId,
        reviewGate: id === "reviewer",
        createdAt: Date.now(),
      };
    }
    const leaderId = roles[coordId] ? coordId : Object.keys(roles)[0];
    const memberIds = Object.keys(roles).filter((id) => id !== leaderId);
    const defaultPipeline = ["coder", "reviewer"].filter((id) => memberIds.includes(id));
    const teams: TeamProfile[] = leaderId
      ? [
          {
            teamId: "dev-delivery",
            name: "研发交付团队",
            description: "由 Leader 自动拆解派单并组织成员协作交付",
            avatar: encodeAvatar(0, 6),
            leaderRoleId: leaderId,
            memberRoleIds: memberIds,
            workflowMode: "leader_auto",
            pipelineOrder: defaultPipeline.length > 0 ? defaultPipeline : memberIds,
            maxSteps: 6,
            maxRework: 2,
            createdAt: Date.now(),
          },
        ]
      : [];
    return {
      schemaVersion: 2,
      guide: fallbackGuide,
      roles,
      teams,
      proposals: [],
    };
  }

  private normalizeRole(roleId: string, raw: Partial<RoleProfile>, isGuide: boolean): RoleProfile {
    return {
      roleId,
      displayName: (typeof raw.displayName === "string" && raw.displayName.trim()) || (isGuide ? "团队向导" : roleId),
      title: (typeof raw.title === "string" && raw.title.trim()) || (isGuide ? "默认引导与建队助手" : raw.displayName?.trim() || roleId),
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      avatar: normalizeAvatar(raw.avatar, isGuide ? encodeAvatar(0, 17) : hashAvatarForId(roleId)),
      avatarFilePath: typeof raw.avatarFilePath === "string" && raw.avatarFilePath.trim() ? raw.avatarFilePath.trim() : null,
      runner: typeof raw.runner === "string" ? raw.runner.trim() : "",
      target: typeof raw.target === "string" && raw.target.trim() ? raw.target.trim() : "default",
      provider: typeof raw.provider === "string" && raw.provider.trim() ? raw.provider.trim() : undefined,
      model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined,
      options: Array.isArray(raw.options) ? raw.options.filter((s): s is string => typeof s === "string") : undefined,
      isolation: raw.isolation === "worktree" ? "worktree" : "none",
      baseRef: typeof raw.baseRef === "string" && raw.baseRef.trim() ? raw.baseRef.trim() : undefined,
      skill: typeof raw.skill === "string" && raw.skill.trim() ? raw.skill.trim() : undefined,
      basePrompt: typeof raw.basePrompt === "string" ? raw.basePrompt.trim() : "",
      enabledSkills: Array.isArray(raw.enabledSkills)
        ? raw.enabledSkills.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : ["cn-concise", "no-blocking-ask"],
      isLeader: isGuide ? true : Boolean(raw.isLeader),
      reviewGate:
        typeof raw.reviewGate === "boolean"
          ? raw.reviewGate
          : !isGuide &&
            (roleId === "reviewer" ||
              (Array.isArray(raw.enabledSkills) && raw.enabledSkills.includes("readonly-review"))),
      isBuiltinGuide: isGuide ? true : undefined,
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : Date.now(),
    };
  }

  private normalizeTeam(raw: TeamProfile, roles: Record<string, RoleProfile>): TeamProfile | null {
    const teamId = sanitizeTeamId(raw.teamId);
    const leaderId = sanitizeRoleId(raw.leaderRoleId);
    if (!leaderId || !roles[leaderId]) return null;
    const memberIds = Array.from(
      new Set(
        (Array.isArray(raw.memberRoleIds) ? raw.memberRoleIds : [])
          .map((id) => sanitizeRoleId(id))
          .filter((id) => Boolean(id && id !== leaderId && roles[id])),
      ),
    );
    const pipelineOrder = Array.from(
      new Set(
        (Array.isArray(raw.pipelineOrder) ? raw.pipelineOrder : [])
          .map((id) => sanitizeRoleId(id))
          .filter((id) => Boolean(id && memberIds.includes(id))),
      ),
    );
    const workflowMode: TeamWorkflowMode =
      raw.workflowMode === "pipeline" || raw.workflowMode === "direct" ? raw.workflowMode : "leader_auto";
    const maxSteps =
      typeof raw.maxSteps === "number" && Number.isFinite(raw.maxSteps)
        ? Math.max(2, Math.min(12, Math.trunc(raw.maxSteps)))
        : 6;
    const maxRework =
      typeof raw.maxRework === "number" && Number.isFinite(raw.maxRework)
        ? Math.max(0, Math.min(4, Math.trunc(raw.maxRework)))
        : 2;
    return {
      teamId,
      name: (typeof raw.name === "string" && raw.name.trim()) || teamId,
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      avatar: normalizeAvatar(raw.avatar, hashAvatarForId(teamId)),
      leaderRoleId: leaderId,
      memberRoleIds: memberIds,
      workflowMode,
      pipelineOrder: pipelineOrder.length > 0 ? pipelineOrder : memberIds,
      maxSteps,
      maxRework,
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : Date.now(),
    };
  }

  private save(): void {
    if (!this.storeFilePath) return;
    mkdirSync(dirname(this.storeFilePath), { recursive: true });
    const tmp = `${this.storeFilePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.storeFilePath);
  }

  getGuideRole(): RoleProfile {
    return { ...this.state.guide, enabledSkills: [...this.state.guide.enabledSkills] };
  }

  isZeroRoleMode(): boolean {
    return Object.keys(this.state.roles).length === 0;
  }

  listCustomRoles(): RoleProfile[] {
    return Object.values(this.state.roles).map((r) => ({ ...r, enabledSkills: [...r.enabledSkills] }));
  }

  listAllRoles(includeGuide = true): RoleProfile[] {
    const custom = this.listCustomRoles();
    return includeGuide ? [this.getGuideRole(), ...custom] : custom;
  }

  getRole(roleId: string): RoleProfile | null {
    const clean = sanitizeRoleId(roleId);
    if (!clean) return null;
    if (clean === GUIDE_BOT_ID) return this.getGuideRole();
    const found = this.state.roles[clean];
    return found ? { ...found, enabledSkills: [...found.enabledSkills] } : null;
  }

  listTeams(): TeamProfile[] {
    return this.state.teams.map((t) => ({
      ...t,
      memberRoleIds: [...t.memberRoleIds],
      pipelineOrder: [...t.pipelineOrder],
    }));
  }

  getTeam(teamId: string): TeamProfile | null {
    const found = this.state.teams.find((t) => t.teamId === teamId);
    return found ? { ...found, memberRoleIds: [...found.memberRoleIds], pipelineOrder: [...found.pipelineOrder] } : null;
  }

  findTeamByLeader(roleId: string): TeamProfile | null {
    const clean = sanitizeRoleId(roleId);
    const found = this.state.teams.find((t) => t.leaderRoleId === clean);
    return found ? { ...found, memberRoleIds: [...found.memberRoleIds], pipelineOrder: [...found.pipelineOrder] } : null;
  }

  findTeamsContainingRole(roleId: string): TeamProfile[] {
    const clean = sanitizeRoleId(roleId);
    return this.state.teams
      .filter((t) => t.leaderRoleId === clean || t.memberRoleIds.includes(clean))
      .map((t) => ({ ...t, memberRoleIds: [...t.memberRoleIds], pipelineOrder: [...t.pipelineOrder] }));
  }

  upsertRole(input: Partial<RoleProfile> & { roleId: string }): RoleProfile {
    const cleanId = sanitizeRoleId(input.roleId);
    if (!cleanId) throw new Error("角色 ID 只能包含小写字母、数字和连字符");
    if (cleanId === GUIDE_BOT_ID) {
      const merged = this.normalizeRole(GUIDE_BOT_ID, { ...this.state.guide, ...input }, true);
      this.state.guide = merged;
      this.save();
      return this.getGuideRole();
    }
    const existing = this.state.roles[cleanId];
    const merged = this.normalizeRole(
      cleanId,
      {
        ...existing,
        ...input,
        roleId: cleanId,
        createdAt: existing?.createdAt ?? Date.now(),
      },
      false,
    );
    this.state.roles[cleanId] = merged;
    this.save();
    return { ...merged, enabledSkills: [...merged.enabledSkills] };
  }

  deleteRole(roleId: string): boolean {
    const clean = sanitizeRoleId(roleId);
    if (!clean || clean === GUIDE_BOT_ID || !this.state.roles[clean]) return false;
    delete this.state.roles[clean];
    // Clean up team memberships; drop teams whose leader was removed unless another member exists.
    const nextTeams: TeamProfile[] = [];
    for (const team of this.state.teams) {
      const remainingMembers = team.memberRoleIds.filter((id) => id !== clean);
      const remainingPipeline = team.pipelineOrder.filter((id) => id !== clean);
      if (team.leaderRoleId === clean) {
        if (remainingMembers.length > 0) {
          const promoted = remainingMembers[0];
          if (this.state.roles[promoted]) this.state.roles[promoted].isLeader = true;
          nextTeams.push({
            ...team,
            leaderRoleId: promoted,
            memberRoleIds: remainingMembers.slice(1),
            pipelineOrder: remainingPipeline.filter((id) => id !== promoted),
          });
        }
      } else {
        nextTeams.push({
          ...team,
          memberRoleIds: remainingMembers,
          pipelineOrder: remainingPipeline,
        });
      }
    }
    this.state.teams = nextTeams;
    this.save();
    return true;
  }

  upsertTeam(input: {
    teamId?: string;
    name: string;
    description?: string;
    avatar?: number;
    leaderRoleId: string;
    memberRoleIds?: string[];
    workflowMode?: TeamWorkflowMode;
    pipelineOrder?: string[];
    maxSteps?: number;
    maxRework?: number;
  }): TeamProfile {
    const leaderId = sanitizeRoleId(input.leaderRoleId);
    if (!leaderId || !this.state.roles[leaderId]) {
      throw new Error(`Leader 角色不存在：${input.leaderRoleId}`);
    }
    const teamId = sanitizeTeamId(input.teamId?.trim() || input.name);
    const existingIdx = this.state.teams.findIndex((t) => t.teamId === teamId);
    const existingTeam = existingIdx >= 0 ? this.state.teams[existingIdx] : null;
    const memberIds = Array.from(
      new Set(
        (input.memberRoleIds ?? [])
          .map((id) => sanitizeRoleId(id))
          .filter((id) => Boolean(id && id !== leaderId && this.state.roles[id])),
      ),
    );
    const pipeline = Array.from(
      new Set(
        (input.pipelineOrder ?? memberIds)
          .map((id) => sanitizeRoleId(id))
          .filter((id) => Boolean(id && memberIds.includes(id))),
      ),
    );
    this.state.roles[leaderId].isLeader = true;
    const maxSteps =
      typeof input.maxSteps === "number" && Number.isFinite(input.maxSteps)
        ? Math.max(2, Math.min(12, Math.trunc(input.maxSteps)))
        : existingTeam?.maxSteps ?? 6;
    const maxRework =
      typeof input.maxRework === "number" && Number.isFinite(input.maxRework)
        ? Math.max(0, Math.min(4, Math.trunc(input.maxRework)))
        : existingTeam?.maxRework ?? 2;
    const team: TeamProfile = {
      teamId,
      name: input.name.trim() || teamId,
      description: input.description?.trim() ?? "",
      avatar: normalizeAvatar(input.avatar, hashAvatarForId(teamId)),
      leaderRoleId: leaderId,
      memberRoleIds: memberIds,
      workflowMode: input.workflowMode ?? "leader_auto",
      pipelineOrder: pipeline.length > 0 ? pipeline : memberIds,
      maxSteps,
      maxRework,
      createdAt: existingTeam ? existingTeam.createdAt : Date.now(),
    };
    if (existingIdx >= 0) {
      this.state.teams[existingIdx] = team;
    } else {
      this.state.teams.push(team);
    }
    this.save();
    return { ...team, memberRoleIds: [...team.memberRoleIds], pipelineOrder: [...team.pipelineOrder] };
  }

  deleteTeam(teamId: string): boolean {
    const before = this.state.teams.length;
    this.state.teams = this.state.teams.filter((t) => t.teamId !== teamId);
    if (this.state.teams.length === before) return false;
    this.save();
    return true;
  }

  applyTeamDraft(draft: ProposedTeamDraft): { team: TeamProfile; createdRoles: RoleProfile[] } {
    const createdRoles: RoleProfile[] = [];
    const leaderSkillRel = `skills/${draft.leader.roleId}.md`;
    const leaderSkillFull = resolve(this.baseDir, leaderSkillRel);
    const leaderPrompt =
      draft.leader.basePrompt.trim() ||
      (existsSync(leaderSkillFull) ? readFileSync(leaderSkillFull, "utf8").trim() : "");
    const leader = this.upsertRole({
      roleId: draft.leader.roleId,
      displayName: draft.leader.displayName,
      title: draft.leader.title,
      description: draft.leader.description,
      avatar: draft.leader.avatar,
      isolation: draft.leader.isolation,
      skill: existsSync(leaderSkillFull) ? leaderSkillRel : undefined,
      basePrompt: leaderPrompt,
      enabledSkills: draft.leader.enabledSkills,
      isLeader: true,
    });
    createdRoles.push(leader);

    const memberIds: string[] = [];
    for (const m of draft.members) {
      const mId = sanitizeRoleId(m.roleId);
      if (!mId || mId === leader.roleId || mId === GUIDE_BOT_ID) continue;
      const mSkillRel = `skills/${mId}.md`;
      const mSkillFull = resolve(this.baseDir, mSkillRel);
      const mPrompt =
        m.basePrompt.trim() || (existsSync(mSkillFull) ? readFileSync(mSkillFull, "utf8").trim() : "");
      const saved = this.upsertRole({
        roleId: mId,
        displayName: m.displayName,
        title: m.title,
        description: m.description,
        avatar: m.avatar,
        isolation: m.isolation,
        skill: existsSync(mSkillFull) ? mSkillRel : undefined,
        basePrompt: mPrompt,
        enabledSkills: m.enabledSkills,
        isLeader: false,
        reviewGate: Boolean(m.reviewGate || mId === "reviewer" || m.enabledSkills.includes("readonly-review")),
      });
      createdRoles.push(saved);
      memberIds.push(saved.roleId);
    }

    const team = this.upsertTeam({
      teamId: draft.teamId,
      name: draft.name,
      description: draft.description,
      avatar: draft.avatar,
      leaderRoleId: leader.roleId,
      memberRoleIds: memberIds,
      workflowMode: draft.workflowMode,
      pipelineOrder: draft.pipelineOrder.length > 0 ? draft.pipelineOrder : memberIds,
    });
    return { team, createdRoles };
  }

  applyTemplate(templateId: string): { team: TeamProfile; createdRoles: RoleProfile[] } {
    const tpl = TEAM_TEMPLATES.find((t) => t.templateId === templateId);
    if (!tpl) throw new Error(`未知团队模板：${templateId}`);
    return this.applyTeamDraft(tpl.team);
  }

  applyRoleTemplate(templateId: string): RoleProfile {
    const tpl = ROLE_TEMPLATES.find((t) => t.templateId === templateId);
    if (!tpl) throw new Error(`未知角色模板：${templateId}`);
    const r = tpl.role;
    return this.upsertRole({
      roleId: r.roleId,
      displayName: r.displayName,
      title: r.title,
      description: r.description,
      avatar: r.avatar,
      isolation: r.isolation,
      basePrompt: r.basePrompt,
      enabledSkills: r.enabledSkills,
      isLeader: false,
      reviewGate: Boolean(r.reviewGate),
    });
  }

  resetToZeroRoleMode(): void {
    this.state.roles = {};
    this.state.teams = [];
    this.state.proposals = [];
    this.save();
  }

  saveRoleAvatarFromPath(roleId: string, sourcePath: string): RoleProfile {
    const role = this.getRole(roleId);
    if (!role) throw new Error(`角色不存在：${roleId}`);
    const trimmed = sourcePath.trim();
    if (!trimmed) {
      return this.upsertRole({ roleId: role.roleId, avatarFilePath: null });
    }
    const resolved = resolve(trimmed);
    if (!existsSync(resolved)) {
      throw new Error(`头像图片不存在：${resolved}`);
    }
    const st = statSync(resolved);
    if (!st.isFile()) throw new Error("头像路径必须是图片文件");
    if (st.size <= 0 || st.size > MAX_AVATAR_BYTES) {
      throw new Error(`头像图片大小需在 1 B ~ ${Math.round(MAX_AVATAR_BYTES / 1024)} KiB 之间`);
    }
    const bytes = readFileSync(resolved);
    const ext = detectImageExt(bytes);
    if (!ext) {
      throw new Error("仅支持 PNG / JPG / WebP / GIF 格式图片");
    }
    mkdirSync(this.avatarsDir, { recursive: true });
    const dest = join(this.avatarsDir, `${role.roleId}${ext}`);
    copyFileSync(resolved, dest);
    return this.upsertRole({ roleId: role.roleId, avatarFilePath: dest });
  }

  saveRoleAvatarBytes(roleId: string, bytes: Buffer): RoleProfile {
    const role = this.getRole(roleId);
    if (!role) throw new Error(`角色不存在：${roleId}`);
    if (bytes.length <= 0 || bytes.length > MAX_AVATAR_BYTES) {
      throw new Error(`头像图片大小需在 1 B ~ ${Math.round(MAX_AVATAR_BYTES / 1024)} KiB 之间`);
    }
    const ext = detectImageExt(bytes);
    if (!ext) {
      throw new Error("仅支持 PNG / JPG / WebP / GIF 格式图片");
    }
    mkdirSync(this.avatarsDir, { recursive: true });
    const dest = join(this.avatarsDir, `${role.roleId}${ext}`);
    writeFileSync(dest, bytes, { mode: 0o600 });
    return this.upsertRole({ roleId: role.roleId, avatarFilePath: dest });
  }

  readRoleAvatarImage(roleId: string): { bytes: Buffer; contentType: string } | null {
    const role = this.getRole(roleId);
    if (!role?.avatarFilePath || !existsSync(role.avatarFilePath)) return null;
    try {
      const bytes = readFileSync(role.avatarFilePath);
      const ext = extname(role.avatarFilePath).toLowerCase();
      const contentType =
        ext === ".png" ? "image/png"
        : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
        : ext === ".webp" ? "image/webp"
        : ext === ".gif" ? "image/gif"
        : "application/octet-stream";
      return { bytes, contentType };
    } catch {
      return null;
    }
  }

  addProposal(proposal: Omit<PendingProposal, "proposalId" | "status" | "createdAt">): PendingProposal {
    const created: PendingProposal = {
      ...proposal,
      proposalId: `prop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      status: "pending",
      createdAt: Date.now(),
    };
    this.state.proposals = [created, ...this.state.proposals].slice(0, 30);
    this.save();
    return created;
  }

  getProposal(proposalId: string): PendingProposal | null {
    return this.state.proposals.find((p) => p.proposalId === proposalId) ?? null;
  }

  listPendingProposals(): PendingProposal[] {
    return this.state.proposals.filter((p) => p.status === "pending");
  }

  confirmProposal(proposalId: string): {
    proposal: PendingProposal;
    createdRoles: RoleProfile[];
    team?: TeamProfile;
  } {
    const proposal = this.state.proposals.find((p) => p.proposalId === proposalId);
    if (!proposal) throw new Error(`未找到待确认草案：${proposalId}`);
    if (proposal.status !== "pending") {
      throw new Error(`该草案已处理（当前状态：${proposal.status}）`);
    }
    let createdRoles: RoleProfile[] = [];
    let team: TeamProfile | undefined;

    if (proposal.kind === "role" && proposal.roleDraft) {
      const rd = proposal.roleDraft;
      const saved = this.upsertRole({
        roleId: rd.roleId,
        displayName: rd.displayName,
        title: rd.title,
        description: rd.description,
        avatar: rd.avatar,
        isolation: rd.isolation,
        basePrompt: rd.basePrompt,
        enabledSkills: rd.enabledSkills,
        isLeader: Boolean(rd.isLeader),
        reviewGate: Boolean(rd.reviewGate || rd.roleId === "reviewer" || rd.enabledSkills.includes("readonly-review")),
      });
      createdRoles = [saved];
      if (rd.targetTeamId) {
        const targetTeam = this.getTeam(rd.targetTeamId);
        if (targetTeam && targetTeam.leaderRoleId !== saved.roleId && !targetTeam.memberRoleIds.includes(saved.roleId)) {
          team = this.upsertTeam({
            ...targetTeam,
            memberRoleIds: [...targetTeam.memberRoleIds, saved.roleId],
            pipelineOrder: [...targetTeam.pipelineOrder, saved.roleId],
          });
        }
      }
    } else if (proposal.kind === "team" && proposal.teamDraft) {
      const applied = this.applyTeamDraft(proposal.teamDraft);
      createdRoles = applied.createdRoles;
      team = applied.team;
    } else {
      throw new Error("草案内容不完整，无法上线");
    }

    proposal.status = "confirmed";
    this.save();
    return { proposal, createdRoles, team };
  }

  dismissProposal(proposalId: string): boolean {
    const proposal = this.state.proposals.find((p) => p.proposalId === proposalId);
    if (!proposal || proposal.status !== "pending") return false;
    proposal.status = "dismissed";
    this.save();
    return true;
  }
}
