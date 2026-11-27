// SPDX-License-Identifier: GPL-3.0-only

import {
  AVATAR_ANIMALS,
  AVATAR_COLORS,
  encodeAvatar,
  GUIDE_BOT_ID,
  hashAvatarForId,
  normalizeAvatar,
  sanitizeRoleId,
  sanitizeTeamId,
  type ProposedRoleDraft,
  type ProposedTeamDraft,
  type TeamWorkflowMode,
} from "./team-store.ts";

const ANIMAL_HINTS: Array<{ keywords: string[]; index: number }> = [
  { keywords: ["狗", "犬", "dog", "puppy"], index: 0 },
  { keywords: ["猫", "cat", "kitty"], index: 1 },
  { keywords: ["猪", "pig"], index: 2 },
  { keywords: ["兔", "rabbit", "bunny", "设计", "ui"], index: 3 },
  { keywords: ["熊猫", "panda", "开发", "全栈", "后端", "前端", "工程"], index: 4 },
  { keywords: ["熊", "bear", "运维", "infra", "devops"], index: 5 },
  { keywords: ["狐", "fox", "统筹", "架构", "chief", "leader"], index: 6 },
  { keywords: ["虎", "tiger", "安全", "sec"], index: 7 },
  { keywords: ["狮", "lion", "产品", "pm", "经理"], index: 8 },
  { keywords: ["牛", "cow", "数据", "data"], index: 9 },
  { keywords: ["蛙", "frog", "测试", "qa"], index: 10 },
  { keywords: ["猴", "monkey"], index: 11 },
  { keywords: ["考拉", "koala"], index: 12 },
  { keywords: ["仓鼠", "hamster"], index: 13 },
  { keywords: ["企鹅", "penguin", "linux"], index: 14 },
  { keywords: ["鸡", "雏", "chick", "文案", "写", "writer"], index: 15 },
  { keywords: ["猫头鹰", "owl", "审查", "review", "研究", "主编", "editor"], index: 16 },
  { keywords: ["独角兽", "unicorn", "向导", "guide", "ai"], index: 17 },
  { keywords: ["鲸", "whale", "分析", "analyst", "docker"], index: 18 },
  { keywords: ["章鱼", "octopus", "多面", "助手"], index: 19 },
];

const COLOR_HINTS: Array<{ keywords: string[]; index: number }> = [
  { keywords: ["绿", "茶", "青", "emerald", "green"], index: 0 },
  { keywords: ["蓝", "湖", "blue", "sky"], index: 1 },
  { keywords: ["靛", "indigo", "深蓝"], index: 2 },
  { keywords: ["紫", "purple", "violet"], index: 3 },
  { keywords: ["粉", "莓", "红", "pink", "rose"], index: 4 },
  { keywords: ["枫", "橘", "橙", "orange", "coral"], index: 5 },
  { keywords: ["黄", "金", "杏", "yellow", "amber", "gold"], index: 6 },
  { keywords: ["橄榄", "olive"], index: 7 },
  { keywords: ["灰", "黑", "石墨", "gray", "slate"], index: 8 },
  { keywords: ["墨", "teal", "cyan"], index: 9 },
];

export function inferAvatarFromText(text: string, seed: string): number {
  const lower = text.toLowerCase();
  const matchedAnimal = ANIMAL_HINTS.find((h) => h.keywords.some((k) => lower.includes(k)));
  const matchedColor = COLOR_HINTS.find((h) => h.keywords.some((k) => lower.includes(k)));
  if (matchedAnimal || matchedColor) {
    const base = hashAvatarForId(seed);
    const colorIdx = matchedColor ? matchedColor.index : Math.floor(base / AVATAR_ANIMALS.length) % AVATAR_COLORS.length;
    const animalIdx = matchedAnimal ? matchedAnimal.index : base % AVATAR_ANIMALS.length;
    return encodeAvatar(colorIdx, animalIdx);
  }
  return hashAvatarForId(seed);
}

