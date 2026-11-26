// SPDX-License-Identifier: GPL-3.0-only

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  buildBoardPageSurface,
  buildPipelineProgressA2ui,
  buildProjectsPageSurface,
  buildProposalConfirmationA2ui,
  buildStudioPageSurface,
  type A2uiAgentOption,
  type A2uiResolvedExec,
} from "./a2ui-pages.ts";
import {
  buildAiRoleGenerationPrompt,
  buildAiTeamGenerationPrompt,
  buildHeuristicRoleDraft,
  buildHeuristicTeamDraft,
  normalizeProposedRole,
  normalizeProposedTeam,
} from "./ai-builder.ts";
import type { RunnerClient } from "./mcp-client.ts";
import { TeamProjectStore, type ProjectConfig } from "./project-store.ts";
import { TeamPromptStore } from "./prompt-store.ts";
import type { TaskLane, TeamStateStore } from "./state-store.ts";
import {
  AVATAR_ANIMALS,
  AVATAR_COLORS,
  decodeAvatar,
  GUIDE_BOT_ID,
  normalizeAvatar,
  sanitizeRoleId,
  TEAM_TEMPLATES,
  TeamRosterStore,
  type PendingProposal,
  type RoleProfile,
  type TeamProfile,
} from "./team-store.ts";

export interface BotInboundEvent {
  schemaVersion: number;
  eventId: string;
  type: "command" | "message" | "callback";
  botId: string;
  conversationId: string;
  messageId: string;
  senderId: string;
  command?: string | null;
  args?: string[] | null;
  text?: string | null;
  replyToMessageId?: string | null;
  callbackId?: string | null;
  callbackData?: string | null;
  surfaceId?: string | null;
  actionId?: string | null;
  dataModel?: Record<string, unknown> | null;
  ts: number;
}

export interface BotOutboundMessage {
  schemaVersion: 1;
  botId: string;
  conversationId: string;
  replyToMessageId?: string | null;
  text: string;
  a2ui?: unknown[];
  surfaceUpdate?: { surfaceId: string; rev: number };
  inlineControls?: Array<{ kind: "button"; label: string; callbackData: string }>;
  idempotencyKey: string;
}

export interface BotSyncSpec {
  botId: string;
  displayName: string;
  avatar: number;
  avatarFilePath?: string | null;
  privacyMode?: "MENTION_ONLY" | "ALL_GROUP_MESSAGES";
  commands: Array<{ name: string; description: string }>;
}

export interface UiActionPayload {
  surfaceId?: string;
  actionId?: string;
  dataModel?: Record<string, unknown>;
}

export interface BotSender {
  send(message: BotOutboundMessage): Promise<void>;
  syncBots?(bots: BotSyncSpec[]): Promise<void>;
}

export interface RoleDefinition {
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
}

export interface TeamConfig {
  maxHops: number;
  pollIntervalMs: number;
  turnTimeoutMs: number;
  coordinatorBotId: string;
  roles: Record<string, RoleDefinition>;
}

interface ActiveJobRef {
  conversationId: string;
  botId: string;
  runnerServerId: string;
  jobId: string;
  runId?: string;
  startedAt: number;
}

interface TurnOutcome {
  status: "done" | "waiting_human" | "failed" | "cancelled";
  text: string;
  structuredOutput: unknown;
  question: string | null;
  externalRef: string | null;
  worktreePath: string | null;
  branch: string | null;
  error: string | null;
}

export interface DefaultAgentEnv {
  runner?: string;
  provider?: string;
  model?: string;
}

export interface DiscoveredRunnerTarget {
  id: string;
  label: string;
  provider: string;
  model: string;
}

export type AgentOptionEntry = A2uiAgentOption;

interface ResolvedProjectTarget {
  id: string | null;
  name: string | null;
  path: string | null;
  baseBranch: string;
  instructions: string | null;
  autoReadAgentsMd?: boolean;
}

const GROUP_CHUNK_BYTES = 28_000;
const DM_CHUNK_BYTES = 3_500;
const MAX_DIFF_PREVIEW_CHARS = 1_500;

