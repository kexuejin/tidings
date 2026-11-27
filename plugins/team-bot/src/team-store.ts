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

export interface TeamTemplateDefinition {
  templateId: string;
  name: string;
  tagline: string;
  avatar: number;
  team: ProposedTeamDraft;
}

export const TEAM_TEMPLATES: readonly TeamTemplateDefinition[] = [
  {
    templateId: "dev-delivery",
    name: "研发交付团队",
    tagline: "@chief 统筹拆解 → @coder 隔离开发 → @reviewer 独立审查与人工合并",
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
    tagline: "@pm 需求收敛 → @researcher 竞品与用户洞察 → @designer 信息架构与交互方案",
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
    tagline: "@editor 选题策划 → @analyst 深度资料分析 → @writer 润色成稿",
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
    if (!tpl) throw new Error(`未知模板：${templateId}`);
    return this.applyTeamDraft(tpl.team);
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