function uniqueRoleId(raw: string, existingIds: Set<string>, fallbackPrefix = "agent"): string {
  let base = sanitizeRoleId(raw);
  if (!base || base === GUIDE_BOT_ID) {
    base = `${fallbackPrefix}-${Math.random().toString(36).slice(2, 5)}`;
  }
  if (!existingIds.has(base)) {
    existingIds.add(base);
    return base;
  }
  for (let i = 2; i < 50; i += 1) {
    const candidate = `${base.slice(0, 17)}-${i}`;
    if (!existingIds.has(candidate)) {
      existingIds.add(candidate);
      return candidate;
    }
  }
  const unique = `${base.slice(0, 14)}-${Date.now().toString(36).slice(-4)}`;
  existingIds.add(unique);
  return unique;
}

export function normalizeProposedRole(
  raw: Record<string, unknown>,
  existingIds: Set<string>,
  fallbackPromptText: string,
  targetTeamId?: string | null,
): ProposedRoleDraft {
  const displayName =
    (typeof raw.display_name === "string" && raw.display_name.trim()) ||
    (typeof raw.displayName === "string" && raw.displayName.trim()) ||
    "智能角色";
  const rawId =
    (typeof raw.role_id === "string" && raw.role_id.trim()) ||
    (typeof raw.roleId === "string" && raw.roleId.trim()) ||
    displayName;
  const roleId = uniqueRoleId(rawId, existingIds, "role");
  const title = (typeof raw.title === "string" && raw.title.trim()) || displayName;
  const description = (typeof raw.description === "string" && raw.description.trim()) || `${displayName}，负责 ${fallbackPromptText.slice(0, 40)}`;
  const rawAvatar = raw.avatar;
  const avatar =
    typeof rawAvatar === "number" && rawAvatar >= 0 && rawAvatar <= 199
      ? normalizeAvatar(rawAvatar)
      : inferAvatarFromText(`${displayName} ${title} ${description} ${fallbackPromptText}`, roleId);
  const needsCodeIsolation =
    raw.isolation === "worktree" ||
    /开发|coder|dev|前端|后端|android|ios|重构|编码|脚本/i.test(`${roleId} ${displayName} ${title}`);
  const basePrompt =
    (typeof raw.base_prompt === "string" && raw.base_prompt.trim()) ||
    (typeof raw.basePrompt === "string" && raw.basePrompt.trim()) ||
    `你是 ${displayName}（@${roleId}，${title}）。职责：${description}。请结合当前项目或对话上下文，给出清晰、可落地的执行结果。`;
  const rawSkills = Array.isArray(raw.enabled_skills)
    ? raw.enabled_skills
    : Array.isArray(raw.enabledSkills)
      ? raw.enabledSkills
      : null;
  const isReviewGate =
    Boolean(raw.review_gate ?? raw.reviewGate) ||
    (!needsCodeIsolation && /review|审查|质检|复核|qa/i.test(`${roleId} ${displayName} ${title}`));
  const enabledSkills = rawSkills
    ? rawSkills.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : needsCodeIsolation
      ? ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"]
      : isReviewGate
        ? ["readonly-review", "cn-concise", "no-blocking-ask"]
        : ["cn-concise", "no-blocking-ask"];
  const explicitTeam =
    (typeof raw.target_team_id === "string" && raw.target_team_id.trim()) ||
    (typeof raw.targetTeamId === "string" && raw.targetTeamId.trim()) ||
    targetTeamId ||
    null;

  return {
    roleId,
    displayName,
    title,
    description,
    avatar,
    isolation: needsCodeIsolation ? "worktree" : "none",
    basePrompt,
    enabledSkills,
    isLeader: Boolean(raw.is_leader ?? raw.isLeader),
    reviewGate: isReviewGate,
    targetTeamId: explicitTeam,
  };
}