export function chunkTextByBytes(text: string, maxBytes: number): string[] {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return [text];
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes + chBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function summarizeTitle(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (!oneLine) return "未命名任务";
  return oneLine.length > 48 ? `${oneLine.slice(0, 47)}…` : oneLine;
}

function extractProviderAndModelLabels(target: DiscoveredRunnerTarget): {
  providerLabel: string;
  modelLabel: string;
  favorite: boolean;
} {
  const rawLabel = target.label.trim();
  const favorite = rawLabel.includes("★");
  const sep = rawLabel.indexOf("·");
  if (sep > 0) {
    const prov = rawLabel.slice(0, sep).trim();
    const mod = rawLabel.slice(sep + 1).trim();
    return {
      providerLabel: prov || target.provider || "Default",
      modelLabel: mod || target.model || target.id,
      favorite,
    };
  }
  const provMap: Record<string, string> = {
    codex: "Codex",
    claudeAgent: "Claude",
    opencode: "OpenCode",
    gemini: "Gemini",
    openai: "OpenAI",
  };
  return {
    providerLabel: provMap[target.provider] ?? (target.provider || "Default"),
    modelLabel: rawLabel || target.model || target.id,
    favorite,
  };
}

function registerProjectInT3BestEffort(projectPath: string, title?: string): void {
  const candidates = [
    process.env.T3_CLI_BIN,
    join(homedir(), ".local", "bin", "t3"),
    "/usr/local/bin/t3",
    "/opt/homebrew/bin/t3",
    "t3",
  ].filter((v): v is string => Boolean(v && v.trim()));
  const bin = candidates.find((p) => p === "t3" || existsSync(p));
  if (!bin) return;
  const args = ["project", "add", projectPath];
  if (title && title.trim()) args.push("--title", title.trim());
  try {
    execFileSync(bin, args, { timeout: 6000, stdio: "ignore" });
  } catch {
    // Non-fatal
  }
}

export function computeGitDiffSummary(repoPath: string, baseBranch: string, branch: string): string | null {
  try {
    const stat = execFileSync("git", ["-C", repoPath, "diff", "--stat", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    const patch = execFileSync("git", ["-C", repoPath, "diff", `${baseBranch}...${branch}`], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (!stat && !patch) return null;
    const combined = stat ? `${stat}\n\n${patch}` : patch;
    return combined.length > MAX_DIFF_PREVIEW_CHARS
      ? `${combined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n…（diff 已截断）`
      : combined;
  } catch {
    return null;
  }
}

export function mergeGitBranchIntoBase(
  repoPath: string,
  baseBranch: string,
  branch: string,
): { ok: boolean; detail: string } {
  try {
    const dirty = execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (dirty) {
      return { ok: false, detail: `主仓库工作区有未提交改动，请先清理后再合并：\n${dirty.slice(0, 200)}` };
    }
    const currentBranch = execFileSync("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (currentBranch !== baseBranch) {
      execFileSync("git", ["-C", repoPath, "checkout", baseBranch], { encoding: "utf8", timeout: 5000 });
    }
    execFileSync("git", ["-C", repoPath, "merge", "--no-edit", branch], { encoding: "utf8", timeout: 10000 });
    const headShort = execFileSync("git", ["-C", repoPath, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    return { ok: true, detail: `已成功将 \`${branch}\` 合并到 \`${baseBranch}\`（HEAD=${headShort}）` };
  } catch (err) {
    try {
      execFileSync("git", ["-C", repoPath, "merge", "--abort"], { timeout: 3000, stdio: "ignore" });
    } catch {
      // ignore
    }
    return { ok: false, detail: `合并失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export class TeamOrchestrator {
  private readonly config: TeamConfig;
  private readonly baseDir: string;
  private readonly rolesFilePath?: string;
  private readonly rosterStore: TeamRosterStore;
  private readonly promptStore: TeamPromptStore;
  private readonly projectStore: TeamProjectStore;
  private readonly runners: RunnerClient;
  private readonly store: TeamStateStore;
  private readonly sender: BotSender;
  private readonly chiefSchema: Record<string, unknown>;
  private readonly reviewSchema: Record<string, unknown>;
  private readonly generateRoleSchema?: Record<string, unknown>;
  private readonly generateTeamSchema?: Record<string, unknown>;
  private readonly defaultAgent: DefaultAgentEnv;
  private readonly activeJobs = new Map<string, ActiveJobRef[]>();
  private readonly cancelledConversations = new Set<string>();
  private readonly runnerTargetsCache = new Map<string, DiscoveredRunnerTarget[]>();
  private readonly runnerDefaultSelectionCache = new Map<string, { provider?: string; model?: string }>();
  private lastCatalogRefreshAt = 0;
  private lastUiNotice = "";
  private boardTeamFilter = "";
  private boardProjectFilter = "";
  private studioSelectedRoleId = GUIDE_BOT_ID;
  private studioSelectedTeamId = "";

  constructor(params: {
    config: TeamConfig;
    baseDir: string;
    rolesFilePath?: string;
    rosterFilePath?: string;
    avatarsDir?: string;
    startEmptyIfMissing?: boolean;
    promptsFilePath?: string;
    projectsFilePath?: string;
    runners: RunnerClient;
    store: TeamStateStore;
    sender: BotSender;
    chiefSchema: Record<string, unknown>;
    reviewSchema: Record<string, unknown>;
    generateRoleSchema?: Record<string, unknown>;
    generateTeamSchema?: Record<string, unknown>;
    defaultAgent?: DefaultAgentEnv;
  }) {
    this.config = params.config;
    this.baseDir = params.baseDir;
    this.rolesFilePath = params.rolesFilePath;
    this.rosterStore = new TeamRosterStore({
      baseDir: params.baseDir,
      storeFilePath: params.rosterFilePath,
      avatarsDir: params.avatarsDir,
      seedRoles: params.config.roles,
      seedCoordinatorId: params.config.coordinatorBotId,
      startEmptyIfMissing: params.startEmptyIfMissing ?? false,
    });
    this.promptStore = new TeamPromptStore({
      baseDir: params.baseDir,
      storeFilePath: params.promptsFilePath,
    });
    this.projectStore = new TeamProjectStore(params.projectsFilePath);
    this.runners = params.runners;
    this.store = params.store;
    this.sender = params.sender;
    this.chiefSchema = params.chiefSchema;
    this.reviewSchema = params.reviewSchema;
    this.generateRoleSchema = params.generateRoleSchema;
    this.generateTeamSchema = params.generateTeamSchema;
    this.defaultAgent = {
      runner: params.defaultAgent?.runner?.trim() || process.env.TENON_DEFAULT_RUNNER?.trim() || undefined,
      provider: params.defaultAgent?.provider?.trim() || process.env.TENON_DEFAULT_PROVIDER?.trim() || undefined,
      model: params.defaultAgent?.model?.trim() || process.env.TENON_DEFAULT_MODEL?.trim() || undefined,
    };
    const firstRole = this.rosterStore.listCustomRoles()[0];
    if (firstRole) this.studioSelectedRoleId = firstRole.roleId;
    const firstTeam = this.rosterStore.listTeams()[0];
    if (firstTeam) this.studioSelectedTeamId = firstTeam.teamId;
  }

  getRosterStore(): TeamRosterStore {
    return this.rosterStore;
  }

  getProjectStore(): TeamProjectStore {
    return this.projectStore;
  }

  /** Pushes current live bot roster (@guide + all custom roles with avatars) to Tenon BotGateway. */
  async syncBotsToHost(): Promise<void> {
    if (!this.sender.syncBots) return;
    const guide = this.rosterStore.getGuideRole();
    const customRoles = this.rosterStore.listCustomRoles();
    const leaderCommands = [
      { name: "teams", description: "查看团队与角色名册" },
      { name: "bots", description: "查看角色与模型状态" },
      { name: "projects", description: "查看可用项目与别名" },
      { name: "status", description: "查看运行中任务" },
      { name: "new", description: "重置当前会话线程" },
      { name: "stop", description: "中断当前运行任务" },
    ];
    const specs: BotSyncSpec[] = [
      {
        botId: guide.roleId,
        displayName: guide.displayName,
        avatar: guide.avatar,
        avatarFilePath: guide.avatarFilePath,
        privacyMode: "MENTION_ONLY",
        commands: leaderCommands,
      },
      ...customRoles.map((r) => ({
        botId: r.roleId,
        displayName: r.displayName,
        avatar: r.avatar,
        avatarFilePath: r.avatarFilePath,
        privacyMode: "MENTION_ONLY" as const,
        commands: r.isLeader ? leaderCommands : [{ name: "new", description: "重置本角色会话" }],
      })),
    ];
    try {
      await this.sender.syncBots(specs);
    } catch (err) {
      console.error("[team-bot] syncBotsToHost failed:", err instanceof Error ? err.message : String(err));
    }
  }

  async uploadRoleAvatarBytes(roleId: string, bytes: Buffer): Promise<RoleProfile> {
    const updated = this.rosterStore.saveRoleAvatarBytes(roleId, bytes);
    await this.syncBotsToHost();
    return updated;
  }

  async refreshRunnerCatalog(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.lastCatalogRefreshAt > 0 && now - this.lastCatalogRefreshAt < 15_000) return;
    const serverIds = this.runners.listServerIds();
    await Promise.all(
      serverIds.map(async (serverId) => {
        try {
          const res = await this.runners.callTool(serverId, "runner_list_targets", {}, 4000);
          const rawTargets = Array.isArray(res.targets) ? res.targets : [];
          const parsed: DiscoveredRunnerTarget[] = [];
          for (const item of rawTargets) {
            if (!item || typeof item !== "object") continue;
            const t = item as Record<string, unknown>;
            const model = typeof t.model === "string" ? t.model.trim() : "";
            const provider = typeof t.provider === "string" ? t.provider.trim() : "";
            const id = typeof t.id === "string" ? t.id.trim() : model;
            const label = typeof t.label === "string" && t.label.trim() ? t.label.trim() : model || id;
            if (!model) continue;
            parsed.push({ id: id || model, label, provider, model });
          }
          this.runnerTargetsCache.set(serverId, parsed);
          if (res.defaultSelection && typeof res.defaultSelection === "object") {
            const ds = res.defaultSelection as Record<string, unknown>;
            const dp = typeof ds.provider === "string" ? ds.provider.trim() : "";
            const dm = typeof ds.model === "string" ? ds.model.trim() : "";
            if (dp || dm) {
              this.runnerDefaultSelectionCache.set(serverId, { provider: dp || undefined, model: dm || undefined });
            }
          }
          if (Array.isArray(res.projects)) {
            const discovered = res.projects
              .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
              .map((p) => ({
                id: typeof p.id === "string" ? p.id : "",
                title: typeof p.title === "string" ? p.title : "",
                path: typeof p.path === "string" ? p.path : "",
              }))
              .filter((p) => Boolean(p.path));
            if (discovered.length > 0) this.projectStore.syncDiscoveredProjects(discovered);
          }
        } catch {
          // Preserve cache
        }
      }),
    );
    this.lastCatalogRefreshAt = Date.now();
  }

  getUnifiedAgentCatalog(): AgentOptionEntry[] {
    const groups = new Map<string, AgentOptionEntry>();
    for (const serverId of this.runners.listServerIds()) {
      const targets = this.runnerTargetsCache.get(serverId) ?? [];
      if (targets.length === 0) {
        const key = serverId;
        if (!groups.has(key)) {
          groups.set(key, { key, runner: serverId, provider: "", label: serverId, models: [] });
        }
        continue;
      }
      for (const t of targets) {
        const { providerLabel, modelLabel, favorite } = extractProviderAndModelLabels(t);
        const key = t.provider ? `${serverId}::${t.provider}` : serverId;
        let entry = groups.get(key);
        if (!entry) {
          entry = {
            key,
            runner: serverId,
            provider: t.provider,
            label: t.provider ? `${providerLabel} (${serverId})` : serverId,
            models: [],
          };
          groups.set(key, entry);
        }
        const value = t.provider ? `${t.provider}::${t.model}` : t.model;
        if (!entry.models.some((m) => m.value === value)) {
          entry.models.push({ value, model: t.model, label: modelLabel, favorite });
        }
      }
    }
    const list = [...groups.values()];
    for (const item of list) {
      item.models.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    }
    return list;
  }

  private getEffectiveDefaultSummary(): string {
    const fallbackRunner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    const liveDefault = fallbackRunner ? this.runnerDefaultSelectionCache.get(fallbackRunner) : undefined;
    const provider = this.defaultAgent.provider || liveDefault?.provider;
    const model = this.defaultAgent.model || liveDefault?.model;
    const targets = fallbackRunner ? this.runnerTargetsCache.get(fallbackRunner) ?? [] : [];
    const matchedTarget = targets.find((t) => (!provider || t.provider === provider) && (!model || t.model === model));
    if (matchedTarget) {
      const { providerLabel, modelLabel } = extractProviderAndModelLabels(matchedTarget);
      return `${providerLabel} · ${modelLabel}`;
    }
    return [provider || fallbackRunner || "自动引擎", model || "引擎默认模型"].join(" · ");
  }

  private resolveRoleExecution(role: RoleProfile | RoleDefinition): A2uiResolvedExec {
    const runner = role.runner?.trim() || this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    const liveDefault = runner ? this.runnerDefaultSelectionCache.get(runner) : undefined;
    const provider = role.provider?.trim() || this.defaultAgent.provider || liveDefault?.provider;
    const model = role.model?.trim() || this.defaultAgent.model || liveDefault?.model;
    const inherited = !role.runner?.trim() && !role.provider?.trim() && !role.model?.trim();
    const targets = runner ? this.runnerTargetsCache.get(runner) ?? [] : [];
    const matched = targets.find((t) => (!provider || t.provider === provider) && (!model || t.model === model));
    let displayLabel: string;
    if (matched) {
      const { providerLabel, modelLabel } = extractProviderAndModelLabels(matched);
      displayLabel = `${providerLabel} · ${modelLabel}`;
    } else {
      displayLabel = [provider || runner || "未绑定引擎", model || "默认模型"].join(" · ");
    }
    return { runner, provider, model, displayLabel, inherited };
  }

  private toProjectTarget(project: ProjectConfig | null, fallbackPath?: string | null): ResolvedProjectTarget {
    if (project) {
      return {
        id: project.id,
        name: project.name,
        path: project.path,
        baseBranch: project.baseBranch || "main",
        instructions: project.instructions || null,
        autoReadAgentsMd: project.autoReadAgentsMd,
      };
    }
    if (fallbackPath && fallbackPath.trim()) {
      const clean = resolve(fallbackPath.trim());
      const registered = this.projectStore.getByPath(clean);
      if (registered) return this.toProjectTarget(registered);
      return { id: null, name: basename(clean), path: clean, baseBranch: "main", instructions: null };
    }
    return { id: null, name: null, path: null, baseBranch: "main", instructions: null };
  }

  async getUiSurfaceAsync(pageId: string): Promise<unknown[]> {
    await this.refreshRunnerCatalog(false);
    return this.getUiSurface(pageId);
  }

  getUiSurface(pageId: string): unknown[] {
    if (pageId === "projects") {
      return buildProjectsPageSurface({
        projects: this.projectStore.listProjects(),
        notice: this.lastUiNotice,
      });
    }
    if (pageId === "studio" || pageId === "prompts" || pageId === "settings") {
      return buildStudioPageSurface({
        guide: this.rosterStore.getGuideRole(),
        roles: this.rosterStore.listCustomRoles(),
        teams: this.rosterStore.listTeams(),
        pendingProposals: this.rosterStore.listPendingProposals(),
        selectedRoleId: this.studioSelectedRoleId,
        selectedTeamId: this.studioSelectedTeamId,
        allSkills: this.promptStore.listAllSkills(),
        agentCatalog: this.getUnifiedAgentCatalog(),
        globalDefaultLabel: this.getEffectiveDefaultSummary(),
        autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
        notice: this.lastUiNotice,
        resolveExec: (r) => this.resolveRoleExecution(r),
      });
    }
    const activeBots = new Set<string>();
    for (const jobs of this.activeJobs.values()) {
      for (const j of jobs) activeBots.add(j.botId);
    }
    return buildBoardPageSurface({
      guide: this.rosterStore.getGuideRole(),
      roles: this.rosterStore.listCustomRoles(),
      teams: this.rosterStore.listTeams(),
      projects: this.projectStore.listProjects(),
      tasks: this.store.listTaskRuns(40),
      pendingProposals: this.rosterStore.listPendingProposals(),
      activeJobsByBot: activeBots,
      teamFilter: this.boardTeamFilter,
      projectFilter: this.boardProjectFilter,
      notice: this.lastUiNotice,
      resolveExec: (r) => this.resolveRoleExecution(r),
    });
  }

  async getConsoleSnapshotAsync(): Promise<Record<string, unknown>> {
    await this.refreshRunnerCatalog(false);
    return this.getConsoleSnapshot();
  }

  getConsoleSnapshot(): Record<string, unknown> {
    const runningJobs = [...this.activeJobs.entries()].flatMap(([convId, jobs]) =>
      jobs.map((j) => ({
        conversationId: convId,
        roleId: j.botId,
        serverId: j.runnerServerId,
        runId: j.runId ?? j.jobId,
        jobId: j.jobId,
        startedAt: j.startedAt,
      })),
    );
    const activeByRole = new Map<string, (typeof runningJobs)[number]>();
    for (const j of runningJobs) activeByRole.set(j.roleId, j);

    const allRoles = this.rosterStore.listAllRoles(true);
    return {
      ok: true,
      pluginId: "team-bot",
      status: runningJobs.length > 0 ? "WORKING" : "IDLE",
      notice: this.lastUiNotice,
      isZeroRoleMode: this.rosterStore.isZeroRoleMode(),
      maxHops: this.config.maxHops,
      defaultAgent: this.defaultAgent,
      effectiveDefaultSummary: this.getEffectiveDefaultSummary(),
      runners: this.runners.listServerIds(),
      agentCatalog: this.getUnifiedAgentCatalog(),
      activeJobs: runningJobs,
      avatarAnimals: AVATAR_ANIMALS,
      avatarColors: AVATAR_COLORS,
      templates: TEAM_TEMPLATES.map((t) => ({
        templateId: t.templateId,
        name: t.name,
        tagline: t.tagline,
        avatar: t.avatar,
        roleCount: 1 + t.team.members.length,
      })),
      teams: this.rosterStore.listTeams(),
      pendingProposals: this.rosterStore.listPendingProposals(),
      projects: this.projectStore.listProjects(),
      conversations: this.store.listKnownConversationIds(),
      tasks: this.store.listTaskRuns(40),
      autoReadRepoAgentsMd: this.promptStore.getAutoReadRepoAgentsMd(),
      skills: this.promptStore.listAllSkills(),
      roles: allRoles.map((r) => {
        const resolved = this.resolveRoleExecution(r);
        const av = decodeAvatar(r.avatar);
        const agentKey = r.runner ? (r.provider ? `${r.runner}::${r.provider}` : r.runner) : "";
        return {
          roleId: r.roleId,
          displayName: r.displayName,
          title: r.title,
          description: r.description,
          avatar: r.avatar,
          avatarEmoji: av.emoji,
          avatarColor: av.colorHex,
          avatarFilePath: r.avatarFilePath,
          avatarUrl: r.avatarFilePath ? `/avatars/${encodeURIComponent(r.roleId)}?v=${r.createdAt}` : null,
          isLeader: r.isLeader,
          isBuiltinGuide: Boolean(r.isBuiltinGuide),
          runner: r.runner,
          effectiveRunner: resolved.runner,
          provider: r.provider ?? "",
          effectiveProvider: resolved.provider ?? "",
          agentKey,
          model: r.model ?? "",
          effectiveModel: resolved.model ?? "",
          displayLabel: resolved.displayLabel,
          isOverridden: !resolved.inherited,
          isolation: r.isolation,
          activeJob: activeByRole.get(r.roleId) ?? null,
          prompt: r.basePrompt,
          enabledSkills: r.enabledSkills,
        };
      }),
    };
  }

  /** Uses live Runner MCP (with structured output schema) or deterministic fallback to draft a role. */
  async aiGenerateRoleDraft(
    brief: string,
    targetTeamId?: string | null,
    conversationId?: string | null,
    sourceBotId = GUIDE_BOT_ID,
  ): Promise<PendingProposal> {
    const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));
    const existingTeams = this.rosterStore.listTeams().map((t) => t.teamId);
    let draft = null;

    const runner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    if (runner && this.generateRoleSchema) {
      const guideExec = this.resolveRoleExecution(this.rosterStore.getGuideRole());
      try {
        const opened = await this.runners.callTool(runner, "runner_open_session", {
          provider: guideExec.provider,
          model: guideExec.model,
          title: `ai-role-gen`,
          isolation: { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (sessionId) {
          const started = await this.runners.callTool(runner, "runner_start_turn", {
            sessionId,
            prompt: buildAiRoleGenerationPrompt(brief, [...existingIds], existingTeams),
            outputSchema: this.generateRoleSchema,
          });
          const jobId = String(started.jobId ?? "");
          if (jobId) {
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
              const polled = await this.runners.callTool(runner, "runner_poll_job", { jobId });
              if (String(polled.status) !== "running") {
                if (polled.status === "done" && polled.structuredOutput && typeof polled.structuredOutput === "object") {
                  draft = normalizeProposedRole(
                    polled.structuredOutput as Record<string, unknown>,
                    existingIds,
                    brief,
                    targetTeamId,
                  );
                }
                break;
              }
              await new Promise((r) => setTimeout(r, Math.min(this.config.pollIntervalMs, 400)));
            }
          }
        }
      } catch {
        // Gracefully fall back to heuristic builder below.
      }
    }

    if (!draft) {
      draft = buildHeuristicRoleDraft(brief, existingIds, targetTeamId);
    }

    const av = decodeAvatar(draft.avatar);
    return this.rosterStore.addProposal({
      kind: "role",
      conversationId: conversationId ?? null,
      surfaceId: null,
      sourceBotId,
      summary: `${av.emoji} @${draft.roleId}（${draft.displayName} · ${draft.title}）：${draft.description}`,
      roleDraft: draft,
    });
  }

  /** Uses live Runner MCP (with structured output schema) or deterministic fallback to draft a full team. */
  async aiGenerateTeamDraft(
    brief: string,
    conversationId?: string | null,
    sourceBotId = GUIDE_BOT_ID,
  ): Promise<PendingProposal> {
    const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));
    let draft = null;

    const runner = this.defaultAgent.runner || this.runners.listServerIds()[0] || "";
    if (runner && this.generateTeamSchema) {
      const guideExec = this.resolveRoleExecution(this.rosterStore.getGuideRole());
      try {
        const opened = await this.runners.callTool(runner, "runner_open_session", {
          provider: guideExec.provider,
          model: guideExec.model,
          title: `ai-team-gen`,
          isolation: { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (sessionId) {
          const started = await this.runners.callTool(runner, "runner_start_turn", {
            sessionId,
            prompt: buildAiTeamGenerationPrompt(brief, [...existingIds]),
            outputSchema: this.generateTeamSchema,
          });
          const jobId = String(started.jobId ?? "");
          if (jobId) {
            const deadline = Date.now() + 60_000;
            while (Date.now() < deadline) {
              const polled = await this.runners.callTool(runner, "runner_poll_job", { jobId });
              if (String(polled.status) !== "running") {
                if (polled.status === "done" && polled.structuredOutput && typeof polled.structuredOutput === "object") {
                  draft = normalizeProposedTeam(
                    polled.structuredOutput as Record<string, unknown>,
                    existingIds,
                    brief,
                  );
                }
                break;
              }
              await new Promise((r) => setTimeout(r, Math.min(this.config.pollIntervalMs, 400)));
            }
          }
        }
      } catch {
        // Fall back smoothly.
      }
    }

    if (!draft) {
      draft = buildHeuristicTeamDraft(brief, existingIds);
    }

    const rosterLine = [draft.leader, ...draft.members]
      .map((m) => `${decodeAvatar(m.avatar).emoji}@${m.roleId}(${m.displayName})`)
      .join(" + ");
    return this.rosterStore.addProposal({
      kind: "team",
      conversationId: conversationId ?? null,
      surfaceId: null,
      sourceBotId,
      summary: `团队「${draft.name}」：${rosterLine} · ${draft.description}`,
      teamDraft: draft,
    });
  }

  async handleUiAction(payload: UiActionPayload): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
    const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
    const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};
    const surfacePage =
      payload.surfaceId === "team-bot-projects"
        ? "projects"
        : payload.surfaceId === "team-bot-studio" || payload.surfaceId === "team-bot-settings" || payload.surfaceId === "team-bot-prompts"
          ? "studio"
          : "board";

    // --- Templates & Zero-role onboarding ---
    if (actionId.startsWith("apply_template:")) {
      const tplId = actionId.slice("apply_template:".length).trim();
      try {
        const applied = this.rosterStore.applyTemplate(tplId);
        this.studioSelectedTeamId = applied.team.teamId;
        this.studioSelectedRoleId = applied.team.leaderRoleId;
        await this.syncBotsToHost();
        const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = `已启用「${applied.team.name}」（${mentions} 已同步上线）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId === "reset_to_zero_roles") {
      this.rosterStore.resetToZeroRoleMode();
      this.boardTeamFilter = "";
      this.studioSelectedTeamId = "";
      this.studioSelectedRoleId = GUIDE_BOT_ID;
      await this.syncBotsToHost();
      this.lastUiNotice = "已清空自定义角色并回到零角色引导态（保留 @guide）";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    // --- AI Smart Role / Team Generation ---
    if (actionId === "ai_generate_role" || actionId === "ai_generate_team") {
      const brief = String(data.aiBrief ?? data.aiTeamBrief ?? "").trim();
      if (!brief) {
        this.lastUiNotice = "请先用一句话描述你想生成的角色或团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const targetTeamId = typeof data.aiTargetTeamId === "string" && data.aiTargetTeamId.trim() ? data.aiTargetTeamId.trim() : null;
      const proposal =
        actionId === "ai_generate_team"
          ? await this.aiGenerateTeamDraft(brief)
          : await this.aiGenerateRoleDraft(brief, targetTeamId);
      this.lastUiNotice = `已生成草案：${proposal.summary}，请点击「确认创建并上线」生效`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("confirm_proposal:")) {
      const proposalId = actionId.slice("confirm_proposal:".length).trim();
      try {
        const confirmed = this.rosterStore.confirmProposal(proposalId);
        if (confirmed.team) this.studioSelectedTeamId = confirmed.team.teamId;
        if (confirmed.createdRoles[0]) this.studioSelectedRoleId = confirmed.createdRoles[0].roleId;
        await this.syncBotsToHost();
        const mentions = confirmed.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = confirmed.team
          ? `团队「${confirmed.team.name}」已正式上线！现在可以在聊天里直接 ${mentions}`
          : `角色 ${mentions} 已正式上线！现在可以在聊天里直接 ${mentions}`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("dismiss_proposal:")) {
      const proposalId = actionId.slice("dismiss_proposal:".length).trim();
      const ok = this.rosterStore.dismissProposal(proposalId);
      this.lastUiNotice = ok ? "已放弃该草案" : "草案已处理或不存在";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    // --- Studio Role & Team Management ---
    if (actionId.startsWith("select_studio_role:")) {
      this.studioSelectedRoleId = actionId.slice("select_studio_role:".length).trim();
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换角色", a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("select_studio_team:")) {
      this.studioSelectedTeamId = actionId.slice("select_studio_team:".length).trim();
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换团队", a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "create_manual_role") {
      const roleId = sanitizeRoleId(String(data.newRoleId ?? ""));
      const displayName = String(data.newRoleName ?? "").trim();
      if (!roleId || !displayName) {
        this.lastUiNotice = "请填写合法的英文角色 ID 与显示名称";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const created = this.rosterStore.upsertRole({
        roleId,
        displayName,
        title: String(data.newRoleTitle ?? "").trim() || displayName,
        description: String(data.newRoleDesc ?? "").trim() || `${displayName} 专项角色`,
        avatar: normalizeAvatar(data.newRoleAvatar, 24),
        isolation: data.newRoleWorktree === true ? "worktree" : "none",
        basePrompt: `你是 ${displayName}（@${roleId}）。请结合上下文给出高质量执行结果。`,
        enabledSkills: data.newRoleWorktree === true
          ? ["minimal-diff", "run-tests", "cn-concise", "no-blocking-ask"]
          : ["cn-concise", "no-blocking-ask"],
      });
      this.studioSelectedRoleId = created.roleId;
      await this.syncBotsToHost();
      this.lastUiNotice = `角色 @${created.roleId}（${created.displayName}）已创建并同步上线`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("save_role_profile:")) {
      const roleId = actionId.slice("save_role_profile:".length).trim();
      const existing = this.rosterStore.getRole(roleId);
      if (!existing) {
        this.lastUiNotice = `角色不存在：${roleId}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const agentKey = typeof data.roleAgentKey === "string" ? data.roleAgentKey.trim() : "";
      let nextRunner = existing.runner;
      let nextProvider = existing.provider;
      let nextModel = existing.model;
      if (typeof data.roleAgentKey === "string") {
        if (!agentKey) {
          nextRunner = "";
          nextProvider = undefined;
        } else if (agentKey.includes("::")) {
          const [srv, prov] = agentKey.split("::", 2);
          nextRunner = srv.trim();
          nextProvider = prov.trim() || undefined;
        } else {
          nextRunner = agentKey;
          nextProvider = undefined;
        }
      }
      if (typeof data.roleModelKey === "string") {
        const mk = data.roleModelKey.trim();
        if (!mk) {
          nextModel = undefined;
        } else if (mk.includes("::")) {
          const [prov, mod] = mk.split("::", 2);
          nextProvider = prov.trim() || nextProvider;
          nextModel = mod.trim() || undefined;
        } else {
          nextModel = mk;
        }
      }

      const allSkills = this.promptStore.listAllSkills();
      let enabledSkills = existing.enabledSkills;
      if (Array.isArray(data.enabledSkills)) {
        enabledSkills = (data.enabledSkills as unknown[]).filter((s): s is string => typeof s === "string");
      } else if (allSkills.some((sk) => typeof data[`sk_${sk.id}`] === "boolean")) {
        enabledSkills = allSkills.filter((sk) => data[`sk_${sk.id}`] === true).map((sk) => sk.id);
      }

      try {
        this.rosterStore.upsertRole({
          roleId: existing.roleId,
          displayName: typeof data.roleDisplayName === "string" && data.roleDisplayName.trim() ? data.roleDisplayName.trim() : existing.displayName,
          title: typeof data.roleTitle === "string" ? data.roleTitle.trim() : existing.title,
          description: typeof data.roleDesc === "string" ? data.roleDesc.trim() : existing.description,
          avatar: normalizeAvatar(data.roleAvatar, existing.avatar),
          isolation: typeof data.roleIsolation === "boolean" ? (data.roleIsolation ? "worktree" : "none") : existing.isolation,
          runner: nextRunner,
          provider: nextProvider,
          model: nextModel,
          basePrompt: typeof data.rolePrompt === "string" ? data.rolePrompt.trim() : existing.basePrompt,
          enabledSkills,
        });
        if (typeof data.roleAvatarImage === "string") {
          const imgPath = data.roleAvatarImage.trim();
          if (imgPath !== (existing.avatarFilePath ?? "")) {
            this.rosterStore.saveRoleAvatarFromPath(existing.roleId, imgPath);
          }
        }
        await this.syncBotsToHost();
        this.lastUiNotice = `已保存 @${existing.roleId} 档案并同步头像与 Bot 目录`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("delete_role:")) {
      const roleId = actionId.slice("delete_role:".length).trim();
      const ok = this.rosterStore.deleteRole(roleId);
      if (ok) {
        this.studioSelectedRoleId = this.rosterStore.listCustomRoles()[0]?.roleId ?? GUIDE_BOT_ID;
        await this.syncBotsToHost();
      }
      this.lastUiNotice = ok ? `已删除角色 @${roleId} 并同步下线` : "无法删除该角色";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "create_team") {
      const name = String(data.newTeamName ?? "").trim();
      const leaderId = sanitizeRoleId(String(data.newTeamLeaderId ?? ""));
      const members = String(data.newTeamMembersCsv ?? "")
        .split(/[,，\s]+/)
        .map((s) => sanitizeRoleId(s))
        .filter(Boolean);
      if (!name || !leaderId) {
        this.lastUiNotice = "请填写团队名称并选择 Leader";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      try {
        const team = this.rosterStore.upsertTeam({
          name,
          description: String(data.newTeamDesc ?? "").trim(),
          leaderRoleId: leaderId,
          memberRoleIds: members,
          workflowMode: data.newTeamWorkflow === "pipeline" ? "pipeline" : "leader_auto",
        });
        this.studioSelectedTeamId = team.teamId;
        await this.syncBotsToHost();
        this.lastUiNotice = `已组建团队「${team.name}」（Leader: @${team.leaderRoleId}）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("save_team:")) {
      const teamId = actionId.slice("save_team:".length).trim();
      const existing = this.rosterStore.getTeam(teamId);
      if (!existing) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const members = String(data.editTeamMembersCsv ?? existing.memberRoleIds.join(","))
        .split(/[,，\s]+/)
        .map((s) => sanitizeRoleId(s))
        .filter(Boolean);
      try {
        const updated = this.rosterStore.upsertTeam({
          teamId,
          name: String(data.editTeamName ?? existing.name).trim() || existing.name,
          description: String(data.editTeamDesc ?? existing.description).trim(),
          avatar: existing.avatar,
          leaderRoleId: sanitizeRoleId(String(data.editTeamLeaderId ?? existing.leaderRoleId)) || existing.leaderRoleId,
          memberRoleIds: members,
          workflowMode: data.editTeamWorkflow === "pipeline" ? "pipeline" : existing.workflowMode,
        });
        await this.syncBotsToHost();
        this.lastUiNotice = `已更新团队「${updated.name}」`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("delete_team:")) {
      const teamId = actionId.slice("delete_team:".length).trim();
      const ok = this.rosterStore.deleteTeam(teamId);
      if (this.boardTeamFilter === teamId) this.boardTeamFilter = "";
      this.studioSelectedTeamId = this.rosterStore.listTeams()[0]?.teamId ?? "";
      this.lastUiNotice = ok ? "已解散该团队（成员角色已保留）" : "未找到对应团队";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    // --- Legacy save_settings / save_prompts / custom skills compatibility ---
    if (actionId === "save_settings") {
      const rawMaxHops = Number(data.maxHops);
      if (Number.isInteger(rawMaxHops) && rawMaxHops >= 1 && rawMaxHops <= 12) {
        this.config.maxHops = rawMaxHops;
      }
      for (const role of this.rosterStore.listCustomRoles()) {
        const nextAgent = data[`role_${role.roleId}_agent`];
        const nextRunner = data[`role_${role.roleId}_runner`];
        const nextProvider = data[`role_${role.roleId}_provider`];
        const nextModel = data[`role_${role.roleId}_model`];
        const nextIso = data[`role_${role.roleId}_isolation`];
        let runner = role.runner;
        let provider = role.provider;
        let model = role.model;
        let isolation = role.isolation;
        if (typeof nextAgent === "string") {
          const clean = nextAgent.trim();
          if (!clean) {
            runner = "";
            provider = undefined;
          } else if (clean.includes("::")) {
            const [s, p] = clean.split("::", 2);
            runner = s.trim();
            provider = p.trim() || undefined;
          } else {
            runner = clean;
            provider = undefined;
          }
        } else {
          if (typeof nextRunner === "string") runner = nextRunner.trim();
          if (typeof nextProvider === "string") provider = nextProvider.trim() || undefined;
        }
        if (typeof nextModel === "string") {
          const clean = nextModel.trim();
          if (!clean) model = undefined;
          else if (clean.includes("::")) {
            const [p, m] = clean.split("::", 2);
            provider = p.trim() || provider;
            model = m.trim() || undefined;
          } else model = clean;
        }
        if (nextIso === "none" || nextIso === "worktree") isolation = nextIso;
        this.rosterStore.upsertRole({ roleId: role.roleId, runner, provider, model, isolation });
        if (this.config.roles[role.roleId]) {
          this.config.roles[role.roleId].runner = runner;
          this.config.roles[role.roleId].provider = provider;
          this.config.roles[role.roleId].model = model;
          this.config.roles[role.roleId].isolation = isolation;
        }
      }
      if (this.rolesFilePath) {
        writeFileSync(this.rolesFilePath, JSON.stringify(this.config, null, 2) + "\n", "utf8");
      }
      this.lastUiNotice = "配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "save_prompts") {
      if (typeof data.autoReadRepoAgentsMd === "boolean") {
        this.promptStore.setAutoReadRepoAgentsMd(data.autoReadRepoAgentsMd);
      }
      const allSkills = this.promptStore.listAllSkills();
      for (const role of this.rosterStore.listAllRoles(true)) {
        const rawPrompt = data[`prompt_${role.roleId}`];
        let nextPrompt = role.basePrompt;
        if (typeof rawPrompt === "string") {
          nextPrompt = rawPrompt.trim();
          const def = this.promptStore.getDefaultRolePrompt(role.skill);
          this.promptStore.updateRolePrompt(role.roleId, rawPrompt, def);
        }
        let nextSkills = role.enabledSkills;
        if (Array.isArray(data[`skills_${role.roleId}`])) {
          nextSkills = (data[`skills_${role.roleId}`] as unknown[]).filter((x): x is string => typeof x === "string");
          this.promptStore.setRoleSkills(role.roleId, nextSkills);
        } else if (allSkills.some((s) => typeof data[`skill_${role.roleId}_${s.id}`] === "boolean")) {
          nextSkills = allSkills.filter((s) => data[`skill_${role.roleId}_${s.id}`] === true).map((s) => s.id);
          this.promptStore.setRoleSkills(role.roleId, nextSkills);
        }
        this.rosterStore.upsertRole({ roleId: role.roleId, basePrompt: nextPrompt, enabledSkills: nextSkills });
      }
      this.lastUiNotice = "角色 Prompt 与 Skill 配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId === "add_custom_skill") {
      const name = String(data.new_skill_name ?? data.newSkillName ?? "").trim();
      const content = String(data.new_skill_content ?? data.newSkillContent ?? "").trim();
      const attachRole = String(data.new_skill_role ?? "").trim();
      if (!name || !content) {
        this.lastUiNotice = "请填写自定义 Skill 名称与内容";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
      const created = this.promptStore.addCustomSkill(name, content, attachRole || undefined);
      if (attachRole) {
        const targetRole = this.rosterStore.getRole(attachRole);
        if (targetRole) {
          this.rosterStore.upsertRole({
            roleId: targetRole.roleId,
            enabledSkills: Array.from(new Set([...targetRole.enabledSkills, created.id])),
          });
        }
      }
      this.lastUiNotice = `已创建自定义 Skill「${created.name}」`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    if (actionId.startsWith("delete_custom_skill:")) {
      const skillId = actionId.slice("delete_custom_skill:".length).trim();
      const deleted = this.promptStore.deleteCustomSkill(skillId);
      this.lastUiNotice = deleted ? "已删除自定义 Skill" : "未找到对应自定义 Skill";
      return { ok: deleted, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
    }

    // --- Projects ---
    if (actionId === "add_project") {
      const pathStr = typeof data.new_project_path === "string" ? data.new_project_path.trim() : "";
      if (!pathStr) {
        this.lastUiNotice = "请填写本地项目路径";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
      }
      if (!existsSync(resolve(pathStr))) {
        this.lastUiNotice = `目录不存在：${pathStr}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
      }
      const created = this.projectStore.addOrUpdateProject({
        name: typeof data.new_project_name === "string" ? data.new_project_name.trim() || undefined : undefined,
        path: pathStr,
        aliases: typeof data.new_project_aliases === "string" ? data.new_project_aliases : "",
        baseBranch: typeof data.new_project_branch === "string" ? data.new_project_branch.trim() || undefined : undefined,
        instructions: typeof data.new_project_instructions === "string" ? data.new_project_instructions.trim() : "",
        autoReadAgentsMd: typeof data.new_project_agents_md === "boolean" ? data.new_project_agents_md : true,
        source: "manual",
      });
      registerProjectInT3BestEffort(created.path, created.name);
      this.lastUiNotice = `已添加项目「${created.name}」（可用 #${created.id} 在任意会话指派）`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId === "save_projects" || actionId.startsWith("save_project:")) {
      const targetId = actionId.startsWith("save_project:") ? actionId.slice("save_project:".length).trim() : null;
      const list = targetId
        ? [this.projectStore.getById(targetId)].filter((x): x is ProjectConfig => Boolean(x))
        : this.projectStore.listProjects();
      for (const p of list) {
        this.projectStore.addOrUpdateProject({
          id: p.id,
          path: p.path,
          name: typeof data[`proj_${p.id}_name`] === "string" ? String(data[`proj_${p.id}_name`]) : p.name,
          aliases: typeof data[`proj_${p.id}_aliases`] === "string" || Array.isArray(data[`proj_${p.id}_aliases`])
            ? (data[`proj_${p.id}_aliases`] as string | string[])
            : p.aliases,
          baseBranch: typeof data[`proj_${p.id}_branch`] === "string" ? String(data[`proj_${p.id}_branch`]) : p.baseBranch,
          instructions: typeof data[`proj_${p.id}_instructions`] === "string" ? String(data[`proj_${p.id}_instructions`]) : p.instructions,
          autoReadAgentsMd: typeof data[`proj_${p.id}_agents_md`] === "boolean" ? Boolean(data[`proj_${p.id}_agents_md`]) : p.autoReadAgentsMd,
        });
      }
      this.lastUiNotice = "项目配置已保存";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId.startsWith("delete_project:")) {
      const id = actionId.slice("delete_project:".length).trim();
      const ok = this.projectStore.removeProject(id);
      if (this.boardProjectFilter === id) this.boardProjectFilter = "";
      this.lastUiNotice = ok ? "已从项目列表移除（不删除磁盘文件）" : "未找到对应项目";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    if (actionId === "sync_projects") {
      await this.refreshRunnerCatalog(true);
      this.lastUiNotice = `已同步本机 T3 Code 项目，共 ${this.projectStore.listProjects().length} 个`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("projects") };
    }

    // --- Board filters & tasks ---
    if (actionId.startsWith("filter_team:")) {
      const next = actionId.slice("filter_team:".length).trim();
      this.boardTeamFilter = next === "all" ? "" : next;
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换团队视图", a2ui: this.getUiSurface("board") };
    }

    if (actionId.startsWith("filter_project:")) {
      const next = actionId.slice("filter_project:".length).trim();
      this.boardProjectFilter = next === "all" ? "" : next;
      this.lastUiNotice = "";
      return { ok: true, notice: "已切换项目视图", a2ui: this.getUiSurface("board") };
    }

    if (
      actionId === "create_task" ||
      actionId === "create_and_dispatch_task" ||
      actionId === "create_and_run_task" ||
      actionId === "create_backlog_task"
    ) {
      const title = String(data.newTitle ?? data.new_task_title ?? "").trim();
      const prompt = String(data.newPrompt ?? data.new_task_prompt ?? "").trim();
      const fullPrompt = prompt || title;
      if (!fullPrompt) {
        this.lastUiNotice = "请填写任务标题或需求说明";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
      }
      const rawTeamId = String(data.newTeamId ?? data.new_task_team ?? "").trim();
      const team = rawTeamId ? this.rosterStore.getTeam(rawTeamId) : this.rosterStore.listTeams()[0] ?? null;
      const rawRole = String(data.new_task_role ?? "").trim();
      const targetRole =
        (rawRole && this.rosterStore.getRole(rawRole)?.roleId) ||
        team?.leaderRoleId ||
        this.rosterStore.listCustomRoles()[0]?.roleId ||
        GUIDE_BOT_ID;
      const roleProfile = this.rosterStore.getRole(targetRole) ?? this.rosterStore.getGuideRole();
      const knownConvs = this.store.listKnownConversationIds();
      const conversationId = String(data.new_task_conversation ?? "").trim() || knownConvs[0] || "group:team-board";
      const rawProjId = String(data.newProjectId ?? data.new_task_project ?? "").trim();
      const chosenProject = rawProjId ? this.projectStore.matchReference(rawProjId) : null;
      const resolved = this.resolveRoleExecution(roleProfile);
      const runId = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const autoDispatch = actionId === "create_and_dispatch_task" || actionId === "create_and_run_task" || data.autoStart === true;

      this.store.createTaskRun({
        runId,
        conversationId,
        title: title || summarizeTitle(fullPrompt),
        prompt: fullPrompt,
        roleId: roleProfile.roleId,
        lane: autoDispatch ? "developing" : "backlog",
        maxHops: this.config.maxHops,
        modelLabel: resolved.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: chosenProject?.id ?? null,
        projectName: chosenProject?.name ?? null,
        projectPath: chosenProject?.path ?? null,
        summary: autoDispatch
          ? `已从看板派单给 @${roleProfile.roleId}${chosenProject ? `（项目：${chosenProject.name}）` : ""}，正在启动…`
          : `已录入待规划队列，等待 @${roleProfile.roleId} 拆解派单。`,
      });

      if (autoDispatch) {
        void this.launchKanbanTask(runId);
        this.lastUiNotice = `已新建并派单：${title || summarizeTitle(fullPrompt)}`;
      } else {
        this.lastUiNotice = `已加入待规划队列：${title || summarizeTitle(fullPrompt)}`;
      }
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "dispatch_task" || actionId.startsWith("dispatch_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("dispatch_task:".length).trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      this.store.updateTaskRun(
        runId,
        { lane: "developing", verdict: null, finishedAt: null, summary: `已从看板派单给 @${task.roleId}，正在启动…` },
        { at: Date.now(), actor: "看板", summary: `派单给 @${task.roleId} 开始执行` },
      );
      void this.launchKanbanTask(runId);
      this.lastUiNotice = `已派单执行：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "merge_task" || actionId.startsWith("merge_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("merge_task:".length).trim() : String(data.runId ?? "").trim();
      const res = await this.performHumanMerge(runId);
      this.lastUiNotice = res.notice;
      return { ok: res.ok, notice: res.notice, a2ui: this.getUiSurface("board") };
    }

    if (
      actionId === "archive_task" ||
      actionId.startsWith("archive_task:") ||
      actionId === "approve_task" ||
      actionId.startsWith("approve_task:")
    ) {
      const runId = actionId.includes(":") ? actionId.split(":").slice(1).join(":").trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "APPROVED", finishedAt: Date.now(), summary: "人工确认并归档（未自动合并主分支）。" },
        { at: Date.now(), actor: "人工", summary: "确认通过并归档" },
      );
      this.lastUiNotice = `已确认归档：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "retry_task" || actionId.startsWith("retry_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("retry_task:".length).trim() : String(data.runId ?? "").trim();
      const feedback = String(data[`feedback_${runId}`] ?? data.feedback ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      const nextPrompt = feedback ? `${task.prompt}\n\n人工返工意见：\n${feedback}` : task.prompt;
      this.store.updateTaskRun(
        runId,
        {
          lane: "developing",
          verdict: null,
          hops: 0,
          finishedAt: null,
          summary: feedback ? `人工打回返工：${feedback.slice(0, 120)}` : `已重新触发 @${task.roleId} 返工执行…`,
        },
        { at: Date.now(), actor: "人工", summary: feedback ? `退回返工：${feedback.slice(0, 80)}` : "触发重试返工" },
      );
      void this.launchKanbanTask(runId, nextPrompt);
      this.lastUiNotice = `已退回返工：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "stop_task" || actionId.startsWith("stop_task:")) {
      const runId = actionId.includes(":") ? actionId.slice("stop_task:".length).trim() : String(data.runId ?? "").trim();
      const task = this.store.getTaskRun(runId);
      if (!task) return { ok: false, notice: "未找到对应任务", a2ui: this.getUiSurface("board") };
      this.cancelledConversations.add(task.conversationId);
      for (const j of [...(this.activeJobs.get(task.conversationId) ?? [])]) {
        await this.runners.callTool(j.runnerServerId, "runner_cancel_job", { jobId: j.jobId }, 5000).catch(() => {});
      }
      this.activeJobs.delete(task.conversationId);
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在看板手动中止。" },
        { at: Date.now(), actor: "看板", summary: "手动中止任务并取消底层运行" },
      );
      this.lastUiNotice = `已中止任务：${task.title}`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    if (actionId === "clear_done_tasks") {
      const cleared = this.store.clearDoneTaskRuns();
      this.lastUiNotice = cleared > 0 ? `已清理 ${cleared} 条已完成任务` : "没有可清理的已完成任务";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("board") };
    }

    this.lastUiNotice = "";
    await this.refreshRunnerCatalog(true);
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(surfacePage) };
  }

  private async performHumanMerge(runId: string): Promise<{ ok: boolean; notice: string }> {
    const task = this.store.getTaskRun(runId);
    if (!task) return { ok: false, notice: "未找到对应任务" };
    const project = task.projectId
      ? this.projectStore.getById(task.projectId)
      : task.projectPath
        ? this.projectStore.getByPath(task.projectPath)
        : null;
    const repoPath = project?.path ?? task.projectPath;
    const baseBranch = project?.baseBranch ?? "main";
    const branch = task.branch;
    if (!repoPath || !branch) {
      return { ok: false, notice: "该任务缺少仓库路径或独立分支，无法执行自动合并。" };
    }
    const merged = mergeGitBranchIntoBase(repoPath, baseBranch, branch);
    if (!merged.ok) {
      this.store.updateTaskRun(runId, { summary: merged.detail }, { at: Date.now(), actor: "人工", summary: `尝试合并失败：${merged.detail}` });
      return { ok: false, notice: merged.detail };
    }
    this.store.updateTaskRun(
      runId,
      { lane: "done", verdict: "MERGED", finishedAt: Date.now(), summary: merged.detail },
      { at: Date.now(), actor: "人工", summary: merged.detail },
    );
    const speaker = task.teamId ? (this.rosterStore.getTeam(task.teamId)?.leaderRoleId ?? GUIDE_BOT_ID) : this.defaultSpeakerId();
    await this.emit(speaker, task.conversationId, `人工验收通过，${merged.detail}（任务：${task.title}）。`, null, `merge:${runId}:${Date.now()}`).catch(() => {});
    return { ok: true, notice: merged.detail };
  }

  private defaultSpeakerId(): string {
    return this.rosterStore.listTeams()[0]?.leaderRoleId ?? this.rosterStore.listCustomRoles()[0]?.roleId ?? GUIDE_BOT_ID;
  }

  private async launchKanbanTask(runId: string, overridePrompt?: string): Promise<void> {
    const task = this.store.getTaskRun(runId);
    if (!task) return;
    const prompt = overridePrompt ?? task.prompt;
    const explicitProject = task.projectId
      ? this.projectStore.getById(task.projectId)
      : task.projectPath
        ? this.projectStore.getByPath(task.projectPath)
        : null;
    const syntheticEvent: BotInboundEvent = {
      schemaVersion: 1,
      eventId: `board-${runId}-${Date.now().toString(36)}`,
      type: "message",
      botId: task.roleId,
      conversationId: task.conversationId,
      messageId: `board-msg-${runId}`,
      senderId: "desktop-board",
      text: prompt,
      ts: Date.now(),
    };
    const role = this.rosterStore.getRole(task.roleId);
    const team = task.teamId ? this.rosterStore.getTeam(task.teamId) : role ? this.rosterStore.findTeamByLeader(role.roleId) : null;
    try {
      if (role && (role.isBuiltinGuide || team?.leaderRoleId === role.roleId)) {
        await this.runLeaderOrGuideFlow(syntheticEvent, role, team, prompt, runId, explicitProject);
      } else if (role) {
        await this.runSingleRoleFlow(syntheticEvent, role, prompt, runId, explicitProject, team);
      }
    } catch (err) {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: "FAILED",
          finishedAt: Date.now(),
          summary: `派单执行异常：${err instanceof Error ? err.message : String(err)}`,
        },
        { at: Date.now(), actor: "系统", summary: "执行异常终止" },
      );
    }
  }

  async handleEvent(event: BotInboundEvent): Promise<void> {
    if (event.senderId.startsWith("bot:")) return;
    await this.refreshRunnerCatalog(false);

    if (event.type === "command") {
      await this.handleCommand(event);
      return;
    }

    if (event.type === "callback") {
      await this.handleCallback(event);
      return;
    }

    const text = (event.text ?? "").trim();
    if (!text) return;

    if (text.startsWith("/")) {
      const parts = text.slice(1).trim().split(/\s+/);
      const command = parts[0]?.toLowerCase() ?? "";
      const args = parts.slice(1);
      await this.handleCommand({ ...event, type: "command", command, args });
      return;
    }

    const role = this.rosterStore.getRole(event.botId);
    if (!role) {
      await this.emit(
        this.defaultSpeakerId(),
        event.conversationId,
        `未知角色 \`@${event.botId}\`。使用 \`/bots\` 查看当前在线角色，或直接 \`@${GUIDE_BOT_ID}\` 帮你创建新角色。`,
        event.messageId,
        `${event.eventId}:unknown`,
      );
      return;
    }

    const hashHit = this.projectStore.resolveFromHashTag(text);
    let explicitProject: ProjectConfig | null = hashHit?.project ?? null;
    const effectiveText = hashHit ? hashHit.cleanedText : text;

    if (!explicitProject && event.replyToMessageId) {
      const replied = this.store.findTurnByMessageId(event.replyToMessageId);
      if (replied?.projectId) explicitProject = this.projectStore.getById(replied.projectId);
      else if (replied?.projectPath) explicitProject = this.projectStore.getByPath(replied.projectPath);
    }

    this.store.recordConversationTurn({
      conversationId: event.conversationId,
      messageId: event.messageId,
      sender: "user",
      text,
      projectId: explicitProject?.id ?? null,
      projectName: explicitProject?.name ?? null,
      projectPath: explicitProject?.path ?? null,
    });

    const ledTeam = this.rosterStore.findTeamByLeader(role.roleId);
    if (role.isBuiltinGuide || ledTeam) {
      await this.runLeaderOrGuideFlow(event, role, ledTeam, effectiveText, undefined, explicitProject);
    } else {
      const fallbackProject = explicitProject ?? this.projectStore.inferUniqueMentionInText(effectiveText);
      const memberTeam = this.rosterStore.findTeamsContainingRole(role.roleId)[0] ?? null;
      await this.runSingleRoleFlow(event, role, effectiveText, undefined, fallbackProject, memberTeam);
    }
  }

  private async handleCallback(event: BotInboundEvent): Promise<void> {
    const action = (event.actionId ?? event.callbackData ?? "").trim();
    const replyBot = this.rosterStore.getRole(event.botId)?.roleId ?? this.defaultSpeakerId();

    if (action === "stop_pipeline") {
      await this.handleCommand({ ...event, type: "command", command: "stop", args: [] });
      return;
    }
    if (action.startsWith("confirm_proposal:")) {
      const proposalId = action.slice("confirm_proposal:".length).trim();
      const existing = this.rosterStore.getProposal(proposalId);
      try {
        const confirmed = this.rosterStore.confirmProposal(proposalId);
        await this.syncBotsToHost();
        const mentions = confirmed.createdRoles
          .map((r) => `${decodeAvatar(r.avatar).emoji} \`@${r.roleId}\`（${r.displayName}）`)
          .join("、");
        const note = confirmed.team
          ? `团队「${confirmed.team.name}」已正式上线！成员：${mentions}。现在可直接在聊天中 @ 它们协作。`
          : `新角色已上线：${mentions}。现在可直接在聊天中 @ 它协作。`;
        const surfId = event.surfaceId ?? existing?.surfaceId ?? `prop-${proposalId}`;
        await this.emit(replyBot, event.conversationId, note, event.messageId, `${event.eventId}:prop-ok`, {
          a2ui: buildProposalConfirmationA2ui({
            surfaceId: surfId,
            proposal: confirmed.proposal,
            stateOverride: "confirmed",
            resultNote: note,
          }),
          surfaceUpdate: { surfaceId: surfId, rev: 2 },
        });
      } catch (err) {
        await this.emit(replyBot, event.conversationId, `确认上线失败：${err instanceof Error ? err.message : String(err)}`, event.messageId, `${event.eventId}:prop-err`);
      }
      return;
    }
    if (action.startsWith("dismiss_proposal:")) {
      const proposalId = action.slice("dismiss_proposal:".length).trim();
      const existing = this.rosterStore.getProposal(proposalId);
      this.rosterStore.dismissProposal(proposalId);
      const note = "已放弃本次角色/团队草案。如需调整，请继续告诉我你的想法。";
      const surfId = event.surfaceId ?? existing?.surfaceId ?? `prop-${proposalId}`;
      await this.emit(
        replyBot,
        event.conversationId,
        note,
        event.messageId,
        `${event.eventId}:prop-no`,
        existing
          ? {
              a2ui: buildProposalConfirmationA2ui({
                surfaceId: surfId,
                proposal: existing,
                stateOverride: "dismissed",
                resultNote: note,
              }),
              surfaceUpdate: { surfaceId: surfId, rev: 2 },
            }
          : undefined,
      );
      return;
    }
    if (action.startsWith("merge_task:")) {
      const runId = action.slice("merge_task:".length).trim();
      const res = await this.performHumanMerge(runId);
      if (!res.ok) {
        await this.emit(replyBot, event.conversationId, res.notice, event.messageId, `${event.eventId}:merge-err`);
      }
      return;
    }
    if (action.startsWith("archive_task:") || action.startsWith("approve_task:")) {
      const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action });
      await this.emit(replyBot, event.conversationId, out.notice, event.messageId, `${event.eventId}:arch`);
      return;
    }
    if (action.startsWith("retry_task:")) {
      const out = await this.handleUiAction({ surfaceId: "team-bot-board", actionId: action });
      await this.emit(replyBot, event.conversationId, out.notice, event.messageId, `${event.eventId}:retry`);
      return;
    }
    await this.emit(replyBot, event.conversationId, `已收到操作: \`${action}\``, event.messageId, `${event.eventId}:cb`);
  }

  private async handleCommand(event: BotInboundEvent): Promise<void> {
    const cmd = (event.command ?? "").trim().toLowerCase();
    const args = event.args ?? [];
    const replyBot = this.rosterStore.getRole(event.botId)?.roleId ?? this.defaultSpeakerId();

    switch (cmd) {
      case "teams": {
        const teams = this.rosterStore.listTeams();
        if (teams.length === 0) {
          await this.emit(
            replyBot,
            event.conversationId,
            `当前尚未组建团队（处于零角色引导态）。直接跟 \`@${GUIDE_BOT_ID}\` 描述你想组建的团队，或在侧边栏「看板 / 团队与角色」一键创建。`,
            event.messageId,
            `${event.eventId}:teams-empty`,
          );
          return;
        }
        const lines = ["**已组建团队清单**"];
        for (const t of teams) {
          const tav = decodeAvatar(t.avatar);
          const leader = this.rosterStore.getRole(t.leaderRoleId);
          const members = t.memberRoleIds
            .map((id) => {
              const r = this.rosterStore.getRole(id);
              return r ? `${decodeAvatar(r.avatar).emoji}@${r.roleId}(${r.displayName})` : `@${id}`;
            })
            .join(" · ");
          lines.push(
            `- ${tav.emoji} **${t.name}** · Leader: \`@${t.leaderRoleId}\`(${leader?.displayName ?? t.leaderRoleId}) · 成员：${members || "暂无"}`,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:teams`);
        return;
      }

      case "projects": {
        await this.refreshRunnerCatalog(true);
        const projects = this.projectStore.listProjects();
        if (projects.length === 0) {
          await this.emit(replyBot, event.conversationId, "当前尚未关联任何项目。请在插件「项目」页添加本地仓库或同步 T3 Code 项目。", event.messageId, `${event.eventId}:projects-empty`);
          return;
        }
        const lines = ["**可用项目清单**（聊天中可用 `#项目名` 或提及别名指派）"];
        for (const p of projects) {
          const aliasText = p.aliases.length > 0 ? ` · 别名：${p.aliases.join(" / ")}` : "";
          lines.push(`- \`#${p.id}\` **${p.name}**${aliasText} · 基线 \`${p.baseBranch}\` · \`${p.path}\``);
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:projects`);
        return;
      }

      case "bots": {
        const healthEntries = await Promise.all(
          this.runners.listServerIds().map(async (serverId) => {
            try {
              const res = await this.runners.callTool(serverId, "runner_list_targets", {}, 6000);
              return [serverId, res.healthy === true ? "online" : `degraded (${String(res.detail ?? "")})`] as const;
            } catch (err) {
              return [serverId, `offline (${err instanceof Error ? err.message : String(err)})`] as const;
            }
          }),
        );
        const healthMap = new Map(healthEntries);
        const allRoles = this.rosterStore.listAllRoles(true);
        const sessions = this.store.listRoleSessions(event.conversationId);
        const lines = ["**当前在线角色清单**"];
        for (const r of allRoles) {
          const eff = this.resolveRoleExecution(r);
          const runnerState = healthMap.get(eff.runner) ?? "unconfigured";
          const av = decodeAvatar(r.avatar);
          const cnt = sessions.filter((s) => s.botId === r.roleId).length;
          lines.push(
            `- ${av.emoji} \`@${r.roleId}\` (${r.displayName} · ${r.title}) · runner=\`${eff.runner}\` [${runnerState}] · model=\`${eff.displayLabel}\` · isolation=\`${r.isolation}\` · ${cnt > 0 ? `${cnt} 隔离线程` : "未启动"}`,
          );
        }
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:bots`);
        return;
      }

      case "use": {
        const rawPath = args.join(" ").trim();
        if (!rawPath) {
          const current = this.store.getConversationSettings(event.conversationId).projectPath;
          await this.emit(replyBot, event.conversationId, current ? `当前会话兼容目录：\`${current}\`` : "当前会话未绑定目录（支持在消息里用 `#项目名` 随时指定项目）。", event.messageId, `${event.eventId}:use-show`);
          return;
        }
        if (rawPath.toLowerCase() === "off" || rawPath.toLowerCase() === "clear" || rawPath.toLowerCase() === "none") {
          this.store.setProjectPath(event.conversationId, null);
          await this.emit(replyBot, event.conversationId, "已解除会话默认目录绑定（回到无项目 Scratch 模式）。", event.messageId, `${event.eventId}:use-off`);
          return;
        }
        const abs = resolve(rawPath);
        this.store.setProjectPath(event.conversationId, abs);
        if (existsSync(abs)) {
          this.projectStore.addOrUpdateProject({ path: abs, source: "manual" });
        }
        await this.emit(replyBot, event.conversationId, `已关联项目目录：\`${abs}\``, event.messageId, `${event.eventId}:use-set`);
        return;
      }

      case "new": {
        const target = args[0]?.trim().replace(/^@/, "");
        const cleared = this.store.clearRoleSession(event.conversationId, target || undefined);
        await this.emit(replyBot, event.conversationId, target ? `已重置 \`@${target}\` 的会话线程（清除 ${cleared} 条）。` : `已重置本会话全部角色线程（清除 ${cleared} 条）。`, event.messageId, `${event.eventId}:new`);
        return;
      }

      case "status": {
        const active = this.activeJobs.get(event.conversationId) ?? [];
        const lines = [
          `**Team Bot 状态**`,
          `- 团队数：${this.rosterStore.listTeams().length} · 自定义角色数：${this.rosterStore.listCustomRoles().length}`,
          `- 运行中任务：${active.length > 0 ? active.map((j) => `@${j.botId}(${j.jobId})`).join(", ") : "无"}`,
        ];
        await this.emit(replyBot, event.conversationId, lines.join("\n"), event.messageId, `${event.eventId}:status`);
        return;
      }

      case "stop": {
        this.cancelledConversations.add(event.conversationId);
        const active = [...(this.activeJobs.get(event.conversationId) ?? [])];
        for (const job of active) {
          await this.runners.callTool(job.runnerServerId, "runner_cancel_job", { jobId: job.jobId }, 5000).catch(() => {});
          if (job.runId) {
            this.store.updateTaskRun(job.runId, { lane: "done", verdict: "CANCELLED", finishedAt: Date.now(), summary: "已在聊天中断。" }, { at: Date.now(), actor: "人工", summary: "/stop 中断任务" });
          }
        }
        this.activeJobs.delete(event.conversationId);
        await this.emit(replyBot, event.conversationId, active.length > 0 ? `已中断 ${active.length} 个运行中任务。` : "当前没有运行中任务。", event.messageId, `${event.eventId}:stop`);
        return;
      }

      default:
        await this.emit(replyBot, event.conversationId, `未知命令 \`/${cmd}\`。可用命令：\`/teams\` \`/bots\` \`/projects\` \`/status\` \`/new\` \`/stop\``, event.messageId, `${event.eventId}:cmd-unknown`);
    }
  }

  private async runSingleRoleFlow(
    event: BotInboundEvent,
    role: RoleProfile,
    userText: string,
    existingRunId?: string,
    explicitProject?: ProjectConfig | null,
    team?: TeamProfile | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const target = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);
    const eff = this.resolveRoleExecution(role);
    const runId = existingRunId ?? `run-${event.eventId}`;

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: role.roleId,
        lane: "developing",
        maxHops: 1,
        modelLabel: eff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        summary: `@${role.roleId} 正在执行…`,
      });
    }

    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      role,
      project: target,
      runId,
      prompt: this.composeRolePrompt(role, userText, target),
    });
    if (this.cancelledConversations.has(event.conversationId)) return;

    const nextLane: TaskLane = outcome.status === "waiting_human" ? "review" : "done";
    const verdict = outcome.status === "done" ? "DONE" : outcome.status.toUpperCase();
    this.store.updateTaskRun(
      runId,
      {
        lane: nextLane,
        verdict,
        hops: 1,
        worktreePath: outcome.worktreePath,
        branch: outcome.branch ?? outcome.worktreePath ?? null,
        externalRef: outcome.externalRef,
        summary: outcome.error || outcome.question || (outcome.text || "执行完成").slice(0, 220),
        finishedAt: nextLane === "done" ? Date.now() : null,
      },
      { at: Date.now(), actor: `@${role.roleId}`, summary: `回合结束（${verdict}）` },
    );
    await this.reportOutcome(role.roleId, event.conversationId, event.messageId, `${event.eventId}:single`, outcome, target);
  }

  private async runLeaderOrGuideFlow(
    event: BotInboundEvent,
    leader: RoleProfile,
    team: TeamProfile | null,
    userText: string,
    existingRunId?: string,
    explicitProject?: ProjectConfig | null,
  ): Promise<void> {
    this.cancelledConversations.delete(event.conversationId);
    const legacyPath = this.store.getConversationSettings(event.conversationId).projectPath;
    const projects = this.projectStore.listProjects();
    const recentTurns = this.store.listRecentTurns(event.conversationId, 6);
    const leaderEff = this.resolveRoleExecution(leader);
    const runId = existingRunId ?? `run-${event.eventId}`;
    const initialTarget = this.toProjectTarget(explicitProject ?? null, explicitProject ? null : legacyPath);

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: leader.roleId,
        lane: "backlog",
        maxHops: this.config.maxHops,
        modelLabel: leaderEff.displayLabel,
        teamId: team?.teamId ?? null,
        teamName: team?.name ?? null,
        projectId: initialTarget.id,
        projectName: initialTarget.name,
        projectPath: initialTarget.path,
        summary: `@${leader.roleId} 正在分析需求…`,
      });
    }

    const memberProfiles: RoleProfile[] = team
      ? team.memberRoleIds.map((id) => this.rosterStore.getRole(id)).filter((r): r is RoleProfile => Boolean(r))
      : [];
    const rosterLines =
      memberProfiles.length > 0
        ? memberProfiles
            .map((m) => `- @${m.roleId} (${m.displayName} · ${m.title}): ${m.description} [isolation=${m.isolation}]`)
            .join("\n")
        : "(no subordinate members yet; you may use propose_role / propose_team to help the user create them)";
    const existingAllIds = this.rosterStore.listAllRoles(true).map((r) => r.roleId);
    const projectsListBlock =
      projects.length > 0
        ? projects
            .map((p) => `- id="${p.id}" name="${p.name}"${p.aliases.length ? ` aliases=[${p.aliases.join(", ")}]` : ""} baseBranch="${p.baseBranch}" path="${p.path}"`)
            .join("\n")
        : "(none registered)";
    const recentContextBlock =
      recentTurns.length > 0
        ? recentTurns
            .map((t) => `[${t.sender}${t.projectName ? ` | project=${t.projectName}` : ""}]: ${t.text.replace(/\s+/g, " ").slice(0, 140)}`)
            .join("\n")
        : "(no prior turns)";

    const routingPrompt = [
      this.composeRolePrompt(leader, "", initialTarget),
      team ? `Current Team: "${team.name}" (teamId="${team.teamId}", default pipeline=[${team.pipelineOrder.join(" -> ")}])` : `Mode: Built-in Onboarding Guide (@${GUIDE_BOT_ID})`,
      `Available specialist roles: ${memberProfiles.map((m) => m.roleId).join(", ") || "(none)"}\n${rosterLines}`,
      `Already occupied role IDs (do not reuse when proposing new roles): ${existingAllIds.join(", ")}`,
      `Available projects:\n${projectsListBlock}`,
      explicitProject
        ? `Explicitly selected project: id="${explicitProject.id}" name="${explicitProject.name}" path="${explicitProject.path}"`
        : legacyPath
          ? `Conversation fallback project path: ${legacyPath}`
          : `Explicitly selected project: None (infer from message/context; null for non-code tasks)`,
      `Recent conversation context:\n${recentContextBlock}`,
      `User request:\n${userText}`,
      `IMPORTANT: Return ONLY your routing decision matching the JSON schema.`,
    ].join("\n\n");

    const planOutcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      role: leader,
      project: initialTarget.path ? initialTarget : this.toProjectTarget(null),
      runId,
      prompt: routingPrompt,
      outputSchema: this.chiefSchema,
    });
    if (this.cancelledConversations.has(event.conversationId)) return;

    if (planOutcome.status !== "done") {
      this.store.updateTaskRun(
        runId,
        {
          lane: planOutcome.status === "waiting_human" ? "review" : "done",
          verdict: planOutcome.status.toUpperCase(),
          externalRef: planOutcome.externalRef,
          summary: planOutcome.error || planOutcome.question || "统筹规划失败",
          finishedAt: planOutcome.status === "waiting_human" ? null : Date.now(),
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `规划中止（${planOutcome.status}）` },
      );
      await this.reportOutcome(leader.roleId, event.conversationId, event.messageId, `${event.eventId}:plan-err`, planOutcome, initialTarget);
      return;
    }

    const plan =
      planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
        ? (planOutcome.structuredOutput as Record<string, unknown>)
        : null;
    const action = typeof plan?.action === "string" ? plan.action : "direct_reply";
    const leaderReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;

    // --- Chat-native Role / Team Creation Proposals (human confirms card before going live) ---
    if (action === "propose_role") {
      const existingIds = new Set(existingAllIds);
      const rawRole = plan?.proposed_role && typeof plan.proposed_role === "object"
        ? (plan.proposed_role as Record<string, unknown>)
        : null;
      const roleDraft = rawRole
        ? normalizeProposedRole(rawRole, existingIds, userText, team?.teamId ?? null)
        : buildHeuristicRoleDraft(userText, existingIds, team?.teamId ?? null);
      const surfaceId = `prop-role-${event.eventId}`;
      const av = decodeAvatar(roleDraft.avatar);
      const proposal = this.rosterStore.addProposal({
        kind: "role",
        conversationId: event.conversationId,
        surfaceId,
        sourceBotId: leader.roleId,
        summary: `${av.emoji} @${roleDraft.roleId}（${roleDraft.displayName} · ${roleDraft.title}）：${roleDraft.description}`,
        roleDraft,
      });
      this.store.updateTaskRun(
        runId,
        { lane: "review", verdict: "PROPOSAL_PENDING", hops: 1, summary: `已生成角色草案 @${roleDraft.roleId}，等待确认上线` },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出角色确认卡 @${roleDraft.roleId}` },
      );
      await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-role`, {
        a2ui: buildProposalConfirmationA2ui({ surfaceId, proposal }),
        surfaceUpdate: { surfaceId, rev: 1 },
      });
      return;
    }

    if (action === "propose_team") {
      const existingIds = new Set(existingAllIds);
      const rawTeam = plan?.proposed_team && typeof plan.proposed_team === "object"
        ? (plan.proposed_team as Record<string, unknown>)
        : null;
      const teamDraft = rawTeam
        ? normalizeProposedTeam(rawTeam, existingIds, userText)
        : buildHeuristicTeamDraft(userText, existingIds);
      const surfaceId = `prop-team-${event.eventId}`;
      const rosterSummary = [teamDraft.leader, ...teamDraft.members]
        .map((m) => `${decodeAvatar(m.avatar).emoji}@${m.roleId}(${m.displayName})`)
        .join(" + ");
      const proposal = this.rosterStore.addProposal({
        kind: "team",
        conversationId: event.conversationId,
        surfaceId,
        sourceBotId: leader.roleId,
        summary: `团队「${teamDraft.name}」：${rosterSummary}`,
        teamDraft,
      });
      this.store.updateTaskRun(
        runId,
        { lane: "review", verdict: "PROPOSAL_PENDING", hops: 1, summary: `已生成团队草案「${teamDraft.name}」，等待确认上线` },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出团队确认卡「${teamDraft.name}」` },
      );
      await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-team`, {
        a2ui: buildProposalConfirmationA2ui({ surfaceId, proposal }),
        surfaceUpdate: { surfaceId, rev: 1 },
      });
      return;
    }

    // Resolve target project
    let resolvedProjConfig: ProjectConfig | null = explicitProject ?? null;
    if (!resolvedProjConfig && typeof plan?.project === "string" && plan.project.trim()) {
      resolvedProjConfig = this.projectStore.matchReference(plan.project);
    }
    if (!resolvedProjConfig && plan?.project !== null) {
      resolvedProjConfig = this.projectStore.inferUniqueMentionInText(userText);
    }
    const target = this.toProjectTarget(resolvedProjConfig, !resolvedProjConfig && plan?.project !== null ? legacyPath : null);
    this.store.updateTaskRun(runId, { projectId: target.id, projectName: target.name, projectPath: target.path });

    if (target.path) {
      this.store.recordConversationTurn({
        conversationId: event.conversationId,
        messageId: `${event.messageId}:leader-plan`,
        sender: `@${leader.roleId}`,
        text: `${leaderReply} (project=${target.name ?? target.path})`,
        projectId: target.id,
        projectName: target.name,
        projectPath: target.path,
        taskRunId: runId,
      });
    }

    if (action === "direct_reply") {
      this.store.updateTaskRun(
        runId,
        { lane: "done", verdict: "DONE", hops: 1, summary: leaderReply.slice(0, 220), finishedAt: Date.now() },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: "直接回复完成" },
      );
      await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:direct`);
      return;
    }

    if (action === "ask_user") {
      const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : leaderReply;
      this.store.updateTaskRun(
        runId,
        { lane: "review", verdict: "WAITING_HUMAN", hops: 1, summary: `等待确认：${q.slice(0, 180)}` },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: "等待人工补充确认" },
      );
      await this.emit(leader.roleId, event.conversationId, `需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask`);
      return;
    }

    const taskPrompt = typeof plan?.task_prompt === "string" && plan.task_prompt.trim() ? plan.task_prompt.trim() : userText;
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";

    if (action === "dispatch") {
      const requestedRoleId = typeof plan?.target_role === "string" ? sanitizeRoleId(plan.target_role) : "";
      const worker =
        memberProfiles.find((m) => m.roleId === requestedRoleId) ??
        (requestedRoleId ? this.rosterStore.getRole(requestedRoleId) : null) ??
        memberProfiles[0];
      if (!worker) {
        this.store.updateTaskRun(runId, { lane: "done", verdict: "DONE", finishedAt: Date.now(), summary: leaderReply });
        await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:no-worker`);
        return;
      }
      const workerEff = this.resolveRoleExecution(worker);
      this.store.updateTaskRun(
        runId,
        {
          roleId: worker.roleId,
          lane: worker.enabledSkills.includes("readonly-review") ? "review" : "developing",
          hops: 1,
          modelLabel: workerEff.displayLabel,
          summary: `${projectEcho} · ${leaderReply} → 派单给 @${worker.roleId}`,
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `派单给 @${worker.roleId}（${projectEcho}）` },
      );
      await this.emit(leader.roleId, event.conversationId, `${leaderReply}\n→ ${projectEcho} · 派单给 \`@${worker.roleId}\`（${worker.displayName}）执行中…`, event.messageId, `${event.eventId}:dispatch-ack`);
      const workerOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: worker,
        project: target,
        runId,
        prompt: this.composeRolePrompt(worker, taskPrompt, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;
      const doneLane: TaskLane = workerOutcome.status === "waiting_human" ? "review" : "done";
      const verdict = workerOutcome.status === "done" ? "DONE" : workerOutcome.status.toUpperCase();
      this.store.updateTaskRun(
        runId,
        {
          lane: doneLane,
          verdict,
          worktreePath: workerOutcome.worktreePath,
          branch: workerOutcome.branch ?? workerOutcome.worktreePath ?? null,
          externalRef: workerOutcome.externalRef,
          summary: (workerOutcome.error || workerOutcome.text || "执行完成").slice(0, 220),
          finishedAt: doneLane === "done" ? Date.now() : null,
        },
        { at: Date.now(), actor: `@${worker.roleId}`, summary: `执行完成（${verdict}）` },
      );
      await this.reportOutcome(worker.roleId, event.conversationId, event.messageId, `${event.eventId}:worker`, workerOutcome, target);
      return;
    }

    // --- Dynamic Multi-Team Pipeline ---
    const requestedPipeline = Array.isArray(plan?.pipeline_roles)
      ? (plan!.pipeline_roles as unknown[])
          .map((x) => (typeof x === "string" ? sanitizeRoleId(x) : ""))
          .map((id) => this.rosterStore.getRole(id))
          .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId))
      : [];
    const defaultPipeline = (team?.pipelineOrder ?? memberProfiles.map((m) => m.roleId))
      .map((id) => this.rosterStore.getRole(id))
      .filter((r): r is RoleProfile => Boolean(r && r.roleId !== leader.roleId));
    const stages = requestedPipeline.length > 0 ? requestedPipeline : defaultPipeline;

    if (stages.length === 0) {
      this.store.updateTaskRun(runId, { lane: "done", verdict: "DONE", finishedAt: Date.now(), summary: leaderReply });
      await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:no-stages`);
      return;
    }

    const lastStage = stages[stages.length - 1];
    const isCodeReviewPipeline =
      stages.length === 2 &&
      (lastStage.roleId === "reviewer" || lastStage.enabledSkills.includes("readonly-review"));

    if (isCodeReviewPipeline) {
      await this.runCodeReviewPipeline({
        event,
        leader,
        team,
        coder: stages[0],
        reviewer: stages[1],
        runId,
        target,
        userText,
        taskPrompt,
        leaderReply,
      });
    } else {
      await this.runSequentialStagePipeline({
        event,
        leader,
        team,
        stages,
        runId,
        target,
        taskPrompt,
        leaderReply,
      });
    }
  }

  private async runSequentialStagePipeline(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    stages: RoleProfile[];
    runId: string;
    target: ResolvedProjectTarget;
    taskPrompt: string;
    leaderReply: string;
  }): Promise<void> {
    const { event, leader, team, stages, runId, target, taskPrompt, leaderReply } = params;
    const surfaceId = `pipe-${event.eventId}`;
    const routeChain = stages.map((s) => `\`@${s.roleId}\``).join(" → ");
    await this.emit(
      leader.roleId,
      event.conversationId,
      `${leaderReply}\n→ 启动协作接力：${routeChain}`,
      event.messageId,
      `${event.eventId}:seq-ack`,
      {
        a2ui: buildPipelineProgressA2ui({
          surfaceId,
          phase: `执行中 @${stages[0].roleId}`,
          progress: 20,
          tone: "primary",
          summary: leaderReply,
          teamName: team?.name,
          projectName: target.name,
          running: true,
        }),
        surfaceUpdate: { surfaceId, rev: 1 },
      },
    );

    let carryInput = taskPrompt;
    let hops = 0;
    let lastText = "";
    for (let i = 0; i < stages.length; i += 1) {
      if (this.cancelledConversations.has(event.conversationId)) return;
      const stage = stages[i];
      hops += 1;
      const eff = this.resolveRoleExecution(stage);
      this.store.updateTaskRun(
        runId,
        { roleId: stage.roleId, lane: i === stages.length - 1 ? "review" : "developing", hops, modelLabel: eff.displayLabel, summary: `@${stage.roleId}（${stage.displayName}）执行第 ${i + 1}/${stages.length} 棒…` },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: `接棒执行第 ${i + 1}/${stages.length} 步` },
      );
      const outcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: stage,
        project: target,
        runId,
        prompt: this.composeRolePrompt(stage, carryInput, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;
      await this.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:seq-${i}`, outcome, target);
      if (outcome.status !== "done") {
        this.store.updateTaskRun(runId, { lane: "done", verdict: outcome.status.toUpperCase(), hops, summary: outcome.error || "协作中止", finishedAt: Date.now() });
        return;
      }
      lastText = outcome.text;
      carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId}（${stage.displayName}）的产出：\n${lastText}\n\n请基于以上内容完成你这一棒的工作。`;
    }

    this.store.updateTaskRun(
      runId,
      { lane: "done", verdict: "DONE", hops, summary: lastText.slice(0, 220), finishedAt: Date.now() },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: "多角色协作接力全部完成" },
    );
    await this.emit(
      leader.roleId,
      event.conversationId,
      `协作接力已全部完成（${stages.map((s) => `@${s.roleId}`).join(" → ")}）。`,
      event.messageId,
      `${event.eventId}:seq-close`,
      {
        a2ui: buildPipelineProgressA2ui({
          surfaceId,
          phase: "已完成",
          progress: 100,
          tone: "success",
          summary: lastText.slice(0, 260) || "全部协作步骤已完成",
          teamName: team?.name,
          projectName: target.name,
        }),
        surfaceUpdate: { surfaceId, rev: 2 },
      },
    );
  }

  private async runCodeReviewPipeline(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    coder: RoleProfile;
    reviewer: RoleProfile;
    runId: string;
    target: ResolvedProjectTarget;
    userText: string;
    taskPrompt: string;
    leaderReply: string;
  }): Promise<void> {
    const { event, leader, team, coder, reviewer, runId, target, userText, taskPrompt, leaderReply } = params;
    const coderEff = this.resolveRoleExecution(coder);
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";
    this.store.updateTaskRun(
      runId,
      { roleId: coder.roleId, lane: "developing", hops: 1, modelLabel: coderEff.displayLabel, summary: `${projectEcho} · 启动流水线：@${coder.roleId} → @${reviewer.roleId}` },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: `启动流水线（${projectEcho}）→ @${coder.roleId}` },
    );

    const pipelineSurfaceId = `pipe-${event.eventId}`;
    let pipelineRev = 1;
    await this.emit(
      leader.roleId,
      event.conversationId,
      `${leaderReply}\n→ ${projectEcho} · 启动协作流水线：\`@${coder.roleId}\` → \`@${reviewer.roleId}\`（上限 ${this.config.maxHops} 棒）`,
      event.messageId,
      `${event.eventId}:pipe-ack`,
      {
        a2ui: buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: `Running @${coder.roleId}`,
          progress: 25,
          tone: "primary",
          summary: leaderReply,
          teamName: team?.name,
          projectName: target.name,
          running: true,
        }),
        surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
      },
    );

    let hops = 0;
    let currentPrompt = taskPrompt;
    let lastCoderSummary = "";
    let lastWorktreePath: string | null = null;
    let lastBranch: string | null = null;
    let lastExternalRef: string | null = null;
    let finalVerdict = "DONE";
    let readyToMerge = false;
    let diffSummary: string | null = null;

    while (hops < this.config.maxHops) {
      if (this.cancelledConversations.has(event.conversationId)) return;
      hops += 1;
      this.store.updateTaskRun(runId, { roleId: coder.roleId, lane: "developing", hops, modelLabel: coderEff.displayLabel, summary: `@${coder.roleId} 第 ${hops}/${this.config.maxHops} 棒编码与自测中…` });
      const coderOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: coder,
        project: target,
        runId,
        prompt: this.composeRolePrompt(coder, currentPrompt, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = coderOutcome.externalRef ?? lastExternalRef;
      lastWorktreePath = coderOutcome.worktreePath ?? lastWorktreePath;
      lastBranch = coderOutcome.branch ?? lastBranch;
      await this.reportOutcome(coder.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-coder`, coderOutcome, target);

      if (coderOutcome.status !== "done") {
        finalVerdict = `STOPPED (${coderOutcome.status})`;
        this.store.updateTaskRun(
          runId,
          { lane: coderOutcome.status === "waiting_human" ? "review" : "done", verdict: finalVerdict, worktreePath: lastWorktreePath, branch: lastBranch ?? lastWorktreePath, externalRef: lastExternalRef, summary: (coderOutcome.error || coderOutcome.question || "编码阶段中止").slice(0, 220), finishedAt: coderOutcome.status === "waiting_human" ? null : Date.now() },
          { at: Date.now(), actor: `@${coder.roleId}`, summary: `编码中止（${coderOutcome.status}）` },
        );
        break;
      }

      lastCoderSummary = coderOutcome.text;
      this.store.updateTaskRun(runId, { worktreePath: lastWorktreePath, branch: lastBranch ?? lastWorktreePath, externalRef: lastExternalRef, summary: lastCoderSummary.slice(0, 220) }, { at: Date.now(), actor: `@${coder.roleId}`, summary: `第 ${hops} 棒编码完成` });

      if (hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        break;
      }

      hops += 1;
      const reviewerEff = this.resolveRoleExecution(reviewer);
      this.store.updateTaskRun(runId, { roleId: reviewer.roleId, lane: "review", hops, modelLabel: reviewerEff.displayLabel, summary: `@${reviewer.roleId} 第 ${hops}/${this.config.maxHops} 棒独立审查中…` }, { at: Date.now(), actor: `@${reviewer.roleId}`, summary: "接棒进入独立只读审查" });

      const reviewPrompt = [
        `Original user task:\n${userText}`,
        `Coder summary:\n${lastCoderSummary}`,
        lastWorktreePath ? `Worktree path to inspect: ${lastWorktreePath}` : target.path ? `Project path: ${target.path}` : `Workspace: None`,
        `Inspect the actual changes and return structured PASS/REJECT verdict.`,
      ].join("\n\n");

      const reviewOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: reviewer,
        project: target,
        runId,
        prompt: this.composeRolePrompt(reviewer, reviewPrompt, target),
        outputSchema: this.reviewSchema,
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = reviewOutcome.externalRef ?? lastExternalRef;
      if (reviewOutcome.status !== "done") {
        await this.reportOutcome(reviewer.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-rev-err`, reviewOutcome, target);
        finalVerdict = `REVIEW_ERROR (${reviewOutcome.status})`;
        break;
      }

      const verdictObj = reviewOutcome.structuredOutput && typeof reviewOutcome.structuredOutput === "object"
        ? (reviewOutcome.structuredOutput as Record<string, unknown>)
        : null;
      const verdict = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
      const summary = typeof verdictObj?.summary === "string" && verdictObj.summary.trim() ? verdictObj.summary.trim() : reviewOutcome.text;
      const issues = Array.isArray(verdictObj?.issues) ? verdictObj.issues.filter((i): i is string => typeof i === "string") : [];

      await this.emit(
        reviewer.roleId,
        event.conversationId,
        [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
        event.messageId,
        `${event.eventId}:hop-${hops}-rev`,
      );

      if (verdict === "PASS") {
        finalVerdict = "PASS";
        if (target.path && lastBranch && existsSync(target.path)) {
          diffSummary = computeGitDiffSummary(target.path, target.baseBranch, lastBranch);
          readyToMerge = true;
          this.store.updateTaskRun(
            runId,
            { lane: "review", verdict: "READY_TO_MERGE", hops, worktreePath: lastWorktreePath, branch: lastBranch, externalRef: lastExternalRef, diffSummary, summary: `审查 PASS · 等待人工确认合并到 ${target.baseBranch}。${summary.slice(0, 140)}`, finishedAt: null },
            { at: Date.now(), actor: `@${reviewer.roleId}`, summary: `审查 PASS · 待人工合并到 ${target.baseBranch}` },
          );
        } else {
          this.store.updateTaskRun(
            runId,
            { lane: "done", verdict: "PASS", hops, worktreePath: lastWorktreePath, branch: lastBranch ?? lastWorktreePath, externalRef: lastExternalRef, summary: summary.slice(0, 220), finishedAt: Date.now() },
            { at: Date.now(), actor: `@${reviewer.roleId}`, summary: `审查 PASS · ${summary.slice(0, 80)}` },
          );
        }
        break;
      }

      if (hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        this.store.updateTaskRun(
          runId,
          { lane: "done", verdict: "HALTED_MAX_HOPS", hops, worktreePath: lastWorktreePath, branch: lastBranch ?? lastWorktreePath, externalRef: lastExternalRef, summary: `达 ${this.config.maxHops} 棒上限自动熔断：${summary.slice(0, 160)}`, finishedAt: Date.now() },
          { at: Date.now(), actor: `@${reviewer.roleId}`, summary: "REJECT 并达最大棒数熔断" },
        );
        break;
      }

      this.store.updateTaskRun(runId, { roleId: coder.roleId, lane: "developing", summary: `@${reviewer.roleId} 退回返工：${issues[0] || summary.slice(0, 120)}` }, { at: Date.now(), actor: `@${reviewer.roleId}`, summary: `REJECT，退回 @${coder.roleId} 返工` });
      currentPrompt = [`Reviewer rejected the previous change. Please fix all reported issues and re-verify:`, ...issues.map((i) => `- ${i}`), summary ? `Reviewer summary: ${summary}` : ""].filter(Boolean).join("\n");
    }

    if (this.cancelledConversations.has(event.conversationId)) return;
    const existingTask = this.store.getTaskRun(runId);
    if (existingTask && existingTask.lane !== "done" && existingTask.verdict !== "WAITING_HUMAN" && existingTask.verdict !== "READY_TO_MERGE") {
      this.store.updateTaskRun(runId, { lane: "done", verdict: finalVerdict, hops, worktreePath: lastWorktreePath, branch: lastBranch ?? lastWorktreePath, externalRef: lastExternalRef, summary: `协作结束（${finalVerdict}）`, finishedAt: Date.now() }, { at: Date.now(), actor: `@${leader.roleId}`, summary: `流水线结束（${finalVerdict}）` });
    }

    const closing = readyToMerge
      ? `审查已 PASS（共 ${hops} 棒），改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
      : finalVerdict === "HALTED_MAX_HOPS"
        ? `协作已达最大交棒上限（${this.config.maxHops} 棒）自动熔断。`
        : `协作结束（状态：\`${finalVerdict}\`，共 ${hops} 棒）。`;

    pipelineRev += 1;
    await this.emit(leader.roleId, event.conversationId, closing, event.messageId, `${event.eventId}:pipe-close`, {
      a2ui: buildPipelineProgressA2ui({
        surfaceId: pipelineSurfaceId,
        phase: readyToMerge ? "等待人工验收合并" : finalVerdict,
        progress: readyToMerge ? 90 : 100,
        tone: readyToMerge ? "warning" : finalVerdict === "PASS" || finalVerdict === "DONE" ? "success" : "warning",
        summary: closing,
        teamName: team?.name,
        projectName: target.name,
        branch: lastBranch ?? lastWorktreePath,
        diffSummary,
        readyToMergeRunId: readyToMerge ? runId : null,
        baseBranch: target.baseBranch,
      }),
      surfaceUpdate: { surfaceId: pipelineSurfaceId, rev: pipelineRev },
    });
  }

  private async executeRoleTurn(params: {
    conversationId: string;
    role: RoleProfile;
    project: ResolvedProjectTarget;
    runId?: string;
    prompt: string;
    outputSchema?: Record<string, unknown>;
  }): Promise<TurnOutcome> {
    const resolved = this.resolveRoleExecution(params.role);
    const projectPath = params.project.path;
    let binding = this.store.getRoleSession(params.conversationId, params.role.roleId, projectPath);
    if (binding && binding.runnerServerId !== resolved.runner) binding = null;

    try {
      if (!binding) {
        const useWorktree = Boolean(projectPath) && params.role.isolation === "worktree";
        const opened = await this.runners.callTool(resolved.runner, "runner_open_session", {
          ...(projectPath ? { project: projectPath } : {}),
          target: params.role.target,
          provider: resolved.provider,
          model: resolved.model,
          options: params.role.options,
          title: `${params.role.roleId}${params.project.name ? ` · ${params.project.name}` : ""} · ${params.conversationId}`,
          isolation: useWorktree
            ? { mode: "worktree", baseRef: params.project.baseBranch || params.role.baseRef || "main" }
            : { mode: "none" },
        });
        const sessionId = String(opened.sessionId ?? "");
        if (!sessionId) throw new Error(`runner "${resolved.runner}" returned empty sessionId`);
        this.store.saveRoleSession(params.conversationId, params.role.roleId, resolved.runner, sessionId, projectPath);
        binding = this.store.getRoleSession(params.conversationId, params.role.roleId, projectPath)!;
      }

      const started = await this.runners.callTool(resolved.runner, "runner_start_turn", {
        sessionId: binding.sessionId,
        prompt: params.prompt,
        ...(params.outputSchema ? { outputSchema: params.outputSchema } : {}),
      });
      const jobId = String(started.jobId ?? "");
      if (!jobId) throw new Error(`runner "${resolved.runner}" returned empty jobId`);

      const jobRef: ActiveJobRef = {
        conversationId: params.conversationId,
        botId: params.role.roleId,
        runnerServerId: resolved.runner,
        jobId,
        runId: params.runId,
        startedAt: Date.now(),
      };
      this.trackActiveJob(jobRef);

      const deadline = Date.now() + this.config.turnTimeoutMs;
      try {
        while (Date.now() < deadline) {
          if (this.cancelledConversations.has(params.conversationId)) {
            return { status: "cancelled", text: "", structuredOutput: null, question: null, externalRef: null, worktreePath: null, branch: null, error: null };
          }
          const polled = await this.runners.callTool(resolved.runner, "runner_poll_job", { jobId });
          const status = String(polled.status ?? "failed");
          if (status !== "running") {
            return {
              status: status === "done" || status === "waiting_human" || status === "cancelled" ? status : "failed",
              text: typeof polled.text === "string" ? polled.text : "",
              structuredOutput: polled.structuredOutput ?? null,
              question: typeof polled.question === "string" ? polled.question : null,
              externalRef: typeof polled.externalRef === "string" ? polled.externalRef : null,
              worktreePath: typeof polled.worktreePath === "string" ? polled.worktreePath : null,
              branch: typeof polled.branch === "string" ? polled.branch : null,
              error: typeof polled.error === "string" ? polled.error : null,
            };
          }
          await new Promise((r) => setTimeout(r, this.config.pollIntervalMs));
        }
        await this.runners.callTool(resolved.runner, "runner_cancel_job", { jobId }).catch(() => {});
        return { status: "failed", text: "", structuredOutput: null, question: null, externalRef: null, worktreePath: null, branch: null, error: `turn timed out after ${this.config.turnTimeoutMs}ms` };
      } finally {
        this.untrackActiveJob(jobRef);
      }
    } catch (err) {
      return {
        status: "failed",
        text: "",
        structuredOutput: null,
        question: null,
        externalRef: null,
        worktreePath: null,
        branch: null,
        error: `runner "${resolved.runner}" error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async reportOutcome(
    botId: string,
    conversationId: string,
    replyToMessageId: string,
    keyBase: string,
    outcome: TurnOutcome,
    project?: ResolvedProjectTarget,
  ): Promise<void> {
    if (outcome.status === "cancelled") return;
    if (outcome.status === "waiting_human") {
      const linkLine = outcome.externalRef ? `\n线程链接：${outcome.externalRef}` : "";
      await this.emit(botId, conversationId, `任务正在等待人工响应：${outcome.question ?? ""}${linkLine}`, replyToMessageId, `${keyBase}:wait`);
      return;
    }
    if (outcome.status === "failed") {
      await this.emit(botId, conversationId, `执行失败：${outcome.error ?? "unknown error"}`, replyToMessageId, `${keyBase}:fail`);
      return;
    }
    const suffixParts: string[] = [];
    if (project?.name) suffixParts.push(`project: \`${project.name}\``);
    if (outcome.branch) suffixParts.push(`branch: \`${outcome.branch}\``);
    if (outcome.externalRef) suffixParts.push(`thread: ${outcome.externalRef}`);
    const body = suffixParts.length > 0 ? `${outcome.text}\n\n_${suffixParts.join(" · ")}_` : outcome.text || "（完成，无文本输出）";
    await this.emit(botId, conversationId, body, replyToMessageId, `${keyBase}:ok`);
  }

  private async emit(
    botId: string,
    conversationId: string,
    text: string,
    replyToMessageId: string | null,
    keySeed: string,
    extras?: {
      a2ui?: unknown[];
      surfaceUpdate?: { surfaceId: string; rev: number };
      inlineControls?: Array<{ kind: "button"; label: string; callbackData: string }>;
    },
  ): Promise<void> {
    const budget = conversationId.startsWith("group:") ? GROUP_CHUNK_BYTES : DM_CHUNK_BYTES;
    const chunks = chunkTextByBytes(text, budget);
    for (let i = 0; i < chunks.length; i++) {
      const partText = chunks.length > 1 ? `[${i + 1}/${chunks.length}]\n${chunks[i]}` : chunks[i];
      const idempotencyKey = createHash("sha256")
        .update(`${keySeed}|${botId}|${conversationId}|${i}`)
        .digest("hex")
        .slice(0, 32);
      await this.sender.send({
        schemaVersion: 1,
        botId,
        conversationId,
        replyToMessageId: i === 0 ? replyToMessageId : null,
        text: partText,
        ...(i === 0 && extras?.a2ui ? { a2ui: extras.a2ui } : {}),
        ...(i === 0 && extras?.surfaceUpdate ? { surfaceUpdate: extras.surfaceUpdate } : {}),
        ...(i === 0 && extras?.inlineControls ? { inlineControls: extras.inlineControls } : {}),
        idempotencyKey,
      });
    }
  }

  private composeRolePrompt(role: RoleProfile, body: string, target?: ResolvedProjectTarget): string {
    const base = role.basePrompt.trim() || this.promptStore.getDefaultRolePrompt(role.skill);
    // Sync role's effective prompt & skills into promptStore composition so AGENTS.md / CLAUDE.md
    // auto-reading and custom skill injection stay 100% unified.
    const composed = this.promptStore.composePrompt({
      roleId: role.roleId,
      skillRelPath: role.skill,
      projectPath: target?.path ?? null,
      projectInstructions: target?.instructions ?? null,
      autoReadAgentsMdOverride: target?.autoReadAgentsMd,
      body,
    });
    if (base && !composed.includes(base)) {
      return `${base}\n\n${composed}`;
    }
    return composed;
  }

  private trackActiveJob(ref: ActiveJobRef): void {
    const list = this.activeJobs.get(ref.conversationId) ?? [];
    list.push(ref);
    this.activeJobs.set(ref.conversationId, list);
  }

  private untrackActiveJob(ref: ActiveJobRef): void {
    const list = this.activeJobs.get(ref.conversationId);
    if (!list) return;
    const next = list.filter((item) => item.jobId !== ref.jobId);
    if (next.length === 0) this.activeJobs.delete(ref.conversationId);
    else this.activeJobs.set(ref.conversationId, next);
  }
}
