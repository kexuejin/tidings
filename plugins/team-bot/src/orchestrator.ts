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
  type StudioViewMode,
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
import {
  AUTOMATION_PRESETS,
  describeSchedule,
  TeamAutomationStore,
  type AutomationMode,
  type AutomationRule,
  type AutomationScheduleType,
  type AutomationTargetKind,
} from "./automation-store.ts";
import { TeamProjectStore, type ProjectConfig } from "./project-store.ts";
import { TeamPromptStore } from "./prompt-store.ts";
import type { TaskLane, TeamStateStore } from "./state-store.ts";
import {
  AVATAR_ANIMALS,
  AVATAR_COLORS,
  decodeAvatar,
  getTemplatePreview,
  GUIDE_BOT_ID,
  MAX_AVATAR_BYTES,
  normalizeAvatar,
  ROLE_TEMPLATES,
  sanitizeRoleId,
  STARTER_TEAM_BRIEFS,
  TEAM_TEMPLATES,
  TEMPLATE_CATEGORIES,
  TeamRosterStore,
  type PendingProposal,
  type RoleProfile,
  type TeamProfile,
  type TemplateCategory,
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

export interface HostGroupSummary {
  groupId: string;
  name: string;
  seatedBotIds: string[];
}

export interface UiActionPayload {
  surfaceId?: string;
  actionId?: string;
  dataModel?: Record<string, unknown>;
}

export interface BotSender {
  send(message: BotOutboundMessage): Promise<void>;
  syncBots?(bots: BotSyncSpec[]): Promise<void>;
  listGroups?(): Promise<HostGroupSummary[]>;
  seatBotsInGroup?(groupId: string, botIds: string[], action?: "add" | "remove"): Promise<{ ok: boolean; count: number }>;
  createGroupWithBots?(name: string, description: string, botIds: string[]): Promise<HostGroupSummary | null>;
}

interface SupervisorLedgerEntry {
  step: number;
  roleId: string;
  displayName: string;
  taskBrief: string;
  status: "done" | "waiting_human" | "failed" | "cancelled";
  verdict?: "PASS" | "REJECT" | null;
  issues?: string[];
  summary: string;
  branch?: string | null;
  worktreePath?: string | null;
  externalRef?: string | null;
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
  private readonly automationStore: TeamAutomationStore;
  private readonly runningAutomationIds = new Set<string>();
  private automationTimer: ReturnType<typeof setInterval> | null = null;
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
  private hostGroupsCache: HostGroupSummary[] = [];
  private lastCatalogRefreshAt = 0;
  private lastUiNotice = "";
  private boardTeamFilter = "";
  private boardProjectFilter = "";
  private studioView: StudioViewMode = "home";
  private createKind: "role" | "team" = "role";
  private templateCategory: "all" | TemplateCategory = "all";
  private templateSearch = "";
  private selectedTemplateId: string = TEAM_TEMPLATES[0].templateId;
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
    automationsFilePath?: string;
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
    this.automationStore = new TeamAutomationStore(params.automationsFilePath);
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

  getAutomationStore(): TeamAutomationStore {
    return this.automationStore;
  }

  startAutomationScheduler(pollIntervalMs = 15_000): void {
    if (this.automationTimer) return;
    this.automationTimer = setInterval(() => {
      void this.tickAutomations().catch((err) => {
        console.error("[team-bot] automation tick failed:", err);
      });
    }, Math.max(2_000, pollIntervalMs));
    this.automationTimer.unref?.();
  }

  stopAutomationScheduler(): void {
    if (this.automationTimer) {
      clearInterval(this.automationTimer);
      this.automationTimer = null;
    }
  }

  async tickAutomations(now: number = Date.now()): Promise<number> {
    const due = this.automationStore.listDueRules(now);
    let started = 0;
    for (const rule of due) {
      if (this.runningAutomationIds.has(rule.id)) continue;
      started += 1;
      void this.runAutomationNow(rule.id, "schedule").catch((err) => {
        console.error(`[team-bot] scheduled automation ${rule.id} failed:`, err);
      });
    }
    return started;
  }

  async runAutomationNow(
    ruleId: string,
    trigger: "manual" | "schedule" = "manual",
  ): Promise<{ ok: boolean; notice: string }> {
    const rule = this.automationStore.getRule(ruleId);
    if (!rule) return { ok: false, notice: "未找到该自动化任务" };
    if (this.runningAutomationIds.has(ruleId)) {
      return { ok: false, notice: `自动化「${rule.name}」正在执行中，请稍候` };
    }

    const team = rule.targetKind === "team" ? this.rosterStore.getTeam(rule.targetId) : undefined;
    const targetRoleId = team ? team.leaderRoleId : rule.targetId;
    const leaderRole = this.rosterStore.getRole(targetRoleId);
    if (!leaderRole) {
      const msg = `未找到目标智能体（${rule.targetId}），请先在「智能体与团队」创建或更新任务绑定`;
      this.automationStore.markRunFinished(ruleId, "error", msg);
      return { ok: false, notice: msg };
    }

    const rawConv = rule.conversationId.trim();
    let conversationId = rawConv
      ? rawConv.includes(":")
        ? rawConv
        : `group:${rawConv}`
      : "";
    if (!conversationId) {
      const seatedGroup = this.hostGroupsCache.find((g) =>
        (g.seatedBotIds ?? []).some((id) => id.toLowerCase() === leaderRole.roleId.toLowerCase()),
      );
      if (seatedGroup) {
        conversationId = `group:${seatedGroup.groupId}`;
      } else if (this.hostGroupsCache[0]) {
        conversationId = `group:${this.hostGroupsCache[0].groupId}`;
      } else {
        conversationId = `auto:${rule.id}`;
      }
    }

    const boundProject = rule.projectId
      ? this.projectStore.listProjects().find((p) => p.projectId === rule.projectId)
      : undefined;
    if (boundProject?.path) {
      this.store.setProjectPath(conversationId, boundProject.path);
    }

    const modeDirective =
      rule.mode === "analyze"
        ? "执行模式：只读分析与群聊汇报（禁止修改生产代码、禁止提交或合并，请输出结构化分析结论与建议）。"
        : "执行模式：Worktree 隔离开发修复（先复现定位根因，在独立 Worktree 做最小修复并跑通测试与内部审查，最终产出 Diff 审批卡待人工确认合并，禁止直接 push 或直接改动主分支）。";
    const projectLine = boundProject
      ? `目标代码仓库：${boundProject.name}（${boundProject.path}，基线 ${boundProject.baseBranch || "main"}）`
      : "目标代码仓库：使用当前默认绑定工作区或对话上下文";
    const triggerLabel = trigger === "manual" ? "手动立即触发" : "定时自动触发";
    const fullPrompt = [
      `[自动化任务：${rule.name}｜${triggerLabel}]`,
      projectLine,
      modeDirective,
      "",
      rule.prompt,
    ].join("\n");

    this.runningAutomationIds.add(ruleId);
    this.automationStore.markRunStarted(ruleId);
    const now = Date.now();
    const syntheticId = `auto-${rule.id}-${now}`;
    try {
      if (conversationId.startsWith("group:")) {
        await this.emit(
          leaderRole.roleId,
          conversationId,
          `⏰ **${rule.name}**（${triggerLabel}）已启动，正在由 **${leaderRole.displayName}**${team ? `（团队「${team.name}」）` : ""} 开始处理…`,
          undefined,
          `${syntheticId}:start`,
        ).catch(() => {});
      }
      await this.handleEvent({
        schemaVersion: 1,
        eventId: syntheticId,
        type: "message",
        botId: leaderRole.roleId,
        conversationId,
        messageId: syntheticId,
        senderId: "automation",
        text: fullPrompt,
        ts: now,
      });
      const summary = `${triggerLabel}完成（${leaderRole.displayName} → ${conversationId.startsWith("group:") ? "已推送至群聊" : "已记录到看板"}）`;
      this.automationStore.markRunFinished(ruleId, "ok", summary);
      return { ok: true, notice: `自动化「${rule.name}」执行完成` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.automationStore.markRunFinished(ruleId, "error", `执行失败：${msg}`);
      return { ok: false, notice: `自动化「${rule.name}」执行失败：${msg}` };
    } finally {
      this.runningAutomationIds.delete(ruleId);
    }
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
    if (this.sender.listGroups) {
      try {
        this.hostGroupsCache = await this.sender.listGroups();
      } catch {
        // Preserve group cache
      }
    }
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

  private decodeUnifiedModelKey(raw: string): { runner: string; provider?: string; model?: string } {
    const clean = raw.trim();
    if (!clean) return { runner: "", provider: undefined, model: undefined };
    const parts = clean.split("::");
    if (parts.length >= 3) {
      return {
        runner: parts[0].trim(),
        provider: parts[1].trim() || undefined,
        model: parts.slice(2).join("::").trim() || undefined,
      };
    }
    if (parts.length === 2) {
      return {
        runner: parts[0].trim(),
        provider: undefined,
        model: parts[1].trim() || undefined,
      };
    }
    return { runner: clean, provider: undefined, model: undefined };
  }

  getUiSurface(pageId: string): unknown[] {
    if (pageId === "projects") {
      return buildProjectsPageSurface({
        projects: this.projectStore.listProjects(),
        notice: this.lastUiNotice,
      });
    }
    if (pageId === "studio" || pageId === "prompts" || pageId === "settings") {
      const effectiveView: StudioViewMode =
        pageId === "settings" || pageId === "prompts" ? "edit_role" : this.studioView;
      return buildStudioPageSurface({
        guide: this.rosterStore.getGuideRole(),
        roles: this.rosterStore.listCustomRoles(),
        teams: this.rosterStore.listTeams(),
        groups: this.hostGroupsCache,
        pendingProposals: this.rosterStore.listPendingProposals(),
        studioView: effectiveView,
        createKind: this.createKind,
        templateCategory: this.templateCategory,
        templateSearch: this.templateSearch,
        selectedTemplateId: this.selectedTemplateId,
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
      studioView: this.studioView,
      createKind: this.createKind,
      templateCategory: this.templateCategory,
      templateSearch: this.templateSearch,
      selectedTemplateId: this.selectedTemplateId,
      agentCatalog: this.getUnifiedAgentCatalog(),
      globalDefaultLabel: this.getEffectiveDefaultSummary(),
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
        kind: "team",
        category: t.category,
        name: t.name,
        tagline: t.tagline,
        avatar: t.avatar,
        roleCount: 1 + t.team.members.length,
        preview: getTemplatePreview(t),
      })),
      roleTemplates: ROLE_TEMPLATES.map((t) => ({
        templateId: t.templateId,
        kind: "role",
        category: t.category,
        name: t.name,
        tagline: t.tagline,
        avatar: t.avatar,
        roleId: t.role.roleId,
        preview: getTemplatePreview(t),
      })),
      templateCategories: TEMPLATE_CATEGORIES,
      starterBriefs: STARTER_TEAM_BRIEFS,
      teams: this.rosterStore.listTeams(),
      groups: this.hostGroupsCache,
      pendingProposals: this.rosterStore.listPendingProposals(),
      projects: this.projectStore.listProjects(),
      automations: this.automationStore.listRules().map((r) => ({
        ...r,
        scheduleLabel: describeSchedule(r),
        running: this.runningAutomationIds.has(r.id),
      })),
      automationPresets: AUTOMATION_PRESETS,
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
          reviewGate: Boolean(r.reviewGate),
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

    // --- Single-Focus View Navigation & Instant Create / Template Library ---
    if (actionId === "open_studio_home") {
      this.studioView = "home";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_create_role") {
      this.studioView = "create";
      this.createKind = "role";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_create_team") {
      this.studioView = "create";
      this.createKind = "team";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "open_templates") {
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId.startsWith("open_edit_role:")) {
      this.studioSelectedRoleId = actionId.slice("open_edit_role:".length).trim() || GUIDE_BOT_ID;
      this.studioView = "edit_role";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface("studio") };
    }
    if (actionId.startsWith("open_edit_team:")) {
      this.studioSelectedTeamId = actionId.slice("open_edit_team:".length).trim();
      this.studioView = "edit_team";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface("studio") };
    }
    if (actionId.startsWith("set_template_category:")) {
      const cat = actionId.slice("set_template_category:".length).trim() as "all" | TemplateCategory;
      this.templateCategory = TEMPLATE_CATEGORIES.some((c) => c.id === cat) ? cat : "all";
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId === "search_templates") {
      this.templateSearch = String(data.tplSearch ?? "").trim();
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }
    if (actionId.startsWith("select_template:")) {
      this.selectedTemplateId = actionId.slice("select_template:".length).trim();
      this.studioView = "templates";
      this.lastUiNotice = "";
      return { ok: true, notice: "", a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId === "quick_create_instant") {
      const kind = data.createKind === "team" ? "team" : data.createKind === "role" ? "role" : this.createKind;
      const customName = String(data.quickName ?? "").trim();
      const brief = String(data.quickBrief ?? "").trim();
      if (!customName && !brief) {
        this.lastUiNotice = "请先填写名称或用一句话描述它负责做什么";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const chosenAvatar = normalizeAvatar(data.quickAvatar, kind === "team" ? 6 : 24);
      const customImgPath = typeof data.quickAvatarImage === "string" ? data.quickAvatarImage.trim() : "";
      const customImgDataUrl = typeof data.quickAvatarDataUrl === "string" ? data.quickAvatarDataUrl.trim() : "";
      const applyUploadedAvatar = async (roleId: string) => {
        if (customImgDataUrl.startsWith("data:image/")) {
          const comma = customImgDataUrl.indexOf(",");
          if (comma > 0) {
            try {
              const bytes = Buffer.from(customImgDataUrl.slice(comma + 1), "base64");
              if (bytes.length > 0 && bytes.length <= MAX_AVATAR_BYTES) {
                await this.uploadRoleAvatarBytes(roleId, bytes);
                return;
              }
            } catch {
              // Keep cartoon avatar on invalid upload
            }
          }
        }
        if (customImgPath) {
          try {
            this.rosterStore.saveRoleAvatarFromPath(roleId, customImgPath);
          } catch {
            // Keep cartoon avatar on invalid image path
          }
        }
      };
      const chosenModel = this.decodeUnifiedModelKey(String(data.quickModelKey ?? ""));
      const extraPrompt = String(data.quickPrompt ?? "").trim();
      const existingIds = new Set(this.rosterStore.listAllRoles(true).map((r) => r.roleId));

      if (kind === "team") {
        const draft = buildHeuristicTeamDraft(brief || customName, existingIds);
        if (customName) draft.name = customName;
        draft.avatar = chosenAvatar;
        draft.leader.avatar = chosenAvatar;
        if (extraPrompt) {
          draft.leader.basePrompt = `${draft.leader.basePrompt}\n\n${extraPrompt}`.trim();
        }
        const applied = this.rosterStore.applyTeamDraft(draft);
        if (chosenModel.runner || chosenModel.provider || chosenModel.model) {
          for (const createdRole of applied.createdRoles) {
            this.rosterStore.upsertRole({
              roleId: createdRole.roleId,
              runner: chosenModel.runner,
              provider: chosenModel.provider,
              model: chosenModel.model,
            });
          }
        }
        await applyUploadedAvatar(applied.team.leaderRoleId);
        this.studioSelectedTeamId = applied.team.teamId;
        this.studioSelectedRoleId = applied.team.leaderRoleId;
        this.studioView = "home";
        await this.syncBotsToHost();

        let groupNote = "";
        if (data.quickAutoGroup !== false && this.sender.createGroupWithBots) {
          try {
            const botIds = [applied.team.leaderRoleId, ...applied.team.memberRoleIds];
            const grp = await this.sender.createGroupWithBots(
              applied.team.name,
              applied.team.description || `由 @${applied.team.leaderRoleId} 闭环自治管理的专属群`,
              botIds,
            );
            if (grp) {
              await this.refreshRunnerCatalog(true);
              groupNote = `，并已建好专属群「${grp.name}」`;
            }
          } catch {
            // Non-fatal
          }
        }
        const mentions = applied.createdRoles.map((r) => `@${r.roleId}`).join(" / ");
        this.lastUiNotice = `团队「${applied.team.name}」已上线（${mentions}）${groupNote}`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }

      const targetTeamId = typeof data.quickTargetTeamId === "string" && data.quickTargetTeamId.trim() ? data.quickTargetTeamId.trim() : null;
      const draft = buildHeuristicRoleDraft(brief || customName, existingIds, targetTeamId);
      const forcedRoleId = sanitizeRoleId(String(data.quickRoleId ?? ""));
      const finalRoleId = forcedRoleId && !existingIds.has(forcedRoleId) ? forcedRoleId : draft.roleId;
      const saved = this.rosterStore.upsertRole({
        roleId: finalRoleId,
        displayName: customName || draft.displayName,
        title: draft.title,
        description: brief || draft.description,
        avatar: chosenAvatar,
        isolation:
          data.quickIsolation === "worktree" || data.quickWorktree === true
            ? "worktree"
            : data.quickIsolation === "shared"
              ? "shared"
              : draft.isolation,
        reviewGate:
          typeof data.quickReviewGate === "boolean" ? data.quickReviewGate : Boolean(draft.reviewGate),
        runner: chosenModel.runner,
        provider: chosenModel.provider,
        model: chosenModel.model,
        basePrompt: extraPrompt || draft.basePrompt,
        enabledSkills: draft.enabledSkills,
      });
      await applyUploadedAvatar(saved.roleId);
      if (targetTeamId) {
        const targetTeam = this.rosterStore.getTeam(targetTeamId);
        if (targetTeam && targetTeam.leaderRoleId !== saved.roleId && !targetTeam.memberRoleIds.includes(saved.roleId)) {
          this.rosterStore.upsertTeam({
            ...targetTeam,
            memberRoleIds: [...targetTeam.memberRoleIds, saved.roleId],
            pipelineOrder: [...targetTeam.pipelineOrder, saved.roleId],
          });
        }
      }
      this.studioSelectedRoleId = saved.roleId;
      this.studioView = "home";
      await this.syncBotsToHost();
      this.lastUiNotice = `已创建并上线 @${saved.roleId}（${saved.displayName}），现在可以在任意聊天中 @ 它`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("apply_role_template:")) {
      const tplId = actionId.slice("apply_role_template:".length).trim();
      try {
        const created = this.rosterStore.applyRoleTemplate(tplId);
        this.studioSelectedRoleId = created.roleId;
        this.studioView = "home";
        await this.syncBotsToHost();
        this.lastUiNotice = `已启用角色 @${created.roleId}（${created.displayName}），现在可以在聊天中直接 @ 它`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    // --- Templates & Zero-role onboarding ---
    if (actionId.startsWith("apply_template:")) {
      const tplId = actionId.slice("apply_template:".length).trim();
      try {
        const applied = this.rosterStore.applyTemplate(tplId);
        this.studioSelectedTeamId = applied.team.teamId;
        this.studioSelectedRoleId = applied.team.leaderRoleId;
        this.studioView = "home";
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
    if (actionId.startsWith("ai_starter_team:")) {
      const presetId = actionId.slice("ai_starter_team:".length).trim();
      const preset = STARTER_TEAM_BRIEFS.find((p) => p.id === presetId);
      if (!preset) {
        this.lastUiNotice = `未知示例模板：${presetId}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const proposal = await this.aiGenerateTeamDraft(preset.brief);
      this.lastUiNotice = `已根据「${preset.label}」生成草案：${proposal.summary}，请点击「确认组建团队并上线」生效`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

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
      if (typeof data.roleUnifiedModel === "string") {
        const decoded = this.decodeUnifiedModelKey(data.roleUnifiedModel);
        nextRunner = decoded.runner;
        nextProvider = decoded.provider;
        nextModel = decoded.model;
      } else if (typeof data.roleAgentKey === "string") {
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
          reviewGate: typeof data.roleReviewGate === "boolean" ? data.roleReviewGate : existing.reviewGate,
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
        this.studioView = "home";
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
        this.studioView = "home";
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
      const parsedSteps = Number(data.editTeamMaxSteps);
      try {
        const updated = this.rosterStore.upsertTeam({
          teamId,
          name: String(data.editTeamName ?? existing.name).trim() || existing.name,
          description: String(data.editTeamDesc ?? existing.description).trim(),
          avatar: existing.avatar,
          leaderRoleId: sanitizeRoleId(String(data.editTeamLeaderId ?? existing.leaderRoleId)) || existing.leaderRoleId,
          memberRoleIds: members,
          workflowMode: data.editTeamWorkflow === "pipeline" ? "pipeline" : existing.workflowMode,
          maxSteps: Number.isFinite(parsedSteps) && parsedSteps >= 2 ? parsedSteps : existing.maxSteps,
        });
        await this.syncBotsToHost();
        this.lastUiNotice = `已更新团队「${updated.name}」（自治上限 ${updated.maxSteps} 步）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface("studio") };
      }
    }

    if (actionId.startsWith("create_team_group:")) {
      const teamId = actionId.slice("create_team_group:".length).trim();
      const team = this.rosterStore.getTeam(teamId);
      if (!team) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!this.sender.createGroupWithBots) {
        this.lastUiNotice = "当前宿主未启用一键建群桥接";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      try {
        await this.syncBotsToHost();
        const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
        const created = await this.sender.createGroupWithBots(
          team.name,
          team.description || `由 @${team.leaderRoleId} 统筹协作的团队专属群`,
          botIds,
        );
        if (!created) {
          this.lastUiNotice = "创建团队专属群失败";
          return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
        }
        await this.refreshRunnerCatalog(true);
        this.lastUiNotice = `已创建专属群「${created.name}」，并拉入整队 ${botIds.map((id) => `@${id}`).join(" / ")}！请到左侧「会话」中直接开聊。`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = `建群失败：${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("seat_team_in_group:")) {
      const teamId = actionId.slice("seat_team_in_group:".length).trim();
      const team = this.rosterStore.getTeam(teamId);
      const groupId = String(data.editTeamTargetGroupId ?? data.targetGroupId ?? "").trim();
      if (!team) {
        this.lastUiNotice = "未找到该团队";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!groupId) {
        this.lastUiNotice = "请先选择一个目标群聊";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (!this.sender.seatBotsInGroup) {
        this.lastUiNotice = "当前宿主未启用一键入群桥接";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      try {
        await this.syncBotsToHost();
        const botIds = Array.from(new Set([team.leaderRoleId, ...team.memberRoleIds]));
        await this.sender.seatBotsInGroup(groupId, botIds, "add");
        await this.refreshRunnerCatalog(true);
        const grpName = this.hostGroupsCache.find((g) => g.groupId === groupId)?.name ?? groupId;
        this.lastUiNotice = `已将「${team.name}」整队（${botIds.map((id) => `@${id}`).join(" / ")}）拉入群聊「${grpName}」`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = `拉群失败：${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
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

    if (actionId === "save_automation") {
      try {
        const saved = this.automationStore.upsertRule({
          id: typeof data.id === "string" && data.id.trim() ? data.id.trim() : undefined,
          name: String(data.name ?? ""),
          enabled: data.enabled !== false,
          scheduleType: String(data.scheduleType ?? "interval") as AutomationScheduleType,
          intervalMinutes: Number(data.intervalMinutes ?? 60),
          timeOfDay: String(data.timeOfDay ?? "09:30"),
          cron: String(data.cron ?? "0 9 * * 1-5"),
          targetKind: data.targetKind === "role" ? "role" : "team",
          targetId: String(data.targetId ?? ""),
          projectId: String(data.projectId ?? ""),
          conversationId: String(data.conversationId ?? ""),
          mode: data.mode === "analyze" ? "analyze" : "implement",
          prompt: String(data.prompt ?? ""),
        });
        this.lastUiNotice = `已保存自动化任务「${saved.name}」（${describeSchedule(saved)}）`;
        return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
    }

    if (actionId.startsWith("apply_automation_preset:")) {
      const presetId = actionId.slice("apply_automation_preset:".length).trim();
      const preset = AUTOMATION_PRESETS.find((p) => p.presetId === presetId);
      if (!preset) {
        this.lastUiNotice = `未找到自动化预设：${presetId}`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const teams = this.rosterStore.listTeams();
      const roles = this.rosterStore.listCustomRoles();
      const matchedTeam =
        teams.find((t) => preset.preferredTeamIds.includes(t.teamId)) ?? teams[0];
      const matchedRole =
        roles.find((r) => preset.preferredRoleIds.includes(r.roleId)) ??
        roles[0] ??
        this.rosterStore.getRole(GUIDE_BOT_ID);
      const targetKind: AutomationTargetKind = matchedTeam ? "team" : "role";
      const targetId = matchedTeam ? matchedTeam.teamId : matchedRole?.roleId ?? GUIDE_BOT_ID;
      const defaultProject = this.projectStore.listProjects()[0];
      const defaultGroup = this.hostGroupsCache[0];
      const created = this.automationStore.upsertRule({
        name: preset.name,
        enabled: true,
        scheduleType: preset.scheduleType,
        intervalMinutes: preset.intervalMinutes,
        timeOfDay: preset.timeOfDay,
        cron: preset.cron,
        targetKind,
        targetId,
        projectId: defaultProject?.projectId ?? "",
        conversationId: defaultGroup ? `group:${defaultGroup.groupId}` : "",
        mode: preset.mode,
        prompt: preset.prompt,
      });
      this.lastUiNotice = `已创建自动化「${created.name}」（${describeSchedule(created)}），可直接点「立即运行」试跑`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("toggle_automation:")) {
      const id = actionId.slice("toggle_automation:".length).trim();
      const cur = this.automationStore.getRule(id);
      if (!cur) {
        this.lastUiNotice = "未找到该自动化任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      const next = this.automationStore.setEnabled(id, !cur.enabled);
      this.lastUiNotice = next?.enabled
        ? `已启用「${cur.name}」（${describeSchedule(cur)}）`
        : `已暂停「${cur.name}」`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("run_automation_now:")) {
      const id = actionId.slice("run_automation_now:".length).trim();
      const rule = this.automationStore.getRule(id);
      if (!rule) {
        this.lastUiNotice = "未找到该自动化任务";
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      if (this.runningAutomationIds.has(id)) {
        this.lastUiNotice = `「${rule.name}」已在执行中`;
        return { ok: false, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
      }
      // Run asynchronously so the UI immediately shows "执行中" and does not block HTTP timeout.
      void this.runAutomationNow(id, "manual").catch((err) => {
        console.error(`[team-bot] manual automation ${id} failed:`, err);
      });
      this.lastUiNotice = `已触发「${rule.name}」，团队正在后台分析处理（进度将推送到群聊与看板）`;
      return { ok: true, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
    }

    if (actionId.startsWith("delete_automation:")) {
      const id = actionId.slice("delete_automation:".length).trim();
      const ok = this.automationStore.deleteRule(id);
      this.lastUiNotice = ok ? "已删除自动化任务" : "未找到该自动化任务";
      return { ok, notice: this.lastUiNotice, a2ui: this.getUiSurface(surfacePage) };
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
        let autoSeatedNote = "";
        if (event.conversationId.startsWith("group:") && this.sender.seatBotsInGroup) {
          try {
            const newIds = confirmed.createdRoles.map((r) => r.roleId);
            await this.sender.seatBotsInGroup(event.conversationId, newIds, "add");
            autoSeatedNote = "已自动拉入当前群聊，";
          } catch {
            // Non-fatal: bots are still synced globally.
          }
        }
        const mentions = confirmed.createdRoles
          .map((r) => `${decodeAvatar(r.avatar).emoji} \`@${r.roleId}\`（${r.displayName}）`)
          .join("、");
        const note = confirmed.team
          ? `团队「${confirmed.team.name}」已正式上线！成员：${mentions}。${autoSeatedNote}现在可直接在聊天中 @ 它们协作。`
          : `新角色已上线：${mentions}。${autoSeatedNote}现在可直接在聊天中 @ 它协作。`;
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

  private buildSupervisorProtocolBlock(params: {
    leader: RoleProfile;
    team: TeamProfile | null;
    members: RoleProfile[];
    step: number;
    maxSteps: number;
    reworkCount: number;
    maxRework: number;
  }): string {
    const { leader, team, members, step, maxSteps, reworkCount, maxRework } = params;
    if (leader.isBuiltinGuide && !team) {
      return [
        "=== RUNTIME SUPERVISOR PROTOCOL (Guide Mode) ===",
        "You are running inside Tenon's structured runtime. Return ONLY valid JSON matching the schema.",
        "- Use `propose_team` or `propose_role` when the user wants to create a team/role (human confirms card before activation).",
        "- Use `direct_reply` for greetings, questions, or guidance.",
      ].join("\n");
    }
    return [
      "=== RUNTIME AUTONOMOUS SUPERVISOR PROTOCOL ===",
      `You are the closed-loop Supervisor for team "${team?.name ?? leader.displayName}" (step ${step}/${maxSteps}, internal rework ${reworkCount}/${maxRework}).`,
      "Your persona defines your domain style; this runtime protocol governs autonomous execution:",
      "1. L1 FULL AUTONOMY (NEVER ask the user): researching, reading code, planning, coding in worktree, running tests, independent code review, and dispatching internal rework when a reviewer returns REJECT.",
      "2. L2 ASSUME & PROCEED (inform via `assumption`, NEVER block): if minor details are unspecified, pick the safest reasonable default and continue immediately.",
      "3. L3 HARD HUMAN GATES ONLY: call `ask_user` ONLY when missing external secrets/credentials or facing a mutually exclusive business decision that cannot be inferred from repo/context. Do NOT ask permission to merge Git branches — the runtime automatically presents the Diff & Merge approval card once you call `finish`.",
      "4. CLOSED-LOOP ACTIONS:",
      "   - `delegate`: assign ONE crisp, context-isolated `task_prompt` to `target_role`. Their structured output will return to YOU in the next step so you can inspect, dispatch the next specialist (e.g. reviewer), request rework, or synthesize.",
      "   - `parallel_delegate`: run 2~4 independent subtasks simultaneously via `parallel_tasks: [{ role, task_prompt }]`; all outputs return to YOU for synthesis or next step.",
      "   - `finish`: once the Step Ledger satisfies the user's goal, synthesize all deliverables clearly in `reply`.",
      "   - `direct_reply`: answer directly on step 1 when no team member is needed.",
      "   - `pipeline`: optional shortcut for a fixed multi-stage sequence (`pipeline_roles`).",
      "   - `propose_role` / `propose_team`: only when the user asks to add a new role or create a new team.",
      `Available team members: ${members.map((m) => `@${m.roleId}`).join(", ") || "(none)"}`,
    ].join("\n");
  }

  private buildIsolatedWorkerPrompt(params: {
    worker: RoleProfile;
    taskBrief: string;
    originalGoal: string;
    target: ResolvedProjectTarget;
    ledger: SupervisorLedgerEntry[];
    lastWorktreePath: string | null;
    lastBranch: string | null;
  }): string {
    const { worker, taskBrief, originalGoal, target, ledger, lastWorktreePath, lastBranch } = params;
    const recentArtifacts = ledger.slice(-4).map((e) => {
      const tag = e.verdict ? `[${e.verdict}]` : `[${e.status}]`;
      const branchNote = e.branch ? ` branch=${e.branch}` : "";
      const issuesNote = e.issues && e.issues.length > 0 ? ` issues=${e.issues.join("; ")}` : "";
      return `- Step ${e.step} @${e.roleId}(${e.displayName}) ${tag}${branchNote}: ${e.summary.slice(0, 320)}${issuesNote}`;
    });
    const sections = [
      `Original user goal:\n${originalGoal}`,
      `Assigned task from your Team Leader:\n${taskBrief}`,
      recentArtifacts.length > 0 ? `Prior completed team deliverables (context-isolated):\n${recentArtifacts.join("\n")}` : "",
      lastWorktreePath
        ? `Active worktree path: ${lastWorktreePath}${lastBranch ? ` (branch: ${lastBranch})` : ""}`
        : target.path
          ? `Target project path: ${target.path} (baseBranch: ${target.baseBranch})`
          : "",
      worker.reviewGate
        ? "Review gate mode: inspect actual deliverables/changes read-only and return structured PASS/REJECT verdict with concrete issues."
        : "Worker autonomy rule: execute directly using reasonable engineering defaults. Do NOT ask the end user follow-up questions; if genuinely blocked by missing credentials or contradicting constraints, state `BLOCKED: <reason>` clearly for your Leader.",
    ].filter(Boolean);
    return this.composeRolePrompt(worker, sections.join("\n\n"), target);
  }

  private async executeAndRecordWorker(params: {
    event: BotInboundEvent;
    worker: RoleProfile;
    step: number;
    keySuffix: string;
    taskBrief: string;
    originalGoal: string;
    target: ResolvedProjectTarget;
    runId: string;
    ledger: SupervisorLedgerEntry[];
    lastWorktreePath: string | null;
    lastBranch: string | null;
  }): Promise<SupervisorLedgerEntry> {
    const { event, worker, step, keySuffix, taskBrief, originalGoal, target, runId, ledger, lastWorktreePath, lastBranch } = params;
    const prompt = this.buildIsolatedWorkerPrompt({
      worker,
      taskBrief,
      originalGoal,
      target,
      ledger,
      lastWorktreePath,
      lastBranch,
    });
    const outcome = await this.executeRoleTurn({
      conversationId: event.conversationId,
      role: worker,
      project: target,
      runId,
      prompt,
      ...(worker.reviewGate ? { outputSchema: this.reviewSchema } : {}),
    });

    if (this.cancelledConversations.has(event.conversationId) || outcome.status === "cancelled") {
      return {
        step,
        roleId: worker.roleId,
        displayName: worker.displayName,
        taskBrief,
        status: "cancelled",
        summary: "已中断",
      };
    }

    if (worker.reviewGate && outcome.status === "done") {
      const verdictObj =
        outcome.structuredOutput && typeof outcome.structuredOutput === "object"
          ? (outcome.structuredOutput as Record<string, unknown>)
          : null;
      const verdict: "PASS" | "REJECT" = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
      const summary =
        typeof verdictObj?.summary === "string" && verdictObj.summary.trim()
          ? verdictObj.summary.trim()
          : outcome.text;
      const issues = Array.isArray(verdictObj?.issues)
        ? verdictObj.issues.filter((i): i is string => typeof i === "string")
        : [];
      await this.emit(
        worker.roleId,
        event.conversationId,
        [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
        event.messageId,
        `${event.eventId}:${keySuffix}`,
      );
      return {
        step,
        roleId: worker.roleId,
        displayName: worker.displayName,
        taskBrief,
        status: "done",
        verdict,
        issues,
        summary,
        branch: outcome.branch,
        worktreePath: outcome.worktreePath,
        externalRef: outcome.externalRef,
      };
    }

    await this.reportOutcome(worker.roleId, event.conversationId, event.messageId, `${event.eventId}:${keySuffix}`, outcome, target);
    return {
      step,
      roleId: worker.roleId,
      displayName: worker.displayName,
      taskBrief,
      status: outcome.status,
      summary: outcome.error || outcome.question || outcome.text || "（完成，无文本输出）",
      branch: outcome.branch,
      worktreePath: outcome.worktreePath,
      externalRef: outcome.externalRef,
    };
  }

  private async finalizeSupervisorRun(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    runId: string;
    target: ResolvedProjectTarget;
    ledger: SupervisorLedgerEntry[];
    finalReply: string;
    surfaceId: string;
    surfaceOpened: boolean;
    surfaceRev: number;
    exhaustedBudget?: boolean;
  }): Promise<void> {
    const { event, leader, team, runId, target, ledger, finalReply, surfaceId, surfaceOpened, exhaustedBudget } = params;
    let { surfaceRev } = params;
    const hops = Math.max(1, ledger.length);
    const lastBranch = [...ledger].reverse().find((e) => e.branch)?.branch ?? null;
    const lastWorktreePath = [...ledger].reverse().find((e) => e.worktreePath)?.worktreePath ?? null;
    const lastExternalRef = [...ledger].reverse().find((e) => e.externalRef)?.externalRef ?? null;
    const lastReview = [...ledger].reverse().find((e) => e.verdict != null) ?? null;

    let readyToMerge = false;
    let diffSummary: string | null = null;
    if (target.path && lastBranch && existsSync(target.path) && lastReview?.verdict !== "REJECT") {
      diffSummary = computeGitDiffSummary(target.path, target.baseBranch, lastBranch);
      if (diffSummary !== null || lastReview?.verdict === "PASS") {
        readyToMerge = true;
      }
    }

    const finalVerdict = readyToMerge
      ? "READY_TO_MERGE"
      : exhaustedBudget
        ? "BUDGET_REACHED"
        : lastReview?.verdict === "PASS"
          ? "PASS"
          : "DONE";

    const closingText = readyToMerge
      ? `${finalReply}\n\n改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
      : exhaustedBudget
        ? `已达自治调度步数上限（${ledger.length} 步），自动收口汇报当前进展：\n${finalReply}`
        : finalReply;

    this.store.updateTaskRun(
      runId,
      {
        roleId: leader.roleId,
        lane: readyToMerge ? "review" : "done",
        verdict: finalVerdict,
        hops,
        worktreePath: lastWorktreePath,
        branch: lastBranch ?? lastWorktreePath,
        externalRef: lastExternalRef,
        diffSummary,
        summary: closingText.slice(0, 220),
        finishedAt: readyToMerge ? null : Date.now(),
      },
      {
        at: Date.now(),
        actor: `@${leader.roleId}`,
        summary: readyToMerge
          ? `闭环完成 · 待人工确认合并到 ${target.baseBranch}`
          : exhaustedBudget
            ? `达到自治步数上限自动收口`
            : `自治闭环完成（${ledger.length} 步）`,
      },
    );

    if (surfaceOpened || readyToMerge) {
      surfaceRev += 1;
      await this.emit(leader.roleId, event.conversationId, closingText, event.messageId, `${event.eventId}:sup-close`, {
        a2ui: buildPipelineProgressA2ui({
          surfaceId,
          phase: readyToMerge ? "等待人工验收合并" : exhaustedBudget ? "已达步数上限自动收口" : "已完成",
          progress: readyToMerge ? 90 : 100,
          tone: readyToMerge ? "warning" : exhaustedBudget ? "warning" : "success",
          summary: closingText.slice(0, 420),
          teamName: team?.name,
          projectName: target.name,
          branch: lastBranch ?? lastWorktreePath,
          diffSummary,
          readyToMergeRunId: readyToMerge ? runId : null,
          baseBranch: target.baseBranch,
        }),
        surfaceUpdate: { surfaceId, rev: surfaceRev },
      });
    } else {
      await this.emit(leader.roleId, event.conversationId, closingText, event.messageId, `${event.eventId}:direct`);
    }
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
    const maxSteps = team?.maxSteps ?? Math.max(6, this.config.maxHops + 2);
    const maxRework = team?.maxRework ?? 2;

    if (!existingRunId) {
      this.store.createTaskRun({
        runId,
        conversationId: event.conversationId,
        title: summarizeTitle(userText),
        prompt: userText,
        roleId: leader.roleId,
        lane: "backlog",
        maxHops: Math.max(this.config.maxHops, maxSteps),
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
            .map(
              (m) =>
                `- @${m.roleId} (${m.displayName} · ${m.title}): ${m.description} [isolation=${m.isolation}${m.reviewGate ? ", reviewGate=true" : ""}]`,
            )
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

    const surfaceId = `pipe-${event.eventId}`;
    let surfaceOpened = false;
    let surfaceRev = 0;
    let target = initialTarget;
    const ledger: SupervisorLedgerEntry[] = [];
    let reworkCount = 0;
    let lastLeaderReply = "";

    for (let step = 1; step <= maxSteps; step += 1) {
      if (this.cancelledConversations.has(event.conversationId)) return;

      const ledgerBlock =
        ledger.length > 0
          ? ledger
              .map((e) => {
                const vTag = e.verdict ? ` verdict=${e.verdict}` : "";
                const bTag = e.branch ? ` branch=${e.branch}` : "";
                const iTag = e.issues && e.issues.length > 0 ? ` issues=[${e.issues.join("; ")}]` : "";
                return `- Step ${e.step} @${e.roleId}(${e.displayName}) status=${e.status}${vTag}${bTag}: ${e.summary.slice(0, 360)}${iTag}`;
              })
              .join("\n")
          : "(none yet — decide the first step)";

      const routingPrompt = [
        this.composeRolePrompt(leader, "", target),
        this.buildSupervisorProtocolBlock({
          leader,
          team,
          members: memberProfiles,
          step,
          maxSteps,
          reworkCount,
          maxRework,
        }),
        team ? `Current Team: "${team.name}" (teamId="${team.teamId}", default pipeline=[${team.pipelineOrder.join(" -> ")}])` : `Mode: Built-in Onboarding Guide (@${GUIDE_BOT_ID})`,
        `Available specialist roles: ${memberProfiles.map((m) => m.roleId).join(", ") || "(none)"}\n${rosterLines}`,
        `Already occupied role IDs (do not reuse when proposing new roles): ${existingAllIds.join(", ")}`,
        `Available projects:\n${projectsListBlock}`,
        step === 1
          ? explicitProject
            ? `Explicitly selected project: id="${explicitProject.id}" name="${explicitProject.name}" path="${explicitProject.path}"`
            : legacyPath
              ? `Conversation fallback project path: ${legacyPath}`
              : `Explicitly selected project: None (infer from message/context; null for non-code tasks)`
          : target.path
            ? `Active project for this run: id="${target.id ?? "ad-hoc"}" name="${target.name}" baseBranch="${target.baseBranch}" path="${target.path}"`
            : `Active project for this run: None (non-code scratch conversation)`,
        step === 1 ? `Recent conversation context:\n${recentContextBlock}` : "",
        `Completed Step Ledger (${ledger.length} entries):\n${ledgerBlock}`,
        `User request:\n${userText}`,
        `IMPORTANT: Return ONLY your next Supervisor decision matching the JSON schema.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const planOutcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: leader,
        project: target.path ? target : this.toProjectTarget(null),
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
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `第 ${step} 步决策中止（${planOutcome.status}）` },
        );
        await this.reportOutcome(leader.roleId, event.conversationId, event.messageId, `${event.eventId}:plan-err-${step}`, planOutcome, target);
        return;
      }

      const plan =
        planOutcome.structuredOutput && typeof planOutcome.structuredOutput === "object"
          ? (planOutcome.structuredOutput as Record<string, unknown>)
          : null;
      const action = typeof plan?.action === "string" ? plan.action : ledger.length > 0 ? "finish" : "direct_reply";
      const leaderReply = typeof plan?.reply === "string" && plan.reply.trim() ? plan.reply.trim() : planOutcome.text;
      const assumption = typeof plan?.assumption === "string" && plan.assumption.trim() ? plan.assumption.trim() : "";
      lastLeaderReply = leaderReply;

      // --- L3 Gate: Chat-native Role / Team Creation Proposals ---
      if (action === "propose_role") {
        const existingIds = new Set(existingAllIds);
        const rawRole = plan?.proposed_role && typeof plan.proposed_role === "object"
          ? (plan.proposed_role as Record<string, unknown>)
          : null;
        const roleDraft = rawRole
          ? normalizeProposedRole(rawRole, existingIds, userText, team?.teamId ?? null)
          : buildHeuristicRoleDraft(userText, existingIds, team?.teamId ?? null);
        const propSurfaceId = `prop-role-${event.eventId}`;
        const av = decodeAvatar(roleDraft.avatar);
        const proposal = this.rosterStore.addProposal({
          kind: "role",
          conversationId: event.conversationId,
          surfaceId: propSurfaceId,
          sourceBotId: leader.roleId,
          summary: `${av.emoji} @${roleDraft.roleId}（${roleDraft.displayName} · ${roleDraft.title}）：${roleDraft.description}`,
          roleDraft,
        });
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "PROPOSAL_PENDING", hops: step, summary: `已生成角色草案 @${roleDraft.roleId}，等待确认上线` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出角色确认卡 @${roleDraft.roleId}` },
        );
        await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-role`, {
          a2ui: buildProposalConfirmationA2ui({ surfaceId: propSurfaceId, proposal }),
          surfaceUpdate: { surfaceId: propSurfaceId, rev: 1 },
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
        const propSurfaceId = `prop-team-${event.eventId}`;
        const rosterSummary = [teamDraft.leader, ...teamDraft.members]
          .map((m) => `${decodeAvatar(m.avatar).emoji}@${m.roleId}(${m.displayName})`)
          .join(" + ");
        const proposal = this.rosterStore.addProposal({
          kind: "team",
          conversationId: event.conversationId,
          surfaceId: propSurfaceId,
          sourceBotId: leader.roleId,
          summary: `团队「${teamDraft.name}」：${rosterSummary}`,
          teamDraft,
        });
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "PROPOSAL_PENDING", hops: step, summary: `已生成团队草案「${teamDraft.name}」，等待确认上线` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `发出团队确认卡「${teamDraft.name}」` },
        );
        await this.emit(leader.roleId, event.conversationId, leaderReply, event.messageId, `${event.eventId}:prop-team`, {
          a2ui: buildProposalConfirmationA2ui({ surfaceId: propSurfaceId, proposal }),
          surfaceUpdate: { surfaceId: propSurfaceId, rev: 1 },
        });
        return;
      }

      // Resolve target project on first step
      if (step === 1) {
        let resolvedProjConfig: ProjectConfig | null = explicitProject ?? null;
        if (!resolvedProjConfig && typeof plan?.project === "string" && plan.project.trim()) {
          resolvedProjConfig = this.projectStore.matchReference(plan.project);
        }
        if (!resolvedProjConfig && plan?.project !== null) {
          resolvedProjConfig = this.projectStore.inferUniqueMentionInText(userText);
        }
        target = this.toProjectTarget(resolvedProjConfig, !resolvedProjConfig && plan?.project !== null ? legacyPath : null);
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
      }

      // --- Terminal Replies (`direct_reply` / `finish`) ---
      if (action === "direct_reply" || action === "finish") {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      // --- L3 Gate: Genuine Blocker Question ---
      if (action === "ask_user") {
        const q = typeof plan?.question === "string" && plan.question.trim() ? plan.question.trim() : leaderReply;
        this.store.updateTaskRun(
          runId,
          { lane: "review", verdict: "WAITING_HUMAN", hops: Math.max(1, ledger.length), summary: `等待确认：${q.slice(0, 180)}` },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: "触发 L3 门禁：等待人工补充确认" },
        );
        await this.emit(leader.roleId, event.conversationId, `需要你确认：\n${q}`, event.messageId, `${event.eventId}:ask-${step}`);
        return;
      }

      const taskPrompt = typeof plan?.task_prompt === "string" && plan.task_prompt.trim() ? plan.task_prompt.trim() : userText;
      const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";

      // --- Shortcut: Explicit Multi-Stage Pipeline (arbitrary length + review-gate rework + auto Diff merge gate) ---
      if (action === "pipeline") {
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
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            target,
            ledger,
            finalReply: leaderReply,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
          return;
        }
        await this.runUnifiedStagePipeline({
          event,
          leader,
          team,
          stages,
          runId,
          target,
          userText,
          taskPrompt,
          leaderReply,
        });
        return;
      }

      // --- Parallel Fan-Out (`parallel_delegate`) ---
      if (action === "parallel_delegate") {
        const rawTasks = Array.isArray(plan?.parallel_tasks) ? plan!.parallel_tasks : [];
        const resolvedTasks: Array<{ worker: RoleProfile; brief: string }> = [];
        const seenRole = new Set<string>();
        for (const item of rawTasks.slice(0, 4)) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const rid = typeof rec.role === "string" ? sanitizeRoleId(rec.role) : "";
          const brief = typeof rec.task_prompt === "string" && rec.task_prompt.trim() ? rec.task_prompt.trim() : taskPrompt;
          const worker =
            memberProfiles.find((m) => m.roleId === rid) ??
            (rid ? this.rosterStore.getRole(rid) : null);
          if (worker && worker.roleId !== leader.roleId && !seenRole.has(worker.roleId)) {
            seenRole.add(worker.roleId);
            resolvedTasks.push({ worker, brief });
          }
        }
        if (resolvedTasks.length === 0) {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            target,
            ledger,
            finalReply: leaderReply,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
          return;
        }

        const parallelLabels = resolvedTasks.map((t) => `@${t.worker.roleId}`).join(" + ");
        const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
        const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
        surfaceRev += 1;
        surfaceOpened = true;
        this.store.updateTaskRun(
          runId,
          {
            roleId: resolvedTasks[0].worker.roleId,
            lane: "developing",
            hops: ledger.length + resolvedTasks.length,
            summary: `第 ${step} 步并行调度：${parallelLabels}…`,
          },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `并行派单 ${parallelLabels}` },
        );
        await this.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 并行调度 ${resolvedTasks.map((t) => `\`@${t.worker.roleId}\``).join(" + ")}…`,
          event.messageId,
          `${event.eventId}:par-${step}`,
          {
            a2ui: buildPipelineProgressA2ui({
              surfaceId,
              phase: `并行执行 ${parallelLabels}`,
              progress: progressPct,
              tone: "primary",
              summary: `${leaderReply}${assumptionNote}`,
              teamName: team?.name,
              projectName: target.name,
              running: true,
            }),
            surfaceUpdate: { surfaceId, rev: surfaceRev },
          },
        );

        const prevWorktree = [...ledger].reverse().find((e) => e.worktreePath)?.worktreePath ?? null;
        const prevBranch = [...ledger].reverse().find((e) => e.branch)?.branch ?? null;
        const outcomes = await Promise.all(
          resolvedTasks.map((item, idx) =>
            this.executeAndRecordWorker({
              event,
              worker: item.worker,
              step,
              keySuffix: `par-${step}-${idx}-${item.worker.roleId}`,
              taskBrief: item.brief,
              originalGoal: userText,
              target,
              runId,
              ledger,
              lastWorktreePath: prevWorktree,
              lastBranch: prevBranch,
            }),
          ),
        );
        if (this.cancelledConversations.has(event.conversationId)) return;
        ledger.push(...outcomes);
        for (const entry of outcomes) {
          if (entry.verdict === "REJECT") reworkCount += 1;
          this.store.updateTaskRun(
            runId,
            {
              worktreePath: entry.worktreePath ?? undefined,
              branch: entry.branch ?? undefined,
              externalRef: entry.externalRef ?? undefined,
              summary: `@${entry.roleId} 完成：${entry.summary.slice(0, 140)}`,
            },
            { at: Date.now(), actor: `@${entry.roleId}`, summary: `并行子任务完成（${entry.verdict ?? entry.status}）` },
          );
        }
        continue;
      }

      // --- Closed-Loop `delegate` (returns to Leader) or Legacy 1-Hop `dispatch` ---
      const requestedRoleId = typeof plan?.target_role === "string" ? sanitizeRoleId(plan.target_role) : "";
      const worker =
        memberProfiles.find((m) => m.roleId === requestedRoleId) ??
        (requestedRoleId ? this.rosterStore.getRole(requestedRoleId) : null) ??
        memberProfiles[0];
      if (!worker || worker.roleId === leader.roleId) {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          target,
          ledger,
          finalReply: leaderReply,
          surfaceId,
          surfaceOpened,
          surfaceRev,
        });
        return;
      }

      const workerEff = this.resolveRoleExecution(worker);
      const progressPct = Math.min(85, Math.round((step / maxSteps) * 80) + 10);
      const assumptionNote = assumption ? `\n（默认假设：${assumption}）` : "";
      const nextLane: TaskLane = worker.reviewGate ? "review" : "developing";
      this.store.updateTaskRun(
        runId,
        {
          roleId: worker.roleId,
          lane: nextLane,
          hops: ledger.length + 1,
          modelLabel: workerEff.displayLabel,
          summary: `第 ${step} 步 · @${worker.roleId}（${worker.displayName}）执行中…`,
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `第 ${step} 步派单给 @${worker.roleId}（${projectEcho}）` },
      );

      if (action === "delegate") {
        surfaceRev += 1;
        surfaceOpened = true;
        await this.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 交由 \`@${worker.roleId}\`（${worker.displayName}）执行…`,
          event.messageId,
          `${event.eventId}:del-${step}`,
          {
            a2ui: buildPipelineProgressA2ui({
              surfaceId,
              phase: `第 ${step} 步 · @${worker.roleId}`,
              progress: progressPct,
              tone: "primary",
              summary: `${leaderReply}${assumptionNote}`,
              teamName: team?.name,
              projectName: target.name,
              branch: [...ledger].reverse().find((e) => e.branch)?.branch ?? null,
              running: true,
            }),
            surfaceUpdate: { surfaceId, rev: surfaceRev },
          },
        );
      } else {
        await this.emit(
          leader.roleId,
          event.conversationId,
          `${leaderReply}${assumptionNote}\n→ ${projectEcho} · 派单给 \`@${worker.roleId}\`（${worker.displayName}）执行中…`,
          event.messageId,
          `${event.eventId}:dispatch-ack-${step}`,
        );
      }

      const prevWorktree = [...ledger].reverse().find((e) => e.worktreePath)?.worktreePath ?? null;
      const prevBranch = [...ledger].reverse().find((e) => e.branch)?.branch ?? null;
      const entry = await this.executeAndRecordWorker({
        event,
        worker,
        step,
        keySuffix: `step-${step}-${worker.roleId}`,
        taskBrief: taskPrompt,
        originalGoal: userText,
        target,
        runId,
        ledger,
        lastWorktreePath: prevWorktree,
        lastBranch: prevBranch,
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      ledger.push(entry);
      if (entry.verdict === "REJECT") reworkCount += 1;
      this.store.updateTaskRun(
        runId,
        {
          worktreePath: entry.worktreePath ?? prevWorktree,
          branch: entry.branch ?? prevBranch,
          externalRef: entry.externalRef ?? undefined,
          summary: `@${worker.roleId}：${entry.summary.slice(0, 180)}`,
        },
        { at: Date.now(), actor: `@${worker.roleId}`, summary: `第 ${step} 步完成（${entry.verdict ?? entry.status}）` },
      );

      // Legacy 1-hop `dispatch` finishes immediately (with auto diff merge check if a branch was modified)
      if (action === "dispatch" && step === 1) {
        if (entry.status === "waiting_human") {
          this.store.updateTaskRun(runId, { lane: "review", verdict: "WAITING_HUMAN", finishedAt: null });
          return;
        }
        if (target.path && entry.branch && existsSync(target.path)) {
          await this.finalizeSupervisorRun({
            event,
            leader,
            team,
            runId,
            target,
            ledger,
            finalReply: `@${worker.roleId} 已完成任务。`,
            surfaceId,
            surfaceOpened,
            surfaceRev,
          });
        } else {
          const verdict = entry.status === "done" ? "DONE" : entry.status.toUpperCase();
          this.store.updateTaskRun(runId, {
            lane: "done",
            verdict,
            finishedAt: Date.now(),
            summary: entry.summary.slice(0, 220),
          });
        }
        return;
      }

      // Rework safety fuse inside closed loop
      if (entry.verdict === "REJECT" && reworkCount > maxRework) {
        await this.finalizeSupervisorRun({
          event,
          leader,
          team,
          runId,
          target,
          ledger,
          finalReply: `内部审查返工已达上限（${maxRework} 轮），最后一次审查意见：${entry.summary}`,
          surfaceId,
          surfaceOpened,
          surfaceRev,
          exhaustedBudget: true,
        });
        return;
      }

      // Loop continues back to Leader to observe `ledger` and autonomously decide the next step!
    }

    // Step budget exhausted: gracefully summarize and surface any diff merge gate.
    const fallbackSummary =
      ledger.length > 0
        ? ledger.map((e) => `- @${e.roleId}：${e.summary.slice(0, 120)}`).join("\n")
        : lastLeaderReply || "任务已结束。";
    await this.finalizeSupervisorRun({
      event,
      leader,
      team,
      runId,
      target,
      ledger,
      finalReply: fallbackSummary,
      surfaceId,
      surfaceOpened,
      surfaceRev,
      exhaustedBudget: true,
    });
  }

  /**
   * Unified arbitrary-length stage pipeline (e.g. coder->reviewer, researcher->coder->reviewer, researcher->designer):
   * - Supports any number of stages (not limited to 2).
   * - Any stage with `reviewGate=true` runs structured PASS/REJECT review and automatically bounces back to its
   *   preceding producing stage on REJECT, bounded by `config.maxHops`.
   * - Whenever ANY stage produces a real Git worktree branch diff on `target.path`, finishes cleanly at `READY_TO_MERGE`.
   */
  private async runUnifiedStagePipeline(params: {
    event: BotInboundEvent;
    leader: RoleProfile;
    team: TeamProfile | null;
    stages: RoleProfile[];
    runId: string;
    target: ResolvedProjectTarget;
    userText: string;
    taskPrompt: string;
    leaderReply: string;
  }): Promise<void> {
    const { event, leader, team, stages, runId, target, userText, taskPrompt, leaderReply } = params;
    const projectEcho = target.name ? `目标项目：\`${target.name}\`` : "无项目（纯对话）";
    const routeChain = stages.map((s) => `\`@${s.roleId}\``).join(" → ");
    const firstEff = this.resolveRoleExecution(stages[0]);
    this.store.updateTaskRun(
      runId,
      {
        roleId: stages[0].roleId,
        lane: "developing",
        hops: 1,
        modelLabel: firstEff.displayLabel,
        summary: `${projectEcho} · 启动流水线：${stages.map((s) => `@${s.roleId}`).join(" → ")}`,
      },
      { at: Date.now(), actor: `@${leader.roleId}`, summary: `启动流水线（${projectEcho}）→ @${stages[0].roleId}` },
    );

    const pipelineSurfaceId = `pipe-${event.eventId}`;
    let pipelineRev = 1;
    await this.emit(
      leader.roleId,
      event.conversationId,
      `${leaderReply}\n→ ${projectEcho} · 启动协作流水线：${routeChain}（上限 ${this.config.maxHops} 棒）`,
      event.messageId,
      `${event.eventId}:pipe-ack`,
      {
        a2ui: buildPipelineProgressA2ui({
          surfaceId: pipelineSurfaceId,
          phase: `执行中 @${stages[0].roleId}`,
          progress: 20,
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
    let stageIdx = 0;
    let carryInput = taskPrompt;
    let lastProducerSummary = "";
    let lastWorktreePath: string | null = null;
    let lastBranch: string | null = null;
    let lastExternalRef: string | null = null;
    let finalVerdict = "DONE";
    let readyToMerge = false;
    let diffSummary: string | null = null;

    while (stageIdx < stages.length && hops < this.config.maxHops) {
      if (this.cancelledConversations.has(event.conversationId)) return;
      const stage = stages[stageIdx];
      hops += 1;
      const eff = this.resolveRoleExecution(stage);
      const isReviewer = Boolean(stage.reviewGate);

      this.store.updateTaskRun(
        runId,
        {
          roleId: stage.roleId,
          lane: isReviewer ? "review" : "developing",
          hops,
          modelLabel: eff.displayLabel,
          summary: `@${stage.roleId}（${stage.displayName}）第 ${hops}/${this.config.maxHops} 棒执行中…`,
        },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: isReviewer ? "接棒进入独立只读审查" : `接棒执行第 ${stageIdx + 1}/${stages.length} 阶段` },
      );

      if (isReviewer) {
        const reviewPrompt = [
          `Original user task:\n${userText}`,
          `Previous stage summary:\n${lastProducerSummary || carryInput}`,
          lastWorktreePath ? `Worktree path to inspect: ${lastWorktreePath}` : target.path ? `Project path: ${target.path}` : `Workspace: None`,
          `Inspect the actual changes and return structured PASS/REJECT verdict.`,
        ].join("\n\n");
        const reviewOutcome = await this.executeRoleTurn({
          conversationId: event.conversationId,
          role: stage,
          project: target,
          runId,
          prompt: this.composeRolePrompt(stage, reviewPrompt, target),
          outputSchema: this.reviewSchema,
        });
        if (this.cancelledConversations.has(event.conversationId)) return;

        lastExternalRef = reviewOutcome.externalRef ?? lastExternalRef;
        if (reviewOutcome.status !== "done") {
          await this.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-rev-err`, reviewOutcome, target);
          finalVerdict = `REVIEW_ERROR (${reviewOutcome.status})`;
          break;
        }

        const verdictObj =
          reviewOutcome.structuredOutput && typeof reviewOutcome.structuredOutput === "object"
            ? (reviewOutcome.structuredOutput as Record<string, unknown>)
            : null;
        const verdict = verdictObj?.verdict === "PASS" ? "PASS" : "REJECT";
        const summary = typeof verdictObj?.summary === "string" && verdictObj.summary.trim() ? verdictObj.summary.trim() : reviewOutcome.text;
        const issues = Array.isArray(verdictObj?.issues) ? verdictObj.issues.filter((i): i is string => typeof i === "string") : [];

        await this.emit(
          stage.roleId,
          event.conversationId,
          [`**审查结论：${verdict}**`, summary, ...(issues.length > 0 ? ["问题清单：", ...issues.map((i) => `- ${i}`)] : [])].join("\n"),
          event.messageId,
          `${event.eventId}:hop-${hops}-rev`,
        );

        if (verdict === "PASS") {
          finalVerdict = "PASS";
          lastProducerSummary = summary;
          carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId} 审查 PASS：\n${summary}`;
          stageIdx += 1;
          continue;
        }

        if (hops >= this.config.maxHops) {
          finalVerdict = "HALTED_MAX_HOPS";
          this.store.updateTaskRun(
            runId,
            {
              lane: "done",
              verdict: "HALTED_MAX_HOPS",
              hops,
              worktreePath: lastWorktreePath,
              branch: lastBranch ?? lastWorktreePath,
              externalRef: lastExternalRef,
              summary: `达 ${this.config.maxHops} 棒上限自动熔断：${summary.slice(0, 160)}`,
              finishedAt: Date.now(),
            },
            { at: Date.now(), actor: `@${stage.roleId}`, summary: "REJECT 并达最大棒数熔断" },
          );
          break;
        }

        // Bounce back to preceding producing stage for rework
        const prevIdx = Math.max(0, stageIdx - 1);
        const prevStage = stages[prevIdx];
        this.store.updateTaskRun(
          runId,
          { roleId: prevStage.roleId, lane: "developing", summary: `@${stage.roleId} 退回返工：${issues[0] || summary.slice(0, 120)}` },
          { at: Date.now(), actor: `@${stage.roleId}`, summary: `REJECT，退回 @${prevStage.roleId} 返工` },
        );
        carryInput = [
          `Reviewer (@${stage.roleId}) rejected the previous change. Please fix all reported issues and re-verify:`,
          ...issues.map((i) => `- ${i}`),
          summary ? `Reviewer summary: ${summary}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        stageIdx = prevIdx;
        continue;
      }

      // Normal producing stage
      const outcome = await this.executeRoleTurn({
        conversationId: event.conversationId,
        role: stage,
        project: target,
        runId,
        prompt: this.composeRolePrompt(stage, carryInput, target),
      });
      if (this.cancelledConversations.has(event.conversationId)) return;

      lastExternalRef = outcome.externalRef ?? lastExternalRef;
      lastWorktreePath = outcome.worktreePath ?? lastWorktreePath;
      lastBranch = outcome.branch ?? lastBranch;
      await this.reportOutcome(stage.roleId, event.conversationId, event.messageId, `${event.eventId}:hop-${hops}-${stage.roleId}`, outcome, target);

      if (outcome.status !== "done") {
        finalVerdict = `STOPPED (${outcome.status})`;
        this.store.updateTaskRun(
          runId,
          {
            lane: outcome.status === "waiting_human" ? "review" : "done",
            verdict: finalVerdict,
            hops,
            worktreePath: lastWorktreePath,
            branch: lastBranch ?? lastWorktreePath,
            externalRef: lastExternalRef,
            summary: (outcome.error || outcome.question || "阶段执行中止").slice(0, 220),
            finishedAt: outcome.status === "waiting_human" ? null : Date.now(),
          },
          { at: Date.now(), actor: `@${stage.roleId}`, summary: `执行中止（${outcome.status}）` },
        );
        break;
      }

      lastProducerSummary = outcome.text;
      this.store.updateTaskRun(
        runId,
        {
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: lastProducerSummary.slice(0, 220),
        },
        { at: Date.now(), actor: `@${stage.roleId}`, summary: `第 ${hops} 棒完成` },
      );
      carryInput = `原始需求：\n${taskPrompt}\n\n上一棒 @${stage.roleId}（${stage.displayName}）的产出：\n${lastProducerSummary}\n\n请基于以上内容完成你这一棒的工作。`;
      stageIdx += 1;

      if (stageIdx < stages.length && hops >= this.config.maxHops) {
        finalVerdict = "HALTED_MAX_HOPS";
        break;
      }
    }

    if (this.cancelledConversations.has(event.conversationId)) return;

    // General Git Diff-to-Merge gate: applies to ANY pipeline length that produced a real branch change!
    if ((finalVerdict === "PASS" || finalVerdict === "DONE") && target.path && lastBranch && existsSync(target.path)) {
      diffSummary = computeGitDiffSummary(target.path, target.baseBranch, lastBranch);
      if (diffSummary !== null || finalVerdict === "PASS") {
        readyToMerge = true;
        this.store.updateTaskRun(
          runId,
          {
            lane: "review",
            verdict: "READY_TO_MERGE",
            hops,
            worktreePath: lastWorktreePath,
            branch: lastBranch,
            externalRef: lastExternalRef,
            diffSummary,
            summary: `协作完成 · 等待人工确认合并到 ${target.baseBranch}。${lastProducerSummary.slice(0, 140)}`,
            finishedAt: null,
          },
          { at: Date.now(), actor: `@${leader.roleId}`, summary: `待人工合并到 ${target.baseBranch}` },
        );
      }
    }

    const existingTask = this.store.getTaskRun(runId);
    if (existingTask && existingTask.lane !== "done" && existingTask.verdict !== "WAITING_HUMAN" && existingTask.verdict !== "READY_TO_MERGE") {
      this.store.updateTaskRun(
        runId,
        {
          lane: "done",
          verdict: finalVerdict,
          hops,
          worktreePath: lastWorktreePath,
          branch: lastBranch ?? lastWorktreePath,
          externalRef: lastExternalRef,
          summary: lastProducerSummary.slice(0, 220) || `协作结束（${finalVerdict}）`,
          finishedAt: Date.now(),
        },
        { at: Date.now(), actor: `@${leader.roleId}`, summary: `流水线结束（${finalVerdict}）` },
      );
    }

    const closing = readyToMerge
      ? `协作已通过（共 ${hops} 棒），改动位于分支 \`${lastBranch}\`，请查看 Diff 后决定是否合并到 \`${target.baseBranch}\`。`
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