export function normalizeProposedTeam(
  raw: Record<string, unknown>,
  existingIds: Set<string>,
  fallbackPromptText: string,
): ProposedTeamDraft {
  const name = (typeof raw.name === "string" && raw.name.trim()) || "智能协作团队";
  const teamId = sanitizeTeamId(
    (typeof raw.team_id === "string" && raw.team_id.trim()) ||
      (typeof raw.teamId === "string" && raw.teamId.trim()) ||
      name,
  );
  const description =
    (typeof raw.description === "string" && raw.description.trim()) ||
    `围绕「${fallbackPromptText.slice(0, 36)}」组建的多角色协作团队`;
  const avatar =
    typeof raw.avatar === "number" && raw.avatar >= 0 && raw.avatar <= 199
      ? normalizeAvatar(raw.avatar)
      : inferAvatarFromText(`${name} ${description} ${fallbackPromptText}`, teamId);
  const workflowMode: TeamWorkflowMode =
    raw.workflow_mode === "pipeline" || raw.workflowMode === "pipeline"
      ? "pipeline"
      : raw.workflow_mode === "direct" || raw.workflowMode === "direct"
        ? "direct"
        : "leader_auto";

  const rawLeader = (raw.leader && typeof raw.leader === "object" ? raw.leader : {}) as Record<string, unknown>;
  const leader = normalizeProposedRole(
    {
      role_id: rawLeader.role_id ?? rawLeader.roleId ?? `${teamId.slice(0, 10)}-lead`,
      display_name: rawLeader.display_name ?? rawLeader.displayName ?? `${name.slice(0, 4)}负责人`,
      title: rawLeader.title ?? `${name} Leader`,
      description: rawLeader.description ?? `负责统筹拆解需求、自动管理并调度 ${name} 成员完成交付`,
      ...rawLeader,
      is_leader: true,
      isolation: "none",
    },
    existingIds,
    fallbackPromptText,
  );

  const rawMembers = Array.isArray(raw.members) ? raw.members : [];
  const members: ProposedRoleDraft[] = [];
  for (const item of rawMembers) {
    if (!item || typeof item !== "object") continue;
    members.push(
      normalizeProposedRole(item as Record<string, unknown>, existingIds, fallbackPromptText),
    );
  }
  if (members.length === 0) {
    members.push(
      normalizeProposedRole(
        {
          role_id: `${teamId.slice(0, 10)}-exec`,
          display_name: "核心执行",
          title: "领域专家",
          description: `负责具体执行「${fallbackPromptText.slice(0, 28)}」相关任务`,
        },
        existingIds,
        fallbackPromptText,
      ),
    );
  }

  const memberIdSet = new Set(members.map((m) => m.roleId));
  const rawOrder = Array.isArray(raw.pipeline_order)
    ? raw.pipeline_order
    : Array.isArray(raw.pipelineOrder)
      ? raw.pipelineOrder
      : [];
  const pipelineOrder = rawOrder
    .map((x) => (typeof x === "string" ? sanitizeRoleId(x) : ""))
    .filter((id) => memberIdSet.has(id));

  return {
    teamId,
    name,
    description,
    avatar,
    workflowMode,
    leader,
    members,
    pipelineOrder: pipelineOrder.length > 0 ? pipelineOrder : members.map((m) => m.roleId),
  };
}

/**
 * Deterministic fallback builder used when no LLM runner is connected or structured output fails,
 * ensuring "AI 一句话生成角色 / 团队" always yields a clean, well-typed draft for human preview.
 */
export function buildHeuristicRoleDraft(
  brief: string,
  existingIds: Set<string>,
  targetTeamId?: string | null,
): ProposedRoleDraft {
  const clean = brief.trim();
  const explicitMention = clean.match(/@([a-zA-Z0-9_-]{2,20})/)?.[1];
  let defaultId = explicitMention ?? "";
  let displayName = "";
  let title = "";
  let isolation: "none" | "worktree" = "none";

  if (/android|compose|kotlin|移动端|app/i.test(clean)) {
    defaultId ||= "mobile-dev";
    displayName = "移动端工程师";
    title = "Android / Compose 专家";
    isolation = "worktree";
  } else if (/前端|react|vue|web|css|ui/i.test(clean)) {
    defaultId ||= "frontend";
    displayName = "前端工程师";
    title = "Web / UI 交互专家";
    isolation = "worktree";
  } else if (/后端|api|服务|rust|java|go|数据库/i.test(clean)) {
    defaultId ||= "backend";
    displayName = "后端工程师";
    title = "服务端与架构专家";
    isolation = "worktree";
  } else if (/测试|qa|验收|自动化/i.test(clean)) {
    defaultId ||= "qa";
    displayName = "质量测试师";
    title = "测试与边界验收专家";
  } else if (/产品|pm|需求|prd/i.test(clean)) {
    defaultId ||= "pm";
    displayName = "产品经理";
    title = "需求拆解与产品设计";
  } else if (/设计|视觉|交互|ux/i.test(clean)) {
    defaultId ||= "designer";
    displayName = "交互设计师";
    title = "视觉与体验设计师";
  } else if (/文案|写|内容|运营|公众号|博客/i.test(clean)) {
    defaultId ||= "writer";
    displayName = "内容撰稿人";
    title = "文案与内容运营专家";
  } else if (/调研|研究|分析|情报|数据/i.test(clean)) {
    defaultId ||= "analyst";
    displayName = "深度研究员";
    title = "调研与数据分析专家";
  } else {
    defaultId ||= "specialist";
    displayName = clean.slice(0, 8).replace(/[，。！？\s]+/g, "") || "专项专家";
    title = "专项智能体角色";
  }

  return normalizeProposedRole(
    {
      role_id: defaultId,
      display_name: displayName,
      title,
      description: clean.slice(0, 80),
      isolation,
      base_prompt: `你是 ${displayName}（@${sanitizeRoleId(defaultId) || "specialist"}，${title}）。\n核心目标：${clean}\n工作要求：\n1. 主动理解用户上下文与项目约束，输出可直接执行的方案或代码。\n2. 汇报先给结论与关键产物，再列细节与下一步建议。`,
    },
    existingIds,
    clean,
    targetTeamId,
  );
}

export function buildHeuristicTeamDraft(brief: string, existingIds: Set<string>): ProposedTeamDraft {
  const clean = brief.trim();
  if (/研发|开发|全栈|代码|app|网站|软件|工程/i.test(clean)) {
    return normalizeProposedTeam(
      {
        team_id: "fullstack-squad",
        name: "全栈研发战队",
        description: clean.slice(0, 80),
        workflow_mode: "leader_auto",
        leader: {
          role_id: "tech-lead",
          display_name: "技术负责人",
          title: "架构与任务统筹 Leader",
          description: "拆解需求、指定技术方案、协调开发与测试闭环交付",
          base_prompt: `你是全栈研发战队 Leader（@tech-lead）。围绕「${clean}」负责拆解需求、识别目标项目、调度开发与审查成员并把关交付质量。`,
        },
        members: [
          {
            role_id: "builder",
            display_name: "核心开发",
            title: "全栈实现工程师",
            description: "在独立 worktree 分支完成实现并跑通测试",
            isolation: "worktree",
            base_prompt: `你是核心开发（@builder）。围绕「${clean}」做最小范围高质量实现并附测试验证结果。`,
          },
          {
            role_id: "qa-review",
            display_name: "质量审查",
            title: "代码与体验审查员",
            description: "只读审查变更 diff、边界条件与单测覆盖，把关上线质量",
            isolation: "none",
            base_prompt: `你是质量审查（@qa-review）。严格只读审查变更，给出明确的 PASS/REVISE 结论与修复建议。`,
          },
        ],
      },
      existingIds,
      clean,
    );
  }
  if (/内容|运营|写作|媒体|博客|推广/i.test(clean)) {
    return normalizeProposedTeam(
      {
        team_id: "content-ops",
        name: "内容运营团队",
        description: clean.slice(0, 80),
        workflow_mode: "leader_auto",
        leader: {
          role_id: "chief-editor",
          display_name: "内容主编",
          title: "选题与质量统筹 Leader",
          description: "规划选题方向、协调调研与撰稿并把关成稿发布",
        },
        members: [
          {
            role_id: "research",
            display_name: "选题研究员",
            title: "资料与趋势调研",
            description: "梳理背景资料、观点案例与对比事实",
          },
          {
            role_id: "copywriter",
            display_name: "专栏作者",
            title: "高可读性成稿与润色",
            description: "将大纲打磨为结构清晰、有传播力的正式文稿",
          },
        ],
      },
      existingIds,
      clean,
    );
  }
  return normalizeProposedTeam(
    {
      team_id: "custom-team",
      name: `${clean.slice(0, 6).replace(/[，。！？\s]+/g, "") || "专项"}协作团队`,
      description: clean.slice(0, 80),
      workflow_mode: "leader_auto",
      leader: {
        role_id: "team-lead",
        display_name: "团队负责人",
        title: "任务统筹 Leader",
        description: `理解需求、拆分步骤并调度团队成员完成「${clean.slice(0, 32)}」`,
      },
      members: [
        {
          role_id: "specialist-a",
          display_name: "方案专家",
          title: "核心执行角色",
          description: `围绕「${clean.slice(0, 32)}」产出具体方案与交付物`,
        },
        {
          role_id: "reviewer-a",
          display_name: "复核顾问",
          title: "质量把关与优化",
          description: "独立复核交付质量、补齐遗漏并提出改进建议",
        },
      ],
    },
    existingIds,
    clean,
  );
}

export function buildAiRoleGenerationPrompt(brief: string, existingRoleIds: string[], existingTeamIds: string[]): string {
  return [
    "你是 Tenon 智能体团队架构师。请根据用户一句话描述，设计一个专业、好用的智能体角色，严格按 JSON Schema 输出。",
    `已占用角色 ID（不可重复）：${existingRoleIds.join(", ") || "无"}`,
    `现有团队 ID：${existingTeamIds.join(", ") || "无"}`,
    "规范：",
    "1. role_id 仅用小写字母/数字/连字符（<=18 字符，如 ui-dev / qa / pm / writer），简洁好 @。",
    "2. display_name 用简洁中文名（2~6 字）。",
    "3. avatar 填 0..199 的整数（编码规则 = 颜色索引[0..9]*20 + 动物索引[0..19]；动物顺序：0狗 1猫 2猪 3兔 4熊猫 5熊 6狐狸 7虎 8狮 9牛 10蛙 11猴 12考拉 13仓鼠 14企鹅 15小鸡 16猫头鹰 17独角兽 18鲸鱼 19章鱼）。",
    "4. 只有需要直接改代码仓库的角色才设 isolation='worktree'，其他角色设 'none'。",
    "5. base_prompt 写具体、可执行的中文系统提示词（100~300 字），明确职责、风格与交付标准。",
    `用户需求：${brief}`,
  ].join("\n");
}

export function buildAiTeamGenerationPrompt(brief: string, existingRoleIds: string[]): string {
  return [
    "你是 Tenon 智能体团队架构师。请根据用户一句话描述，组建一支包含 1 位 Leader 和 2~3 位专职成员的协作团队，严格按 JSON Schema 输出。",
    `已占用角色 ID（不可重复）：${existingRoleIds.join(", ") || "无"}`,
    "规范：",
    "1. team_id 用简洁英文短横线 slug；name 用简洁中文团队名（4~10 字）。",
    "2. leader.is_leader 恒为 true，isolation='none'，负责自动拆解任务、调度本队成员并汇总结果。",
    "3. 每个成员的 role_id 必须全局唯一且简洁好 @，并配不同的 avatar（0..199 整数，尽量选不同颜色和契合职责的动物）。",
    "4. 只有需要改代码仓库的角色才设 isolation='worktree'。",
    "5. 每个角色写清晰、专业的中文 base_prompt（80~250 字）。",
    `用户需求：${brief}`,
  ].join("\n");
}
